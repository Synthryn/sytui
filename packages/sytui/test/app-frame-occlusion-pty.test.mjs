import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import { createTerminalModel } from "../../../examples/sytui-showcase/test/terminal-model.mjs";
import { loadNodePty } from "../../../examples/sytui-pty-smoke/test/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release-package-contract.mjs";

const COLUMNS = 20;
const ROWS = 16;
const TARGET = { column: 1, row: 11 };
const SENTINEL = "SYTUI_SENTINEL";
const MAX_TRANSCRIPT_LENGTH = 128_000;
const TIMEOUT_MS = 20_000;
const OSC_PREFIX = "\u001b]9;sytui-app-frame-occlusion:";
const OSC_SUFFIX = "\u0007";
const CHILD = path.join(import.meta.dirname, "app-frame-occlusion-pty-child.mjs");
const supportedRuntime = supportsCanonicalNodeVersion(process.versions.node);
const supportedPlatform = process.platform === "darwin" && process.arch === "arm64";
const nodePty = await loadNodePty();

if (supportedRuntime && supportedPlatform && nodePty === null) {
  throw new Error("node-pty is required for the supported AppShell PTY probe");
}

const testOptions = Object.freeze({
  skip: !supportedRuntime
    ? "requires supported Node 22 runtime"
    : !supportedPlatform
      ? "requires darwin-arm64 for the native PTY witness"
      : undefined,
  timeout: TIMEOUT_MS + 5_000,
});
const ptyFilter = process.env.SYTUI_TEST_PTY_FILTER;
const ptyTestNames = new Set([
  "app-truecolor",
  "app-NO_COLOR",
  "conditional-truecolor",
  "conditional-NO_COLOR",
  "unknown-cursor",
]);
if (ptyFilter !== undefined && !ptyTestNames.has(ptyFilter)) {
  throw new Error("SYTUI_TEST_PTY_FILTER must identify one known PTY case");
}

for (const profile of [
  {
    name: "truecolor",
    noColor: false,
    colorDepth: "truecolor",
    cellBackground: "truecolor:121722",
    physicalBackground: "truecolor:18,23,34",
  },
  {
    name: "NO_COLOR",
    noColor: true,
    colorDepth: "monochrome",
    cellBackground: "default",
    physicalBackground: "default",
  },
]) {
  test(
    `repaints opaque AppShell overlays on the physical app path (${profile.name})`,
    testOptionsFor("app-" + profile.name),
    async () => {
      const capture = await runProbe(profile.noColor);
      saveEvidence(capture, profile.name);
      const { openReceipt } = capture;
      assert.equal(capture.exitCode, 0);
      assert.equal(capture.signal, 0);
      assert.ok(openReceipt !== null, "open-before-close receipt was not observed");
      assert.ok(capture.closedReceipt !== null, "post-close restoration receipt was not observed");
      assert.ok(capture.rawTranscript.length <= MAX_TRANSCRIPT_LENGTH);
      assert.ok(capture.rawTranscript.includes("SYTUI_PTY_TERMIOS_RESTORED:yes"));
      assert.ok(!capture.rawTranscript.includes("SYTUI_PTY_TERMIOS_RESTORED:no"));

      assert.deepEqual(openReceipt.viewport, { columns: COLUMNS, rows: ROWS });
      assert.deepEqual(openReceipt.target, TARGET);
      assert.equal(openReceipt.state.drawerOpen, true);
      assert.equal(openReceipt.appSnapshot.state, "active");
      assert.deepEqual(openReceipt.styleEnvironment.app, openReceipt.styleEnvironment.component);
      assert.equal(openReceipt.styleEnvironment.app.noColor, profile.noColor);
      assert.equal(openReceipt.styleEnvironment.app.colorDepth, profile.colorDepth);
      assert.equal(openReceipt.routeBinding.cursorEvidence.state, "observed");
      assert.equal(openReceipt.routeBinding.cursorEvidence.source, "environment");
      assert.equal(openReceipt.routeBinding.cursorEvidence.recognition, "confirmed");
      assert.equal(
        openReceipt.routeBinding.nativeHostRoute,
        openReceipt.routeBinding.capabilityRoute,
      );
      assert.equal(
        openReceipt.routeBinding.nativeHostRouteGeneration,
        openReceipt.routeBinding.capabilityRouteGeneration,
      );

      assert.ok(openReceipt.artifactIdentity?.sha256);
      assert.ok(openReceipt.app.initial.transaction);
      assert.ok(openReceipt.app.open.transaction);
      assert.notEqual(openReceipt.app.initial.sceneRevision, openReceipt.app.open.sceneRevision);
      assert.equal(openReceipt.app.initial.nativeFrame.rowText.startsWith(SENTINEL), true);
      assert.equal(openReceipt.component.initial.rowText.startsWith(SENTINEL), true);

      assert.equal(openReceipt.component.open.cell.kind, "empty");
      assert.equal(openReceipt.component.open.cellBackground, profile.cellBackground);
      assert.equal(openReceipt.component.nativeAppliedOpen.nativeFrame.cell.kind, "empty");
      assert.equal(openReceipt.app.open.nativeFrame.cell.kind, "empty");
      assert.equal(openReceipt.app.open.nativeFrame.rowText, "");
      assert.deepEqual(openReceipt.app.open.ansiSpansAtTarget, []);
      assert.ok(openReceipt.app.open.geometry.overlayCoveringTarget.length > 0);

      const visibleScreen = capture.openScreen.join("\n");
      assert.equal(visibleScreen.includes(SENTINEL), false);
      assert.match(visibleScreen, /Overview|Services/u);
      assert.match(openReceipt.app.open.nativeFrame.text, /Overview|Services/u);
      assert.ok(capture.openRawPrefix.includes("\u001b["), "physical ANSI frame was not observed");
      const targetPaint = physicalPaintAtCell(capture.openRawPrefix, TARGET);
      assert.ok(targetPaint !== null, "physical output did not paint the overlay target");
      assert.equal(targetPaint.background, profile.physicalBackground);
      assert.equal(targetPaint.character, capture.openScreen[TARGET.row]?.[TARGET.column]);
      assert.ok(
        targetPaint.writes >= 2,
        "the final overlay target was not painted after the underlay",
      );

      for (const mode of ["?1002", "?1006"]) {
        assert.ok(capture.rawTranscript.includes(`\u001b[${mode}h`), `DEC ${mode} enable missing`);
        assert.ok(capture.rawTranscript.includes(`\u001b[${mode}l`), `DEC ${mode} restore missing`);
      }
    },
  );
}

