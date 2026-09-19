import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { partitionForName } from "../src/private-runtime-scavenge-cursor.ts";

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

export async function runScavengerLaunchesUntilEmpty(
  initial: number,
  maximumAttempts: number,
  launch: () => Promise<number>,
): Promise<number> {
  let remaining = initial;
  for (let attempt = 0; attempt < maximumAttempts; attempt += 1) {
    const next = await launch();
    if (next > remaining) throw new Error(`scavenger probe increased remaining entries: ${next}`);
    remaining = next;
    if (remaining === 0) break;
  }
  return remaining;
}
