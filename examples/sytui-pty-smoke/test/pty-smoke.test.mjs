import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cp } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { graphemeMetrics, graphemeSegments } from "@sytui/controllers";
import { supportsCanonicalNodeVersion } from "../../../scripts/release-package-contract.mjs";
import { isSuccessfulConptyExit } from "./packed-conpty-exit.mjs";
import { createTerminalModel } from "../../sytui-showcase/test/terminal-model.mjs";
import {
  cleanupNodePty,
  loadDarwinNodePty,
  loadNodePty as loadIsolatedNodePty,
} from "./node-pty-test-helper.mjs";
import {
  completedFrameVisible,
  createPtyResizePipe,
  createPtyResizeWriter,
  expectAnsiVisibleText,
  ptyResizeCommand,
} from "./pty-resize-sync.mjs";

const EXAMPLE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEMO = join(EXAMPLE_ROOT, "dist", "program.js");
const PROGRAM_SOURCE = join(EXAMPLE_ROOT, "src", "program.ts");
const BUILD_CONFIG = join(EXAMPLE_ROOT, "tsconfig.build.json");
const LINT_CONFIG = join(EXAMPLE_ROOT, "tsconfig.oxlint.json");
const PACKAGE_MANIFEST = join(EXAMPLE_ROOT, "package.json");
const SYTUI_MANIFEST = join(EXAMPLE_ROOT, "sytui.manifest.json");
const DRAG_APP = join(EXAMPLE_ROOT, "test", "drag-app.mjs");
const DRAG_PTY_SCRIPT = join(EXAMPLE_ROOT, "test", "drag-pty-smoke.py");
const PHYSICAL_RESIZE_APP = join(EXAMPLE_ROOT, "test", "physical-resize-app.mjs");
const DRAG_PUBLIC_CONSUMER = process.env.SYTUI_PTY_PUBLIC_CONSUMER ?? "";
const DRAG_PYTHON = process.env.PYTHON ?? "python3";
const POSIX_PLATFORMS = new Set(["aix", "darwin", "freebsd", "linux", "openbsd", "sunos"]);
const DRAG_PYTHON_CAPABILITY_CHECK = POSIX_PLATFORMS.has(process.platform)
  ? spawnSync(DRAG_PYTHON, [DRAG_PTY_SCRIPT, "--check-cleanup-support"], { encoding: "utf8" })
  : null;
