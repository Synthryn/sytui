#!/usr/bin/env node
// Record a named physical-terminal receipt on this Mac.
//
//   node scripts/check/qualification/physical-receipt.mjs --terminal kitty|ghostty
//        [--out DIR] [--seconds N] [--require-pass]
//
// Launches the real terminal app running the scenario fixture under `script`
// (raw byte transcript of what the app wrote and the terminal answered),
// screenshots the window, asserts pixels at the card placement found in the
// transcript, and writes <out>/<terminal>-<version>-<host>-<commit>.json. Capture
// failure (no Screen Recording permission, no display) is recorded as
// status "capture-unavailable" with the OS error; the byte-level checks still run.
//
// macOS drives Kitty or Ghostty and captures with screencapture. Linux drives
// Kitty on an X display (DISPLAY, e.g. Xvfb), records with util-linux `script`
// and captures with ImageMagick `import`; SYTUI_QUAL_KITTY overrides the binary.
// --require-pass exits non-zero unless the receipt status is "pass" with pixel
// assertions that ran and held, so a CI run cannot succeed on a skipped capture.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { gzipSync } from "node:zlib";
import { appNode, REPOSITORY_ROOT, SCENARIO_APP } from "./harness.mjs";
import { replayGraphics } from "./kitty-model.mjs";
import { assertCardPixels, magickAvailable } from "./pixel-assert.mjs";

const GRID = { columns: 100, rows: 30 };
const KITTY = process.env.SYTUI_QUAL_KITTY ?? "kitty";
const TERMINALS = {
  kitty: {
    version: () => spawnSync(KITTY, ["--version"], { encoding: "utf8" }).stdout.trim(),
    owner: "kitty",
    launch: (title, command) => [
      KITTY,
      [
        "--title",
        title,
        "-o",
        "confirm_os_window_close=0",
        "-o",
        "hide_window_decorations=yes",
        "-o",
        "window_padding_width=0",
        "-o",
        "remember_window_size=no",
        "-o",
        `initial_window_width=${GRID.columns}c`,
        "-o",
        `initial_window_height=${GRID.rows}c`,
        "sh",
        "-c",
        command,
      ],
    ],
  },
  ghostty: {
    version: () =>
      spawnSync("/Applications/Ghostty.app/Contents/MacOS/ghostty", ["--version"], {
        encoding: "utf8",
      }).stdout.split("\n")[0],
    owner: "ghostty",
    launch: (title, command) => [
      "/Applications/Ghostty.app/Contents/MacOS/ghostty",
      [
        `--title=${title}`,
        "--window-decoration=none",
        "--window-padding-x=0",
        "--window-padding-y=0",
        `--window-width=${GRID.columns}`,
        `--window-height=${GRID.rows}`,
        "--quit-after-last-window-closed=true",
        "-e",
        "sh",
        "-c",
        command,
      ],
    ],
  },
};

function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** X11 window id whose name is the title (the largest when several match). */
function x11WindowId(title) {
  const tree = spawnSync("xwininfo", ["-root", "-tree"], { encoding: "utf8", timeout: 15_000 });
  const windows = tree.stdout
    .split("\n")
    .filter((line) => line.includes(`"${title}"`))
    .map((line) => line.trim().match(/^(0x[0-9a-f]+) .* (\d+)x(\d+)\+/u))
    .filter((match) => match !== null)
    .map((match) => ({ id: match[1], area: Number(match[2]) * Number(match[3]) }));
  return windows.toSorted((a, b) => b.area - a.area)[0]?.id;
}

function x11Summary() {
  const tree = spawnSync("xwininfo", ["-root", "-tree"], { encoding: "utf8", timeout: 15_000 });
  return `${tree.stdout}${tree.stderr}`.replace(/\s+/gu, " ").trim().slice(0, 600);
}

function windowId(owner, title) {
  if (process.platform === "linux") {
    return x11WindowId(title);
  }
  // Window titles are redacted without Screen Recording permission, so fall
  // back to the front-most large on-screen window of the terminal's process.
  const script = `ObjC.import("CoreGraphics");
    const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1, 0)));
    const mine = list.filter((w) => (w.kCGWindowOwnerName || "").toLowerCase().includes(${JSON.stringify(owner)})
      && w.kCGWindowLayer === 0 && w.kCGWindowBounds.Width > 200);
    const hit = mine.find((w) => (w.kCGWindowName || "") === ${JSON.stringify(title)}) || mine[0];
    hit ? hit.kCGWindowNumber : ""`;
  const run = spawnSync("osascript", ["-l", "JavaScript", "-e", script], {
    encoding: "utf8",
    timeout: 15_000,
  });
  return run.stdout.trim() || undefined;
}

function capture(id, path) {
  const run =
    process.platform === "linux"
      ? spawnSync("import", ["-window", id, path], { encoding: "utf8" })
      : spawnSync("screencapture", ["-x", "-o", "-l", id, path], { encoding: "utf8" });
  return run.status === 0 && existsSync(path)
    ? undefined
    : (run.stderr || "screencapture failed").trim();
}

