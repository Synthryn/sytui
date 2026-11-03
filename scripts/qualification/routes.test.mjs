// Route rows that need a real multiplexer or a real SSH transport.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { after, test } from "node:test";
import {
  appNode,
  ptyUnavailableReason,
  REPOSITORY_ROOT,
  runInPty,
  SCENARIO_APP,
} from "./harness.mjs";
import { replayGraphics } from "./kitty-model.mjs";

const ptySkip = ptyUnavailableReason() ?? false;
const sleepSync = (seconds) => spawnSync("sleep", [String(seconds)]);
const scratch = mkdtempSync(join(tmpdir(), "sytui-routes-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const tmuxAvailable = spawnSync("tmux", ["-V"], { encoding: "utf8" }).status === 0;

test(
  "tmux: the app stays on the cell route and paints the cards as text",
  { skip: ptySkip || (!tmuxAvailable && "tmux is not installed") },
  () => {
    const socket = `sytui-qual-${process.pid}`;
    const tmux = (...args) =>
      spawnSync("tmux", ["-L", socket, "-f", "/dev/null", ...args], { encoding: "utf8" });
    const transcript = join(scratch, "tmux-pane.bin");
    try {
      const app = `env SYTUI_QUAL_SCENARIO=cards ${appNode()} ${SCENARIO_APP}`;
      const started = tmux(
        "new-session",
        "-d",
        "-x",
        "100",
        "-y",
        "30",
        "-s",
        "q",
        "-c",
        REPOSITORY_ROOT,
        `sleep 1; exec ${app}`,
      );
      assert.equal(started.status, 0, started.stderr);
      // The pane program's own output (before tmux interprets it) goes to the file.
      assert.equal(tmux("pipe-pane", "-t", "q", "-o", `cat > ${transcript}`).status, 0);
      sleepSync(4);
      const screen = tmux("capture-pane", "-p", "-t", "q").stdout;
      tmux("send-keys", "-t", "q", "C-c");
      sleepSync(1);
      const replay = replayGraphics(readFileSync(transcript));
      assert.equal(
        replay.contentUploads,
        0,
        "tmux does not carry Kitty graphics; the app must not upload surfaces",
      );
      assert.match(screen, /Sessions/u);
      assert.match(screen, /12 active, 3 queued/u);
    } finally {
      tmux("kill-server");
    }
  },
);

function sshLocalhost() {
  const options = [
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=3",
    "-o",
    "StrictHostKeyChecking=accept-new",
  ];
  const probe = spawnSync("ssh", [...options, "localhost", "true"], { encoding: "utf8" });
  return probe.status === 0 ? options : probe.stderr.trim().split("\n").at(-1);
}
const ssh = sshLocalhost();
const sshSkip = Array.isArray(ssh)
  ? false
  : `ssh localhost is not usable non-interactively: ${ssh}`;

test(
  "ssh forced PTY to localhost: graphics proof crosses the transport",
  { skip: ptySkip || sshSkip },
  () => {
    const remote = `cd ${REPOSITORY_ROOT} && SYTUI_QUAL_SCENARIO=cards ${appNode()} ${SCENARIO_APP}`;
    const run = runInPty(["ssh", "-tt", ...ssh, "localhost", remote], {
      steps: [{ at: 4, send: "\u0003" }],
    });
    const replay = replayGraphics(run.transcript, { columns: 100, rows: 30 }, run.frameBoundaries);
    assert.deepEqual(replay.violations, []);
    assert.ok(replay.contentUploads >= 1);
    assert.deepEqual(replay.leftoverImages, []);
    assert.ok(existsSync(SCENARIO_APP));
  },
);
