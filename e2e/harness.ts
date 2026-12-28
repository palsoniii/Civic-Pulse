import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import jwt from "jsonwebtoken";

const ROOT = path.resolve(__dirname, "..");
const PG = "postgresql://test:test@127.0.0.1:55432";
export const REDIS_URL = "redis://127.0.0.1:56379/9";
const JWT_SECRET = "e2e-jwt-secret-e2e-jwt-secret";
const DATABASES: Record<string, string> = {
    "user-service": "e2e_users", "complaint-service": "e2e_complaints",
    "admin-service": "e2e_admin", "notification-service": "e2e_notifications",
    "media-service": "e2e_media",
};
const SERVICES = [...Object.keys(DATABASES), "gateway"];

/** Five connections per process, as in the cluster. Prisma would open more the more processor cores there are. */
export const databaseUrl = (service: string): string => `${PG}/${DATABASES[service]}?connection_limit=5`;
export const sleep = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Below the range systems use for outgoing connections. One of those could take the port before the service does. */
let nextPort = 21_000;

async function freePort(): Promise<number> {
    const port = nextPort++;
    const server = net.createServer();
    const free = await new Promise<boolean>((resolve) => {
        server.once("error", () => resolve(false));
        server.listen(port, () => resolve(true));
    });
    if (!free) return freePort();
    await new Promise((resolve) => { server.close(resolve); });
    return port;
}

type Mode = "api" | "worker";

export interface Instance { service: string; mode: Mode; url: string; metricsUrl: string; process: ChildProcess; exit: Promise<number | null>; ready: boolean; log: string }

/** Accepts every mail and remembers it, unless told to refuse. */
export class MailServer {
    readonly mails: Array<{ to: string; id: string; subject: string }> = [];
    refuse = false;
    port = 0;
    private readonly server = net.createServer((socket) => {
        let to = "";
        let data: string | null = null;
        let buffer = "";
        socket.on("error", () => undefined);
        socket.write("220 test\r\n");
        socket.on("data", (chunk) => {
            buffer += chunk;
            for (let end = buffer.indexOf("\r\n"); end !== -1; end = buffer.indexOf("\r\n")) {
                const line = buffer.slice(0, end);
                buffer = buffer.slice(end + 2);
                if (data !== null) {
                    if (line !== ".") { data += `${line}\n`; continue; }
                    const header = (name: string): string => new RegExp(`^${name}: (.*)$`, "im").exec(data ?? "")?.[1] ?? "";
                    this.mails.push({ to, id: header("Message-ID"), subject: header("Subject") });
                    data = null;
                    socket.write("250 ok\r\n");
                } else if (/^EHLO/i.test(line)) socket.write("250-test\r\n250 AUTH PLAIN\r\n");
                else if (/^AUTH/i.test(line)) socket.write("235 ok\r\n");
                else if (/^RCPT/i.test(line)) { to = /<(.*)>/.exec(line)?.[1] ?? ""; socket.write(this.refuse ? "451 later\r\n" : "250 ok\r\n"); }
                else if (/^DATA/i.test(line)) { data = ""; socket.write("354 go\r\n"); }
                else if (/^QUIT/i.test(line)) socket.end("221 bye\r\n");
                else socket.write("250 ok\r\n");
            }
        });
    });

    async start(): Promise<void> {
        await new Promise<void>((resolve) => { this.server.listen(0, "127.0.0.1", resolve); });
        this.port = (this.server.address() as AddressInfo).port;
    }
    stop(): void { this.server.close(); }
}

/** Stands between the services and storage, so a test can take storage away or let it hang. */
class StorageProxy {
    port = 0;
    mode: "up" | "down" | "hanging" = "up";
    /** Connections that got no answer */
    waiting = 0;
    private readonly sockets = new Set<net.Socket>();
    private readonly server = net.createServer((socket) => {
        this.sockets.add(socket);
        socket.on("error", () => undefined).on("close", () => this.sockets.delete(socket));
        if (this.mode === "down") { socket.destroy(); return; }
        if (this.mode === "hanging") { this.waiting += 1; return; }
        const storage = net.connect(59_000, "127.0.0.1").on("error", () => socket.destroy()).on("close", () => socket.destroy());
        socket.on("close", () => storage.destroy());
        socket.pipe(storage).pipe(socket);
    });

    async start(): Promise<void> {
        await new Promise<void>((resolve) => { this.server.listen(0, "127.0.0.1", resolve); });
        this.port = (this.server.address() as AddressInfo).port;
    }
    /** Also ends connections that are open now */
    set(mode: StorageProxy["mode"]): void {
        this.mode = mode;
        this.waiting = 0;
        for (const socket of this.sockets) socket.destroy();
    }
    stop(): void { this.set("down"); this.server.close(); }
}

