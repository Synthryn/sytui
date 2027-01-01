import { unreachable } from "../runtime/unreachable.ts";
import {
  count,
  fields,
  flag,
  nullable,
  oneOf,
  text,
  time,
  wrong,
  type Fields,
} from "./log-fields.ts";
import {
  CONSOLE_LIMITS,
  CONSOLE_VERSION,
  type ConsoleRequest,
  type ElementQuery,
  type FailureRecord,
} from "./schema.ts";

/** What `inspect` answers with at most. */
export const MOST_ELEMENTS = 10_000;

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
  const v = CONSOLE_VERSION;
  const kind = oneOf("console", "elements", "screen", "frames")(sent["kind"]);
  switch (kind) {
    case "console":
      return {
        v,
        kind,
        follow: flag(sent["follow"]),
        since: nullable(time)(sent["since"]),
        level: oneOf("error", "warn", "info", "debug", "trace")(sent["level"]),
        source: nullable(oneOf("app", "stdout", "stderr", "sytui"))(sent["source"]),
        limit: upTo(CONSOLE_LIMITS.records)(sent["limit"]),
      };
    case "elements":
      return { v, ...readElements(sent) };
    case "screen":
      return { v, kind, svg: flag(sent["svg"]) };
    case "frames":
      return { v, kind, limit: upTo(CONSOLE_LIMITS.frames)(sent["limit"]) };
    default:
      return unreachable(kind);
  }
}

function readElements(sent: Fields): ElementQuery {
  const query: ElementQuery = {
    kind: "elements",
    id: nullable(text)(sent["id"]),
    testId: nullable(text)(sent["testId"]),
    role: nullable(text)(sent["role"]),
    name: nullable(text)(sent["name"]),
    text: nullable(text)(sent["text"]),
    at: nullable((value) => {
      const cell = fields(value);
      return { column: count(cell["column"]), row: count(cell["row"]) };
    })(sent["at"]),
    styles: flag(sent["styles"]),
    limit: upTo(MOST_ELEMENTS)(sent["limit"]),
  };
  const selectors = [query.id, query.testId, query.role, query.text, query.at];
  if (selectors.filter((one) => one !== null).length > 1) throw wrong("several selectors");
  if (query.name !== null && query.role === null) throw wrong("a name without a role");
  return query;
}