const PACKED_SMOKE = join(EXAMPLE_ROOT, "test", "packed-install-smoke.mjs");
const PACKED_CONPTY_SMOKE = join(EXAMPLE_ROOT, "test", "packed-conpty-smoke.mjs");
const ANSI_CSI = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-?]*[ -/]*[@-~]`, "gu");
const ALT_SCREEN_SETUP = "\u001b[?1049h";
const ALT_SCREEN_TEARDOWN = "\u001b[?1049l";
const CURSOR_HIDE = "\u001b[?25l";
const CURSOR_SHOW = "\u001b[?25h";
const FRAME_END = "\u001b[?2026l";
const TIMEOUT_MS = 8_000;
const NODE_PTY_PROBE_TIMEOUT_MS = 1_000;
const NODE_PTY_PROBE_OUTPUT = "sytui-pty-probe";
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
const AMBIENT_ROUTE = readAmbientRoute();
const MOUSE_SETUP = "\u001b[?1002h";
const MOUSE_EXTENDED_SETUP = "\u001b[?1006h";
const MOUSE_TEARDOWN = "\u001b[?1002l";
const MOUSE_EXTENDED_TEARDOWN = "\u001b[?1006l";
const BRACKETED_PASTE_SETUP = "\u001b[?2004h";
const BRACKETED_PASTE_TEARDOWN = "\u001b[?2004l";
const FRAME_MODEL_FIXTURES = Object.freeze([
  Object.freeze({
    name: "write overflow",
    viewport: Object.freeze({ columns: 52, rows: 14 }),
    value: `${"A".repeat(52)}B`,
    reason: "write",
  }),
  Object.freeze({
    name: "wide grapheme overflow",
    viewport: Object.freeze({ columns: 52, rows: 14 }),
    value: "\u001b[1;52H界",
    reason: "write",
  }),
  Object.freeze({
    name: "default dimensions are not substituted",
    viewport: Object.freeze({ columns: 52, rows: 14 }),
    value: "\u001b[24;80H",
    reason: "cursor",
  }),
  Object.freeze({
    name: "stale frame dimensions after resize",
    viewport: Object.freeze({ columns: 44, rows: 10 }),
    value: "\u001b[12;1H",
    reason: "cursor",
  }),
]);
const FRAME_MODEL_VALID_FIXTURES = Object.freeze([
  Object.freeze({
    name: "combining grapheme fits the final cell",
    viewport: Object.freeze({ columns: 52, rows: 14 }),
    value: "\u001b[1;52He\u0301",
    expectedWidth: 1,
  }),
]);

const CONPTY_EXIT_FIXTURES = Object.freeze([
  Object.freeze({ name: "absent signal", exitCode: 0, expected: true }),
  Object.freeze({ name: "zero signal", exitCode: 0, signal: 0, expected: true }),
  Object.freeze({ name: "nonzero signal", exitCode: 0, signal: 1, expected: false }),
  Object.freeze({ name: "nonzero exit code", exitCode: 1, expected: false }),
  Object.freeze({
    name: "nonzero exit code and zero signal",
    exitCode: 1,
    signal: 0,
    expected: false,
  }),
]);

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
  : `skipped: Node ${process.versions.node} is outside the supported range (>=22.22.1 <23)`;
const physicalPtyGuardSkipReason =
  supportedRuntime && POSIX_PLATFORMS.has(process.platform) ? undefined : skipReason;
const fallbackPtyRunners = [
  ...(expectPtyAvailable() ? [runWithExpect] : []),
  ...(scriptPtyAvailable() ? [runWithScript] : []),
];
const fallbackPtySkipReason =
  physicalPtyGuardSkipReason ??
  (fallbackPtyRunners.length === 0
    ? "skipped: no isolated POSIX PTY fallback is available"
    : undefined);
const nodePtySkipReason =
  physicalPtyGuardSkipReason ??
  (nodePty === null ? "skipped: node-pty cannot allocate a local PTY" : undefined);
const cleanupCapabilityGuardSkipReason = !POSIX_PLATFORMS.has(process.platform)
  ? "skipped: cleanup capability guard requires POSIX"
  : DRAG_PYTHON_CAPABILITY_CHECK === null ||
      DRAG_PYTHON_CAPABILITY_CHECK.error !== undefined ||
      DRAG_PYTHON_CAPABILITY_CHECK.status === null
    ? `skipped: ${DRAG_PYTHON} could not run the cleanup capability probe`
    : undefined;
const cleanupPtySkipReason = !POSIX_PLATFORMS.has(process.platform)
  ? "skipped: owned PTY cleanup requires POSIX"
  : DRAG_PYTHON_CAPABILITY_CHECK === null ||
      DRAG_PYTHON_CAPABILITY_CHECK.error !== undefined ||
      DRAG_PYTHON_CAPABILITY_CHECK.status === null
    ? `skipped: ${DRAG_PYTHON} could not run the cleanup capability probe`
    : DRAG_PYTHON_CAPABILITY_CHECK.status !== 0
      ? `skipped: ${DRAG_PYTHON_CAPABILITY_CHECK.stderr.trim() || "Python cleanup capabilities are unavailable; set PYTHON to a compatible interpreter"}`
      : undefined;
const dragPtySkipReason = physicalPtyGuardSkipReason ?? cleanupPtySkipReason;
const FIRST_FRAME_VIEWPORT = Object.freeze({ columns: 120, rows: 40 });
const RESIZED_VIEWPORT = Object.freeze({ columns: 20, rows: 30 });

void test("keeps the PTY consumer on the supported facade boundary", () => {
  const manifest = JSON.parse(readFileSync(PACKAGE_MANIFEST, "utf8"));
  const sytuiManifest = JSON.parse(readFileSync(SYTUI_MANIFEST, "utf8"));
  assert.deepEqual(sytuiManifest.publicImports, ["sytui", "sytui/ui"]);
  assert.equal(Object.hasOwn(sytuiManifest, "artifactDigest"), false);
  assert.deepEqual(manifest.peerDependencies, { sytui: "0.0.0" });
  assert.deepEqual(manifest.files, ["dist", "README.md", "sytui.manifest.json"]);
  assert.equal(manifest.scripts["pack:install"], "node test/packed-install-smoke.mjs");
  assert.equal(manifest.scripts["pack:install:node"], "node test/packed-install-smoke.mjs node");
  assert.equal(manifest.scripts["pack:install:bun"], "bun test/packed-install-smoke.mjs bun");
  assert.equal(manifest.scripts["pack:conpty:node"], "node test/packed-conpty-smoke.mjs node");
  assert.equal(manifest.scripts["pack:conpty:bun"], "bun test/packed-conpty-smoke.mjs bun");
  assert.equal(
    manifest.scripts["test:node"],
    "npm run build && node --test test/pty-smoke.test.mjs",
  );
  assert.equal(manifest.scripts["test:bun"], "npm run build && bun test test/pty-smoke.test.mjs");

  const packedSmoke = readFileSync(PACKED_SMOKE, "utf8");
  assert.match(packedSmoke, /installedProgram/u);
  assert.match(packedSmoke, /nodePty\.spawn/u);
  assert.match(packedSmoke, /runPackedPty/u);
  assert.match(packedSmoke, /readRuntime/u);
  assert.match(packedSmoke, /runtime\.command/u);
  assert.match(packedSmoke, /requestedRuntime === "bun"/u);
  assert.doesNotMatch(packedSmoke, /runWithEof\(process\.execPath/u);
  assert.match(packedSmoke, /SYTUI_PACKED_RAW_RESTORED/u);
  assert.match(packedSmoke, /requires a real POSIX PTY primitive/u);
  assert.match(packedSmoke, /viewport 40x8/u);
  assert.match(packedSmoke, /SYTUI_NATIVE_ARTIFACT_MISSING/u);
  assert.match(packedSmoke, /SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED/u);
  assert.match(packedSmoke, /SYTUI_NATIVE_API_UNSUPPORTED/u);
  assert.match(packedSmoke, /SYTUI_NATIVE_PLATFORM_UNSUPPORTED/u);
  assert.match(packedSmoke, /createApp, createAppSource, runApp/u);
  assert.doesNotMatch(packedSmoke, /createNativeSession/u);

  const conptySmoke = readFileSync(PACKED_CONPTY_SMOKE, "utf8");
  assert.match(conptySmoke, /nodePty\.spawn/u);
  assert.match(conptySmoke, /useConpty: true/u);
  assert.match(conptySmoke, /ComSpec/u);
  assert.match(conptySmoke, /isSuccessfulConptyExit/u);
  assert.match(conptySmoke, /viewport 80x24/u);
  assert.match(conptySmoke, /viewport 40x8/u);
  assert.match(conptySmoke, /GetConsoleMode/u);
  assert.match(conptySmoke, /SYTUI_CONPTY_MODE:/u);
  assert.match(conptySmoke, /SYTUI_CONPTY_CLEANUP:observed/u);

  const source = readFileSync(PROGRAM_SOURCE, "utf8");
  assert.match(source, /from "sytui"/u);
  assert.match(source, /from "sytui[/]ui"/u);
  assert.doesNotMatch(source, /@sytui[/]/u);
  assert.match(source, /createApp\(appOptions\)/u);

  for (const configPath of [BUILD_CONFIG, LINT_CONFIG]) {
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    assert.equal(config.compilerOptions.paths["sytui/ui"][0], "../../packages/sytui/dist/ui.d.ts");
    assert.equal(config.compilerOptions.paths.sytui[0], "../../packages/sytui/dist/index.d.ts");
    assert.doesNotMatch(JSON.stringify(config.compilerOptions.paths), /@sytui[/]/u);
  }

  const compiled = readFileSync(DEMO, "utf8");
  assert.match(compiled, /from "sytui[/]ui"/u);
  assert.doesNotMatch(compiled, /from "@sytui[/]/u);
});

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
  { skip: nodePtySkipReason, timeout: TIMEOUT_MS + 2_000 },
  async () => {
    const result = await runPointerInteractionSmoke(nodePty);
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
  { skip: dragPtySkipReason, timeout: 30_000 },
  () => {
    for (const columns of [20, 80]) {
      const result = spawnSync(
        DRAG_PYTHON,
        [DRAG_PTY_SCRIPT, process.execPath, DRAG_APP, String(columns), DRAG_PUBLIC_CONSUMER],
        { cwd: EXAMPLE_ROOT, encoding: "utf8", timeout: 20_000 },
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
  "drag PTY Python preflight reports unsupported cleanup capabilities with a remedy",
  { skip: cleanupCapabilityGuardSkipReason, timeout: 5_000 },
  () => {
    const check = DRAG_PYTHON_CAPABILITY_CHECK;
    assert.notEqual(check, null);
    if (check === null) {
      throw new Error("cleanup capability probe was unavailable");
    }
    assert.equal(check.error, undefined, check.error?.message);
    assert.notEqual(check.status, null);
    if (check.status === 0) {
      assert.match(check.stdout, /drag PTY cleanup capabilities: PASS/u);
    } else {
      assert.equal(check.status, 2, check.stderr);
      assert.match(check.stderr, /requires .*set PYTHON to a compatible interpreter/u);
    }
  },
);

void test(
  "drag PTY entry paths reject missing waitid before creating processes or descriptors",
  { skip: cleanupCapabilityGuardSkipReason, timeout: 5_000 },
  () => {
    const result = spawnSync(DRAG_PYTHON, [DRAG_PTY_SCRIPT, "--test-capability-guard"], {
      cwd: EXAMPLE_ROOT,
      encoding: "utf8",
      timeout: 3_000,
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /cleanup capability guard: PASS/u);
  },
);

void test(
  "drag PTY cleanup escalates, reaps its owned process group, and closes its descriptor",
  { skip: cleanupPtySkipReason, timeout: 5_000 },
  () => {
    const result = spawnSync(DRAG_PYTHON, [DRAG_PTY_SCRIPT, "--test-cleanup"], {
      cwd: EXAMPLE_ROOT,
      encoding: "utf8",
      timeout: 3_000,
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /owned PTY child cleanup: PASS/u);
  },
);

void test(
  "physical PTY resize cancels async drag, publishes the viewport, and remains usable",
  { skip: dragPtySkipReason, timeout: TIMEOUT_MS + 2_000 },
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
      { cwd: EXAMPLE_ROOT, encoding: "utf8", timeout: 20_000 },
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
      timeout: TIMEOUT_MS + 2_000,
    },
    async () => {
      assertPtyResult(scenario, await runSelectedPrimitive(scenario));
    },
  );
}

void test(
  "isolated PTY fallback synchronizes repeated viewport changes with completed frames",
  {
    skip: fallbackPtySkipReason,
    timeout: TIMEOUT_MS * 3 * fallbackPtyRunners.length + 2_000,
  },
  async () => {
    const scenario = SCENARIOS[0];
    assert.notEqual(scenario, undefined);
    for (const fallback of fallbackPtyRunners) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const result = await fallback(scenario);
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
    "set timeout 1",
    "log_user 0",
    "spawn sh -c {printf 'view\\033[?2026lport'}",
    `expect { -re {${pattern}} { exit 1 } eof { exit 0 } timeout { exit 2 } }`,
  ].join("\n");
  const result = spawnSync("expect", ["-c", expectProbeScript], {
    encoding: "utf8",
    timeout: 2_000,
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
    timeout: TIMEOUT_MS + 2_000,
  },
  () => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-pty-fifo-"));
    const resizePipe = createPtyResizePipe(directory);
    const resizeWriter = createPtyResizeWriter(resizePipe);
    try {
      const scenario = SCENARIOS[0];
      assert.notEqual(scenario, undefined);
      assertPtyResult(scenario, runWithExpect(scenario, resizePipe));
    } finally {
      resizeWriter.destroy();
      rmSync(directory, { force: true, recursive: true });
    }
  },
);

void test(
  "script PTY startup failure closes its nonblocking resize FIFO without killing the child",
  { skip: physicalPtyGuardSkipReason, timeout: 2_000 },
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-pty-startup-failure-"));
    const scriptExecutable = join(directory, "exit-before-reader");
    writeFileSync(scriptExecutable, "#!/bin/sh\nexit 23\n", { mode: 0o755 });
    try {
      const scenario = SCENARIOS[0];
      assert.notEqual(scenario, undefined);
      const result = await runWithScript(scenario, scriptExecutable, 1_000);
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
  { skip: nodePtySkipReason, timeout: TIMEOUT_MS + 2_000 },
  async () => {
    const result = await runInitialDimensionSmoke(nodePty);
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

function runSelectedPrimitive(scenario) {
  if (primitive === "node-pty") return runWithNodePty(nodePty, scenario);
  if (primitive === "expect") return Promise.resolve(runWithExpect(scenario));
  return runWithScript(scenario);
}

function runInitialDimensionSmoke(module) {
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
      cwd: EXAMPLE_ROOT,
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
    const timeout = setTimeout(() => {
      terminal.kill();
      settle({
        error: new Error(`initial-dimension PTY exceeded ${TIMEOUT_MS}ms during ${phase}`),
      });
    }, TIMEOUT_MS);
    const settle = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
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

function runPointerInteractionSmoke(module) {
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
      cwd: EXAMPLE_ROOT,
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
    const timeout = setTimeout(() => {
      terminal.kill();
      settle({ error: new Error(`pointer PTY exceeded ${TIMEOUT_MS}ms during ${phase}`) });
    }, TIMEOUT_MS);
    const settle = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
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
  assert.ok(output.includes("\u001b[0;39;48;5;4m  "), "card padding was not background-filled");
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

function renderTerminalOutput(value, columns = 80, rows = 24) {
  return renderTerminalScreen(value, columns, rows)
    .map((line) => line.trimEnd())
    .join("\n");
}

function renderTerminalFrame(value, viewport) {
  return parseTerminalFrame(value, viewport, true);
}

function renderTerminalScreen(value, columns, rows) {
  return parseTerminalFrame(value, { columns, rows }, false).screen;
}

function parseTerminalFrame(value, viewport, enforceBounds) {
  const { columns, rows } = viewport;
  if (!Number.isSafeInteger(columns) || columns <= 0) {
    throw new Error("terminal viewport columns must be a positive integer");
  }
  if (!Number.isSafeInteger(rows) || rows <= 0) {
    throw new Error("terminal viewport rows must be a positive integer");
  }
  const cells = new Map();
  const cursorExtent = createObservedExtent();
  const writeExtent = createObservedExtent();
  let row = 0;
  let column = 0;
  observeExtent(cursorExtent, row, column);
  let state = "ground";
  let sequence = "";

  const moveCursor = (nextRow, nextColumn, operation = "cursor") => {
    if (enforceBounds) {
      assertViewportCoordinate(operation, nextRow, nextColumn, viewport);
    } else {
      nextRow = Math.max(0, Math.min(rows - 1, nextRow));
      nextColumn = Math.max(0, Math.min(columns - 1, nextColumn));
    }
    row = nextRow;
    column = nextColumn;
    observeExtent(cursorExtent, row, column);
  };

  const writeCharacter = (character, width) => {
    if (enforceBounds) {
      assertViewportSpan("write", row, column, width, viewport);
    } else if (row < 0 || row >= rows || column < 0 || column + width > columns) {
      return;
    }
    let line = cells.get(row);
    if (line === undefined) {
      line = new Map();
      cells.set(row, line);
    }
    line.set(column, character);
    for (let offset = 1; offset < width; offset += 1) line.set(column + offset, "");
    observeExtent(writeExtent, row, column, width);
    column += width;
    if (!enforceBounds) column = Math.min(columns - 1, column);
  };

  const clearScreen = () => cells.clear();
  const clearLine = () => {
    if (row < 0 || row >= rows || column >= columns) return;
    const line = cells.get(row);
    if (line === undefined) return;
    for (let index = column; index < columns; index += 1) line.delete(index);
  };

  for (const { text: character } of graphemeSegments(value)) {
    const code = character.codePointAt(0);
    if (code === undefined) continue;
    if (state === "ground") {
      if (code === 0x1b) {
        state = "escape";
      } else if (code === 0x0d) {
        moveCursor(row, 0);
      } else if (code === 0x0a) {
        moveCursor(row + 1, Math.min(column, columns - 1));
      } else if (code === 0x08) {
        moveCursor(row, Math.max(0, column - 1));
      } else if (code >= 0x20 && code !== 0x7f) {
        writeCharacter(character, terminalGraphemeWidth(character));
      }
      continue;
    }
    if (state === "escape") {
      if (character === "[") {
        state = "csi";
        sequence = "";
      } else if (character === "]") {
        state = "osc";
      } else {
        state = "ground";
      }
      continue;
    }
    if (state === "osc") {
      if (code === 0x07) state = "ground";
      else if (code === 0x1b) state = "osc-escape";
      continue;
    }
    if (state === "osc-escape") {
      state = character === "\\" ? "ground" : "osc";
      continue;
    }
    if (code >= 0x40 && code <= 0x7e) {
      applyCsi(sequence, character, row, column, moveCursor, clearScreen, clearLine);
      state = "ground";
      sequence = "";
    } else {
      sequence += character;
    }
  }
  return {
    viewport: Object.freeze({ columns, rows }),
    screen: renderSparseScreen(cells, columns, rows),
    observed: Object.freeze({
      cursor: finalizeObservedExtent(cursorExtent),
      writes: finalizeObservedExtent(writeExtent),
    }),
  };
}

function renderSparseScreen(cells, columns, rows) {
  return Array.from({ length: rows }, (_, row) => {
    const line = Array(columns).fill(" ");
    for (const [column, character] of cells.get(row) ?? []) line[column] = character;
    return line.join("");
  });
}

function applyCsi(sequence, final, row, column, moveCursor, clearScreen, clearLine) {
  const privateMarker = sequence.startsWith("?") ? "?" : "";
  const parameters = sequence.slice(privateMarker.length).split(";");
  const value = (index, fallback) => {
    const parsed = Number.parseInt(parameters[index] ?? "", 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
  };
  if (final === "H" || final === "f") {
    moveCursor(value(0, 1) - 1, value(1, 1) - 1);
  } else if (final === "G" || final === "`") {
    moveCursor(row, value(0, 1) - 1);
  } else if (final === "d") {
    moveCursor(value(0, 1) - 1, column);
  } else if (final === "C" || final === "a") {
    moveCursor(row, column + value(0, 1));
  } else if (final === "D") {
    moveCursor(row, Math.max(0, column - value(0, 1)));
  } else if (final === "J" && (sequence === "2" || sequence === "3" || sequence === "?2")) {
    clearScreen();
  } else if (final === "K") {
    clearLine();
  }
}

