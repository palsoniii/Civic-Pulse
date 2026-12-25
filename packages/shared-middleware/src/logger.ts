import winston from "winston";
import { activeTraceId } from "./tracing";

const SECRET_KEY = /password|^pass$|secret|token|authorization|cookie|x-internal-|email|phone/i;

/** Runs for every key at every depth, including inside arrays. */
function scrub(key: string, value: unknown): unknown {
  if (SECRET_KEY.test(key)) return "[REDACTED]";
  if (value instanceof Error) return value.stack ?? String(value); // would otherwise be logged as {}
  return value;
}

/** Finds all lines of one request or event, in every service */
const addTraceId = winston.format((info) => {
  info.trace_id ??= activeTraceId();
  return info;
});

export function createLogger(serviceName: string): winston.Logger {
  return winston.createLogger({
    level: process.env.LOG_LEVEL ?? "info",
    format: winston.format.combine(
      winston.format.timestamp(),
      addTraceId(),
      winston.format.json({ replacer: scrub })
    ),
    defaultMeta: { service: serviceName },
    transports: [new winston.transports.Console()],
  });
}
