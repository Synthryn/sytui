import { createHash } from "node:crypto";
import { logSuppressedFailure } from "../core/logging.ts";
import { isRecord, isStringArray, isUnknownArray } from "../runtime/guards.ts";
import { readPrivateFile, writePrivateFile } from "../runtime/private-file.ts";

/**
 * A precompiled stylesheet: the official Tailwind CSS of a known set of class tokens, produced at
 * build time by `compileTailwindSnapshot` and loaded through the `snapshot` Tailwind option.
 */
export interface TailwindSnapshot {
  readonly format: 1;
  /** Hash of the compiler version and the complete source (packaged theme, tokens, theme, variants). */
  readonly key: string;
  /** Every token the stylesheet was built for, including those that produced no CSS. */
  readonly candidates: readonly string[];
  /** The cumulative official CSS of `candidates`. */
  readonly css: string;
  /**
   * `css` as plain data (rules, at-rules, declarations): a start that finds it skips parsing the
   * stylesheet. Opaque and optional; a snapshot without it, or with a tree that does not read,
   * parses `css` instead.
   */
  readonly tree?: readonly unknown[];
  /**
   * The style records of the classes, encoded ahead for `css`: a start takes them instead of
   * deriving each one. Opaque and optional; another SyTUI release ignores it.
   */
  readonly table?: Readonly<Record<string, unknown>>;
}

/** The key a snapshot of `source` carries; any change to the source or the compiler changes it. */
export function snapshotKey(compiler: string, source: string): string {
  return createHash("sha256").update(compiler).update("\0").update(source).digest("hex");
}

/** Narrows parsed JSON; a snapshot read from disk is a trust boundary. */
export function isTailwindSnapshot(value: unknown): value is TailwindSnapshot {
  return (
    isRecord(value) &&
    value.format === 1 &&
    typeof value.key === "string" &&
    typeof value.css === "string" &&
    isStringArray(value.candidates) &&
    (value.tree === undefined || isUnknownArray(value.tree))
  );
}

/** Parses the JSON text `JSON.stringify(snapshot)` produced; throws when it is not a snapshot. */
export function parseTailwindSnapshot(text: string): TailwindSnapshot {
  const value: unknown = JSON.parse(text);
  if (!isTailwindSnapshot(value)) throw new TypeError("not a Tailwind snapshot");
  return value;
}

/** The snapshot a previous run saved in `file`, or undefined when there is none the user alone could have written. */
export function readSnapshotFile(file: string): TailwindSnapshot | undefined {
  try {
    const text = readPrivateFile(file, (reason) =>
      logSuppressedFailure("sytui.tailwind.snapshot-file-refused", reason),
    );
    return text === undefined ? undefined : parseTailwindSnapshot(text);
  } catch (error: unknown) {
    // A damaged file only costs a live compile; the run saves a fresh one.
    logSuppressedFailure("sytui.tailwind.snapshot-file-unreadable", error);
    return undefined;
  }
}

/** Saves `snapshot` in `file` for the next run; a failure costs only that run's speed-up. */
export function writeSnapshotFile(file: string, snapshot: TailwindSnapshot): void {
  try {
    writePrivateFile(file, JSON.stringify(snapshot));
  } catch (error: unknown) {
    logSuppressedFailure("sytui.tailwind.snapshot-file-unsaved", error);
  }
}