function createObservedExtent() {
  return { count: 0, minRow: null, minColumn: null, maxRow: null, maxColumn: null };
}

function observeExtent(extent, row, column, width = 1) {
  extent.count += 1;
  extent.minRow = extent.minRow === null ? row : Math.min(extent.minRow, row);
  extent.minColumn = extent.minColumn === null ? column : Math.min(extent.minColumn, column);
  extent.maxRow = extent.maxRow === null ? row : Math.max(extent.maxRow, row);
  const lastColumn = column + width - 1;
  extent.maxColumn =
    extent.maxColumn === null ? lastColumn : Math.max(extent.maxColumn, lastColumn);
}

function finalizeObservedExtent(extent) {
  return Object.freeze({ ...extent });
}

function assertViewportCoordinate(operation, row, column, viewport) {
  assertViewportSpan(operation, row, column, 1, viewport);
}

function assertViewportSpan(operation, row, column, width, viewport) {
  if (
    !Number.isSafeInteger(row) ||
    !Number.isSafeInteger(column) ||
    !Number.isSafeInteger(width) ||
    width <= 0 ||
    row < 0 ||
    row >= viewport.rows ||
    column < 0 ||
    column + width > viewport.columns
  ) {
    throw new Error(
      `terminal ${operation} is outside active viewport ${viewport.columns}x${viewport.rows}: ${
        row + 1
      };${column + 1}`,
    );
  }
}

