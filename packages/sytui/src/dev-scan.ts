import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

const IGNORED_NAMES: Record<string, true> = {
  node_modules: true,
  ".git": true,
  ".sytui-dev": true,
  dist: true,
  build: true,
  target: true,
  coverage: true,
};

/** Path to a change token (modification time, size and inode) for every file under the roots. */
export type TreeSnapshot = ReadonlyMap<string, string>;

async function walk(path: string, into: Map<string, string>): Promise<void> {
  let info;
  try {
    info = await stat(path);
  } catch {
    return; // removed between listing and stat
  }
  if (!info.isDirectory()) {
    into.set(path, `${String(info.mtimeMs)}:${String(info.size)}:${String(info.ino)}`);
    return;
  }
  let entries;
  try {
    entries = await readdir(path);
  } catch {
    return;
  }
  await Promise.all(
    entries
      .filter((name) => !Object.hasOwn(IGNORED_NAMES, name))
      .map((name) => walk(join(path, name), into)),
  );
}

/**
 * Lists the files under `roots` (files or directories). Polling instead of `fs.watch`: the
 * macOS recursive watcher stays silent for seconds, sometimes indefinitely, on a loaded
 * machine, while a scan always reflects the disk.
 */
export async function snapshotTree(roots: readonly string[]): Promise<TreeSnapshot> {
  const into = new Map<string, string>();
  await Promise.all(roots.map((root) => walk(root, into)));
  return into;
}

/** The paths that were added, removed or rewritten between two snapshots. */
export function changedPaths(before: TreeSnapshot, after: TreeSnapshot): string[] {
  const changed: string[] = [];
  for (const [path, token] of after) if (before.get(path) !== token) changed.push(path);
  for (const path of before.keys()) if (!after.has(path)) changed.push(path);
  return changed;
}