test(
  "rejects unmatched monochrome overlay backgrounds on the truecolor app path",
  testOptionsFor("conditional-truecolor"),
  async () => {
    const capture = await runProbe(false, "configured", "conditional-background", "bg-default");
    assertTruecolorConditionalBackgroundRejected(capture);
  },
);

test(
  "applies active monochrome overlay backgrounds on the physical app path",
  testOptionsFor("conditional-NO_COLOR"),
  async () => {
    const capture = await runProbe(true, "configured", "conditional-background", "bg-surface");
    assertNoColorConditionalBackground(capture);
  },
);

function assertTruecolorConditionalBackgroundRejected(capture) {
  const rejection = capture.rejectedReceipt;
  saveEvidence(capture, "conditional-truecolor-rejected");
  assert.equal(capture.exitCode, 0);
  assert.equal(capture.signal, 0);
  assert.equal(capture.openReceipt, null);
  assert.ok(rejection !== null, "unsupported truecolor mono class was not rejected");
  assert.ok(capture.closedReceipt !== null, "render-failure cleanup was not observed");
  assert.equal(rejection.operation, "app.whenIdle");
  assert.equal(rejection.preflight.ok, false);
  assert.equal(rejection.preflight.error.code, "SYTUI_SCHEMA_VALIDATION_FAILED");
  assert.deepEqual(rejection.preflight.error.expected, ["a bounded terminal primitive tree"]);
  assert.deepEqual(rejection.preflight.error.received, [
    "style className received mono: color-depth capability does not match; expected a runtime-supported style variant; remove the unsupported variant or provide its runtime evidence",
  ]);
  assert.equal(rejection.error.code, "SYTUI_APP_RENDER_FAILURE");
  assert.equal(rejection.sourceState.open, true);
  assert.equal(rejection.beforeUpdateAppliedCommit.transaction, "1");
  assert.equal(
    rejection.appliedCommit.transaction,
    rejection.beforeUpdateAppliedCommit.transaction,
  );
  assert.equal(
    rejection.appliedCommit.sceneRevision,
    rejection.beforeUpdateAppliedCommit.sceneRevision,
  );
  assert.equal(rejection.beforeUpdateAppliedCommit.nativeFrame.rowText.startsWith(SENTINEL), true);
  assert.equal(rejection.nativeDiagnostics.lastFrameRevision, "1");
  assert.equal(rejection.appSnapshot.framesWritten, 1);
  assert.equal(capture.openScreen, null);
  assert.ok(
    capture.rawTranscript.includes("\u001b["),
    "the initial physical frame was not observed",
  );
  assert.ok(capture.rawTranscript.includes("SYTUI_PTY_TERMIOS_RESTORED:yes"));
  assert.ok(!capture.rawTranscript.includes("SYTUI_PTY_TERMIOS_RESTORED:no"));
  for (const mode of ["?1002", "?1006"]) {
    assert.ok(capture.rawTranscript.includes(`\u001b[${mode}h`));
    assert.ok(capture.rawTranscript.includes(`\u001b[${mode}l`));
  }
}

