import { ConsoleCapture } from "../../src/console/capture.ts";
import { ConsoleLog } from "../../src/console/log.ts";
import type { ConsoleRecord } from "../../src/console/schema.ts";
import { fakeClock } from "./start-support.ts";

/** Asks for every record. */
export const ALL = { level: "trace", source: null, since: null, limit: 5000 } as const;

export const closers: (() => void)[] = [];

/** A console and a stdout as Node connects them, with a console capture on them. */
export function setup(masked: () => readonly string[] = () => []) {
  const clock = fakeClock();
  const log = new ConsoleLog(clock, masked);
  const printed: string[] = [];
  const stdout = (...call: readonly unknown[]): void => {
    capture.written("stdout", call);
    printed.push(String(call[0]));
  };
  const print = (...values: unknown[]): void => stdout(`${values.map(String).join(" ")}\n`);
  const target = {
    log: print,
    info: print,
    debug: print,
    warn: print,
    error: print,
    // As Node does it: through the method the app could have wrapped.
    trace: (...values: unknown[]): void =>
      target.error(`Trace: ${values.join(" ")}\n    at app.js:1:1`),
    table: (value: unknown): void => target.log(`| ${String(value)} |`),
  };
  const untouched = { ...target };
  const capture = new ConsoleCapture(log, target);
  closers.push(() => capture.close());
  return {
    clock,
    log,
    capture,
    target,
    untouched,
    printed,
    stdout,
    records: (): ConsoleRecord[] => {
      clock.pass(1000);
      return log.read(ALL);
    },
    messages: (): string[] => {
      clock.pass(1000);
      return log.read(ALL).map((record) => record.message);
    },
  };
}

export function closeAll(): void {
  for (const close of closers.splice(0)) close();
}
