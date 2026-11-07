import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  PRIVATE_RUNTIME_CURSOR_FILE,
  PRIVATE_RUNTIME_CURSOR_HEADER,
  PRIVATE_RUNTIME_CURSOR_PARTITIONS,
  partitionForName,
} from "../../src/private-runtime-scavenge-cursor.ts";

export const FREEZE_CLEANUP_CLOCK_SOURCE = "process.hrtime.bigint = () => 1n;";

export function createPartitionedRuntimeDirectories(
  root: string,
  count: number,
  scanNoise = 0,
  ownerPid = 1,
): string[] {
  const names: string[] = [];
  for (let index = 0; names.length < count; index += 1) {
    const name = `sytui-node-worker-${String(ownerPid)}-${String(index)}`;
    if (partitionForName(name) === 0) names.push(name);
  }
  const directories = names.map((name) => {
    const directory = join(root, name);
    mkdirSync(directory, 0o700);
    return directory;
  });
  for (let index = 0, created = 0; created < scanNoise; index += 1) {
    const name = `z-sytui-scavenge-noise-${String(index)}`;
    if (partitionForName(name) !== 0) continue;
    mkdirSync(join(root, name), 0o700);
    created += 1;
  }
  return directories;
}

export function writeScavengerCursorAtPartition(root: string, partition: number): void {
  if (
    !Number.isSafeInteger(partition) ||
    partition < 0 ||
    partition >= PRIVATE_RUNTIME_CURSOR_PARTITIONS
  ) {
    throw new RangeError("scavenger cursor partition is invalid");
  }
  mkdirSync(join(root, "..", ".sytui"), { mode: 0o700, recursive: true });
  writeFileSync(
    join(root, "..", ".sytui", PRIVATE_RUNTIME_CURSOR_FILE),
    [PRIVATE_RUNTIME_CURSOR_HEADER, `partition=${String(partition)}`, "start", ""].join("\n"),
    { mode: 0o600 },
  );
}

export async function runScavengerLaunchesUntilEmpty(
  initial: number,
  maximumAttempts: number,
  launch: () => Promise<number>,
): Promise<number> {
  let remaining = initial;
  for (let attempt = 0; attempt < maximumAttempts; attempt += 1) {
    const next = await launch();
    if (next > remaining)
      throw new Error(`scavenger probe increased remaining entries: ${String(next)}`);
    remaining = next;
    if (remaining === 0) break;
  }
  return remaining;
}