async function main() {
  const terminal = argument("terminal", "kitty");
  const spec = TERMINALS[terminal];
  if (!spec) {
    throw new Error(`unknown terminal ${terminal}; expected ${Object.keys(TERMINALS).join("|")}`);
  }
  if (process.platform === "linux" && (terminal !== "kitty" || !process.env.DISPLAY)) {
    throw new Error("Linux receipts need --terminal kitty and an X display (DISPLAY)");
  }
  const seconds = Number(argument("seconds", "6"));
  const outDir = argument(
    "out",
    join(REPOSITORY_ROOT, "scripts", "check", "qualification", "receipts"),
  );
  mkdirSync(outDir, { recursive: true });
  const commit = spawnSync("git", ["rev-parse", "--short=12", "HEAD"], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  }).stdout.trim();
  const dirty =
    spawnSync(
      "git",
      ["status", "--porcelain", "--", ".", ":!scripts/check/qualification/receipts"],
      {
        cwd: REPOSITORY_ROOT,
        encoding: "utf8",
      },
    ).stdout.trim() !== "";
  const work = mkdtempSync(join(tmpdir(), "sytui-receipt-"));
  const transcriptPath = join(work, "transcript.bin");
  const donePath = join(work, "done");
  const sizePath = join(work, "size");
  const title = `sytui-receipt-${process.pid}`;
  const pidPath = join(work, "pid");
  const inner = `echo $$ > ${pidPath}; exec env SYTUI_QUAL_SCENARIO=cards ${appNode()} ${SCENARIO_APP}`;
  // BSD script logs the keys the terminal sends back with -k; util-linux logs both directions with -B.
  const record =
    process.platform === "linux"
      ? `script -q -f -B ${transcriptPath} -c '${inner}'`
      : `script -q -k ${transcriptPath} sh -c '${inner}'`;
  const shellErrorPath = join(work, "shell.err");
  const command = `exec 2>${shellErrorPath}; sleep 2; cd ${REPOSITORY_ROOT}; stty size > ${sizePath}; ${record}; touch ${donePath}; sleep 1`;
  const [bin, args] = spec.launch(title, command);
  // The terminal's own stderr explains a window that never appeared.
  const launchLogPath = join(work, "terminal.log");
  const launchLog = openSync(launchLogPath, "w");
  const child = spawn(bin, args, { stdio: ["ignore", launchLog, launchLog], detached: true });
  closeSync(launchLog);
  child.unref();

  await sleep(2000 + seconds * 500);
  const id = windowId(spec.owner, title);
  const screenshot = join(work, "window.png");
  let captureError = id
    ? capture(id, screenshot)
    : process.platform === "linux"
      ? `window ${title} not found on ${process.env.DISPLAY}: ${x11Summary()}`
      : "window not found by CGWindowList";
  if (existsSync(pidPath)) {
    // The fixture has no timer: end it the way a user would, with an interrupt.
    process.kill(Number(readFileSync(pidPath, "utf8")), "SIGINT");
  }
  const deadline = Date.now() + 15_000;
  while (!existsSync(donePath) && Date.now() < deadline) {
    await sleep(250);
  }
  child.kill("SIGTERM");
  const transcript = existsSync(transcriptPath) ? readFileSync(transcriptPath) : Buffer.alloc(0);
  const size = existsSync(sizePath)
    ? readFileSync(sizePath, "utf8").trim().split(" ").map(Number)
    : [];
  const grid = size.length === 2 ? { columns: size[1], rows: size[0] } : GRID;
  const replay = replayGraphics(transcript, grid);
  const route = replay.contentUploads > 0 ? "kitty-graphics" : "cell";
  const placed = replay.placementHistory.filter((placement) => placement.c > 0 && placement.r > 0);
  const card = placed.toSorted((a, b) => b.c * b.r - a.c * a.r)[0];

  let pixels;
  if (!captureError && card && magickAvailable()) {
    pixels = assertCardPixels(screenshot, grid, card);
  } else if (!captureError && route === "kitty-graphics") {
    captureError = "no card placement with cell size in transcript or ImageMagick missing";
  }
  const assertions = {
    transcriptRecorded: transcript.length > 0,
    graphicsRoute: route === "kitty-graphics",
    noProtocolViolations: replay.violations.length === 0,
    noLeftoverImagesAfterExit:
      replay.leftoverImages.length === 0 && replay.leftoverPlacements.length === 0,
    cardPixels: pixels ? pixels.cardDiffersFromCanvas : null,
  };
  const status = captureError
    ? "capture-unavailable"
    : Object.values(assertions).every((value) => value !== false)
      ? "pass"
      : "fail";
  const version = spec.version();
  const host = `${process.platform}-${process.arch}`;
  const name = `${terminal}-${version.replace(/[^\w.]+/gu, "_")}-${host}-${commit}${dirty ? "-dirty" : ""}`;
  writeFileSync(join(outDir, `${name}.transcript.gz`), gzipSync(transcript));
  const receipt = {
    name,
    terminal,
    terminalVersion: version,
    route,
    commit,
    dirtyTree: dirty,
    host,
    grid,
    status,
    captureError: captureError ?? null,
    assertions,
    pixels: pixels ?? null,
    card: card ?? null,
    graphics: {
      uploads: replay.uploads,
      frames: replay.frameCount,
      violations: replay.violations,
      leftoverImages: replay.leftoverImages,
    },
    terminalLog: readFileSync(launchLogPath, "utf8").slice(0, 2000),
    shellLog: existsSync(shellErrorPath) ? readFileSync(shellErrorPath, "utf8").slice(0, 2000) : "",
    transcriptBytes: transcript.length,
    transcriptSha256: createHash("sha256").update(transcript).digest("hex"),
    recordedAt: new Date().toISOString(),
  };
  writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify(receipt, null, 2)}\n`);
  process.stdout.write(
    `${JSON.stringify({ name, status, route, captureError: receipt.captureError })}\n`,
  );
  const required = process.argv.includes("--require-pass");
  const unproven = required && (status !== "pass" || assertions.cardPixels !== true);
  process.exitCode = status === "fail" || unproven ? 1 : 0;
}

await main();