function assertNoColorConditionalBackground(capture) {
  const receipt = capture.openReceipt;
  assert.equal(capture.exitCode, 0);
  assert.equal(capture.signal, 0);
  assert.ok(receipt !== null, "conditional app open receipt was not observed");
  assert.ok(capture.closedReceipt !== null, "conditional app close receipt was not observed");
  assert.ok(capture.rawTranscript.includes("SYTUI_PTY_TERMIOS_RESTORED:yes"));
  assert.ok(!capture.rawTranscript.includes("SYTUI_PTY_TERMIOS_RESTORED:no"));
  for (const mode of ["?1002", "?1006"]) {
    assert.ok(capture.rawTranscript.includes(`\u001b[${mode}h`));
    assert.ok(capture.rawTranscript.includes(`\u001b[${mode}l`));
  }
  assert.equal(receipt.probeKind, "conditional-background");
  assert.equal(receipt.preflight.ok, true);
  assert.equal(receipt.conditionalBackgroundActive, true);
  assert.equal(receipt.conditionalUtility, "bg-surface");
  assert.deepEqual(receipt.target, { column: 7, row: 0 });
  assert.equal(receipt.styleEnvironment.app.noColor, true);
  assert.equal(receipt.routeBinding.cursorEvidence.state, "observed");
  assert.equal(receipt.routeBinding.cursorEvidence.source, "environment");
  assert.equal(receipt.app.initial.nativeFrame.rowText.startsWith(SENTINEL), true);
  assert.equal(receipt.app.open.nativeFrame.cell.kind, "empty");
  assert.equal(receipt.app.open.nativeFrame.rowText.includes("SENTINEL"), false);
  assert.equal(capture.openScreen.join("\n").includes("SENTINEL"), false);
  assert.ok(capture.openRawPrefix.includes("\u001b["), "physical ANSI frame was not observed");
  saveEvidence(capture, "conditional-NO_COLOR");
}

test(
  "rejects an unidentified physical cursor route before publishing a frame",
  testOptionsFor("unknown-cursor"),
  async () => {
    const capture = await runProbe(false, "unknown");
    saveEvidence(capture, "unknown-cursor");
    assert.equal(capture.exitCode, 0);
    assert.equal(capture.signal, 0);
    assert.equal(capture.openReceipt, null);
    assert.ok(capture.rejectedReceipt !== null, "cursor authority rejection was not observed");
    assert.ok(capture.closedReceipt !== null, "startup-failure cleanup was not observed");
    const cursorFailure = findSummaryError(
      capture.rejectedReceipt.error,
      "SYTUI_APP_WRITE_FAILURE",
      "configure cursor=true with a capability route bound to the current native route, or select a plain streaming profile",
    );
    assert.deepEqual(cursorFailure, {
      code: "SYTUI_APP_WRITE_FAILURE",
      message: "physical terminal cursor capability is unavailable",
      name: "SytuiAppError",
      redacted: true,
      remedy:
        "configure cursor=true with a capability route bound to the current native route, or select a plain streaming profile",
    });
    assert.ok(
      !JSON.stringify(capture.rejectedReceipt.error).includes(
        "SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED",
      ),
    );
    assert.equal(capture.rejectedReceipt.appState, "closed");
    assert.equal(capture.rejectedReceipt.nativeSessionDisposed, false);
    assert.equal(capture.rejectedReceipt.appliedCommit, null);
    assert.equal(capture.rawTranscript.includes(SENTINEL), false);
    assert.equal(capture.openScreen, null);
    assert.ok(capture.rawTranscript.includes("SYTUI_PTY_TERMIOS_RESTORED:yes"));
    assert.ok(!capture.rawTranscript.includes("SYTUI_PTY_TERMIOS_RESTORED:no"));
    for (const mode of ["?1002", "?1006"]) {
      const enabled = capture.rawTranscript.includes(`\u001b[${mode}h`);
      const restored = capture.rawTranscript.includes(`\u001b[${mode}l`);
      assert.equal(enabled, restored, `DEC ${mode} must be restored if startup enabled it`);
    }
  },
);

