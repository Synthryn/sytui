import { unreachable } from "../runtime/unreachable.ts";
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
import {
  CONSOLE_VERSION,
  type AnswerRecord,
  type ComputedValue,
  type ConsoleBox,
  type ElementClass,
  type ElementRecord,
  type ElementState,
  type ElementStyle,
  type FrameRecord,
} from "./schema.ts";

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
  element: readElement,
  screen: (sent) => ({
    v,
    type: "screen",
    frame: text(sent["frame"]),
    text: list(text)(sent["text"]),
    svg: nullable(text)(sent["svg"]),
  }),
  frame: (sent) => ({
    v,
    type: "frame",
    frame: count(sent["frame"]),
    time: time(sent["time"]),
    cause: oneOf("key", "pointer", "resize", "state")(sent["cause"]),
    target: nullable(frameTarget)(sent["target"]),
    totalMs: nullable(number)(sent["totalMs"]),
    jsMs: number(sent["jsMs"]),
    nativeMs: nullable(number)(sent["nativeMs"]),
    ops: count(sent["ops"]),
    outputBytes: nullable(count)(sent["outputBytes"]),
    columns: count(sent["columns"]),
    rows: count(sent["rows"]),
  }),
  resize: (sent) => ({
    v,
    type: "resize",
    heard: time(sent["heard"]),
    columns: count(sent["columns"]),
    rows: count(sent["rows"]),
    drawnFrame: nullable(count)(sent["drawnFrame"]),
  }),
  input: (sent) => ({
    v,
    type: "input",
    time: time(sent["time"]),
    waitingBytes: nullable(count)(sent["waitingBytes"]),
    waitingEvents: nullable(count)(sent["waitingEvents"]),
    oldestMs: nullable(number)(sent["oldestMs"]),
    held: flag(sent["held"]),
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

const frameTarget: Read<NonNullable<FrameRecord["target"]>> = (value) => {
  const sent = fields(value);
  return { id: text(sent["id"]), name: nullable(text)(sent["name"]) };
};

const box: Read<ConsoleBox> = (value) => {
  const sent = fields(value);
  return {
    column: number(sent["column"]),
    row: number(sent["row"]),
    width: number(sent["width"]),
    height: number(sent["height"]),
  };
};

const area: Read<NonNullable<ElementRecord["scroll"]>> = (value) => {
  const sent = fields(value);
  return {
    x: number(sent["x"]),
    y: number(sent["y"]),
    width: number(sent["width"]),
    height: number(sent["height"]),
  };
};

const state: Read<ElementState> = (value) => {
  const sent = fields(value);
  return {
    checked: nullable(oneOf<boolean | "mixed">(true, false, "mixed"))(sent["checked"]),
    disabled: flag(sent["disabled"]),
    expanded: nullable(flag)(sent["expanded"]),
    selected: nullable(flag)(sent["selected"]),
  };
};

/** How deep lists of a value may lie in one another: shadows hold lengths, tracks hold `minmax()`. */
const DEEPEST_LIST = 4;

const computed =
  (depth: number): Read<ComputedValue> =>
  (value) => {
    const sent = fields(value);
    const kind = oneOf("color", "length", "number", "keyword", "list")(sent["kind"]);
    const words = text(sent["text"]);
    switch (kind) {
      case "color":
      case "keyword":
        return { kind, text: words };
      case "length":
        return {
          kind,
          text: words,
          cells: nullable(number)(sent["cells"]),
          pixels: nullable(number)(sent["pixels"]),
        };
      case "number":
        return { kind, text: words, number: number(sent["number"]) };
      case "list":
        if (depth === DEEPEST_LIST) throw wrong("a value of too many levels");
        return { kind, text: words, items: list(computed(depth + 1))(sent["items"]) };
      default:
        return unreachable(kind);
    }
  };

const style: Read<ElementStyle> = (value) => {
  const sent = fields(value);
  return {
    property: text(sent["property"]),
    value: text(sent["value"]),
    computed: nullable(computed(0))(sent["computed"]),
    from: nullable(text)(sent["from"]),
  };
};

const pointer: Read<NonNullable<ElementRecord["pointer"]>> = (value) => ({
  id: nullable(text)(fields(value)["id"]),
});

const elementClass: Read<ElementClass> = (value) => {
  const sent = fields(value);
  return {
    name: text(sent["name"]),
    state: oneOf("applies", "lost", "off", "rejected", "unknown")(sent["state"]),
    to: nullable(text)(sent["to"]),
    reason: nullable(oneOf("unknown", "unsupported"))(sent["reason"]),
  };
};

function readElement(sent: Fields): ElementRecord {
  return {
    v,
    type: "element",
    frame: text(sent["frame"]),
    id: text(sent["id"]),
    parent: nullable(text)(sent["parent"]),
    tag: text(sent["tag"]),
    component: text(sent["component"]),
    testId: nullable(text)(sent["testId"]),
    role: nullable(text)(sent["role"]),
    name: nullable(text)(sent["name"]),
    text: nullable(text)(sent["text"]),
    value: nullable(text)(sent["value"]),
    redacted: flag(sent["redacted"]),
    state: nullable(state)(sent["state"]),
    focused: flag(sent["focused"]),
    box: box(sent["box"]),
    shown: nullable(box)(sent["shown"]),
    pixels: nullable(area)(sent["pixels"]),
    visibility: oneOf("visible", "clipped", "hidden")(sent["visibility"]),
    clippedBy: nullable(text)(sent["clippedBy"]),
    scroll: nullable(area)(sent["scroll"]),
    pointer: nullable(pointer)(sent["pointer"]),
    styles: nullable(list(style))(sent["styles"]),
    classes: nullable(list(elementClass))(sent["classes"]),
  };
}
