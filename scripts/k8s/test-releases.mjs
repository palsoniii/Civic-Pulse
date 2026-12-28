// Proves the releases on the local cluster (scripts/k8s/up.sh), under constant traffic from outside:
//   node scripts/k8s/test-releases.mjs            all of them, about 13 minutes
//   node scripts/k8s/test-releases.mjs good late  only these
// With SMALL=1, as in CI, the good release changes one service and not three.
// "silence" is no release: it checks that missing numbers count as a failure.
// Prints one line per release and fails if one does not go as expected.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

process.chdir(new URL("../..", import.meta.url).pathname);
const RUN = Date.now().toString(36);
const RESULTS = ".k8s/results";
const IMAGES = ".k8s/repo/infra/kubernetes/chart/images.yaml";
const env = { ...process.env, PATH: `${process.cwd()}/.tools:${process.env.PATH}`, KUBECONFIG: ".k8s/kubeconfig" };
const run = (cmd, ...args) => execFileSync(cmd, args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1e9 }).trim();
const bash = (script, ...args) => run("bash", "-c", `source scripts/k8s/env.sh; ${script}`, "-", ...args);
const kubectl = (...args) => run("kubectl", "-n", "civicpulse", ...args);
const sql = (db, query) => kubectl("exec", "postgres-0", "--", "psql", "-U", "postgres", "-d", db, "-Atc", query);
const now = () => Date.now() / 1000;
const results = [];
const failures = [];
const expect = (ok, what) => { if (!ok) { failures.push(what); console.log(`  WRONG: ${what}`); } };

// ── Versions made for the test: the running image with one thing changed ─────────────────────────────────────────────
const current = (service) => new RegExp(`^  ${service}: (.*)$`, "m").exec(readFileSync(IMAGES, "utf8"))[1];
function variant(service, version, ...lines) {
  const tag = `localhost:5055/civicpulse/${service}:${version}-${RUN}`;
  execFileSync("docker", ["build", "-q", "-t", tag, "-"], { input: [`FROM ${current(service)}`, "USER root", ...lines, `USER ${service === "web" ? 101 : "node"}`].join("\n"), stdio: ["pipe", "ignore", "inherit"] });
  return bash('publish "$1"', tag);
}
const breakHandler = (name) =>
  // The file does not end with a new line, and the last one is a comment
  `RUN echo >> dist/controllers/complaint.controller.js; echo 'exports.${name} = (_req, _res, next) => next(new Error("broken on purpose"));' >> dist/controllers/complaint.controller.js`;
const migration = (name, statement) =>
  `RUN mkdir -p prisma/migrations/${name} && echo '${statement}' > prisma/migrations/${name}/migration.sql`;

// ── One release: change images.yaml in Git, then watch what the cluster does ─────────────────────────────────────────
const phases = (service) => {
  const [active, preview, stable, phase] = [
    kubectl("get", "service", service, "-o", "jsonpath={.spec.selector.rollouts-pod-template-hash}"),
    ...kubectl("get", "rollout", service, "-o", "jsonpath={.status.currentPodHash} {.status.stableRS} {.status.phase}").split(" "),
  ];
  return { active, preview, stable, phase };
};
function commit(message, changes) {
  let text = readFileSync(IMAGES, "utf8");
  for (const [service, image] of Object.entries(changes)) text = text.replace(new RegExp(`^(  ${service}: ).*$`, "m"), `$1${image}`);
  writeFileSync(IMAGES, text);
  bash('commit "$1"', message);
}
async function release(message, changes) {
  const services = Object.keys(changes);
  const before = Object.fromEntries(services.map((s) => [s, phases(s).active]));
  const started = now();
  commit(message, changes);
  const seen = Object.fromEntries(services.map((s) => [s, {}]));
  const waiting = spawn("bash", ["scripts/k8s/wait.sh", "1500"], { env });
  let output = "";
  waiting.stdout.on("data", (d) => { output += d; });
  const closed = new Promise((resolve) => { waiting.on("close", resolve); });
  let code;
  void closed.then((c) => { code = c; });
  const look = () => {
    for (const s of services) {
      const { active } = phases(s);
      if (active !== before[s] && !seen[s].switched) seen[s].switched = now();
      if (active === before[s] && seen[s].switched && !seen[s].back) seen[s].back = now();
    }
  };
  while (code === undefined) { look(); await sleep(500); }
  const ended = now();
  // The release can end in the moment of the last switch, between two looks
  look();
  while (code !== 0 && Object.values(seen).some((s) => s.switched && !s.back) && now() < ended + 10) { await sleep(500); look(); }
  return { ok: code === 0, output: output.trim(), started, ended, seen };
}
const workerImage = (name) => kubectl("get", "deployment", name, "-o", "jsonpath={.spec.template.spec.containers[0].image}");
const migrationJobs = () => kubectl("get", "jobs", "-l", "app=complaint-service-migrate", "-o", "name").split("\n").length;
async function goBack(repair = () => {}) { // the way a person would: revert the commit
  bash("revert");
  const started = now();
  repair();
  run("bash", "scripts/k8s/wait.sh", "300");
  return now() - started;
}

