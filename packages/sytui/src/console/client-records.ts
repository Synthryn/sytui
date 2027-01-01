import {
  count,
  fields,
  flag,
  list,
  nullable,
  number,
  oneOf,
  text,
  time,
  wrong,
  type Fields,
  type Read,
} from "./log-fields.ts";
import { CONSOLE_VERSION, type AnswerRecord } from "./schema.ts";

const v = CONSOLE_VERSION;

/** Each kind of record, field by field: what an app sends besides is not passed on. */
const RECORDS: {
  readonly [Type in AnswerRecord["type"]]: (
    sent: Fields,
  ) => Extract<AnswerRecord, { readonly type: Type }>;
} = {
  hello: (sent) => ({
    v,
    type: "hello",
    app: text(sent["app"]),
    pid: count(sent["pid"]),
    started: time(sent["started"]),
    columns: count(sent["columns"]),
    rows: count(sent["rows"]),
    route: nullable(oneOf("kitty", "cell"))(sent["route"]),
    cellPixels: nullable(cellSize)(sent["cellPixels"]),
  }),
  console: (sent) => ({
    v,
    type: "console",
    seq: count(sent["seq"]),
    time: time(sent["time"]),
    level: oneOf("error", "warn", "info", "debug", "trace")(sent["level"]),
    source: oneOf("app", "stdout", "stderr", "sytui")(sent["source"]),
    message: text(sent["message"]),
    stack: nullable(text)(sent["stack"]),
    cut: flag(sent["cut"]),
  }),
  dropped: (sent) => ({ v, type: "dropped", count: count(sent["count"]) }),
  failure: (sent) => ({
    v,
    type: "failure",
    reason: oneOf("version", "request", "too-many-viewers", "too-large", "failed")(sent["reason"]),
    message: text(sent["message"]),
  }),
};

function isRecordType(type: unknown): type is AnswerRecord["type"] {
  return typeof type === "string" && Object.hasOwn(RECORDS, type);
}

/** One line of an answer, with its texts cleaned again; throws where it is no record. */
export function readRecord(line: string): AnswerRecord {
  const sent = fields(JSON.parse(line));
  const { type } = sent;
  if (sent["v"] !== CONSOLE_VERSION || !isRecordType(type)) throw wrong("not a known record");
  return RECORDS[type](sent);
}

const cellSize: Read<readonly [number, number]> = (value) => {
  const [width, height] = list(number)(value);
  return [number(width), number(height)];
};
