import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import process from "node:process";
import { after, test } from "node:test";
import { isSuccessfulConptyExit } from "./packed-conpty-exit.mjs";
import {
  DRAG_PTY_SCRIPT,
  DRAG_PYTHON,
  POSIX_PLATFORMS,
  cleanupPtySkipReason,
} from "./python-owner.mjs";
import { registerPythonOwnerTests } from "./python-owner-cases.mjs";
import { createTerminalModel } from "../../../../showcase/test/terminal-model.mjs";
import {
  cleanupNodePty,
  loadDarwinNodePty,
  loadGuardedNodePty as loadIsolatedNodePty,
} from "./node-pty-test-helper.mjs";
import {
  completedFrameVisible,
  createPtyResizePipe,
  createPtyResizeWriter,
  expectAnsiVisibleText,
} from "./pty-resize-sync.mjs";
import { renderTerminalOutput, renderTerminalFrame } from "./pty-terminal-frame.mjs";
import {
  FRAME_MODEL_FIXTURES,
  FRAME_MODEL_VALID_FIXTURES,
  CONPTY_EXIT_FIXTURES,
} from "./pty-frame-fixtures.mjs";
import {
  detectPtyPrimitive,
  expectPtyAvailable,
  scriptPtyAvailable,
  unsupportedReason,
  runtimeSupported,
} from "./pty-primitive.mjs";
import {
  PTY_ROOT,
  DEMO,
  DRAG_APP,
  PHYSICAL_RESIZE_APP,
  DRAG_PUBLIC_CONSUMER,
  ALT_SCREEN_SETUP,
  ALT_SCREEN_TEARDOWN,
  CURSOR_HIDE,
  CURSOR_SHOW,
  FRAME_END,
  TIMEOUT_MS,
  NODE_PTY_PROBE_OUTPUT,
} from "./pty-constants.mjs";
import {
  countOccurrences,
  runWithExpect,
  runWithScript,
  once,
  completePtyPromise,
  stripTerminalBytes,
  writeScenarioInput,
  shellWord,
} from "./pty-script-runner.mjs";
const SCENARIOS = Object.freeze([
  Object.freeze({ name: "q", input: "q", mode: "q" }),
  Object.freeze({ name: "Ctrl-C", input: "\u0003", mode: "ctrl-c" }),
  Object.freeze({ name: "EOF", input: "\u0004", mode: "eof" }),
  Object.freeze({
    name: "split-byte arrow input",
    inputChunks: ["\u001b", "[", "A"],
    mode: "split",
  }),
  Object.freeze({
    name: "split-byte probe reply",
    inputChunks: ["\u001b", "]1;ok", "\u0007"],
    mode: "probe",
  }),
  Object.freeze({ name: "Ctrl-Z teardown", input: "\u001a", mode: "suspend" }),
  Object.freeze({ name: "job-control suspend/resume", input: "\u0003", mode: "job-control" }),
]);
// The EOF app keeps the terminal cooked, which turns Enter into a line feed (Ctrl+J). Ctrl+V keeps
// the next byte as it is, and Ctrl+D hands over the line without ending the input.
const COOKED_ENTER = "\u0016\r\u0004";
const AMBIENT_ROUTE = readAmbientRoute();
const MOUSE_SETUP = "\u001b[?1003h";
const MOUSE_EXTENDED_SETUP = "\u001b[?1006h";
const MOUSE_TEARDOWN = "\u001b[?1003l";
const MOUSE_EXTENDED_TEARDOWN = "\u001b[?1006l";
const BRACKETED_PASTE_SETUP = "\u001b[?2004h";
const BRACKETED_PASTE_TEARDOWN = "\u001b[?2004l";

for (const fixture of CONPTY_EXIT_FIXTURES) {
  void test(`packed ConPTY exit predicate handles ${fixture.name}`, () => {
    assert.equal(isSuccessfulConptyExit(fixture.exitCode, fixture.signal), fixture.expected);
  });
}

for (const fixture of FRAME_MODEL_FIXTURES) {
  void test(`frame model rejects ${fixture.name}`, () => {
    assert.throws(
      () => renderTerminalFrame(fixture.value, fixture.viewport),
      new RegExp(`terminal ${fixture.reason} is outside active viewport`, "u"),
    );
  });
}