interface OtlpSpan {
    traceId: string; spanId: string; parentSpanId?: string; name: string;
    startTimeUnixNano: string; endTimeUnixNano: string;
}

/** Takes in traces and remembers them, unless told to refuse or to never answer. */
class Collector {
    port = 0;
    mode: "up" | "refusing" | "hanging" = "up";
    readonly spans: Array<OtlpSpan & { service: string }> = [];
    /** Everything received, word for word */
    raw = "";
    private readonly server = http.createServer((req, res) => {
        if (this.mode === "refusing") { req.socket.destroy(); return; }
        if (this.mode === "hanging") { req.resume(); return; }
        let body = "";
        req.on("data", (chunk) => { body += chunk; }).on("end", () => {
            this.raw += body;
            for (const { resource, scopeSpans } of JSON.parse(body).resourceSpans) {
                const service = resource.attributes.find((a: { key: string }) => a.key === "service.name").value.stringValue;
                for (const { spans } of scopeSpans) this.spans.push(...spans.map((span: OtlpSpan) => ({ ...span, service })));
            }
            res.writeHead(200, { "content-type": "application/json" }).end("{}");
        });
    });

    async start(): Promise<void> {
        await new Promise<void>((resolve) => { this.server.listen(0, "127.0.0.1", resolve); });
        this.port = (this.server.address() as AddressInfo).port;
    }
    stop(): void { this.server.close(); this.server.closeAllConnections(); }
}

/** All services as real processes, API and workers apart, any number of each. A load balancer that follows /readyz spreads requests over the APIs. */
export class Stack {
    readonly mail = new MailServer();
    readonly storage = new StorageProxy();
    readonly collector = new Collector();
    instances: Instance[] = [];
    private readonly balancers: Record<string, string> = {};
    private readonly servers: http.Server[] = [];
    private poll?: NodeJS.Timeout;
    private turn = 0;

    async start(copies: number): Promise<void> {
        await Promise.all(Object.entries(DATABASES).map(async ([service, name]) => {
            const env = { ...process.env, DATABASE_URL: `${PG}/${name}`, CHECKPOINT_DISABLE: "1" };
            const prisma = (...args: string[]) => new Promise<void>((resolve, reject) => {
                const child = spawn(path.join(ROOT, "node_modules/.bin/prisma"), args, { cwd: path.join(ROOT, "apps", service), env });
                let output = "";
                child.stderr.on("data", (chunk) => { output += chunk; });
                child.on("exit", (code) => { if (code === 0) resolve(); else reject(new Error(output)); });
            });
            await prisma("migrate", "reset", "--force", "--skip-seed", "--skip-generate");
        }));
        execFileSync("docker", ["exec", "civicpulse-test-redis-1", "redis-cli", "-n", "9", "FLUSHDB"]);
        for (const service of SERVICES) this.balancers[service] = await this.balance(service);
        await this.mail.start();
        await this.storage.start();
        await this.collector.start();
        // Not the Sync version: the storage proxy runs in this process
        await promisify(execFile)(process.execPath, ["dist/scripts/prepare-bucket.js"], {
            cwd: path.join(ROOT, "apps/media-service"), env: { ...process.env, ...this.env("media-service") },
        });
        this.poll = setInterval(() => { for (const i of this.instances) void this.check(i); }, 100);
        await Promise.all(SERVICES.flatMap((service) => Array.from({ length: copies }, () => [
            this.launch(service, "api"),
            ...(DATABASES[service] ? [this.launch(service, "worker")] : []),
        ]).flat()));
    }

    private async check(instance: Instance): Promise<void> {
        instance.ready = await fetch(`${instance.url}/readyz`, { signal: AbortSignal.timeout(2500) }).then((r) => r.ok, () => false);
    }

    /** Forwards each request to the next ready instance. */
    private async balance(service: string): Promise<string> {
        const server = http.createServer((req, res) => {
            const ready = this.instances.filter((i) => i.service === service && i.mode === "api" && i.ready);
            if (ready.length === 0) { res.writeHead(502).end(); return; }
            this.turn += 1;
            const target = new URL(ready[this.turn % ready.length].url);
            const forward = http.request(
                { host: target.hostname, port: target.port, method: req.method, path: req.url, headers: req.headers, agent: false },
                (answer) => { res.writeHead(answer.statusCode ?? 502, answer.headers); answer.pipe(res); }
            );
            forward.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
            req.pipe(forward);
        });
        await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
        this.servers.push(server);
        return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }

    private env(service: string): Record<string, string> {
        const storage = `http://127.0.0.1:${this.storage.port}`;
        return {
            NODE_ENV: "production", LOG_LEVEL: "info",
            ...(DATABASES[service] ? { DATABASE_URL: databaseUrl(service) } : {}),
            REDIS_URL, JWT_SECRET, INTERNAL_AUTH_SECRET: "e2e-internal-secret-e2e-internal-secret", TRUST_PROXY: "1",
            ...Object.fromEntries(Object.entries(this.balancers).map(([name, url]) => [`${name.toUpperCase().replace("-", "_")}_URL`, url])),
            S3_ENDPOINT: storage, S3_PUBLIC_URL: storage, S3_BUCKET: "media-e2e", S3_ACCESS_KEY: "test", S3_SECRET_KEY: "test-storage-secret",
            SMTP_HOST: "127.0.0.1", SMTP_PORT: String(this.mail.port), SMTP_USER: "u", SMTP_PASS: "p",
        };
    }

    async launch(service: string, mode: Mode): Promise<Instance> {
        const [port, metricsPort] = [await freePort(), await freePort()];
        const child = spawn(process.execPath, ["dist/server.js"], {
            cwd: path.join(ROOT, "apps", service),
            env: {
                ...this.env(service), PATH: process.env.PATH, PORT: String(port),
                SHUTDOWN_DRAIN_MS: "500", RUN_MODE: mode,
                METRICS_PORT: String(metricsPort), APP_VERSION: "e2e", OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${this.collector.port}`,
            },
        });
        const instance: Instance = {
            service, mode, url: `http://127.0.0.1:${port}`, metricsUrl: `http://127.0.0.1:${metricsPort}/metrics`, process: child, ready: false, log: "",
            exit: new Promise((resolve) => { child.on("exit", (code) => resolve(code)); }),
        };
        child.stdout.on("data", (chunk) => { instance.log += chunk; });
        child.stderr.on("data", (chunk) => { instance.log += chunk; });
        this.instances.push(instance);
        for (let i = 0; i < 100 && !instance.ready; i += 1) { await sleep(100); await this.check(instance); }
        if (!instance.ready) throw new Error(`${service} (${mode}) did not become ready:\n${instance.log.slice(-2000)}`);
        return instance;
    }

    only(service: string, mode: Mode): Instance[] {
        return this.instances.filter((i) => i.service === service && i.mode === mode);
    }

    /** Sends SIGTERM and returns the exit code. */
    async terminate(instance: Instance): Promise<number | null> {
        instance.process.kill("SIGTERM");
        const code = await instance.exit;
        this.instances = this.instances.filter((i) => i !== instance);
        return code;
    }

    async stop(): Promise<Array<number | null>> {
        const codes = await Promise.all(this.instances.map((i) => this.terminate(i)));
        clearInterval(this.poll);
        for (const server of this.servers) { server.close(); server.closeAllConnections(); }
        this.mail.stop();
        this.storage.stop();
        this.collector.stop();
        return codes;
    }

    /** A request to the public address, the way a browser would send it. */
    async call(method: string, url: string, token?: string, body?: unknown, headers: Record<string, string> = {}) {
        const res = await fetch(`${this.balancers.gateway}/api/v1${url}`, {
            method,
            headers: {
                // Its own address each time, so the per-address limits do not stop the test
                "x-forwarded-for": `10.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`,
                ...(token ? { authorization: `Bearer ${token}` } : {}),
                ...(body === undefined ? {} : { "content-type": "application/json" }),
                ...headers,
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await res.text();
        return { status: res.status, headers: res.headers, body: (text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text) as ReturnType<typeof JSON.parse> };
    }

    async signUp(): Promise<{ id: string; email: string; token: string }> {
        const email = `${randomUUID()}@example.com`;
        const password = "long-enough-password";
        const registered = await this.call("POST", "/users/register", undefined, { email, password });
        if (registered.status !== 201) throw new Error(`register: ${registered.status}`);
        const { body } = await this.call("POST", "/users/login", undefined, { email, password });
        return { id: registered.body.id, email, token: body.accessToken };
    }
}

/** An admin token. Promoting an account is a manual step in the database, so the token is signed here. */
export const adminToken = (id: string = randomUUID()): string =>
    jwt.sign({ sub: id, role: "ADMIN", email: "admin@example.com", jti: randomUUID() }, JWT_SECRET, { expiresIn: 600 });

export const newComplaint = { category: "POTHOLE", description: "A pothole that is long enough", lat: 1, lng: 1, priority: "HIGH" };
