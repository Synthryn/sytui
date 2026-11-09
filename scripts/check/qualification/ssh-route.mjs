// SSH route: run the scenario fixture on a configured remote host through a
// forced PTY (`ssh -tt`) while the local PTY runner plays the terminal.
//
//   SYTUI_QUAL_SSH_HOST  host (or ssh_config alias) with key authentication
//   SYTUI_QUAL_SSH_APP   remote path of the provisioned scenario-app.mjs
//   SYTUI_QUAL_SSH_NODE  remote Node 22 binary (default: `node` on the remote PATH)
//
// Remote paths may start with `~`; the remote login shell expands it.
import { spawnSync } from "node:child_process";
import { posix } from "node:path";
import { runInPty } from "./harness.mjs";

const SAFE_VALUE = /^[\w@%+=:,./~-]+$/u;
// A LAN round trip can split one frame in two; keep the idle gap above it.
const SSH_FRAME_GAP_MS = 40;

export const SSH_OPTIONS = Object.freeze([
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=5",
  "-o",
  "StrictHostKeyChecking=accept-new",
]);

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ host: string, app: string, node: string } | { skip: string }}
 */
export function sshConfiguration(env = process.env) {
  const host = env.SYTUI_QUAL_SSH_HOST;
  const app = env.SYTUI_QUAL_SSH_APP;
  if (!host || !app) {
    return { skip: "SYTUI_QUAL_SSH_HOST and SYTUI_QUAL_SSH_APP are not set (no SSH target)" };
  }
  const node = env.SYTUI_QUAL_SSH_NODE || "node";
  for (const [name, value] of [
    ["SYTUI_QUAL_SSH_HOST", host],
    ["SYTUI_QUAL_SSH_APP", app],
    ["SYTUI_QUAL_SSH_NODE", node],
  ]) {
    if (!SAFE_VALUE.test(value) || (name === "SYTUI_QUAL_SSH_HOST" && value.startsWith("-"))) {
      throw new Error(`${name} must be a plain host or path, got ${JSON.stringify(value)}`);
    }
  }
  return { host, app, node };
}

/** `ssh -tt host cd <app dir> && env SYTUI_QUAL_SCENARIO=... node app` as an argv. */
export function sshScenarioCommand({ host, app, node }, scenario) {
  const remote = `cd ${posix.dirname(app)} && exec env SYTUI_QUAL_SCENARIO=${scenario} ${node} ${app}`;
  return ["ssh", "-tt", ...SSH_OPTIONS, host, remote];
}

/**
 * Like harness `runScenario`, but the app runs on the SSH host. Ctrl-C is typed at
 * `quitAt` seconds (default 4); `steps` are added. The SSH client's own notices
 * (for example "Connection to host closed.") end up in the transcript too.
 */
export function runSshScenario(config, scenario, options = {}) {
  const quit = options.keepAlive ? [] : [{ at: options.quitAt ?? 4, send: "\u0003" }];
  return runInPty(sshScenarioCommand(config, scenario), {
    gapMs: SSH_FRAME_GAP_MS,
    timeoutSeconds: 30,
    ...options,
    steps: [...(options.steps ?? []), ...quit],
  });
}

/** What the remote host is, for the receipt. Throws when it cannot be reached. */
export function probeRemote({ host, node }) {
  const probe = spawnSync(
    "ssh",
    [
      ...SSH_OPTIONS,
      host,
      `${node} -p process.versions.node; . /etc/os-release && echo "$PRETTY_NAME"; uname -sm`,
    ],
    { encoding: "utf8" },
  );
  if (probe.status !== 0) {
    throw new Error(`cannot probe ${host}: ${probe.stderr.trim()}`);
  }
  const [nodeVersion, os, machine] = probe.stdout.trim().split("\n");
  return { nodeVersion, os, machine };
}

const percentile = (sorted, fraction) =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];

/**
 * Bytes written per frame (idle-gap segments of the transcript) and the share
 * that is graphics payload. `replay` is the replayGraphics result for the run.
 */
export function frameByteStats(run, replay) {
  const edges = [0, ...run.frameBoundaries, run.transcript.length];
  const frames = edges.slice(1).map((end, index) => end - edges[index]);
  const sorted = frames.filter((size) => size > 0).toSorted((a, b) => a - b);
  // The 1x1 transmissions are capability probes, not content.
  const uploads = replay.commands.filter(
    (command) =>
      (command.action === "t" || command.action === "T") &&
      !(command.keys.s === "1" && command.keys.v === "1"),
  );
  const chunks = replay.commands.filter((command) => command.action === "");
  const payloadBytes = [...uploads, ...chunks].reduce(
    (sum, command) => sum + command.payloadLength,
    0,
  );
  return {
    frames: sorted.length,
    frameSizes: frames.filter((size) => size > 0),
    totalBytes: run.transcript.length,
    graphicsPayloadBytes: payloadBytes,
    zlibContentUploads: uploads.filter((command) => command.keys.o === "z").length,
    contentUploads: uploads.length,
    largestFrame: sorted.at(-1) ?? 0,
    medianFrame: percentile(sorted, 0.5) ?? 0,
    p90Frame: percentile(sorted, 0.9) ?? 0,
  };
}