function terminalGraphemeWidth(value) {
  return graphemeMetrics(value).widths[0] ?? 1;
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
        clearTimeout(timeout);
        if (!value && !exited) probe.kill();
        resolve(value);
      };
      const timeout = setTimeout(() => finish(false), NODE_PTY_PROBE_TIMEOUT_MS);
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

function detectPtyPrimitive() {
  if (!POSIX_PLATFORMS.has(process.platform)) return null;
  if (expectPtyAvailable()) return "expect";
  if (scriptPtyAvailable()) return "script";
  return null;
}

function expectPtyAvailable() {
  const result = spawnSync("expect", ["-v"], { encoding: "utf8" });
  return !result.error && result.status === 0;
}

function scriptPtyAvailable() {
  if (!POSIX_PLATFORMS.has(process.platform)) return false;
  const probeArguments =
    process.platform === "linux" ? ["-q", "-c", "true", "/dev/null"] : ["-q", "/dev/null", "true"];
  const result = spawnSync("script", probeArguments, { encoding: "utf8" });
  return !result.error && result.status === 0;
}

function unsupportedReason() {
  if (!POSIX_PLATFORMS.has(process.platform)) {
    return "skipped: real POSIX PTYs are unavailable on this platform";
  }
  return "skipped: neither node-pty, expect, nor script is installed for the POSIX PTY smoke";
}

