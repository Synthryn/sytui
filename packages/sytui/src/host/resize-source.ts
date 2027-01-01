import { isRecord } from "../runtime/guards.ts";
import { type Timer, startInterval } from "../runtime/timers.ts";
import type { StdioOutputStream, StdioResizeSource } from "./stdio.ts";

const POSIX_RESIZE_PLATFORMS: ReadonlySet<string> = new Set<string>([
  "aix",
  "android",
  "darwin",
  "freebsd",
  "haiku",
  "linux",
  "netbsd",
  "openbsd",
  "posix",
  "sunos",
]);

const PROCESS_RESIZE_SOURCE: StdioResizeSource = Object.freeze({
  on: (event: "SIGWINCH", listener: (...arguments_: unknown[]) => void): unknown =>
    process.on(event, listener),
  removeListener: (event: "SIGWINCH", listener: (...arguments_: unknown[]) => void): unknown =>
    process.removeListener(event, listener),
});

const WINDOWS_SIZE_CHECK_MS = 200;
/** What Node and Bun call the method that reads the terminal size and emits "resize" on a change. */
const READ_SIZE = "_refreshSize";

/** Whether a stream's error is that Node could not read the size of its terminal. It works on. */
export function isSizeReadFailure(cause: unknown): boolean {
  return isRecord(cause) && cause["syscall"] === "getWindowSize";
}

/** Has a terminal stream read its size again, for a change that reached no listener. */
export function readSizeAgain(output: StdioOutputStream): void {
  if (READ_SIZE in output && typeof output[READ_SIZE] === "function")
    Reflect.apply(output[READ_SIZE], output, []);
}

/**
 * Windows Terminal and WezTerm resize a console without the runtime noticing. Asking the stream to
 * read its size again makes it emit its own "resize", which the terminal handle already listens to.
 */
export function createWindowsResizeSource(output: StdioOutputStream): StdioResizeSource {
  let check: Timer | undefined;
  return Object.freeze({
    on: (): void => {
      check ??= startInterval(() => readSizeAgain(output), WINDOWS_SIZE_CHECK_MS, { unref: true });
    },
    removeListener: (): void => {
      check?.cancel();
      check = undefined;
    },
  });
}

/** The resize notifications of the terminal this process runs in, when `platform` is this one. */
export function defaultResizeSource(
  platform: unknown,
  output: StdioOutputStream,
  outputIsTTY: boolean,
  inputIsTTY: boolean,
): StdioResizeSource | undefined {
  if (platform === "win32" && process.platform === "win32") {
    return outputIsTTY ? createWindowsResizeSource(output) : undefined;
  }
  // A stream reports only a resize that changed its size; the signal also reports one that came back.
  return (inputIsTTY || outputIsTTY) &&
    typeof platform === "string" &&
    POSIX_RESIZE_PLATFORMS.has(platform) &&
    POSIX_RESIZE_PLATFORMS.has(process.platform)
    ? PROCESS_RESIZE_SOURCE
    : undefined;
}
