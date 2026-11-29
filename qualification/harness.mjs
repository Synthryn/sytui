// Runs a command under a real PTY (pty-run.py) and returns its raw transcript.
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { SCENARIO_ADVANCES } from "./fixtures/scenario-advances.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPOSITORY_ROOT = join(HERE, "..");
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
    const probe = spawnSync(candidate, ["-p", "process.versions.node"], {
      encoding: "utf8",
    });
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
  const probe = spawnSync("python3", ["-c", "import pty, termios"], {
    encoding: "utf8",
  });
  return probe.status === 0 ? undefined : "python3 with pty/termios is required";
}

/**
 * The `skip` option of a suite that cannot run for `reason` (undefined when it can). With
 * `SYTUI_TEST_REQUIRE_PTY=1` a reason is an error, so a runner cannot count the suite as passed
 * without running it.
 */
export function skipOrRequire(reason, env = process.env) {
  if (reason === undefined) return false;
  if (env.SYTUI_TEST_REQUIRE_PTY === "1") throw new Error(`SYTUI_TEST_REQUIRE_PTY=1: ${reason}`);
  return reason;
}

/** `skipOrRequire` for a suite that needs only the PTY runner. */
export const ptySkip = () => skipOrRequire(ptyUnavailableReason());

/** The pty-run.py arguments of one run, how to read what it left, and how to remove that. */
function ptyInvocation(command, options) {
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
    "--cell-w",
    String(options.cellPixelWidth ?? 10),
    "--cell-h",
    String(options.cellPixelHeight ?? 22),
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
  if (options.noPlacementReply) {
    args.push("--no-placement-reply");
  }
  if (options.replyTailDelaySeconds) {
    args.push("--reply-tail-delay", String(options.replyTailDelaySeconds));
  }
  if (options.replyDelaySeconds) {
    args.push("--reply-delay", String(options.replyDelaySeconds));
  }
  for (const [key, value] of Object.entries(options.env ?? {})) {
    args.push("--env", `${key}=${value}`);
  }
  for (const name of options.unset ?? []) {
    args.push("--unset", name);
  }
  args.push("--", ...command);
  return {
    args,
    result: (stdout) => ({
      ...JSON.parse(stdout),
      transcript: readFileSync(transcriptPath),
      frameBoundaries: idleGapBoundaries(
        JSON.parse(readFileSync(marksPath, "utf8")),
        options.gapMs ?? 12,
      ),
    }),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/**
 * @param {string[]} command
 * @param {{ cols?: number, rows?: number, term?: string, silent?: boolean, noPlacementReply?: boolean, env?: Record<string, string>, unset?: string[], steps?: object[], timeoutSeconds?: number }} [options]
 */
export function runInPty(command, options = {}) {
  const invocation = ptyInvocation(command, options);
  try {
    const run = spawnSync("python3", invocation.args, {
      encoding: "utf8",
      cwd: REPOSITORY_ROOT,
    });
    if (run.status !== 0) {
      throw new Error(`pty-run failed: ${run.stderr}`);
    }
    return invocation.result(run.stdout);
  } finally {
    invocation.remove();
  }
}

/** `runInPty` without blocking, so one process can have several runs open. */
export async function runInPtyAsync(command, options = {}) {
  const invocation = ptyInvocation(command, options);
  try {
    const run = await promisify(execFile)("python3", invocation.args, {
      cwd: REPOSITORY_ROOT,
    });
    return invocation.result(run.stdout);
  } catch (error) {
    throw new Error(`pty-run failed: ${error.stderr ?? String(error)}`, {
      cause: error,
    });
  } finally {
    invocation.remove();
  }
}

// Observable readiness of the app under test, read from its output so that no
// step races a loaded machine. A content upload is a Kitty transmit whose image
// is larger than the 1x1 capability proof; cells are ready once the screen is cleared.
export const CONTENT_UPLOAD =
  "\u001b_G(?=(?:[^;\u001b]*,)?a=[tT][,;\u001b])(?!(?:[^;\u001b]*,)?s=1[,;\u001b])";
export const CELLS_PAINTED = "\u001b\\[2J";
// A step still runs after this long without its condition, so a scenario that
// never reaches the expected state fails its own assertions instead of hanging.
const READINESS_LIMIT_SECONDS = 40;
// Silence that separates one drawn frame from the next (it must exceed
// FRAME_GAP_MS), and the settle time before the run is ended.
const FRAME_QUIET_SECONDS = 0.2;
export const SETTLED_QUIET_SECONDS = 0.6;
const SCENARIO_TIMEOUT_SECONDS = 90;
// Output stalls shorter than this stay inside one frame even when the machine is loaded.
const FRAME_GAP_MS = 50;

/** Run once the app has drawn its first frame, then after each frame it drew. */
export const afterDrawn = (step, ready, quiet) => ({
  at: 0,
  ...step,
  when: ready,
  output: true,
  quiet,
  wait: READINESS_LIMIT_SECONDS,
});

/**
 * The `runInPty` arguments of the scenario fixture app. State changes of the scenario are driven by
 * one SIGUSR2 each, sent after the previous frame was drawn. Unless `keepAlive` is set, Ctrl-C is
 * typed once the app is drawn and idle (not earlier than `quitAt` seconds, default 4) as the normal
 * way out. `steps` run after the app is drawn and idle, in `at` order, with the state changes before
 * them.
 */
function scenarioInvocation(scenario, options) {
  const ready = options.silent || options.noPlacementReply ? CELLS_PAINTED : CONTENT_UPLOAD;
  const advances = Array.from({ length: SCENARIO_ADVANCES[scenario] ?? 0 }, () =>
    afterDrawn({ signal: "SIGUSR2" }, ready, FRAME_QUIET_SECONDS),
  );
  const user = (options.steps ?? []).map((step) => afterDrawn(step, ready, SETTLED_QUIET_SECONDS));
  const quit = options.keepAlive
    ? []
    : [afterDrawn({ at: options.quitAt ?? 4, send: "\u0003" }, ready, SETTLED_QUIET_SECONDS)];
  return [
    [appNode() ?? "node", SCENARIO_APP],
    {
      timeoutSeconds: SCENARIO_TIMEOUT_SECONDS,
      gapMs: FRAME_GAP_MS,
      ...options,
      steps: [...advances, ...user, ...quit],
      env: { SYTUI_QUAL_SCENARIO: scenario, ...options.env },
    },
  ];
}

export const runScenario = (scenario, options = {}) =>
  runInPty(...scenarioInvocation(scenario, options));

/** `runScenario` without blocking, so a suite can have several scenarios open at once. */
export const runScenarioAsync = (scenario, options = {}) =>
  runInPtyAsync(...scenarioInvocation(scenario, options));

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
