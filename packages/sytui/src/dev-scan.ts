import { lstat, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

/** Never a source, wherever they are. */
const IGNORED_NAMES: Record<string, true> = {
  node_modules: true,
  ".git": true,
  ".sytui-dev": true,
};

/** Output directories of a build where it writes them; deeper down, `src/build/` is source. */
const OUTPUT_NAMES: Record<string, true> = {
  dist: true,
  build: true,
  target: true,
  coverage: true,
};

/** Path to a change token (modification time, size and inode) for every file under the roots. */
export type TreeSnapshot = ReadonlyMap<string, string>;

/** A linked file is read through its link; a linked directory below a root is never entered. */
async function entryStats(path: string, root: boolean) {
  if (root) return await stat(path);
  const own = await lstat(path);
  if (!own.isSymbolicLink()) return own;
  const target = await stat(path);
  return target.isDirectory() ? null : target;
}

async function walk(path: string, into: Map<string, string>, root: boolean): Promise<void> {
  let info;
  try {
    info = await entryStats(path, root);
  } catch {
    return; // removed between listing and stat
  }
  if (info === null) return;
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
  const output = root || entries.includes("package.json");
  await Promise.all(
    entries
      .filter(
        (name) =>
          !Object.hasOwn(IGNORED_NAMES, name) && !(output && Object.hasOwn(OUTPUT_NAMES, name)),
      )
      .map((name) => walk(join(path, name), into, false)),
  );
}

/**
 * Lists the files under `roots` (files or directories). Polling instead of `fs.watch`: the
 * macOS recursive watcher stays silent for seconds, sometimes indefinitely, on a loaded
 * machine, while a scan always reflects the disk.
 */
export async function snapshotTree(roots: readonly string[]): Promise<TreeSnapshot> {
  const into = new Map<string, string>();
  await Promise.all(roots.map((root) => walk(root, into, true)));
  return into;
}

/** The paths that were added, removed or rewritten between two snapshots. */
export function changedPaths(before: TreeSnapshot, after: TreeSnapshot): string[] {
  const changed: string[] = [];
  for (const [path, token] of after) if (before.get(path) !== token) changed.push(path);
  for (const path of before.keys()) if (!after.has(path)) changed.push(path);
  return changed;
}
