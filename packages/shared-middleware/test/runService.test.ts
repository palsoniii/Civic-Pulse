import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

// A real process, because the point is what happens to it on SIGTERM. Uses the build, like production does.
const DIST = path.resolve(__dirname, "../dist/index.js");
const SCRIPT = `
const express = require("express");
const { runService } = require(${JSON.stringify(DIST)});
let working = false;
runService({
    name: "t", port: Number(process.env.PORT),
    buildApp: () => {
        const app = express();
        app.get("/slow", (req, res) => setTimeout(() => res.json({ ok: true }), Number(req.query.ms)));
        return app;
    },
    startWorkers: () => {
        const timer = setInterval(() => { working = true; }, 10);
        console.log("WORKER STARTED");
        return [{ stop: async () => { clearInterval(timer); await new Promise((r) => setTimeout(r, 200)); console.log("WORKER STOPPED"); } }];
    },
    checks: [() => process.env.CHECK === "hang" ? new Promise(() => {}) : Promise.resolve()],
    close: async () => { console.log("CLOSED"); },
});`;

let port = 34500;
let child: ChildProcess;
let output = "";
afterEach(() => { child.kill("SIGKILL"); });

async function start(env: Record<string, string> = {}): Promise<string> {
    port += 1;
    output = "";
    child = spawn(process.execPath, ["-e", SCRIPT], {
        cwd: path.resolve(__dirname, ".."),
        env: { ...process.env, PORT: String(port), SHUTDOWN_DRAIN_MS: "300", ...env },
    });
    child.stdout!.on("data", (chunk) => { output += chunk; });
    child.stderr!.on("data", (chunk) => { output += chunk; });
    const base = `http://127.0.0.1:${port}`;
    await expect.poll(() => fetch(`${base}/livez`).then((r) => r.status, () => 0), { timeout: 5000 }).toBe(200);
    return base;
}
const exitCode = () => new Promise((resolve) => { child.on("exit", resolve); });
const status = (url: string) => fetch(url).then((r) => r.status, () => "refused");

it("on SIGTERM fails readiness, finishes requests and workers, closes, and exits cleanly (R-03)", async () => {
    const base = await start();
    expect(await status(`${base}/readyz`)).toBe(200);
    const slow = status(`${base}/slow?ms=800`);
    await new Promise((r) => { setTimeout(r, 50); });
    const exit = exitCode();
    child.kill("SIGTERM");
    await new Promise((r) => { setTimeout(r, 100); });

    expect(await status(`${base}/readyz`)).toBe(503); // told to go away, but still served
    expect(await status(`${base}/livez`)).toBe(200);
    expect(await status(`${base}/slow?ms=1`)).toBe(200);
    expect(await slow).toBe(200);
    expect(await exit).toBe(0);
    expect(output.indexOf("WORKER STOPPED")).toBeGreaterThan(-1);
    expect(output.indexOf("CLOSED")).toBeGreaterThan(output.indexOf("WORKER STOPPED"));
});

it("does not wait past the deadline for a stuck request", async () => {
    const base = await start({ SHUTDOWN_DEADLINE_MS: "700" });
    void status(`${base}/slow?ms=60000`);
    await new Promise((r) => { setTimeout(r, 50); });
    const exit = exitCode();
    child.kill("SIGTERM");
    expect(await exit).toBe(1);
});

it("starts only what RUN_MODE asks for (R-04)", async () => {
    let base = await start({ RUN_MODE: "api" });
    expect(await status(`${base}/slow?ms=1`)).toBe(200);
    expect(output).not.toContain("WORKER STARTED");
    child.kill("SIGKILL");

    base = await start({ RUN_MODE: "worker" });
    expect(output).toContain("WORKER STARTED");
    expect(await status(`${base}/slow?ms=1`)).toBe(404);
    expect(await status(`${base}/readyz`)).toBe(200);
});

it("stays alive but not ready when a dependency does not answer (R-06)", async () => {
    const base = await start({ CHECK: "hang" });
    const ready = await fetch(`${base}/readyz`);
    expect(ready.status).toBe(503);
    expect(await ready.json()).toEqual({ status: "error" }); // no hostnames or error text (S-18)
    expect(await status(`${base}/livez`)).toBe(200);
});