// ── Traffic ──────────────────────────────────────────────────────────────────────────────────────────────────────────
mkdirSync(RESULTS, { recursive: true, mode: 0o777 });
const csv = `${RESULTS}/visitors-${RUN}.csv`;
const k6Image = /k6: (.*)/.exec(readFileSync("infra/kubernetes/chart/values.yaml", "utf8"))[1];
kubectl("exec", "redis-0", "--", "sh", "-c", "redis-cli --scan --pattern 'ratelimit:*' | xargs -r redis-cli del"); // left by an earlier run
const traffic = spawn("docker", ["run", "--rm", "--name", `visitors-${RUN}`, "--network", "k3d-civicpulse", "--user", String(process.getuid()),
  "-v", `${process.cwd()}/scripts/k8s:/scripts:ro`, "-v", `${process.cwd()}/${RESULTS}:/results`,
  "-e", "WEB=http://k3d-civicpulse-server-0", "-e", "DURATION=60m", "-e", `RUN=${RUN}`,
  k6Image, "run", "--quiet", "--no-usage-report", "--out", `csv=/results/visitors-${RUN}.csv`, "/scripts/visitors.js"], { stdio: ["ignore", "ignore", "pipe"] });
let trafficLog = "";
traffic.stderr.on("data", (d) => { trafficLog += d; });
const trafficEnded = new Promise((resolve) => { traffic.on("close", resolve); });
process.on("exit", () => { try { execFileSync("docker", ["stop", `visitors-${RUN}`], { stdio: "ignore" }); } catch { /* has ended */ } });
await sleep(20_000);

/** Requests that ended between two moments: [all, failed] */
function requests(from, to) {
  const [head, ...lines] = readFileSync(csv, "utf8").split("\n");
  const at = Object.fromEntries(head.split(",").map((name, i) => [name, i]));
  let all = 0; let failed = 0;
  for (const line of lines) {
    const f = line.split(",");
    const t = Number(f[at.timestamp]);
    if (f[at.metric_name] !== "http_reqs" || t < from || t > to) continue;
    all += 1;
    if (!/^20[01]$/.test(f[at.status])) failed += 1;
  }
  return [all, failed];
}
const alerts = () => JSON.parse(kubectl("exec", "prometheus-0", "--", "wget", "-qO-", "http://127.0.0.1:9090/api/v1/alerts")).data.alerts
  .filter((a) => a.state === "firing").map((a) => `${a.labels.alertname}(${a.labels.service ?? a.labels.app ?? a.labels.stream ?? ""})`);
async function record(name, r, extra = {}) {
  await sleep(10_000); // k6 writes its file a little later
  const [all, failed] = requests(r.started, now());
  const line = { release: name, seconds: Math.round(r.ended - r.started), requests: all, failed, alerts: alerts().join() || "none", ...extra };
  results.push(line);
  console.log(`  ${JSON.stringify(line)}`);
  return line;
}

