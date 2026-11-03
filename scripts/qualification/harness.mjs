// Runs a command under a real PTY (pty-run.py) and returns its raw transcript.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPOSITORY_ROOT = join(HERE, "..", "..");
export const SCENARIO_APP = join(HERE, "fixtures", "scenario-app.mjs");
const PTY_RUN = join(HERE, "pty-run.py");

/** Node 22 binary the native host supports (engines >=22.22.1 <23), or undefined. */
export function appNode() {
  const candidates = [process.env.SYTUI_QUAL_NODE, process.execPath];
  const mise = spawnSync("mise", ["where", "node@22"], { encoding: "utf8" });
  if (mise.status === 0) {
    candidates.push(join(mise.stdout.trim(), "bin", "node"));
  }
  return candidates.find((candidate) => {
    if (!candidate) {
      return false;
    }
    const probe = spawnSync(candidate, ["-p", "process.versions.node"], { encoding: "utf8" });
    return probe.status === 0 && probe.stdout.trim().startsWith("22.");
  });
}

/** Why the PTY runner cannot work here, or undefined when it can. */
export function ptyUnavailableReason() {
  if (process.platform === "win32") {
    return "POSIX PTY required";
  }
  if (!appNode()) {
    return "Node 22.x (SYTUI_QUAL_NODE or mise node@22) is required by the native host";
  }
  const probe = spawnSync("python3", ["-c", "import pty, termios"], { encoding: "utf8" });
  return probe.status === 0 ? undefined : "python3 with pty/termios is required";
}

/**
 * @param {string[]} command
 * @param {{ cols?: number, rows?: number, term?: string, silent?: boolean, env?: Record<string, string>, unset?: string[], steps?: object[], timeoutSeconds?: number }} [options]
 */
export function runInPty(command, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sytui-qual-"));
  const transcriptPath = join(dir, "transcript.bin");
  const marksPath = join(dir, "marks.json");
  const args = [
    PTY_RUN,
    "--transcript",
    transcriptPath,
    "--marks",
    marksPath,
    "--cols",
    String(options.cols ?? 100),
    "--rows",
    String(options.rows ?? 30),
    "--term",
    options.term ?? "xterm-kitty",
    "--steps",
    JSON.stringify(options.steps ?? []),
    "--timeout",
    String(options.timeoutSeconds ?? 20),
  ];
  if (options.silent) {
    args.push("--silent");
  }
  for (const [key, value] of Object.entries(options.env ?? {})) {
    args.push("--env", `${key}=${value}`);
  }
  for (const name of options.unset ?? []) {
    args.push("--unset", name);
  }
  args.push("--", ...command);
  try {
    const run = spawnSync("python3", args, { encoding: "utf8", cwd: REPOSITORY_ROOT });
    if (run.status !== 0) {
      throw new Error(`pty-run failed: ${run.stderr}`);
    }
    const marks = JSON.parse(readFileSync(marksPath, "utf8"));
    return {
      ...JSON.parse(run.stdout),
      transcript: readFileSync(transcriptPath),
      frameBoundaries: idleGapBoundaries(marks, options.gapMs ?? 12),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Run the scenario fixture app. Unless `keepAlive` is set, Ctrl-C is typed at
 * `quitAt` seconds (default 4) as the normal way out; `steps` are added to it.
 */
export function runScenario(scenario, options = {}) {
  const quit = options.keepAlive ? [] : [{ at: options.quitAt ?? 4, send: "\u0003" }];
  return runInPty([appNode() ?? "node", SCENARIO_APP], {
    ...options,
    steps: [...(options.steps ?? []), ...quit],
    env: { SYTUI_QUAL_SCENARIO: scenario, ...options.env },
  });
}

/** Byte offsets where output resumed after at least gapMs of silence. */
export function idleGapBoundaries(marks, gapMs) {
  const offsets = [];
  for (let index = 1; index < marks.length; index += 1) {
    if (marks[index][1] - marks[index - 1][1] >= gapMs) {
      offsets.push(marks[index][0]);
    }
  }
  return offsets;
}