for (const fixture of FRAME_MODEL_VALID_FIXTURES) {
  void test(`frame model accepts ${fixture.name}`, () => {
    const frame = renderTerminalFrame(fixture.value, fixture.viewport);
    assert.equal(frame.observed.writes.count, 1);
    assert.equal(frame.observed.writes.minColumn, fixture.viewport.columns - 1);
    assert.equal(
      frame.observed.writes.maxColumn,
      fixture.viewport.columns - 1 + fixture.expectedWidth - 1,
    );
  });
}

void test("frame model records cursor and write extents separately from viewport storage", () => {
  const frame = renderTerminalFrame("\u001b[3;5Hok", { columns: 52, rows: 14 });
  assert.deepEqual(frame.observed.cursor, {
    count: 2,
    minRow: 0,
    minColumn: 0,
    maxRow: 2,
    maxColumn: 4,
  });
  assert.deepEqual(frame.observed.writes, {
    count: 2,
    minRow: 2,
    minColumn: 4,
    maxRow: 2,
    maxColumn: 5,
  });
  assert.equal(frame.screen[2].slice(4, 6), "ok");
});

registerPythonOwnerTests();

const supportedRuntime = runtimeSupported();
const nodePty = supportedRuntime ? await loadNodePty() : null;
after(() => cleanupNodePty());
void test(
  "cleans failed isolated macOS node-pty copies without changing installed permissions",
  {
    skip:
      process.platform === "darwin" && process.arch === "arm64"
        ? undefined
        : "skipped: injected copy failure requires Darwin arm64",
  },
  async () => {
    const sourcePackage = dirname(dirname(createRequire(import.meta.url).resolve("node-pty")));
    const originalHelper = join(sourcePackage, "prebuilds", "darwin-arm64", "spawn-helper");
    const originalMode = statSync(originalHelper).mode & 0o777;
    assert.equal(originalMode, 0o644);
    let copyDirectory;
    await assert.rejects(
      loadDarwinNodePty(async (source, destination, options) => {
        copyDirectory = dirname(destination);
        await cp(source, destination, options);
        throw new Error("injected node-pty copy failure");
      }),
      /Could not prepare isolated node-pty for macOS arm64/u,
    );
    assert.notEqual(copyDirectory, undefined);
    assert.equal(existsSync(copyDirectory), false);
    assert.equal(statSync(originalHelper).mode & 0o777, originalMode);
  },
);
const primitive = supportedRuntime ? (nodePty === null ? detectPtyPrimitive() : "node-pty") : null;
const skipReason = supportedRuntime
  ? primitive === null
    ? unsupportedReason()
    : undefined
  : `skipped: Node ${process.versions.node} is outside the supported range (>=22.22.1 <23 || >=24.15.0 <25 || >=26.0.0 <27)`;
const physicalPtyGuardSkipReason =
  supportedRuntime && POSIX_PLATFORMS.has(process.platform) ? undefined : skipReason;
const fallbackPtyRunners = [
  ...(expectPtyAvailable()
    ? [(scenario, signal) => runWithExpect(scenario, undefined, signal)]
    : []),
  ...(scriptPtyAvailable()
    ? [(scenario, signal) => runWithScript(scenario, undefined, signal)]
    : []),
];
const fallbackPtySkipReason =
  physicalPtyGuardSkipReason ??
  (fallbackPtyRunners.length === 0
    ? "skipped: no isolated POSIX PTY fallback is available"
    : undefined);
const nodePtySkipReason =
  physicalPtyGuardSkipReason ??
  (nodePty === null ? "skipped: node-pty cannot allocate a local PTY" : undefined);
const dragPtySkipReason = physicalPtyGuardSkipReason ?? cleanupPtySkipReason;
const FIRST_FRAME_VIEWPORT = Object.freeze({ columns: 120, rows: 40 });
const RESIZED_VIEWPORT = Object.freeze({ columns: 20, rows: 30 });

void test(
  "requires a usable PTY primitive on supported POSIX runtimes",
  { skip: physicalPtyGuardSkipReason },
  () => {
    assert.notEqual(
      primitive,
      null,
      "no usable node-pty, expect, or script primitive is installed",
    );
  },
);

