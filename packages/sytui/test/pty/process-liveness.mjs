import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";

/** State letter from a Linux /proc/<pid>/stat line; comm may itself contain ")". */
export function procStatState(stat) {
  return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
}

/** True while job control holds `pid` stopped. */
export function stopped(pid) {
  try {
    // Containers often ship without ps.
    const state =
      process.platform === "linux"
        ? procStatState(readFileSync(`/proc/${pid}/stat`, "utf8"))
        : execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
    return state.startsWith("T");
  } catch (cause) {
    if (process.platform === "linux" ? cause.code === "ENOENT" : cause.status === 1) return false;
    throw cause;
  }
}

const readProcStat = (pid) => readFileSync(`/proc/${pid}/stat`, "utf8");

/**
 * True while `pid` is a running process. A zombie counts as dead: it is only
 * waiting for a reaper, and containers without an init never reap orphans.
 */
export function isAlive(pid, readStat = readProcStat) {
  try {
    process.kill(pid, 0);
  } catch (cause) {
    if (cause?.code === "ESRCH") return false;
    throw cause;
  }
  if (process.platform !== "linux" && readStat === readProcStat) return true;
  try {
    return procStatState(readStat(pid)) !== "Z";
  } catch (cause) {
    if (cause?.code === "ENOENT" || cause?.code === "ESRCH") return false;
    throw cause;
  }
}
