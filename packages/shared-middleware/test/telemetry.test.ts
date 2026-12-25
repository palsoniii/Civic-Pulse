import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { context, trace } from "@opentelemetry/api";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError, createLogger, errorHandler, onScrape, renderMetrics, requestLogger, scrapeGauge, SpanKind, traceHeaders, withSpan } from "../src";
import { startTracing } from "../src/tracing";

describe("without a trace collector", () => {
    beforeAll(() => { startTracing({ "service.name": "test" }); });

    it("still gives work a trace id, keeps it across calls, and marks it as not recorded", async () => {
        let first = "";
        await withSpan("a", { kind: SpanKind.INTERNAL }, async () => {
            first = traceHeaders().traceparent!;
            await new Promise((r) => { setTimeout(r, 5); });
            expect(traceHeaders().traceparent).toBe(first);
        });
        expect(first).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-00$/);
        await withSpan("b", { kind: SpanKind.INTERNAL, traceparent: first }, async () => {
            expect(traceHeaders().traceparent!.slice(0, 35)).toBe(first.slice(0, 35));
        });
        expect(traceHeaders().traceparent).toBeUndefined();
    });

    it.each([null, undefined, "", "nonsense"])("starts a new trace when the stored one is %j", async (traceparent) => {
        await withSpan("a", { kind: SpanKind.INTERNAL, traceparent }, async () => {
            expect(traceHeaders().traceparent).toMatch(/^00-/);
        });
    });

    it("puts the trace id in log lines", async () => {
        const stdout = (console as unknown as { _stdout: NodeJS.WriteStream })._stdout;
        let output = "";
        const spy = vi.spyOn(stdout, "write").mockImplementation((chunk) => { output += String(chunk); return true; });
        let id = "";
        await withSpan("a", { kind: SpanKind.INTERNAL }, async (span) => {
            id = span.spanContext().traceId;
            createLogger("t").error("inside");
        });
        createLogger("t").error("outside");
        spy.mockRestore();
        const [inside, outside] = output.trim().split("\n").map((line) => JSON.parse(line) as { trace_id?: string });
        expect(inside.trace_id).toBe(id);
        expect(outside).not.toHaveProperty("trace_id");
    });
});

it("records the share of traces it is told to, and refuses a wrong setting", async () => {
    const share = async (ratio: string) => {
        vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://127.0.0.1:1");
        vi.stubEnv("TRACE_SAMPLE_RATIO", ratio);
        trace.disable();
        context.disable();
        startTracing({});
        let recorded = 0;
        for (let i = 0; i < 1000; i += 1) {
            await withSpan("a", { kind: SpanKind.INTERNAL }, async (span) => { recorded += span.isRecording() ? 1 : 0; });
        }
        return recorded / 1000;
    };
    expect(await share("0")).toBe(0);
    expect(await share("1")).toBe(1);
    expect(await share("")).toBe(1);
    expect(Math.abs((await share("0.2")) - 0.2)).toBeLessThan(0.08);
    for (const wrong of ["2", "-1", "ten"]) await expect(share(wrong)).rejects.toThrow("TRACE_SAMPLE_RATIO");
    vi.unstubAllEnvs();
});

describe("request metrics", () => {
    let server: Server;
    let base: string;
    beforeAll(async () => {
        const app = express();
        app.use(requestLogger(createLogger("t")));
        app.use(express.json());
        const router = express.Router();
        router.get("/", (_req, res) => { res.json({}); });
        router.get("/:id", (req, res, next) => { if (req.params.id === "bad") next(new AppError(409, "x", "X")); else res.json({}); });
        router.get("/:id/slow", () => undefined);
        router.post("/", (_req, res) => { res.json({}); });
        app.use("/api/v1/things", router);
        app.use(errorHandler);
        server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => { server.close(); server.closeAllConnections(); });

    const routes = async () => [...(await renderMetrics()).matchAll(/^http_request_duration_seconds_count\{(.*)\} (\d+)$/gm)].map((m) => `${m[1]} ${m[2]}`);
    let before: string[];
    beforeEach(async () => { before = await routes(); });
    const added = async () => (await routes()).filter((line) => !before.includes(line)).sort();

    it("use the route pattern, however the request is spelled and also when it fails", async () => {
        for (const path of ["/things/1", "/THINGS/2?x=1", "/things/bad"]) await fetch(`${base}/api/v1${path}`);
        await fetch(`${base}/api/v1/things?secret=1`);
        await fetch(`${base}/api/v1/things/`);
        await expect.poll(added).toEqual([
            'method="GET",route="/api/v1/things",status="200" 2',
            'method="GET",route="/api/v1/things/:id",status="200" 2',
            'method="GET",route="/api/v1/things/:id",status="409" 1',
        ]);
    });

    it("put everything unknown under one name", async () => {
        for (const path of ["/wp-admin", "/api/v1/things/1/2/3", "/person@example.com"]) await fetch(base + path);
        await expect.poll(added).toEqual(['method="GET",route="unmatched",status="404" 3']);
    });

    it("count requests with a body that cannot be read", async () => {
        await fetch(`${base}/api/v1/things`, { method: "POST", headers: { "content-type": "application/json" }, body: "{oops" });
        await expect.poll(added).toEqual(['method="POST",route="unmatched",status="400" 1']);
    });

    it("count a client that gives up as 499", async () => {
        await expect(fetch(`${base}/api/v1/things/1/slow`, { signal: AbortSignal.timeout(50) })).rejects.toThrow();
        await expect.poll(added).toEqual(['method="GET",route="/api/v1/things/:id/slow",status="499" 1']);
    });
});

it("leaves out a value it cannot read, and still shows the others", async () => {
    const gauge = scrapeGauge("test_gauge", "help", ["source"]);
    let broken = false;
    onScrape(async () => { if (broken) throw new Error("database is down"); gauge.set({ source: "a" }, 1); });
    onScrape(async () => { gauge.set({ source: "b" }, 2); });
    onScrape(() => (broken ? new Promise(() => undefined) : Promise.resolve())); // never answers
    expect(await renderMetrics()).toContain('test_gauge{source="a"} 1');
    broken = true;
    const text = await renderMetrics();
    expect(text).not.toContain('test_gauge{source="a"}');
    expect(text).toContain('test_gauge{source="b"} 2');
});
