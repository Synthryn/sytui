/** The records `sytui console` prints with `--json`, one per line. */

/** Adding a field keeps the version; removing or changing one raises it. */
export const CONSOLE_VERSION = 1;

/** What the app keeps and answers at most. */
export const CONSOLE_LIMITS = Object.freeze({
  records: 2000,
  recordBytes: 1_048_576,
  messageBytes: 8192,
  stackLines: 20,
  requestBytes: 4096,
  answerBytes: 4_194_304,
  viewers: 4,
  queueBytes: 262_144,
  answerTimeoutMs: 2000,
  slowReaderMs: 10_000,
});

interface Versioned<Type extends string> {
  readonly v: typeof CONSOLE_VERSION;
  readonly type: Type;
}

/** The first line of every answer. */
export interface HelloRecord extends Versioned<"hello"> {
  readonly app: string;
  readonly pid: number;
  /** ISO time. */
  readonly started: string;
  readonly columns: number;
  readonly rows: number;
  /** Drawn as pixels or as text; null until the first frame. */
  readonly route: "kitty" | "cell" | null;
  readonly cellPixels: readonly [width: number, height: number] | null;
}

export type ConsoleLevel = "error" | "warn" | "info" | "debug" | "trace";
/** `console.*`, writes past it, and SyTUI's own log events. */
export type ConsoleSource = "app" | "stdout" | "stderr" | "sytui";

export interface ConsoleRecord extends Versioned<"console"> {
  /** Counts up; a gap means records were dropped. */
  readonly seq: number;
  readonly time: string;
  readonly level: ConsoleLevel;
  readonly source: ConsoleSource;
  /** Without control codes. */
  readonly message: string;
  /** Where it was called; null for raw writes. */
  readonly stack: string | null;
  /** The message was shortened. */
  readonly cut: boolean;
}

/** Records thrown away because the viewer read too slowly. */
interface DroppedRecord extends Versioned<"dropped"> {
  readonly count: number;
}

/** The app could not answer; nothing follows. */
export interface FailureRecord extends Versioned<"failure"> {
  readonly reason: "version" | "request" | "too-many-viewers" | "too-large" | "failed";
  readonly message: string;
}

/** A running app with its console on, as `sytui apps` lists it. */
export interface AppRecord extends Versioned<"app"> {
  readonly app: string;
  readonly pid: number;
  readonly folder: string;
  /** The program and its script; never the other arguments. */
  readonly command: string;
  /** ISO time. */
  readonly started: string;
}

export type AnswerRecord = HelloRecord | ConsoleRecord | DroppedRecord | FailureRecord;

export interface ConsoleQuery {
  readonly kind: "console";
  readonly follow: boolean;
  /** ISO time. */
  readonly since: string | null;
  readonly level: ConsoleLevel;
  readonly source: ConsoleSource | null;
  readonly limit: number;
}

/** The one line a viewer sends. Every request reads; none presses, types or changes the app. */
export type ConsoleRequest = { readonly v: number } & ConsoleQuery;
