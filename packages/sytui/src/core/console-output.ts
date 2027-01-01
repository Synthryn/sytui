import type { LogLevel, LogValue } from "./logging.ts";

/** What the whole process writes. */
export interface ConsoleOutput {
  logged(level: LogLevel, event: string, fields: Readonly<Record<string, LogValue>>): void;
  /** `call` is what `write` was called with: the chunk, then its encoding. */
  written(source: "stdout" | "stderr", call: readonly unknown[]): void;
}

/** Null unless a console is on; the host's hooks then do nothing. */
export const consoleOutput: { current: ConsoleOutput | null } = { current: null };
