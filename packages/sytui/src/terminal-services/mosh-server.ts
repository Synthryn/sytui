import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** A process's parent and command name. */
export type ProcessParent = (
  pid: number,
) => { readonly parent: number; readonly name: string } | null;

/** How many processes up the search goes: a shell, a launcher or two, then the server. */
const MAX_ANCESTORS = 16;

/** Whether `mosh-server` is among the ancestors of `pid`; it sets no variable of its own. */
export function underMoshServer(pid: number, lookup: ProcessParent): boolean {
  let current = pid;
  for (let step = 0; step < MAX_ANCESTORS && current > 1; step += 1) {
    const found = lookup(current);
    if (found === null) return false;
    if (/(?:^|\/)mosh-server$/u.test(found.name)) return true;
    current = found.parent;
  }
  return false;
}

/** `/proc/<pid>/stat`: `pid (name) state parent …`, where the name may hold spaces. */
const linuxParent: ProcessParent = (pid) => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const end = stat.lastIndexOf(")");
    const parent = Number(stat.slice(end + 2).split(" ")[1]);
    return { parent, name: stat.slice(stat.indexOf("(") + 1, end) };
  } catch {
    return null;
  }
};

/** macOS has no `/proc`, so one `ps` lists every process. */
function darwinParents(): ProcessParent {
  const table = new Map<number, { parent: number; name: string }>();
  try {
    const listing = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,comm="], {
      encoding: "utf8",
      timeout: 1_000,
    });
    for (const line of listing.split("\n")) {
      const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/u.exec(line);
      if (match !== null) {
        table.set(Number(match[1]), { parent: Number(match[2]), name: match[3] ?? "" });
      }
    }
  } catch {
    // Without a listing nothing is known about the ancestors.
  }
  return (pid) => table.get(pid) ?? null;
}

let found: boolean | null = null;

/** Whether this process descends from `mosh-server`, looked up once. */
export function runsUnderMoshServer(): boolean {
  found ??=
    process.platform === "linux"
      ? underMoshServer(process.ppid, linuxParent)
      : process.platform === "darwin" && underMoshServer(process.ppid, darwinParents());
  return found;
}