function runtimeSupported() {
  return (
    typeof process.versions.bun === "string" || supportsCanonicalNodeVersion(process.versions.node)
  );
}

function runWithNodePty(module, scenario) {
  return new Promise((resolve) => {
    const terminal = module.spawn(
      process.execPath,
      [DEMO, ...(scenario.mode === "q" ? [] : [`--${scenario.mode}`])],
      {
        cols: 80,
        cwd: EXAMPLE_ROOT,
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
    let resumeTimer = null;
    const screen = createTerminalModel(80, 24);
    const settle = once((result) => {
      clearPtyTimers(resumeTimer === null ? [timeout] : [timeout, resumeTimer]);
      completePtyPromise(resolve, { ...result, stderr: "", stdout: output });
    });
    const timeout = setTimeout(() => {
      terminal.kill();
      settle({ error: new Error(`node-pty exceeded ${TIMEOUT_MS}ms`) });
    }, TIMEOUT_MS);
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
        terminal.write("\r");
      } else if (phase === "enter" && visible.includes("keyboard enter")) {
        if (scenario.mode === "job-control") {
          phase = "suspend-pending";
          setTimeout(() => {
            if (phase !== "suspend-pending") return;
            resumeAltBaseline = countOccurrences(output, ALT_SCREEN_SETUP);
            resumeFrameBaseline = countOccurrences(output, FRAME_END);
            phase = "suspended";
            sendSignalIfAlive(terminal.pid, "SIGTSTP");
            resumeTimer = setTimeout(() => {
              resumeTimer = null;
              if (phase !== "suspended") return;
              resumeSent = true;
              sendSignalIfAlive(terminal.pid, "SIGCONT");
            }, 200);
          }, 25);
        } else {
          phase = "second-resize";
          terminal.resize(20, 30);
          screen.resize(20, 30);
        }
      } else if (phase === "second-resize" && visible.includes("viewport 20x30")) {
        phase = "exit";
        writeScenarioInput(terminal, scenario);
      }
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
      if (phase === "second-resize" && visible.includes("viewport 20x30")) {
        phase = "exit";
        writeScenarioInput(terminal, scenario);
      }
    });
    terminal.onExit(({ exitCode, signal }) => {
      setTimeout(() => settle({ signal, status: exitCode }), 5);
    });
  });
}

