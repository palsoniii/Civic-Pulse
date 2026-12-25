// Shows a release while it happens: which version users reach, what the checks say, and the requests of each version.
//   node scripts/k8s/watch.mjs complaint-service
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

process.chdir(new URL("../..", import.meta.url).pathname);
const service = process.argv[2] ?? "complaint-service";
const env = { ...process.env, KUBECONFIG: ".k8s/kubeconfig", PATH: `${process.cwd()}/.tools:${process.env.PATH}` };
const kubectl = (...args) => execFileSync("kubectl", ["-n", "civicpulse", ...args], { env, encoding: "utf8" });
const HASH = "rollouts-pod-template-hash";

for (;;) {
  const { items } = JSON.parse(kubectl("get", "rollout,service,replicaset,analysisrun", "-o", "json"));
  const rollout = items.find((i) => i.kind === "Rollout" && i.metadata.name === service);
  const active = items.find((i) => i.kind === "Service" && i.metadata.name === service).spec.selector[HASH];
  const query = encodeURIComponent(`sum by (version, failed) (label_replace(rate(http_request_duration_seconds_count{service="${service}",run_mode="api"}[15s]), "failed", "yes", "status", "5.."))`);
  const { data } = JSON.parse(kubectl("exec", "prometheus-0", "--", "wget", "-qO-", `http://127.0.0.1:9090/api/v1/query?query=${query}`));
  const rate = (version, failed) => data.result.filter((r) => r.metric.version === version && (!failed || r.metric.failed)).reduce((n, r) => n + Number(r.value[1]), 0).toFixed(1);

  const lines = [`${service}   ${new Date().toLocaleTimeString("en-GB")}   ${rollout.status.phase}`, ""];
  const sets = items.filter((i) => i.kind === "ReplicaSet" && i.metadata.labels.app === service && i.spec.replicas > 0)
    .sort((a, b) => a.metadata.creationTimestamp.localeCompare(b.metadata.creationTimestamp));
  for (const set of sets) {
    const version = set.spec.template.spec.containers[0].env.find((e) => e.name === "APP_VERSION").value;
    const live = set.metadata.labels[HASH] === active;
    lines.push(`${live ? "USERS -> " : "         "}${version.padEnd(20)} ${set.status.readyReplicas ? "ready   " : "starting"}  ${rate(version).padStart(5)} requests/s  ${rate(version, true).padStart(5)} failed/s`);
  }
  lines.push("");
  const runs = items.filter((i) => i.kind === "AnalysisRun" && i.metadata.name.startsWith(`${service}-${rollout.status.currentPodHash}-`));
  for (const run of runs.sort((a, b) => a.metadata.creationTimestamp.localeCompare(b.metadata.creationTimestamp))) {
    lines.push(run.metadata.name.endsWith("-pre") ? "Check before the switch" : "Checks after the switch");
    for (const m of run.status?.metricResults ?? []) {
      const value = m.measurements?.at(-1)?.value;
      lines.push(`   ${m.name.padEnd(14)} ${m.phase}${value ? `   now ${value.slice(1, 7).replace("]", "")}` : ""}`);
    }
  }
  process.stdout.write(`${process.stdout.isTTY ? "\x1b[2J\x1b[H" : "\f"}${lines.join("\n")}\n`);
  await sleep(500);
}
