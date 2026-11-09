import assert from "node:assert/strict";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { test } from "node:test";
import { createTerminalModel } from "./terminal-model.mjs";
import { captureOverlayCase, loadNodePty, OVERLAY_CASES } from "./overlay-pty.mjs";

const PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));
const VIEWPORT = Object.freeze({ columns: 80, rows: 32 });
// A hang ceiling, not a pacing assumption: every step below waits on observed
// screen state, so a loaded machine only needs the ceiling to be generous.
const TIMEOUT_MS = 30_000;
const nodePty = await loadNodePty();
const ptyAvailable = canSpawnPty();

const testOptions = { timeout: TIMEOUT_MS + 2_000 };
// Two sequential overlay captures, each bounded by its own 15 s capture timeout.
const overlayMatrixOptions = { timeout: 30_000 };
if (!ptyAvailable) {
  void test("renders the catalogue in a PTY, responds to resize, and exits cleanly", {
    ...testOptions,
    skip: "node-pty cannot allocate a local PTY",
  });
} else {
  void test(
    "renders the catalogue in a PTY, responds to resize, and exits cleanly",
    testOptions,
    async (t) => {
      const { initialScreen, output, screen, timings } =
        await collectTerminalOutput(spawnShowcase());
      t.diagnostic(JSON.stringify(timings));
      assert.ok(initialScreen, "showcase did not render its initial 80-column frame");
      assert.match(initialScreen.join("\n"), /80 columns/u);
      assert.equal(initialScreen.length, VIEWPORT.rows);
      assert.ok(initialScreen.every((row) => row.length === VIEWPORT.columns));
      const visible = screen.join("\n");
      assert.match(visible, /SyTUI showcase/u);
      assert.match(visible, /40 columns/u);
      assert.match(visible, /Dashboard/u);
      assert.equal(screen.length, 16);
      assert.ok(
        screen.every((row) => row.length === 40),
        "final PTY screen has the wrong geometry",
      );
      assert.ok(output.includes("\u001b[?1049h"), "missing alternate-screen setup");
      assert.ok(output.includes("\u001b[?1049l"), "missing alternate-screen teardown");
    },
  );
}

if (!ptyAvailable) {
  void test("captures public popover and drawer transitions through a bounded PTY matrix", {
    ...overlayMatrixOptions,
    skip: "node-pty cannot allocate a local PTY",
  });
} else {
  void test(
    "captures public popover and drawer transitions through a bounded PTY matrix",
    overlayMatrixOptions,
    async () => {
      for (const testCase of OVERLAY_CASES) {
        const capture = await captureOverlayCase(testCase, nodePty);
        assert.equal(capture.markers.length, 4);
        assert.equal(capture.styleEnvironment.noColor, false);
        assert.notEqual(capture.styleEnvironment.colorDepth, "monochrome");
        assert.ok(capture.rawAnsi.includes("\u001b[?1049h"));
        assert.ok(capture.rawAnsi.includes("\u001b[?1049l"));
        assert.equal(capture.screen.length, testCase.rows);
        assert.ok(capture.screen.every((row) => row.length === testCase.columns));
      }
    },
  );
}

function canSpawnPty() {
  if (nodePty === null || process.platform === "win32") return false;
  try {
    const terminal = nodePty.spawn(process.execPath, ["-e", ""], {
      cols: VIEWPORT.columns,
      cwd: PACKAGE_ROOT,
      env: { ...process.env, TERM: "xterm-256color" },
      name: "xterm-256color",
      rows: VIEWPORT.rows,
    });
    terminal.kill();
    return true;
  } catch {
    return false;
  }
}

function spawnShowcase() {
  return nodePty.spawn(process.execPath, [join("dist", "main.js")], {
    cols: VIEWPORT.columns,
    cwd: PACKAGE_ROOT,
    env: { ...process.env, TERM: "xterm-256color" },
    name: "xterm-256color",
    rows: VIEWPORT.rows,
  });
}

function collectTerminalOutput(terminal) {
  return new Promise((resolve, reject) => {
    let output = "";
    const model = createTerminalModel(VIEWPORT.columns, VIEWPORT.rows);
    let initialScreen;
    let resized = false;
    let sentExit = false;
    let resizeEraseCount = 0;
    const started = performance.now();
    const timings = {};
    const timeout = setTimeout(() => {
      terminal.kill();
      reject(
        new Error(
          `showcase PTY exceeded ${TIMEOUT_MS}ms: ${JSON.stringify({
            timings,
            phase: sentExit ? "exit" : resized ? "resize" : "initial",
            screen: model.snapshot(),
          })}`,
        ),
      );
    }, TIMEOUT_MS);
    terminal.onData((chunk) => {
      output += chunk;
      model.replay(chunk);
      const visible = model.snapshot().join("\n");
      if (!resized && visible.includes("80 columns")) {
        resized = true;
        timings.initialMs = performance.now() - started;
        initialScreen = model.snapshot();
        terminal.resize(40, 16);
        model.resize(40, 16);
        resizeEraseCount = model.screenEraseCount;
      } else if (resized && !sentExit && visible.includes("40 columns")) {
        sentExit = true;
        timings.resizeMs = performance.now() - started;
        // Ctrl-C is the terminal-native interrupt route. A printable `q`
        // would be delivered to whichever input currently owns focus.
        terminal.write("\u0003");
      }
    });
    terminal.onExit(({ exitCode, signal }) => {
      clearTimeout(timeout);
      if (exitCode !== 0 || signal !== 0) {
        reject(
          new Error(`showcase PTY exited with code ${String(exitCode)} signal ${String(signal)}`),
        );
        return;
      }
      assert.ok(
        model.screenEraseCount - resizeEraseCount <= 1,
        "PTY resize emitted more than one full-screen clear",
      );
      timings.exitMs = performance.now() - started;
      resolve({ initialScreen, output, screen: model.finalSnapshot(), timings });
    });
  });
}
