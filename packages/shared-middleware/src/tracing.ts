import {
  context, propagation, ROOT_CONTEXT, SpanStatusCode, trace,
  type Attributes, type Span, type SpanKind,
} from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  AlwaysOffSampler, BatchSpanProcessor, ParentBasedSampler, TraceIdRatioBasedSampler, TracerProvider,
} from "@opentelemetry/sdk-trace";

// Spans are written by hand, because automatic ones record URLs, queries and error texts, and with them ids and
// email addresses. Never put any of those in a span: not in its name, its attributes or its status.

const FLUSH_MS = 2000;

const tracer = () => trace.getTracer("civicpulse");

/**
 * Turns tracing on, and returns a function that sends what is left. Every request and event gets a trace id for
 * the logs. Spans are only recorded and sent when OTEL_EXPORTER_OTLP_ENDPOINT names a collector. They leave in
 * the background and are dropped when the collector is slow or away, so nothing ever waits for it.
 */
export function startTracing(attributes: Attributes): () => Promise<void> {
  const collector = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const ratio = Number(process.env.TRACE_SAMPLE_RATIO || 1);
  if (!(ratio >= 0 && ratio <= 1)) throw new Error("TRACE_SAMPLE_RATIO must be between 0 and 1");

  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  const provider = new TracerProvider({
    resource: resourceFromAttributes(attributes),
    // Decided once, where a trace starts, so a trace is never sent in part
    sampler: collector ? new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(ratio) }) : new AlwaysOffSampler(),
    spanProcessors: collector ? [new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ timeoutMillis: 5000 }) })] : [],
  });
  trace.setGlobalTracerProvider(provider);

  return () => Promise.race([
    provider.shutdown().catch(() => undefined),
    new Promise<void>((resolve) => { setTimeout(resolve, FLUSH_MS); }),
  ]);
}

/** Starts the span of a request, as part of the trace its headers name. The headers then name the new span. */
export function startRequestSpan(headers: Record<string, unknown>, kind: SpanKind): Span {
  const parent = propagation.extract(ROOT_CONTEXT, headers);
  const span = tracer().startSpan("request", { kind }, parent);
  propagation.inject(trace.setSpan(ROOT_CONTEXT, span), headers);
  return span;
}

export interface SpanOptions {
  kind: SpanKind;
  attributes?: Attributes;
  /** From an event or a database row: the work belongs to the trace that caused it */
  traceparent?: string | null;
  startTime?: Date;
}

/** Runs `run` in a span of its own. Everything logged, sent or queued in there belongs to its trace. */
export function withSpan<T>(name: string, { traceparent, ...options }: SpanOptions, run: (span: Span) => Promise<T>): Promise<T> {
  const parent = propagation.extract(ROOT_CONTEXT, { traceparent });
  return tracer().startActiveSpan(name, options, parent, async (span) => {
    try {
      return await run(span);
    } catch (err) {
      failSpan(span);
      throw err;
    } finally {
      span.end();
    }
  });
}

/** Without the error: its text can hold personal data. The log line with the same trace id has it. */
export function failSpan(span: Span): void {
  span.setStatus({ code: SpanStatusCode.ERROR });
}

/** Headers that let the called service continue this trace. */
export function traceHeaders(): { traceparent?: string } {
  const headers: { traceparent?: string } = {};
  propagation.inject(context.active(), headers);
  return headers;
}

export function activeTraceId(): string | undefined {
  return trace.getActiveSpan()?.spanContext().traceId;
}
