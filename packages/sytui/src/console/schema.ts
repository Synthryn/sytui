/** The records `sytui console`, `inspect`, `screen` and `frames` print with `--json`, one per line. */

/** Adding a field keeps the version; removing or changing one raises it. */
export const CONSOLE_VERSION = 1;

/** What the app keeps and answers at most. */
export const CONSOLE_LIMITS = Object.freeze({
  records: 2000,
  recordBytes: 1_048_576,
  messageBytes: 8192,
  stackLines: 20,
  frames: 120,
  resizes: 50,
  inputs: 100,
  requestBytes: 4096,
  answerBytes: 4_194_304,
  /** Viewers that read once, and beside them those that follow. */
  viewers: 4,
  followers: 4,
  queueBytes: 262_144,
  answerTimeoutMs: 2000,
  slowReaderMs: 10_000,
});

/** Whole cells from the top left of the screen. */
export interface ConsoleBox {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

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

export interface ElementState {
  readonly checked: boolean | "mixed" | null;
  readonly disabled: boolean;
  readonly expanded: boolean | null;
  readonly selected: boolean | null;
}

/** A style value as the engine uses it. `text` is to be read, the rest to be worked with. */
export type ComputedValue =
  /** `#314158`, with alpha `#31415880`. */
  | { readonly kind: "color"; readonly text: string }
  /** `4 cells` or `8px`; `pixels` are those of CSS, 16 to the height of a cell. */
  | {
      readonly kind: "length";
      readonly text: string;
      readonly cells: number | null;
      readonly pixels: number | null;
    }
  | { readonly kind: "number"; readonly text: string; readonly number: number }
  /** `center`, `auto`. */
  | { readonly kind: "keyword"; readonly text: string }
  /** The tracks of a grid, or sides, corners and axes that differ, in the order of CSS. */
  | { readonly kind: "list"; readonly text: string; readonly items: readonly ComputedValue[] };

export interface ElementStyle {
  readonly property: string;
  /** As it is written in the class or the `style`. */
  readonly value: string;
  /** What the engine makes of it; null where the terminal decides or it is not known. */
  readonly computed: ComputedValue | null;
  /** The class the value comes from, or `style`; null where that is not known exactly. */
  readonly from: string | null;
}

/** A class on the element, and what became of it. */
export interface ElementClass {
  readonly name: string;
  /**
   * `lost`: each value it sets is known to come from something else. `off`: its condition
   * (`hover:`, `sm:`) does not hold now. `rejected`: the compiler refused it.
   */
  readonly state: "applies" | "lost" | "off" | "rejected" | "unknown";
  /** The class it lost to, or `style`; null where that is more than one. */
  readonly to: string | null;
  /** Why it is `rejected`: Tailwind has no such class, or SyTUI does not draw what it sets. */
  readonly reason: "unknown" | "unsupported" | null;
}

export interface ElementRecord extends Versioned<"element"> {
  /** The frame this describes. */
  readonly frame: string;
  /** The same while the element stays mounted. */
  readonly id: string;
  readonly parent: string | null;
  /** The tag the app wrote. */
  readonly tag: string;
  /** The React owners, `App > Card`; empty outside development builds. */
  readonly component: string;
  readonly testId: string | null;
  readonly role: string | null;
  readonly name: string | null;
  /** The element's own text, without control codes. */
  readonly text: string | null;
  /** A field's or slider's value; null when `redacted`. */
  readonly value: string | null;
  readonly redacted: boolean;
  /** Null for an element without a role and a name. */
  readonly state: ElementState | null;
  readonly focused: boolean;
  /** As laid out, also out of view. */
  readonly box: ConsoleBox;
  /** The part on screen. */
  readonly shown: ConsoleBox | null;
  /** In device pixels where layout is in pixels. */
  readonly pixels: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null;
  readonly visibility: "visible" | "clipped" | "hidden";
  /** The id of the element that cuts it, or `screen`. */
  readonly clippedBy: string | null;
  /** Offset and content size of a scroll container. */
  readonly scroll: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null;
  /**
   * What a press at the asked cell goes to, `id` null for nobody. Null where it is not told, and
   * unless asked for a cell.
   */
  readonly pointer: { readonly id: string | null } | null;
  /** Null unless asked for. */
  readonly styles: readonly ElementStyle[] | null;
  /** Every class on it in its order, told with `styles`; null where that is not known. */
  readonly classes: readonly ElementClass[] | null;
}

export interface ScreenRecord extends Versioned<"screen"> {
  readonly frame: string;
  /** One string per row. */
  readonly text: readonly string[];
  /** An approximate picture; null unless asked for. */
  readonly svg: string | null;
}

export interface FrameRecord extends Versioned<"frame"> {
  readonly frame: number;
  /** When the app was done with the frame and the engine began: `jsMs` after the cause. */
  readonly time: string;
  /**
   * The first input that asked for the frame. `state` when none did: a timer, or state that is set
   * after a handler waited for something.
   */
  readonly cause: "key" | "pointer" | "resize" | "state";
  /** What the key or pointer went to, as the page before the frame had it; null when not known. */
  readonly target: { readonly id: string; readonly name: string | null } | null;
  /** From the cause to the finished drawing. */
  readonly totalMs: number | null;
  /**
   * From the cause until the app was done: its handlers and its rendering, with any wait between
   * them, for the frame before to be drawn say.
   */
  readonly jsMs: number;
  /** The engine's own work on the frame. */
  readonly nativeMs: number | null;
  /** Changes sent to the engine. */
  readonly ops: number;
  /** Bytes written to the terminal. */
  readonly outputBytes: number | null;
  readonly columns: number;
  readonly rows: number;
}

export interface ResizeRecord extends Versioned<"resize"> {
  /** When the app was told. */
  readonly heard: string;
  readonly columns: number;
  readonly rows: number;
  /** The first frame at that size. */
  readonly drawnFrame: number | null;
}

/** Input that waits; never what was typed. */
export interface InputRecord extends Versioned<"input"> {
  readonly time: string;
  /**
   * Typed and not read by the app; null without a terminal. While `held`, at least this many: the
   * terminal may keep more that nobody can count.
   */
  readonly waitingBytes: number | null;
  /** Read and not handled, at least; null without an open terminal session. */
  readonly waitingEvents: number | null;
  /** Null when nothing waits, or when it is not known since when. */
  readonly oldestMs: number | null;
  /** So much waits that SyTUI stopped reading the terminal until the app caught up. */
  readonly held: boolean;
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

export type AnswerRecord =
  | HelloRecord
  | ConsoleRecord
  | ElementRecord
  | ScreenRecord
  | FrameRecord
  | ResizeRecord
  | InputRecord
  | DroppedRecord
  | FailureRecord;

export interface ConsoleQuery {
  readonly kind: "console";
  readonly follow: boolean;
  /** ISO time. */
  readonly since: string | null;
  readonly level: ConsoleLevel;
  readonly source: ConsoleSource | null;
  readonly limit: number;
}

/** At most one of the selectors is set. */
export interface ElementQuery {
  readonly kind: "elements";
  readonly id: string | null;
  readonly testId: string | null;
  readonly role: string | null;
  /** Only with `role`. */
  readonly name: string | null;
  readonly text: string | null;
  readonly at: { readonly column: number; readonly row: number } | null;
  readonly styles: boolean;
  readonly limit: number;
}

export interface ScreenQuery {
  readonly kind: "screen";
  readonly svg: boolean;
}

export interface FramesQuery {
  readonly kind: "frames";
  readonly limit: number;
}

/** The one line a viewer sends. Every request reads; none presses, types or changes the app. */
export type ConsoleRequest = { readonly v: number } & (
  | ConsoleQuery
  | ElementQuery
  | ScreenQuery
  | FramesQuery
);