void test("requires node-pty for job-control PTY coverage", { skip: nodePtySkipReason }, () => {
  assert.notEqual(nodePty, null, "node-pty is required for job-control PTY coverage");
});

void test(
  "asserts keyboard and primary SGR pointer input in a real PTY",
  { skip: nodePtySkipReason },
  async (t) => {
    const result = await runPointerInteractionSmoke(nodePty, t.signal);
    assert.equal(result.error, undefined, errorMessage(result));
    assert.equal(result.status, 0, result.stdout);
    assert.equal(result.keyboardAcknowledged, true, "keyboard Enter did not activate pty.ack");
    const visible = terminalVisible(result.stdout);
    assert.match(visible, /keyboard enter/u);
    assert.match(visible, /input pointer/u);
    assert.match(visible, /viewport 20x24/u);
    assert.ok(result.stdout.includes(MOUSE_EXTENDED_SETUP), "SGR mouse reporting was not enabled");
    assertBalancedTerminalModes(result.stdout);
    assert.match(result.stdout, /SYTUI_PTY_MODES_RESTORED:yes(?:\r?\n|$)/u);
  },
);

void test(
  "public drag/drop reports invalid and valid targets, keyboard parity, public resize-route cancel, and restoration",
  { skip: dragPtySkipReason },
  () => {
    for (const columns of [20, 80]) {
      const result = spawnSync(
        DRAG_PYTHON,
        [DRAG_PTY_SCRIPT, process.execPath, DRAG_APP, String(columns), DRAG_PUBLIC_CONSUMER],
        { cwd: PTY_ROOT, encoding: "utf8", timeout: TIMEOUT_MS },
      );
      assert.equal(
        result.error,
        undefined,
        `${columns}-column drag PTY could not run: ${result.error?.message ?? "unknown error"}`,
      );
      assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
      assert.match(result.stdout, new RegExp(`at ${columns} columns: PASS`, "u"));
    }
  },
);

void test(
  "physical PTY resize cancels async drag, publishes the viewport, and remains usable",
  { skip: dragPtySkipReason },
  () => {
    const result = spawnSync(
      DRAG_PYTHON,
      [
        DRAG_PTY_SCRIPT,
        process.execPath,
        PHYSICAL_RESIZE_APP,
        "20",
        DRAG_PUBLIC_CONSUMER,
        "physical",
      ],
      { cwd: PTY_ROOT, encoding: "utf8", timeout: TIMEOUT_MS },
    );
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /physical 20x24 to 19x24: PASS/u);
  },
);

for (const scenario of SCENARIOS) {
  void test(
    `public SyTUI facade survives ${scenario.name}, resize, first frame, and restoration`,
    {
      skip: scenarioSkipReason(scenario),
    },
    async (t) => {
      assertPtyResult(scenario, await runSelectedPrimitive(scenario, t.signal));
    },
  );
}

void test(
  "isolated PTY fallback synchronizes repeated viewport changes with completed frames",
  {
    skip: fallbackPtySkipReason,
  },
  async (t) => {
    const scenario = SCENARIOS[0];
    assert.notEqual(scenario, undefined);
    for (const fallback of fallbackPtyRunners) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const result = await fallback(scenario, t.signal);
        assertPtyResult(scenario, result);
      }
    }
  },
);

