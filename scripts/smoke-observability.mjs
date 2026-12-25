// Checks a running stack that was started with COMPOSE_PROFILES=observability. Takes about a minute, and leaves
// the NewDeadLetter alert firing for ten minutes. Run it on a throwaway stack.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

const env = (name, fallback) => process.env[name] || fallback;
const API = `${env("BASE_URL", "http://localhost:3000")}/api/v1`;
const PROMETHEUS = env("PROMETHEUS_URL", "http://localhost:9090");
const GRAFANA = env("GRAFANA_URL", "http://localhost:3001");
const JAEGER = env("JAEGER_URL", "http://localhost:16686");
const compose = (...args) => execFileSync("docker", ["compose", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const get = async (url) => (await fetch(url)).json();
const query = async (expr) => (await get(`${PROMETHEUS}/api/v1/query?query=${encodeURIComponent(expr)}`)).data.result;

async function check(name, test, seconds = 0) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    let problem;
    try {
      problem = await test();
    } catch (err) {
      problem = String(err);
    }
    if (!problem) {
      console.log(`PASS: ${name}`);
      return;
    }
    if (Date.now() >= end) {
      console.log(`FAIL: ${name}: ${problem}`);
      process.exitCode = 1;
      return;
    }
    await new Promise((resolve) => { setTimeout(resolve, 1000); });
  }
}

const post = (path, body, token) => fetch(API + path, {
  method: "POST",
  headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
});
const login = { email: `${randomUUID()}@example.com`, password: "password123" };
await post("/users/register", login);
const { accessToken } = await (await post("/users/login", login)).json();
const complain = () => post("/complaints", { category: "POTHOLE", description: "A large pothole on the main road", lat: 1, lng: 1 }, accessToken);

const complaint = await complain();
const traceId = complaint.headers.get("x-trace-id");
await check("One trace goes from the gateway to the email", async () => {
  const [trace] = (await get(`${JAEGER}/api/traces/${traceId}`)).data ?? [];
  const spans = trace?.spans.map((s) => `${trace.processes[s.processID].serviceName}: ${s.operationName}`) ?? [];
  const missing = [
    "gateway: POST /api/v1/complaints", "complaint-service: POST /api/v1/complaints", "complaint-service: outbox complaint.created",
    "admin-service: complaint.created admin-projection-group", "notification-service: complaint.created notification-group",
    "notification-service: send EMAIL",
  ].filter((span) => !spans.includes(span));
  return missing.length && `missing ${missing.join(", ")}`;
}, 40);

const APPS = 11;
await check(`Prometheus reads all ${APPS} APIs and workers`, async () => {
  const up = await query('count(max by (app) (up{job="civicpulse"}) == 1)');
  return Number(up[0]?.value[1]) !== APPS && `only ${up[0]?.value[1]}`;
}, 40);
await check("Requests are counted by route and version", async () =>
  !(await query('http_request_duration_seconds_count{service="gateway",route="/api/v1/complaints",method="POST",status="201",version!="",run_mode="api"}')).length && "no such series", 40);
await check("Every metric in the dashboards and alerts exists", async () => {
  const folder = new URL("../infra/observability/", import.meta.url);
  const files = ["alerts.yml", ...readdirSync(new URL("grafana/dashboards/", folder)).map((f) => `grafana/dashboards/${f}`)];
  const used = new Set(files.flatMap((f) => readFileSync(new URL(f, folder), "utf8").match(/\b(http_request|event|outbox|process)_[a-z_]+/g)));
  const known = (await get(`${PROMETHEUS}/api/v1/label/__name__/values`)).data;
  const missing = [...used].filter((name) => !known.includes(name) && !known.includes(`${name}_count`));
  return missing.length && `missing ${missing.join(", ")}`;
}, 40);
await check("Grafana has both dashboards", async () => {
  const found = (await get(`${GRAFANA}/api/search?tag=civicpulse`)).map((d) => d.uid).sort().join();
  return found !== "events,overview" && `found ${found}`;
});
await check("Metrics cannot be reached from outside", async () => {
  if ((await fetch(new URL("/metrics", API))).status !== 404) return "the gateway serves them";
  const published = compose("ps", "--format", "{{.Name}} {{.Ports}}").split("\n").filter((line) => line.includes("->9464"));
  return published.length && published.join();
});

const eventId = compose("exec", "-T", "redis", "redis-cli", "XADD", "complaints:events", "*", "data", "not an event").trim();
await check("An event that fails for good raises an alert", async () => {
  const alerts = await query('ALERTS{alertname="NewDeadLetter",alertstate="firing",stream="complaints:events"}');
  return !alerts.length && "no alert";
}, 60);
console.log(`      (event ${eventId} stays in complaints:events:dead)`);

compose("stop", "jaeger");
await check("Requests work with the trace collector stopped", async () => {
  for (let i = 0; i < 10; i += 1) {
    const start = performance.now();
    const { status } = await complain();
    if (status !== 201) return `status ${status}`;
    if (performance.now() - start > 1000) return "slower than a second";
    await new Promise((resolve) => { setTimeout(resolve, 700); });
  }
});
compose("start", "jaeger");