function sendSignalIfAlive(pid, signal) {
  try {
    process.kill(pid, signal);
  } catch (cause) {
    if (cause?.code !== "ESRCH") throw cause;
  }
}

function countOccurrences(value, needle) {
  let count = 0;
  let offset = 0;
  while (true) {
    const index = value.indexOf(needle, offset);
    if (index < 0) return count;
    count += 1;
    offset = index + needle.length;
  }
}

function runWithExpect(scenario, resizePipe) {
  const result = spawnSync("expect", ["-c", expectScript(scenario, resizePipe)], {
    cwd: EXAMPLE_ROOT,
    encoding: "utf8",
    env: { ...process.env, COLORTERM: "", NO_COLOR: "", TERM: "xterm-256color" },
    maxBuffer: 256 * 1024,
    timeout: TIMEOUT_MS,
    killSignal: "SIGKILL",
  });
  return {
    error: result.error,
    status: result.status,
    stderr: result.stderr ?? "",
    stdout: result.stdout ?? "",
  };
}

function runWithScript(scenario, scriptExecutable = "script", timeoutMs = TIMEOUT_MS) {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-pty-smoke-"));
  let resizePipe;
  let resizeWriter;
  try {
    resizePipe = createPtyResizePipe(temporaryDirectory);
    resizeWriter = createPtyResizeWriter(resizePipe);
  } catch (error) {
    rmSync(temporaryDirectory, { force: true, recursive: true });
    return Promise.resolve({ error, signal: null, status: null, stderr: "", stdout: "" });
  }
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(scriptExecutable, scriptArguments(scenario, resizePipe), {
        cwd: EXAMPLE_ROOT,
        env: { ...process.env, COLORTERM: "", NO_COLOR: "", TERM: "xterm-256color" },
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      try {
        resizeWriter.destroy();
      } finally {
        rmSync(temporaryDirectory, { force: true, recursive: true });
      }
      resolve({ error, signal: null, status: null, stderr: "", stdout: "" });
      return;
    }
    let stdout = "";
    let stderr = "";
    let phase = "first-frame";
    let resizeError;
    const screen = createTerminalModel(80, 24);
    const settle = once((result) => {
      clearTimeout(timeout);
      resizeWriter.destroy();
      rmSync(temporaryDirectory, { force: true, recursive: true });
      completePtyPromise(resolve, { ...result, stderr, stdout });
    });
    const writeResize = (value, end = false) => {
      try {
        if (end) resizeWriter.end(value);
        else resizeWriter.write(value);
      } catch (cause) {
        resizeError = cause instanceof Error ? cause : new Error(String(cause));
        child.kill("SIGTERM");
      }
    };
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      settle({ error: new Error(`script PTY exceeded ${timeoutMs}ms`) });
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      screen.replay(chunk);
      const visible = screen.snapshot().join("\n");
      if (phase === "first-frame" && visible.includes("viewport 80x24")) {
        phase = "resize";
        writeResize("40 8\n");
        screen.resize(40, 8);
      } else if (phase === "resize" && visible.includes("viewport 40x8")) {
        phase = "enter";
        writeInput(child, "\r");
      } else if (phase === "enter" && visible.includes("keyboard enter")) {
        phase = "resize-again";
        writeResize("20 30\n", true);
        screen.resize(20, 30);
      } else if (phase === "resize-again" && visible.includes("viewport 20x30")) {
        phase = "exit";
        for (const input of scenarioChunks(scenario)) writeInput(child, input);
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", (error) => settle({ error }));
    child.once("close", (status, signal) => {
      if (resizeError !== undefined) {
        settle({ error: resizeError, status, signal });
        return;
      }
      if (phase !== "exit") {
        settle({ error: new Error(`script PTY stopped during ${phase}`), status, signal });
        return;
      }
      settle({ status, signal });
    });
  });
}