void test("Expect text matching stops at synchronized frame boundaries", () => {
  const pattern = expectAnsiVisibleText("viewport");
  const matchesViewport = new RegExp(pattern, "u");
  assert.equal(matchesViewport.test(`view${FRAME_END}port`), false);
  assert.equal(matchesViewport.test(`v\u001b[3;4Hi\u001b[0;31mewport`), true);
  if (!expectPtyAvailable()) return;

  const expectProbeScript = [
    "set timeout -1",
    "log_user 0",
    "spawn sh -c {printf 'view\\033[?2026lport'}",
    `expect { -re {${pattern}} { exit 1 } eof { exit 0 } }`,
  ].join("\n");
  const result = spawnSync("expect", ["-c", expectProbeScript], {
    encoding: "utf8",
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr);
});

void test("PTY phase matching cannot assemble visible text across completed frames", () => {
  const splitViewport = `view${FRAME_END}port${FRAME_END}`;
  assert.doesNotMatch(
    completedFrameVisible(splitViewport, FRAME_END, terminalVisible),
    /viewport/u,
  );
  const ansiViewport = `v\u001b[3;4Hi\u001b[0;31mewport${FRAME_END}`;
  assert.match(completedFrameVisible(ansiViewport, FRAME_END, terminalVisible), /viewport/u);
});

void test(
  "FIFO resize handshake waits for a reader and completes both viewport frames",
  {
    skip:
      physicalPtyGuardSkipReason ??
      (!expectPtyAvailable()
        ? "skipped: Expect is unavailable for FIFO PTY verification"
        : undefined),
  },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-pty-fifo-"));
    const resizePipe = createPtyResizePipe(directory);
    const resizeWriter = createPtyResizeWriter(resizePipe);
    try {
      const scenario = SCENARIOS[0];
      assert.notEqual(scenario, undefined);
      assertPtyResult(scenario, await runWithExpect(scenario, resizePipe, t.signal));
    } finally {
      resizeWriter.destroy();
      rmSync(directory, { force: true, recursive: true });
    }
  },
);

void test(
  "script PTY startup failure closes its nonblocking resize FIFO without killing the child",
  { skip: physicalPtyGuardSkipReason },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-pty-startup-failure-"));
    const scriptExecutable = join(directory, "exit-before-reader");
    writeFileSync(scriptExecutable, "#!/bin/sh\nexit 23\n", { mode: 0o755 });
    try {
      const scenario = SCENARIOS[0];
      assert.notEqual(scenario, undefined);
      const result = await runWithScript(scenario, scriptExecutable, t.signal);
      assert.equal(result.status, 23);
      assert.equal(result.signal, null);
      assert.match(result.error?.message ?? "", /stopped during first-frame/u);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  },
);

void test(
  "renders the first public PTY frame at its non-default dimensions",
  { skip: nodePtySkipReason },
  async (t) => {
    const result = await runInitialDimensionSmoke(nodePty, t.signal);
    assert.equal(result.error, undefined, errorMessage(result));
    assert.equal(result.status, 0, result.stdout);

    const firstText = result.firstFrame.join("\n");
    assert.match(firstText, /sytui pty smoke/u);
    assert.match(firstText, /keyboard waiting/u);
    assert.match(firstText, /resize waiting/u);
    assert.match(firstText, /viewport 120x40/u);
    assertFrameDimensions(result.firstFrameModel, FIRST_FRAME_VIEWPORT, "first");

    const resizedText = result.resizedFrame.join("\n");
    assert.match(resizedText, /input waiting/u);
    assert.match(resizedText, /resize 20x30/u);
    assert.match(resizedText, /viewport 20x30/u);
    assertFrameDimensions(result.resizedFrameModel, RESIZED_VIEWPORT, "resized");

    assertBalancedTerminalModes(result.stdout);
    assert.match(result.stdout, /SYTUI_PTY_MODES_RESTORED:yes(?:\r?\n|$)/u);
  },
);

function runSelectedPrimitive(scenario, signal) {
  if (primitive === "node-pty") return runWithNodePty(nodePty, scenario, signal);
  if (primitive === "expect") return runWithExpect(scenario, undefined, signal);
  return runWithScript(scenario, undefined, signal);
}

