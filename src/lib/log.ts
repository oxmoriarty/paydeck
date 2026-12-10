/**
 * Structured server logging. One JSON line per event so Vercel log search and drains can filter on
 * `event`. Fields are limited to primitives. Anything whose key suggests a secret, a signature, a
 * transaction payload or a personal identifier is replaced, and long strings are truncated. Callers
 * should still pass only codes, names and opaque references.
 */
const SENSITIVE_KEY = /(secret|password|passwd|token|authorization|cookie|api[-_]?key|signature|transaction|payload|email|mnemonic|seed|private|nonce)/i;
const MAX_LENGTH = 200;

export type LogFields = Record<string, unknown>;

export function redactFields(fields: LogFields = {}): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (SENSITIVE_KEY.test(key)) out[key] = "[redacted]";
    else if (value === null || typeof value === "number" || typeof value === "boolean") out[key] = value;
    else if (typeof value === "string") out[key] = value.length > MAX_LENGTH ? `${value.slice(0, MAX_LENGTH)}...` : value;
    else if (typeof value === "bigint") out[key] = value.toString();
    else if (value === undefined) continue;
    else out[key] = "[object]";
  }
  return out;
}

function emit(level: "error" | "warn" | "info", event: string, fields?: LogFields) {
  const line = JSON.stringify({ level, event, at: new Date().toISOString(), ...redactFields(fields) });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

export const logError = (event: string, fields?: LogFields) => emit("error", event, fields);
export const logWarn = (event: string, fields?: LogFields) => emit("warn", event, fields);
export const logInfo = (event: string, fields?: LogFields) => emit("info", event, fields);