const TESTS = {
  // No traffic means no numbers, and that must not count as good. Asks for a version that nobody has called
  async silence() {
    const { spec } = JSON.parse(kubectl("get", "analysistemplate", "live-metrics", "-o", "json"));
    const args = [{ name: "service", value: "complaint-service" }, { name: "version", value: "never-called" }];
    execFileSync("kubectl", ["-n", "civicpulse", "create", "-f", "-"], { env, stdio: ["pipe", "ignore", "inherit"], input: JSON.stringify(
      { apiVersion: "argoproj.io/v1alpha1", kind: "AnalysisRun", metadata: { name: `silence-${RUN}`, namespace: "civicpulse" }, spec: { ...spec, args } }) });
    let phase = "";
    for (let i = 0; i < 60 && !/Failed|Successful|Error|Inconclusive/.test(phase); i += 1) {
      await sleep(1000);
      phase = kubectl("get", "analysisrun", `silence-${RUN}`, "-o", "jsonpath={.status.phase}");
    }
    kubectl("delete", "analysisrun", `silence-${RUN}`);
    console.log(`  no numbers: ${phase}`);
    expect(phase === "Failed", "a version without numbers fails its check");
  },
  async good() {
    const [worker, jobs] = [workerImage("complaint-worker"), migrationJobs()];
    const changes = {
      "complaint-service": variant("complaint-service", "good", migration("20990101000000_release_test", 'ALTER TABLE "Complaint" ADD COLUMN IF NOT EXISTS "releaseTest" TEXT;')),
      ...(!process.env.SMALL && { gateway: variant("gateway", "good", "LABEL release=good"), web: variant("web", "good", "LABEL release=good") }),
    };
    const r = await release("Good release", changes);
    expect(r.ok, `the good release did not finish: ${r.output}`);
    const times = Object.values(r.seen).map((s) => s.switched);
    expect(times.every((t, i) => t > (times[i - 1] ?? 0)), "the services switched one after the other");
    expect(workerImage("complaint-worker") === changes["complaint-service"], "the worker runs the new version");
    const line = await record("good", r);
    expect(line.failed === 0, `no request failed, but ${line.failed} did`);
    expect(line.alerts === "none", `no alert, but ${line.alerts}`);
    // And back: to the old code with the new database
    const reverted = now();
    line.revertSeconds = Math.round(await goBack());
    expect(workerImage("complaint-worker") === worker && phases("complaint-service").phase === "Healthy", "the old version is back");
    expect(migrationJobs() === jobs + 1, "going back runs no migration");
    await sleep(5_000);
    expect(requests(reverted, now())[1] === 0, "no request failed while going back");
  },
  async preview() {
    const worker = workerImage("complaint-worker");
    const r = await release("Fails its preview test", { "complaint-service": variant("complaint-service", "preview", breakHandler("listComplaintsHandler")) });
    expect(!r.ok, "the release was refused");
    expect(!r.seen["complaint-service"].switched, "no user reached the new version");
    expect(workerImage("complaint-worker") === worker, "the worker stayed on the old version");
    const line = await record("fails its preview test", r);
    expect(line.failed === 0, `no request failed, but ${line.failed} did`);
    line.revertSeconds = Math.round(await goBack());
  },
  async late() {
    const worker = workerImage("complaint-worker");
    // The preview test does not call "my complaints", so it cannot see this
    const r = await release("Fails after the switch", { "complaint-service": variant("complaint-service", "late", breakHandler("getMyComplaintsHandler")) });
    const { switched, back } = r.seen["complaint-service"];
    expect(!r.ok && switched && back, "the release was switched, and switched back");
    expect(workerImage("complaint-worker") === worker, "the worker stayed on the old version");
    const line = await record("fails after the switch", r, { badForSeconds: Math.round(back - switched) });
    expect(line.failed > 0, "users saw errors (otherwise this proves nothing)");
    expect(requests(back + 5, now())[1] === 0, "no request failed after the switch back");
    line.revertSeconds = Math.round(await goBack());
  },
  async migration() {
    const worker = workerImage("complaint-worker");
    const name = "20990102000000_broken";
    const image = variant("complaint-service", "migration", migration(name, 'ALTER TABLE "NoSuchTable" ADD COLUMN "x" TEXT;'));
    const r = await release("Migration fails", { "complaint-service": image });
    expect(!r.ok, "the release was stopped");
    expect(!r.seen["complaint-service"].switched && workerImage("complaint-worker") === worker, "the old version kept running");
    const line = await record("migration fails", r);
    expect(line.failed === 0, `no request failed, but ${line.failed} did`);
    line.revertSeconds = Math.round(await goBack(() => run("bash", "scripts/k8s/forget-migration.sh", "complaint-service", name)));
    expect(sql("complaints_db", 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL') === "0", "the next migration can run");
  },
};

const chosen = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(TESTS);
for (const name of chosen) {
  console.log(name);
  await TESTS[name]();
}

// ── Notifications: one of each kind for every complaint, whatever was released meanwhile ─────────────────────────────
execFileSync("docker", ["stop", `visitors-${RUN}`], { stdio: "ignore" });
await trafficEnded;
const like = `visitor-${RUN}-%`;
const users = sql("users_db", `SELECT string_agg('''' || id || '''', ',') FROM "User" WHERE email LIKE '${like}'`);
const filed = Number(sql("complaints_db", `SELECT count(*) FROM "Complaint" WHERE "reporterId" IN (${users})`));
let sent = {};
for (let i = 0; i < 60; i += 1) {
  const rows = sql("notifications_db", `SELECT channel, count(*), count(DISTINCT payload::jsonb->>'complaint_id'), count(*) FILTER (WHERE status = 'SENT') FROM "NotificationLog" WHERE "eventType" = 'complaint.created' AND "userId" IN (${users}) GROUP BY 1`);
  sent = Object.fromEntries(rows.split("\n").filter(Boolean).map((row) => { const [channel, ...n] = row.split("|"); return [channel, n.map(Number)]; }));
  if (sent.EMAIL?.[2] === filed && sent.IN_APP?.[2] === filed) break;
  await sleep(1000);
}
for (const channel of ["IN_APP", "EMAIL"]) {
  const [rows = 0, complaints = 0, done = 0] = sent[channel] ?? [];
  expect(rows === filed && complaints === filed && done === filed, `${channel}: ${filed} complaints, but ${rows} notifications for ${complaints} of them, ${done} sent`);
}
const inbox = JSON.parse(kubectl("exec", "deploy/mail", "--", "wget", "-qO-", `http://127.0.0.1:8025/api/v1/search?query=${encodeURIComponent(`to:visitor-${RUN}-`)}&limit=5000`));
const welcome = Number(sql("notifications_db", `SELECT count(*) FROM "NotificationLog" WHERE channel = 'EMAIL' AND status = 'SENT' AND "userId" IN (${users})`));
expect(inbox.messages_count === welcome, `${welcome} emails sent, ${inbox.messages_count} arrived`);
console.log(`\n${filed} complaints filed. Notifications in the app: ${sent.IN_APP?.[2]}, emails: ${sent.EMAIL?.[2]}, all emails in the inbox: ${inbox.messages_count}`);
console.table(results);
execFileSync("sh", ["-c", `docker images -q 'localhost:5055/civicpulse/*:*-${RUN}' | sort -u | xargs docker rmi -f`], { stdio: "ignore" });
writeFileSync(`${RESULTS}/${RUN}.json`, JSON.stringify({ results, filed, sent, failures }, null, 2));
const strange = trafficLog.split("\n").filter((l) => l.includes("level=error"));
if (strange.length) writeFileSync(`${RESULTS}/${RUN}.errors.log`, strange.join("\n"));
console.log(failures.length ? `FAILED:\n- ${failures.join("\n- ")}` : "All as expected");
process.exit(failures.length ? 1 : 0);
