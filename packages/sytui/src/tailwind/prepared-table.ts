/**
 * The class records a build step prepared next to a snapshot, as encoded packets: a start takes
 * them instead of deriving and encoding each class again.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "../host/package-root.ts";
import { isRecord, isStringArray } from "../runtime/guards.ts";
import { decodePreparedRecord, RecordContractError, type ProgramRecord } from "./contract.ts";

export interface PreparedTable {
  /** The SyTUI release that derived the records; another one may derive them differently. */
  readonly sytui: string;
  /** Base64 packets per class. Classes that produce no record are left out. */
  readonly classes: Readonly<Record<string, readonly string[]>>;
}

let release: string | undefined;

export function sytuiRelease(): string {
  if (release === undefined) {
    const manifest: unknown = JSON.parse(readFileSync(join(packageRoot(), "package.json"), "utf8"));
    release = isRecord(manifest) && typeof manifest.version === "string" ? manifest.version : "";
  }
  return release;
}

/** `value` as a table this release prepared, or undefined. */
export function readPreparedTable(value: unknown): PreparedTable | undefined {
  if (!isRecord(value) || value.sytui !== sytuiRelease() || !isRecord(value.classes)) {
    return undefined;
  }
  const classes: Record<string, readonly string[]> = {};
  for (const [name, packets] of Object.entries(value.classes)) {
    if (!isStringArray(packets)) return undefined;
    classes[name] = packets;
  }
  return { sytui: value.sytui, classes };
}

/** The records of `name` with ids from `nextId`; undefined when the table cannot answer. */
export function preparedRecords(
  table: PreparedTable | undefined,
  name: string,
  nextId: () => number,
): ProgramRecord[] | undefined {
  if (table === undefined || !Object.hasOwn(table.classes, name)) return undefined;
  try {
    return table.classes[name]?.map((packet) => decodePreparedRecord(packet, nextId()));
  } catch (error: unknown) {
    // A packet of another revision is derived from the sheet like a class the table lacks.
    if (error instanceof RecordContractError) return undefined;
    throw error;
  }
}
