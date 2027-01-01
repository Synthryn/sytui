import { formatWithOptions } from "node:util";
import type { LogLevel, LogValue } from "../core/logging.ts";
import { WrittenLines } from "./capture-lines.ts";
import type { ConsoleLog } from "./log.ts";
import type { ConsoleOutput } from "../core/console-output.ts";
import { CONSOLE_LIMITS, type ConsoleLevel } from "./schema.ts";

/** The others, such as `table` and `assert`, print through these. */
const METHODS = {
  log: "info",
  info: "info",
  dir: "info",
  dirxml: "info",
  debug: "debug",
  warn: "warn",
  error: "error",
  trace: "trace",
} as const satisfies Readonly<Record<string, ConsoleLevel>>;

const LEVELS = { stdout: "info", stderr: "warn" } as const;

type Method = keyof typeof METHODS;
type AnyFunction = (...values: readonly unknown[]) => unknown;

interface Call {
  /** What reached a stream on behalf of this call. */
  text: string;
  /** It prints through another method, which is no call of the app. */
  readonly nests: boolean;
}

/** Wraps `target` and reads what the process writes, until `close`. */
export class ConsoleCapture implements ConsoleOutput {
  readonly #log: ConsoleLog;
  readonly #target: object;
  readonly #lines: Readonly<Record<"stdout" | "stderr", WrittenLines>>;
  readonly #restores: (() => void)[] = [];
  #call: Call | null = null;
  /** This module is at work: what it causes itself is neither printed again nor recorded. */
  #inside = false;
  #closed = false;

  constructor(log: ConsoleLog, target: object = globalThis.console) {
    this.#log = log;
    this.#target = target;
    const skipped = (): void => log.skipped();
    this.#lines = { stdout: new WrittenLines(skipped), stderr: new WrittenLines(skipped) };
    for (const method of [
      "log",
      "info",
      "dir",
      "dirxml",
      "debug",
      "warn",
      "error",
      "trace",
    ] as const)
      this.#wrap(method);
  }

  /** A text named `stack` becomes the stack of the record, as that of a console call. */
  logged(level: LogLevel, event: string, fields: Readonly<Record<string, LogValue>>): void {
    this.#quietly(() => {
      let values = "";
      let place: string | null = null;
      try {
        const { stack, ...others } = fields;
        const isPlace = typeof stack === "string";
        values = this.#fieldsText(isPlace ? others : fields);
        if (isPlace) place = stack;
      } catch {
        // A value that cannot be read; the event itself still counts.
      }
      this.#log.add(level, "sytui", event + values, place);
    });
  }

  written(source: "stdout" | "stderr", call: readonly unknown[]): void {
    this.#quietly(() => {
      const lines = this.#lines[source];
      if (this.#call !== null) {
        this.#call.text += lines.decode(call);
        return;
      }
      this.#log.addLines(LEVELS[source], source, lines.write(call));
      lines.hide(() => this.#log.masked());
    });
  }

  /** A frame was drawn; called before the log hears of it. */
  committed(): void {
    this.#quietly(() => {
      for (const lines of Object.values(this.#lines)) lines.hide(() => this.#log.masked());
    });
  }

  close(): void {
    for (const restore of this.#restores) restore();
    this.#quietly(() => {
      for (const source of ["stdout", "stderr"] as const)
        this.#log.addLines(LEVELS[source], source, this.#lines[source].end());
    });
    this.#closed = true;
  }

  /** Nothing that fails in here may reach the app, whose write or warning this runs in. */
  #quietly(work: () => void): void {
    // An app that put a wrapper of its own over these still calls them after the end.
    if (this.#inside || this.#closed) return;
    this.#inside = true;
    try {
      work();
    } catch {
      // One record is lost.
    } finally {
      this.#inside = false;
    }
  }

  #wrap(method: Method): void {
    const target = this.#target;
    const found = Object.getOwnPropertyDescriptor(target, method);
    const original: unknown = found?.value;
    if (found?.writable !== true || !isCallable(original)) return;
    const wrapped = (...values: unknown[]): unknown => {
      // An inspector of the app prints a second time while its text is made here.
      if (this.#inside) return undefined;
      const outer = this.#call;
      if (outer?.nests === true) return Reflect.apply(original, target, values);
      const call: Call = { text: "", nests: method === "trace" };
      const stack = callingPlace(wrapped);
      this.#call = call;
      try {
        return Reflect.apply(original, target, values);
      } finally {
        this.#call = outer;
        this.#quietly(() =>
          this.#log.add(METHODS[method], "app", messageOf(method, call.text, values), stack),
        );
      }
    };
    Reflect.set(target, method, wrapped);
    this.#restores.push(() => {
      // One that somebody else put over it stays.
      if (Reflect.get(target, method) === wrapped) Reflect.set(target, method, original);
    });
  }

  /** ` key=value` for each field. Strings are cleaned before they are quoted, which hides a value. */
  #fieldsText(fields: Readonly<Record<string, LogValue>>): string {
    const clean = (_key: string, value: unknown): unknown =>
      typeof value === "string" ? this.#log.clean(value) : value;
    return Object.entries(fields)
      .map(([key, value]) => ` ${key}=${JSON.stringify(value, clean)}`)
      .join("");
  }
}

function isCallable(value: unknown): value is AnyFunction {
  return typeof value === "function";
}

/** Where the stack begins; only the first of several blanks is a start, as there can be many. */
const STACK = /(?<!\s)[^\S\n]*\n\s+at /u;

/** What the call printed; before the terminal session opens no stream tells, so it is made again. */
function messageOf(method: Method, written: string, values: readonly unknown[]): string {
  const text =
    written === "" ? formatWithOptions({ colors: false }, ...values) : written.replace(/\n$/u, "");
  if (method !== "trace") return text;
  const stack = text.search(STACK);
  return (stack < 0 ? text : text.slice(0, stack)).replace(/^Trace(?:: |$)/u, "");
}

/**
 * Frames between the app and the wrapped method, as of `console.table`, and the long tail of React
 * below a component: neither is the app's.
 */
const NOT_THE_APP = /\bnode:(?:internal\/)?console\b|[\\/]react-reconciler[\\/]/u;

/** The stack above `below`: where the app called the console. */
function callingPlace(below: AnyFunction): string | null {
  const limit = Error.stackTraceLimit;
  try {
    const holder: { stack?: unknown } = {};
    Error.stackTraceLimit = CONSOLE_LIMITS.stackLines + 4;
    Error.captureStackTrace(holder, below);
    const { stack } = holder;
    if (typeof stack !== "string") return null;
    const frames = stack
      .split("\n")
      .filter((line) => /^\s+at /u.test(line) && !NOT_THE_APP.test(line))
      .slice(0, CONSOLE_LIMITS.stackLines)
      .map((line) => line.trim());
    return frames.length === 0 ? null : frames.join("\n");
  } catch {
    // The app's own stack formatting failed, or its settings are frozen.
    return null;
  } finally {
    Reflect.set(Error, "stackTraceLimit", limit);
  }
}