function runProbe(
  noColor,
  cursorAuthority = "configured",
  probeKind = "overlay",
  conditionalUtility = "bg-default",
) {
  if (nodePty === null) throw new Error("node-pty is unavailable");
  const childEnvironment = {
    ...process.env,
    COLORTERM: "truecolor",
    TERM: "xterm-256color",
  };
  if (noColor) childEnvironment.NO_COLOR = "1";
  else delete childEnvironment.NO_COLOR;
  childEnvironment.SYTUI_TEST_CURSOR_AUTHORITY = cursorAuthority;
  childEnvironment.SYTUI_TEST_PROBE_KIND = probeKind;
  childEnvironment.SYTUI_TEST_CONDITIONAL_UTILITY = conditionalUtility;
  const command = [
    "stty sane",
    "before=$(stty -g)",
    [process.execPath, "--experimental-strip-types", CHILD].map(shellWord).join(" "),
    "status=$?",
    "after=$(stty -g)",
    "if [ \"$before\" = \"$after\" ]; then printf 'SYTUI_PTY_TERMIOS_RESTORED:yes\\n'; else printf 'SYTUI_PTY_TERMIOS_RESTORED:no\\n'; fi",
    'exit "$status"',
  ].join("; ");
  const terminal = nodePty.spawn("sh", ["-c", command], {
    cols: COLUMNS,
    cwd: path.join(import.meta.dirname, "../.."),
    env: childEnvironment,
    name: "xterm-256color",
    rows: ROWS,
  });
  const screen = createTerminalModel(COLUMNS, ROWS);
  let rawTranscript = "";
  let scanOffset = 0;
  let openReceipt = null;
  let rejectedReceipt = null;
  let failureReceipt = null;
  let closedReceipt = null;
  let openScreen = null;
  let openRawPrefix = "";
  let acknowledged = false;
  let exited = false;

  return new Promise((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(
      () => rejectOnce(new Error("AppShell PTY probe timed out")),
      TIMEOUT_MS,
    );

    function cleanup() {
      clearTimeout(timeout);
      if (!exited) {
        try {
          terminal.kill();
        } catch {
          // Keep the original probe failure if the PTY already exited.
        }
      }
    }

    function rejectOnce(cause) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(cause);
    }

    function resolveOnce(result) {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    }

    terminal.onData((chunk) => {
      if (settled) return;
      try {
        if (rawTranscript.length + chunk.length > MAX_TRANSCRIPT_LENGTH) {
          throw new Error("AppShell PTY transcript exceeded its capture bound");
        }
        rawTranscript += chunk;
        screen.replay(chunk);
        for (const { receipt, start } of readReceipts()) {
          if (receipt.stage === "open") {
            openReceipt = receipt;
            openScreen = screen.snapshot();
            openRawPrefix = rawTranscript.slice(0, start);
            if (!acknowledged) {
              acknowledged = true;
              terminal.write("c");
            }
          } else if (receipt.stage === "closed") {
            closedReceipt = receipt;
          } else if (receipt.stage === "rejected") {
            rejectedReceipt = receipt;
          } else if (receipt.stage === "failed") {
            failureReceipt = receipt;
          }
        }
      } catch (cause) {
        rejectOnce(cause);
      }
    });
    terminal.onExit(({ exitCode, signal }) => {
      exited = true;
      if (settled) return;
      if (exitCode !== 0 || signal !== 0) {
        saveEvidence(
          {
            closedReceipt,
            openRawPrefix,
            openReceipt,
            openScreen,
            rawTranscript,
            rejectedReceipt,
          },
          "failure-" + probeKind + "-" + (noColor ? "NO_COLOR" : "truecolor"),
        );
        rejectOnce(
          new Error(`AppShell PTY exited with code ${String(exitCode)} signal ${String(signal)}`),
        );
        return;
      }
      resolveOnce({
        exitCode,
        signal,
        openReceipt,
        rejectedReceipt,
        failureReceipt,
        closedReceipt,
        openScreen,
        openRawPrefix,
        rawTranscript,
      });
    });

    function readReceipts() {
      const receipts = [];
      while (true) {
        const start = rawTranscript.indexOf(OSC_PREFIX, scanOffset);
        if (start < 0) {
          scanOffset = Math.max(0, rawTranscript.length - OSC_PREFIX.length);
          break;
        }
        const end = rawTranscript.indexOf(OSC_SUFFIX, start + OSC_PREFIX.length);
        if (end < 0) {
          scanOffset = start;
          break;
        }
        receipts.push({
          receipt: JSON.parse(rawTranscript.slice(start + OSC_PREFIX.length, end)),
          start,
        });
        scanOffset = end + OSC_SUFFIX.length;
      }
      return receipts;
    }
  });
}

