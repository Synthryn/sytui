import { createHash } from "node:crypto";
import { isRecord, isStringArray } from "../runtime/guards.ts";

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
    isStringArray(value.candidates)
  );
}

/** Parses the JSON text `JSON.stringify(snapshot)` produced; throws when it is not a snapshot. */
export function parseTailwindSnapshot(text: string): TailwindSnapshot {
  const value: unknown = JSON.parse(text);
  if (!isTailwindSnapshot(value)) throw new TypeError("not a Tailwind snapshot");
  return value;
}
