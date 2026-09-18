import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { partitionForName } from "../src/private-runtime-scavenge-cursor.ts";

export function createPartitionedRuntimeDirectories(root: string, count: number): string[] {
  const names: string[] = [];
  for (let index = 0; names.length < count; index += 1) {
    const name = `sytui-node-worker-1-${String(index)}`;
    if (partitionForName(name) === 0) names.push(name);
  }
  return names.map((name) => {
    const directory = join(root, name);
    mkdirSync(directory, 0o700);
    return directory;
  });
}

export async function runScavengerLaunchesUntilEmpty(
  initial: number,
  maximumAttempts: number,
  launch: () => Promise<number>,
): Promise<number> {
  let remaining = initial;
  for (let attempt = 0; attempt < maximumAttempts; attempt += 1) {
    remaining = await launch();
    if (remaining === 0) break;
  }
  return remaining;
}