function testOptionsFor(name) {
  return Object.freeze({
    ...testOptions,
    ...(testOptions.skip !== undefined || ptyFilter === undefined || ptyFilter === name
      ? {}
      : { skip: "not selected by the focused PTY diagnostic filter" }),
  });
}

function findSummaryError(value, code, remedy) {
  if (value === null || typeof value !== "object") return null;
  if (value.code === code && value.remedy === remedy) return value;
  if (!Array.isArray(value.members)) return null;
  for (const member of value.members) {
    const found = findSummaryError(member, code, remedy);
    if (found !== null) return found;
  }
  return null;
}

function physicalPaintAtCell(transcript, target) {
  if (transcript.length > MAX_TRANSCRIPT_LENGTH) return null;
  let background = "default";
  let targetPaint = null;
  let targetWrites = 0;
  let row = 0;
  let column = 0;
  for (let index = 0; index < transcript.length;) {
    if (transcript[index] === "\u001b") {
      const next = transcript[index + 1];
      if (next === "[") {
        let end = index + 2;
        while (end < transcript.length) {
          const code = transcript.charCodeAt(end);
          if (code >= 0x40 && code <= 0x7e) break;
          end += 1;
        }
        if (end >= transcript.length) break;
        const body = transcript.slice(index + 2, end);
        const final = transcript[end];
        if (final === "m") {
          background = backgroundFromSgr(body, background);
        } else if (final === "H" || final === "f") {
          const [rowParameter = "1", columnParameter = "1"] = body.split(";");
          const nextRow = Number.parseInt(rowParameter, 10);
          const nextColumn = Number.parseInt(columnParameter, 10);
          row = Number.isFinite(nextRow) ? Math.max(0, nextRow - 1) : 0;
          column = Number.isFinite(nextColumn) ? Math.max(0, nextColumn - 1) : 0;
        } else {
          row = cursorRowAfterCsi(final, body, row);
          column = cursorColumnAfterCsi(final, body, column);
        }
        index = end + 1;
        continue;
      }
      if (next === "]" || next === "P" || next === "^") {
        index = consumeStringControl(transcript, index + 2);
        continue;
      }
      index += Math.min(2, transcript.length - index);
      continue;
    }

    const codePoint = transcript.codePointAt(index);
    if (codePoint === undefined) break;
    const character = String.fromCodePoint(codePoint);
    if (character === "\r") {
      column = 0;
    } else if (character === "\n") {
      row = Math.min(ROWS - 1, row + 1);
      column = 0;
    } else if (character === "\b") {
      column = Math.max(0, column - 1);
    } else if (character === "\t") {
      column = Math.min(COLUMNS - 1, column + (8 - (column % 8)));
    } else if (codePoint >= 0x20 && codePoint !== 0x7f) {
      if (column >= COLUMNS) {
        column = 0;
        row = Math.min(ROWS - 1, row + 1);
      }
      const width = terminalCellWidth(character);
      if (
        row === target.row &&
        (column === target.column || (width === 2 && column + 1 === target.column))
      ) {
        targetPaint = { background, character };
        targetWrites += 1;
      }
      column += width;
    }
    index += character.length;
  }
  return targetPaint === null ? null : { ...targetPaint, writes: targetWrites };
}