function once(handler) {
  let called = false;
  return (value) => {
    if (called) return;
    called = true;
    handler(value);
  };
}

function completePtyPromise(resolve, result) {
  resolve(result);
}

function clearPtyTimers(timers) {
  for (const timer of timers) clearTimeout(timer);
}

function scriptArguments(scenario, resizePipe) {
  const command = ptyShellCommand(scenario.mode, resizePipe);
  if (process.platform === "linux") return ["-qefc", command, "/dev/null"];
  return ["-q", "/dev/null", "sh", "-c", command];
}

function writeInput(child, input) {
  if (!child.stdin.destroyed) child.stdin.write(input);
}

function expectScript(scenario, resizePipe) {
  const inputCommands = scenarioChunks(scenario).map((chunk) => `send -- "${expectInput(chunk)}"`);
  const appCommand =
    resizePipe === undefined
      ? ptyAppCommand(scenario.mode)
      : ptyShellCommand(scenario.mode, resizePipe);
  const resizeCommand = (columns, rows) =>
    resizePipe === undefined
      ? [`exec stty rows ${rows} columns ${columns} < $spawn_tty`, "exec kill -WINCH $app_pid"]
      : [`exec sh -c ${tclWord(`printf '%s\\n' '${columns} ${rows}' > ${shellWord(resizePipe)}`)}`];
  return [
    "set timeout 7",
    "log_user 1",
    `spawn sh -c ${tclWord(appCommand)}`,
    "set spawn_tty $spawn_out(slave,name)",
    "set app_pid [exp_pid -i $spawn_id]",
    `expect -re {${expectAnsiVisibleText("viewport 80x24")}}`,
    `expect -exact ${tclWord(FRAME_END)}`,
    ...resizeCommand(40, 8),
    `expect -re {${expectAnsiVisibleText("viewport 40x8")}}`,
    `expect -exact ${tclWord(FRAME_END)}`,
    'send -- "\\r"',
    `expect -exact ${tclWord(FRAME_END)}`,
    ...resizeCommand(20, 30),
    `expect -re {${expectAnsiVisibleText("viewport 20x30")}}`,
    `expect -exact ${tclWord(FRAME_END)}`,
    ...inputCommands,
    "expect eof",
    "set status [wait]",
    "exit [lindex $status 3]",
  ].join("\n");
}