function runInitialDimensionSmoke(module, abort) {
  return new Promise((resolve) => {
    const command = [
      "before=$(stty -g)",
      `${shellWord(process.execPath)} ${shellWord(DEMO)}`,
      "status=$?",
      "after=$(stty -g)",
      "if [ \"$before\" = \"$after\" ]; then printf 'SYTUI_PTY_MODES_RESTORED:yes\\n'; else printf 'SYTUI_PTY_MODES_RESTORED:no\\n'; fi",
      'exit "$status"',
    ].join("; ");
    const terminal = module.spawn("sh", ["-c", command], {
      cols: FIRST_FRAME_VIEWPORT.columns,
      cwd: PTY_ROOT,
      env: { ...process.env, COLORTERM: "", NO_COLOR: "", TERM: "xterm-256color" },
      name: "xterm-256color",
      rows: FIRST_FRAME_VIEWPORT.rows,
    });
    let output = "";
    let phase = "first-frame";
    let firstFrame;
    let firstFrameModel;
    let resizedFrame;
    let resizedFrameModel;
    const completedFrames = [];
    let frameStart = 0;
    let frameSearch = 0;
    let processedFrames = 0;
    let resizeBoundary = -1;
    let resizedViewportFrames = 0;
    let frameViewport;
    let renderViewport;
    const actualInitialViewport = Object.freeze({ columns: terminal.cols, rows: terminal.rows });
    assert.deepEqual(actualInitialViewport, FIRST_FRAME_VIEWPORT);
    frameViewport = actualInitialViewport;
    renderViewport = actualInitialViewport;
    let settled = false;
    let resizeTimer;
    abort.addEventListener("abort", () => terminal.kill());
    const settle = (result) => {
      if (settled) return;
      settled = true;
      if (resizeTimer !== undefined) clearImmediate(resizeTimer);
      resolve({
        ...result,
        firstFrame: firstFrame ?? [],
        firstFrameModel,
        resizedFrame: resizedFrame ?? [],
        resizedFrameModel,
        stderr: "",
        stdout: output,
      });
    };
    const fail = (cause) => {
      terminal.kill();
      settle({ error: cause instanceof Error ? cause : new Error(String(cause)) });
    };
    terminal.onData((chunk) => {
      output += chunk;
      try {
        while (true) {
          const end = output.indexOf(FRAME_END, frameSearch);
          if (end < 0) break;
          const segment = output.slice(frameStart, end + FRAME_END.length);
          completedFrames.push({
            start: frameStart,
            frame: renderTerminalFrame(segment, frameViewport),
          });
          frameStart = end + FRAME_END.length;
          frameSearch = frameStart;
          frameViewport = renderViewport;
        }
        while (processedFrames < completedFrames.length) {
          const completed = completedFrames[processedFrames];
          processedFrames += 1;
          const { frame } = completed;
          const screen = frame.screen;
          if (phase === "first-frame") {
            firstFrameModel = frame;
            firstFrame = screen;
            assertFrameDimensions(frame, FIRST_FRAME_VIEWPORT, "first");
            const firstText = screen.join("\n");
            assert.match(firstText, /viewport 120x40/u);
            assert.doesNotMatch(firstText, /viewport 80x24/u);
            phase = "checking-startup";
            resizeTimer = setImmediate(() => {
              resizeTimer = undefined;
              if (phase !== "checking-startup") return;
              assert.equal(
                completedFrames.length,
                1,
                "startup emitted an additional frame before the explicit resize",
              );
              assert.doesNotMatch(firstText, /resize 120x40/u);
              resizeBoundary = output.length;
              phase = "resized";
              terminal.resize(RESIZED_VIEWPORT.columns, RESIZED_VIEWPORT.rows);
              renderViewport = Object.freeze({ columns: terminal.cols, rows: terminal.rows });
              if (frameStart === output.length) frameViewport = renderViewport;
            });
          } else if (phase === "checking-startup") {
            throw new Error("startup emitted an additional frame before the explicit resize");
          } else if (phase === "resized") {
            if (completed.start < resizeBoundary) {
              throw new Error("startup frame completed after the explicit resize boundary");
            }
            const frameText = screen.join("\n");
            if (frameText.includes("viewport 120x40") || frameText.includes("resize 120x40")) {
              throw new Error("stale startup dimensions were replayed after the resize boundary");
            }
            if (!frameText.includes("viewport 20x30")) continue;
            resizedViewportFrames += 1;
            if (resizedViewportFrames !== 1) {
              throw new Error("physical PTY resize emitted more than one resized frame");
            }
            resizedFrameModel = frame;
            resizedFrame = screen;
            assertFrameDimensions(frame, RESIZED_VIEWPORT, "resized");
            phase = "closing";
            terminal.write("q");
          }
        }
      } catch (cause) {
        fail(cause);
      }
    });
    terminal.onExit(({ exitCode, signal }) => {
      if (exitCode !== 0 || signal !== 0) {
        settle({
          error: new Error(
            `initial-dimension PTY exited with code ${String(exitCode)} signal ${String(signal)}`,
          ),
        });
        return;
      }
      if (phase !== "closing") {
        settle({ error: new Error(`initial-dimension PTY stopped during ${phase}`) });
        return;
      }
      settle({ signal, status: exitCode });
    });
  });
}