function cursorRowAfterCsi(final, parameters, row) {
  const amount = Math.max(1, Number.parseInt(parameters.split(";")[0] ?? "1", 10) || 1);
  if (final === "A") return Math.max(0, row - amount);
  if (final === "B" || final === "E") return Math.min(ROWS - 1, row + amount);
  if (final === "F") return Math.max(0, row - amount);
  if (final === "d") return Math.max(0, amount - 1);
  return row;
}

function cursorColumnAfterCsi(final, parameters, column) {
  const amount = Math.max(1, Number.parseInt(parameters.split(";")[0] ?? "1", 10) || 1);
  if (final === "C") return Math.min(COLUMNS - 1, column + amount);
  if (final === "D") return Math.max(0, column - amount);
  if (final === "G" || final === "`") return Math.max(0, amount - 1);
  if (final === "E" || final === "F") return 0;
  return column;
}

function terminalCellWidth(character) {
  const codePoint = character.codePointAt(0) ?? 0;
  return codePoint >= 0x1100 &&
    (codePoint <= 0x115f ||
      codePoint === 0x2329 ||
      codePoint === 0x232a ||
      (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
      (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
      (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
      (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
      (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
      (codePoint >= 0xff01 && codePoint <= 0xff60) ||
      (codePoint >= 0xffe0 && codePoint <= 0xffe6))
    ? 2
    : 1;
}

function backgroundFromSgr(parameters, current) {
  const values =
    parameters.length === 0
      ? [0]
      : parameters.split(";").map((value) => (value.length === 0 ? 0 : Number(value)));
  let background = current;
  for (let index = 0; index < values.length; index += 1) {
    const selector = values[index];
    if (selector === 0 || selector === 49) {
      background = "default";
    } else if (selector === 48 || selector === 38) {
      const mode = values[index + 1];
      if (mode === 2) {
        const channels = values.slice(index + 2, index + 5);
        if (selector === 48) {
          background =
            channels.length === 3 && channels.every((channel) => channel >= 0 && channel <= 255)
              ? `truecolor:${channels.join(",")}`
              : "unsupported";
        }
        index += 4;
      } else if (mode === 5) {
        const color = values[index + 2];
        if (selector === 48) {
          background =
            color !== undefined && color >= 0 && color <= 255 ? `ansi256:${color}` : "unsupported";
        }
        index += 2;
      } else if (selector === 48) {
        background = "unsupported";
        if (mode !== undefined) index += 1;
      }
    } else if (selector !== undefined && selector >= 40 && selector <= 47) {
      background = `ansi16:${selector - 40}`;
    } else if (selector !== undefined && selector >= 100 && selector <= 107) {
      background = `ansi16:${selector - 100 + 8}`;
    }
  }
  return background;
}

function consumeStringControl(transcript, index) {
  let cursor = index;
  while (cursor < transcript.length) {
    if (transcript[cursor] === "\u0007") return cursor + 1;
    if (transcript[cursor] === "\u001b" && transcript[cursor + 1] === "\\") return cursor + 2;
    cursor += 1;
  }
  return transcript.length;
}

function saveEvidence(capture, profileName) {
  const directory = process.env.SYTUI_TEST_EVIDENCE_DIR;
  if (directory === undefined) return;
  writeFileSync(
    path.join(directory, `app-frame-occlusion-${profileName}.json`),
    JSON.stringify(
      {
        openReceipt: capture.openReceipt,
        rejectedReceipt: capture.rejectedReceipt,
        failureReceipt: capture.failureReceipt,
        closedReceipt: capture.closedReceipt,
        openScreen: capture.openScreen,
        openRawPrefix: capture.openRawPrefix,
        rawTranscript: capture.rawTranscript,
      },
      null,
      2,
    ),
    { encoding: "utf8", mode: 0o600 },
  );
}

function shellWord(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}