function expectInput(input) {
  return [...input]
    .map((character) => {
      if (character === "\u0003") return "\\003";
      if (character === "\u0004") return "\\004";
      if (character === "\u0007") return "\\007";
      if (character === "\u001a") return "\\032";
      if (character === "\u001b") return "\\033";
      if (character === "\\") return "\\\\";
      if (character === '"') return '\\"';
      if (character === "$") return "\\$";
      if (character === "[") return "\\[";
      if (character === "]") return "\\]";
      return character;
    })
    .join("");
}

function ptyShellCommand(mode, resizePipe) {
  return `${ptyResizeCommand(resizePipe, 2)} ${ptyAppCommand(mode)}`;
}

function ptyAppCommand(mode) {
  const commandArguments = [process.execPath, DEMO];
  if (mode !== "q") commandArguments.push(`--${mode}`);
  const command = commandArguments.map(shellWord).join(" ");
  return `exec ${command}`;
}

function stripTerminalBytes(value) {
  return value.replaceAll(ANSI_CSI, "").replaceAll("\r", "");
}

function scenarioChunks(scenario) {
  return scenario.inputChunks ?? [scenario.input];
}

function writeScenarioInput(terminal, scenario) {
  for (const chunk of scenarioChunks(scenario)) terminal.write(chunk);
}

function tclWord(value) {
  return `"${value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("$", "\\$")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]")}"`;
}

function shellWord(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
