import http from "node:http";
import { collectDefaultMetrics, Gauge, Histogram, register } from "@prometheus-io/client";
import type { Logger } from "winston";
import { withTimeout } from "./withTimeout";

// Never use an id, an address or anything else a client can choose as a label: each value is stored for ever,
// and anyone who can open a dashboard sees it.

export const requestDuration = new Histogram({
  name: "http_request_duration_seconds",
  help: "Time to answer a request, by route pattern. Status 499 means the client left first",
  labelNames: ["method", "route", "status"] as const,
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
});

const gauges: Gauge<string>[] = [];
const readers: Array<() => Promise<void>> = [];

/** A gauge that `onScrape` fills. It needs at least one label: without one it would show 0 instead of nothing. */
export function scrapeGauge<L extends string>(name: string, help: string, labelNames: [L, ...L[]]): Gauge<L> {
  const gauge = new Gauge({ name, help, labelNames });
  gauges.push(gauge as Gauge<string>);
  return gauge;
}

/** Runs before every scrape. If it fails, its gauges are missing: an old value would hide the problem. */
export function onScrape(read: () => Promise<void>): void {
  readers.push(read);
}

export async function renderMetrics(): Promise<string> {
  for (const gauge of gauges) gauge.reset();
  await Promise.all(readers.map((read) => withTimeout(read).catch(() => undefined)));
  return register.metrics();
}

/** Serves /metrics on a port of its own, which must never be published or proxied. A failure here stops nothing. */
export function serveMetrics(port: number, labels: Record<string, string>, logger: Logger): void {
  register.setDefaultLabels(labels);
  collectDefaultMetrics();
  const server = http.createServer((req, res) => {
    if (req.url !== "/metrics") {
      res.writeHead(404).end();
      return;
    }
    renderMetrics().then(
      (text) => res.writeHead(200, { "Content-Type": register.contentType }).end(text),
      (err) => {
        logger.error("metrics_failed", { err });
        res.writeHead(500).end();
      }
    );
  });
  server.on("error", (err) => logger.error("cannot_serve_metrics", { err }));
  server.listen(port);
}
