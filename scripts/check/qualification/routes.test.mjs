// Route rows that need a real multiplexer or a real SSH transport.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import process from "node:process";
import { after, test } from "node:test";
import { appNode, ptyUnavailableReason, REPOSITORY_ROOT, SCENARIO_APP } from "./harness.mjs";
import { replayGraphics } from "./kitty-model.mjs";
import { renderCells } from "./screen-model.mjs";
import { frameByteStats, probeRemote, runSshScenario, sshConfiguration } from "./ssh-route.mjs";

const ptySkip = ptyUnavailableReason() ?? false;
const sleepSync = (seconds) => spawnSync("sleep", [String(seconds)]);
const scratch = mkdtempSync(join(tmpdir(), "sytui-routes-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const tmuxAvailable = spawnSync("tmux", ["-V"], { encoding: "utf8" }).status === 0;

void test(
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

// SSH forced PTY to a provisioned remote host (see ssh-route.mjs for the env vars).
const ssh = sshConfiguration();
const sshSkip = ptySkip || ssh.skip || false;
const VIEWPORT = { columns: 100, rows: 30 };
const GOLDEN = join(
  REPOSITORY_ROOT,
  "scripts/check/qualification/fixtures/golden/cards-cell-100x30.txt",
);
const RESIZE_AT = 3.5;
const RESIZED = { columns: 70, rows: 20 };
const RECEIPTS = join(REPOSITORY_ROOT, "scripts/check/qualification/receipts");

// Each run takes several seconds over the wire; share one per scenario.
const sshRuns = new Map();
function sshRun(name, scenario, options = {}) {
  if (!sshRuns.has(name)) {
    sshRuns.set(name, runSshScenario(ssh, scenario, options));
  }
  return sshRuns.get(name);
}
const sshGraphics = () => sshRun("graphics", "cards", { quitAt: 6 });
const sshCells = () =>
  sshRun("cells", "cards", { silent: true, term: "xterm-256color", quitAt: 6 });
const sshResize = () =>
  sshRun("resize", "cards", {
    steps: [{ at: RESIZE_AT, resize: [RESIZED.columns, RESIZED.rows] }],
    quitAt: 7,
  });
const git = (...args) =>
  spawnSync("git", args, { cwd: REPOSITORY_ROOT, encoding: "utf8" }).stdout.trim();
const slug = (text) => text.replace(/[^\w.]+/gu, "_");
// The app's last frame: ssh prints "Connection to host closed." after the app leaves the alternate screen.
const cellScreen = (run) => {
  const text = run.transcript.toString("latin1");
  const exit = text.lastIndexOf("\u001b[?1049l");
  const app = Buffer.from(exit < 0 ? text : text.slice(0, exit), "latin1");
  return `${renderCells(app, VIEWPORT).join("\n")}\n`;
};
const replayOf = (run, viewport = VIEWPORT, transcript = run.transcript) =>
  replayGraphics(transcript, viewport, run.frameBoundaries);

void test(
  "ssh: graphics proof, uploads and placements cross the transport",
  { skip: sshSkip },
  () => {
    const run = sshGraphics();
    const replay = replayOf(run);
    assert.equal(run.exit, 0);
    assert.deepEqual(replay.violations, []);
    assert.deepEqual(replay.unmodelled, []);
    assert.ok(replay.contentUploads >= 1, "rich card surfaces must reach the terminal as images");
    assert.equal(replay.negativeProbes.length, 1, "exactly one ENOENT placement probe");
    const cards = replay.placementHistory.filter((spec) => spec.content);
    assert.ok(cards.length >= 1);
    for (const spec of cards) {
      assert.ok(spec.z < 0, `card image ${spec.id} must sit below text (z=${spec.z})`);
      assert.ok(
        spec.row + spec.r - 1 <= VIEWPORT.rows && spec.col + spec.c - 1 <= VIEWPORT.columns,
      );
    }
  },
);

void test(
  "ssh: no graphics reply falls back to cells that match the golden",
  { skip: sshSkip },
  () => {
    const run = sshCells();
    const replay = replayOf(run);
    assert.equal(run.exit, 0);
    assert.equal(replay.commands.length, 0, "a non-graphics terminal must receive no APC at all");
    assert.equal(cellScreen(run), readFileSync(GOLDEN, "utf8"));
  },
);

void test(
  "ssh: a Kitty-named terminal that never answers gets no content images",
  { skip: sshSkip },
  () => {
    const run = sshRun("silent-kitty", "cards", { silent: true, quitAt: 6 });
    const replay = replayOf(run);
    assert.equal(run.exit, 0);
    assert.equal(replay.contentUploads, 0);
    assert.deepEqual(replay.leftoverImages, []);
  },
);

void test(
  "ssh: SIGWINCH forwarded by ssh rebuilds graphics for the new geometry",
  { skip: sshSkip },
  () => {
    const run = sshResize();
    const offset = (at) => run.stepOffsets.find((step) => step.at === at).offset;
    const before = replayOf(run, VIEWPORT, run.transcript.subarray(0, offset(RESIZE_AT)));
    assert.deepEqual(before.violations, []);
    assert.ok(
      before.livePlacements.some((spec) => spec.content),
      "graphics live at the old size",
    );
    const settled = replayOf(run, RESIZED, run.transcript.subarray(0, offset(7)));
    const stale = settled.livePlacements.filter(
      (spec) => spec.row + spec.r - 1 > RESIZED.rows || spec.col + spec.c - 1 > RESIZED.columns,
    );
    assert.deepEqual(stale, [], "no placement for the 100x30 layout survives the resize");
    const rebuilt = settled.placementHistory.filter(
      (spec) => spec.content && spec.row <= RESIZED.rows && spec.col <= RESIZED.columns,
    );
    assert.ok(
      settled.livePlacements.some((spec) => spec.content) && rebuilt.length >= 1,
      "graphics are live again for the 70x20 layout",
    );
    assert.deepEqual(replayOf(run, RESIZED).leftoverImages, []);
  },
);

void test(
  "ssh: a clean exit deletes every image and leaves the alternate screen once",
  { skip: sshSkip },
  () => {
    for (const name of ["graphics", "resize"]) {
      const run = name === "graphics" ? sshGraphics() : sshResize();
      const replay = replayOf(run, name === "graphics" ? VIEWPORT : RESIZED);
      assert.equal(run.exit, 0, name);
      assert.deepEqual(replay.leftoverImages, [], name);
      assert.deepEqual(replay.leftoverPlacements, [], name);
      assert.equal(replay.altScreenExits, 1, name);
    }
  },
);

void test("ssh: bytes per frame with zlib uploads", { skip: sshSkip }, (context) => {
  const run = sshGraphics();
  const stats = frameByteStats(run, replayOf(run));
  context.diagnostic(JSON.stringify(stats));
  assert.ok(stats.contentUploads >= 1);
  assert.equal(stats.zlibContentUploads, stats.contentUploads, "content uploads use zlib (o=z)");
  assert.ok(stats.frames >= 2, "idle-gap framing must separate the first paint from later frames");
  // Raw RGBA for the three 96-column cards would be well over 1 MiB; zlib keeps the session small.
  assert.ok(stats.totalBytes < 1_000_000, `session wrote ${stats.totalBytes} bytes`);
});

void test(
  "ssh: record the receipt",
  {
    skip:
      sshSkip || (process.env.SYTUI_QUAL_SSH_RECEIPT !== "1" && "SYTUI_QUAL_SSH_RECEIPT=1 not set"),
  },
  () => {
    const remote = probeRemote(ssh);
    const commit = git("rev-parse", "--short=12", "HEAD");
    const dirty =
      git("status", "--porcelain", "--", ".", ":!scripts/check/qualification/receipts") !== "";
    const name = `ssh-${slug(ssh.host)}-${slug(remote.os)}-node${remote.nodeVersion}-${commit}${dirty ? "-dirty" : ""}`;
    const run = sshGraphics();
    const replay = replayOf(run);
    const cells = sshCells();
    const resized = sshResize();
    const receipt = {
      name,
      route: "ssh-forced-pty",
      host: ssh.host,
      remoteOs: remote.os,
      remoteMachine: remote.machine,
      remoteNode: remote.nodeVersion,
      sshClient: spawnSync("ssh", ["-V"], { encoding: "utf8" }).stderr.trim(),
      commit,
      packageBuildCommit: process.env.SYTUI_QUAL_SSH_PACKAGE_COMMIT ?? null,
      dirtyTree: dirty,
      grid: VIEWPORT,
      assertions: {
        graphicsRoute: replay.contentUploads >= 1,
        noProtocolViolations: replay.violations.length === 0,
        noLeftoverImagesAfterExit: replay.leftoverImages.length === 0,
        cellFallbackMatchesGolden: cellScreen(cells) === readFileSync(GOLDEN, "utf8"),
        resizeLeavesNoImages: replayOf(resized, RESIZED).leftoverImages.length === 0,
      },
      graphics: { uploads: replay.uploads, contentUploads: replay.contentUploads },
      frameBytes: frameByteStats(run, replay),
      cellRouteBytes: cells.transcript.length,
      transcriptBytes: run.transcript.length,
      transcriptSha256: createHash("sha256").update(run.transcript).digest("hex"),
      recordedAt: new Date().toISOString(),
    };
    mkdirSync(RECEIPTS, { recursive: true });
    writeFileSync(join(RECEIPTS, `${name}.transcript.gz`), gzipSync(run.transcript));
    writeFileSync(join(RECEIPTS, `${name}.json`), `${JSON.stringify(receipt, null, 2)}\n`);
    assert.ok(Object.values(receipt.assertions).every(Boolean), JSON.stringify(receipt.assertions));
  },
);
