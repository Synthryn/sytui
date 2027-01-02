import { SytuiAppError } from "./errors.ts";
import { isAggregateError } from "./error-boundary.ts";
import { writeWithoutHanging } from "./runtime/write-all.ts";

/** A terminal that stopped reading must not keep the process from ending. */
function say(text: string): void {
  if (process.stderr.isTTY && !Object.hasOwn(process.stderr, "write")) {
    writeWithoutHanging(2, Buffer.from(text));
  } else process.stderr.write(text);
}

/** Control characters other than tab and newline. */
const CONTROL = /(?![\t\n])\p{Cc}/gu;

/** Text an error carries can hold anything; the terminal must see no control sequence of it. */
function printable(text: string): string {
  return text.replace(
    CONTROL,
    (character) => `\\x${character.charCodeAt(0).toString(16).padStart(2, "0").toUpperCase()}`,
  );
}

/** `String` itself throws for an object without a usable conversion. */
function thrownText(error: unknown): string {
  try {
    return String(error);
  } catch {
    return "[unprintable error]";
  }
}

function describe(error: unknown): string {
  if (isAggregateError(error)) return error.errors.map(describe).join("\n");
  if (!(error instanceof SytuiAppError)) return printable(thrownText(error));
  // The cause is where the application's own stack is; the frames above it are SyTUI's.
  const cause = error.cause ?? "";
  const frames = cause.split("\n").filter((line) => !/node_modules|node:internal/u.test(line));
  const detail = frames.join("\n").includes(error.message)
    ? frames.join("\n")
    : [error.message, ...frames].filter(Boolean).join("\n");
  return printable(`${detail}\n\n  code    ${error.code}\n  remedy  ${error.remedy}`);
}

/** Say, once the terminal is restored, that a handler failed while nothing was listening. */
export function reportHandlerFailure(error: unknown): void {
  const detail = error instanceof Error ? (error.stack ?? thrownText(error)) : thrownText(error);
  say(
    `\nAn event handler failed while the app ran. Set onError or SYTUI_LOG to see every failure.\n\n${printable(detail)}\n`,
  );
}

/**
 * Say why the app ended, once the terminal is restored, and make the process fail: not a server,
 * which goes on when the app of one person ends.
 */
export function reportRunFailure(error: unknown, served = false): void {
  say(`\nThe terminal app ended because of an error.\n\n${describe(error)}\n`);
  // Not `??=`: a status preset to 0 would stay 0.
  if (!served && !process.exitCode) process.exitCode = 1;
}
