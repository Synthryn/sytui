import { count, fields, flag, nullable, oneOf, time, wrong, type Fields } from "./log-fields.ts";
import {
  CONSOLE_LIMITS,
  CONSOLE_VERSION,
  type ConsoleRequest,
  type FailureRecord,
} from "./schema.ts";

export function failure(reason: FailureRecord["reason"], message: string): FailureRecord {
  return { v: CONSOLE_VERSION, type: "failure", reason, message };
}

/** The request in `line`, or why it is none. */
export function readRequest(line: string): ConsoleRequest | FailureRecord {
  try {
    const sent = fields(JSON.parse(line));
    if (sent["v"] !== CONSOLE_VERSION) {
      return failure(
        "version",
        `this app answers version ${CONSOLE_VERSION}: use the sytui command of its own package`,
      );
    }
    return readQuery(sent);
  } catch {
    // What was sent is not repeated.
    return failure("request", "the request is not one this app knows");
  }
}

function upTo(most: number): (value: unknown) => number {
  return (value) => {
    const limit = count(value);
    if (limit < 1 || limit > most) throw wrong("out of range");
    return limit;
  };
}

function readQuery(sent: Fields): ConsoleRequest {
  return {
    v: CONSOLE_VERSION,
    kind: oneOf("console")(sent["kind"]),
    follow: flag(sent["follow"]),
    since: nullable(time)(sent["since"]),
    level: oneOf("error", "warn", "info", "debug", "trace")(sent["level"]),
    source: nullable(oneOf("app", "stdout", "stderr", "sytui"))(sent["source"]),
    limit: upTo(CONSOLE_LIMITS.records)(sent["limit"]),
  };
}