function runPointerInteractionSmoke(module, abort) {
  return new Promise((resolve) => {
    const command = [
      "stty cols 20 rows 24",
      "before=$(stty -g)",
      `${shellWord(process.execPath)} ${shellWord(DEMO)}`,
      "status=$?",
      "after=$(stty -g)",
      "if [ \"$before\" = \"$after\" ]; then printf 'SYTUI_PTY_MODES_RESTORED:yes\\n'; else printf 'SYTUI_PTY_MODES_RESTORED:no\\n'; fi",
      'exit "$status"',
    ].join("; ");
    const terminal = module.spawn("sh", ["-c", command], {
      cols: 20,
      cwd: PTY_ROOT,
      env: {
        ...process.env,
        COLORTERM: "truecolor",
        NO_COLOR: "",
        SSH_TTY: "",
        STY: "",
        TERM: "xterm-256color",
        TMUX: "",
        ZELLIJ: "",
      },
      name: "xterm-256color",
      rows: 24,
    });
    let output = "";
    let phase = "initial";
    let settled = false;
    let keyboardAcknowledged = false;
    const screen = createTerminalModel(20, 24);
    abort.addEventListener("abort", () => terminal.kill());
    const settle = (result) => {
      if (settled) return;
      settled = true;
      completePtyPromise(resolve, { ...result, keyboardAcknowledged, stderr: "", stdout: output });
    };
    terminal.onData((chunk) => {
      output += chunk;
      screen.replay(chunk);
      const visible = screen.snapshot().join("\n");
      if (phase === "initial" && visible.includes("viewport 20x24")) {
        phase = "keyboard";
        terminal.write("\r");
      } else if (phase === "keyboard" && visible.includes("input keyboard")) {
        keyboardAcknowledged = true;
        phase = "pointer";
        terminal.write("\u001b[<0;5;7M\u001b[<0;5;7m");
      } else if (phase === "pointer" && visible.includes("input pointer")) {
        phase = "closing";
        terminal.write("q");
      }
    });
    terminal.onExit(({ exitCode, signal }) => {
      if (phase !== "closing") {
        settle({
          error: new Error(`pointer PTY stopped during ${phase}`),
          status: exitCode,
          signal,
        });
        return;
      }
      settle({ status: exitCode, signal });
    });
  });
}

function assertFrameDimensions(frame, expected, label) {
  assert.notEqual(frame, undefined, `${label} PTY frame was not observed`);
  assert.deepEqual(frame.viewport, expected, `${label} PTY frame has the wrong viewport`);
  assertObservedExtent(frame.observed.cursor, expected, `${label} cursor`);
  assertObservedExtent(frame.observed.writes, expected, `${label} writes`);
}

function assertObservedExtent(extent, expected, label) {
  if (extent.count === 0) return;
  assert.ok(extent.minRow >= 0, `${label} extent starts above the active viewport`);
  assert.ok(extent.minColumn >= 0, `${label} extent starts before the active viewport`);
  assert.ok(extent.maxRow < expected.rows, `${label} extent exceeds the active viewport rows`);
  assert.ok(
    extent.maxColumn < expected.columns,
    `${label} extent exceeds the active viewport columns`,
  );
}

function assertBalancedTerminalModes(output) {
  for (const [setup, teardown] of [
    [ALT_SCREEN_SETUP, ALT_SCREEN_TEARDOWN],
    [CURSOR_HIDE, CURSOR_SHOW],
    [MOUSE_SETUP, MOUSE_TEARDOWN],
    [MOUSE_EXTENDED_SETUP, MOUSE_EXTENDED_TEARDOWN],
    [BRACKETED_PASTE_SETUP, BRACKETED_PASTE_TEARDOWN],
  ]) {
    const lastSetup = output.lastIndexOf(setup);
    assert.notEqual(lastSetup, -1, `terminal mode ${JSON.stringify(setup)} was not enabled`);
    assert.ok(
      output.lastIndexOf(teardown) > lastSetup,
      `terminal mode ${JSON.stringify(setup)} was not restored after its final setup`,
    );
  }
}

function scenarioSkipReason(scenario) {
  if (skipReason !== undefined) return skipReason;
  if (scenario.mode === "job-control" && primitive !== "node-pty") {
    return "skipped: job-control PTY coverage requires node-pty";
  }
  return undefined;
}

function assertPtyResult(scenario, result) {
  const output = `${result.stdout}\n${result.stderr}`;
  const visible = terminalVisible(output);
  assert.equal(result.error, undefined, errorMessage(result));
  assert.equal(result.status, 0, output);

  assert.match(visible, /sytui pty smoke/u);
  assert.match(visible, /keyboard enter/u);
  assert.match(visible, /input keyboard/u);
  assert.match(visible, /viewport 80x24/u);
  assert.match(visible, /resize 40x8/u);
  assert.match(visible, /resize 20x30/u);
  assert.match(visible, /viewport 20x30/u);
  assert.ok((visible.match(/enter/gu)?.length ?? 0) >= 2, "input action did not reach the app");
  assert.match(
    output,
    new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-9;]*48;5;[0-9]+m {2}`, "u"),
    "card padding was not background-filled",
  );
  assert.ok(output.includes(ALT_SCREEN_SETUP), "missing alternate-screen setup");
  const setupSequences = [CURSOR_HIDE];
  const teardownSequences = [CURSOR_SHOW, ALT_SCREEN_TEARDOWN];
  if (AMBIENT_ROUTE === null) {
    setupSequences.push(MOUSE_SETUP, MOUSE_EXTENDED_SETUP, BRACKETED_PASTE_SETUP);
    teardownSequences.push(BRACKETED_PASTE_TEARDOWN, MOUSE_EXTENDED_TEARDOWN, MOUSE_TEARDOWN);
  }
  for (const sequence of setupSequences) {
    assert.ok(output.includes(sequence), `missing setup sequence ${JSON.stringify(sequence)}`);
  }
  for (const sequence of teardownSequences) {
    assert.ok(output.includes(sequence), `missing teardown sequence ${JSON.stringify(sequence)}`);
  }
  if (AMBIENT_ROUTE !== null) {
    for (const sequence of [
      MOUSE_SETUP,
      MOUSE_EXTENDED_SETUP,
      MOUSE_TEARDOWN,
      MOUSE_EXTENDED_TEARDOWN,
      BRACKETED_PASTE_SETUP,
      BRACKETED_PASTE_TEARDOWN,
    ]) {
      assert.equal(
        output.includes(sequence),
        false,
        `route ${AMBIENT_ROUTE} unexpectedly enabled mouse capture`,
      );
    }
  }
  assert.ok(
    output.indexOf(ALT_SCREEN_SETUP) < output.lastIndexOf(ALT_SCREEN_TEARDOWN),
    "alternate-screen teardown preceded setup",
  );
  if (scenario.mode === "job-control") {
    assert.ok(
      countOccurrences(output, ALT_SCREEN_SETUP) >= 2,
      "job-control resume did not reacquire alternate screen",
    );
  }
}

function errorMessage(result) {
  return result.error?.message ?? "PTY process failed";
}

function terminalVisible(value) {
  return `${stripTerminalBytes(value)}\n${renderTerminalOutput(value)}`;
}

function readAmbientRoute() {
  if (typeof process.env.TMUX === "string" && process.env.TMUX.length > 0) return "tmux";
  if (typeof process.env.ZELLIJ === "string" && process.env.ZELLIJ.length > 0) return "zellij";
  if (typeof process.env.STY === "string" && process.env.STY.length > 0) return "screen";
  if (typeof process.env.SSH_TTY === "string" && process.env.SSH_TTY.length > 0) return "ssh";
  return null;
}

async function loadNodePty() {
  if (!POSIX_PLATFORMS.has(process.platform)) return null;
  const module = await loadIsolatedNodePty();
  if (module === null) return null;
  try {
    const probe = module.spawn(
      process.execPath,
      ["-e", `process.stdout.write(${JSON.stringify(NODE_PTY_PROBE_OUTPUT)})`],
      {
        cols: 1,
        env: { ...process.env, COLORTERM: "", NO_COLOR: "", TERM: "xterm-256color" },
        name: "xterm-256color",
        rows: 1,
      },
    );
    const usable = await new Promise((resolve) => {
      let output = "";
      let exited = false;
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        if (!value && !exited) probe.kill();
        resolve(value);
      };
      probe.onData((chunk) => {
        output += chunk;
        if (exited && output.includes(NODE_PTY_PROBE_OUTPUT)) finish(true);
      });
      probe.onExit(() => {
        exited = true;
        if (output.includes(NODE_PTY_PROBE_OUTPUT)) finish(true);
      });
    });
    return usable ? module : null;
  } catch {
    return null;
  }
}

function runWithNodePty(module, scenario, abort) {
  return new Promise((resolve) => {
    const terminal = module.spawn(
      process.execPath,
      [DEMO, ...(scenario.mode === "q" ? [] : [`--${scenario.mode}`])],
      {
        cols: 80,
        cwd: PTY_ROOT,
        env: { ...process.env, COLORTERM: "", NO_COLOR: "", TERM: "xterm-256color" },
        name: "xterm-256color",
        rows: 24,
      },
    );
    let output = "";
    let phase = "initial";
    let resumeAltBaseline = 0;
    let resumeFrameBaseline = 0;
    let resumeSent = false;
    let stopSent = false;
    let teardownBaseline = 0;
    const screen = createTerminalModel(80, 24);
    let finished = false;
    const settle = once((result) => {
      finished = true;
      completePtyPromise(resolve, { ...result, stderr: "", stdout: output });
    });
    abort.addEventListener("abort", () => {
      finished = true;
      terminal.kill();
    });
    // "ok" from stopApp only says the signal was sent. A SIGCONT discards a SIGTSTP that is still
    // pending (POSIX 2.4.1), so also wait until the app has handed the terminal back.
    const resumeWhenHandedBack = () => {
      if (finished || phase !== "suspended" || !stopSent || resumeSent) return;
      if (countOccurrences(output, ALT_SCREEN_TEARDOWN) === teardownBaseline) return;
      resumeSent = true;
      void terminal.continueApp();
    };
    terminal.onData((chunk) => {
      output += chunk;
      screen.replay(chunk);
      const visible = screen.snapshot().join("\n");
      if (phase === "initial" && visible.includes("viewport 80x24")) {
        phase = "resize";
        terminal.resize(40, 8);
        screen.resize(40, 8);
      } else if (phase === "resize" && visible.includes("viewport 40x8")) {
        phase = "enter";
        terminal.write(scenario.mode === "eof" ? COOKED_ENTER : "\r");
      } else if (phase === "enter" && visible.includes("keyboard enter")) {
        if (scenario.mode === "job-control") {
          resumeAltBaseline = countOccurrences(output, ALT_SCREEN_SETUP);
          resumeFrameBaseline = countOccurrences(output, FRAME_END);
          phase = "suspended";
          teardownBaseline = countOccurrences(output, ALT_SCREEN_TEARDOWN);
          void (async () => {
            await terminal.stopApp();
            stopSent = true;
            resumeWhenHandedBack();
          })();
        } else {
          phase = "second-resize";
          terminal.resize(20, 30);
          screen.resize(20, 30);
        }
      } else if (phase === "second-resize" && visible.includes("viewport 20x30")) {
        phase = "exit";
        writeScenarioInput(terminal, scenario);
      }
      resumeWhenHandedBack();
      if (
        scenario.mode === "job-control" &&
        phase === "suspended" &&
        resumeSent &&
        countOccurrences(output, ALT_SCREEN_SETUP) > resumeAltBaseline
      ) {
        phase = "resumed";
      }
      if (
        scenario.mode === "job-control" &&
        phase === "resumed" &&
        countOccurrences(output, FRAME_END) > resumeFrameBaseline &&
        visible.includes("viewport 40x8")
      ) {
        phase = "second-resize";
        terminal.resize(20, 30);
        screen.resize(20, 30);
      }
    });
    terminal.onExit(({ exitCode, signal }) => {
      const drained = () => {
        if (output.includes(ALT_SCREEN_TEARDOWN)) settle({ signal, status: exitCode });
        else if (!finished) setImmediate(drained);
      };
      drained();
    });
  });
}
