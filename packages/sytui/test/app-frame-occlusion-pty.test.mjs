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

for (const profile of [
  {
    name: "truecolor",
    noColor: false,
    colorDepth: "truecolor",
    cellBackground: "truecolor:121722",
    foregroundSequence: "\u001b[38;2;",
    hasForegroundColor: true,
  },
  {
    name: "NO_COLOR",
    noColor: true,
    colorDepth: "monochrome",
    cellBackground: "default",
    foregroundSequence: "\u001b[38;",
    hasForegroundColor: false,
  },
]) {
  test(
    `repaints opaque AppShell overlays on the physical app path (${profile.name})`,
    testOptions,
    async () => {
      const capture = await runProbe(profile.noColor);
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
      assert.equal(
        capture.openRawPrefix.includes(profile.foregroundSequence),
        profile.hasForegroundColor,
      );

      for (const mode of ["?1002", "?1006"]) {
        assert.ok(capture.rawTranscript.includes(`\u001b[${mode}h`), `DEC ${mode} enable missing`);
        assert.ok(capture.rawTranscript.includes(`\u001b[${mode}l`), `DEC ${mode} restore missing`);
      }
      saveEvidence(capture, profile.name);
    },
  );
}

for (const profile of [
  {
    name: "truecolor",
    noColor: false,
    active: false,
    cellBackground: "truecolor:121722",
  },
  { name: "NO_COLOR", noColor: true, active: true, cellBackground: "default" },
]) {
  test(
    "routes conditional overlay backgrounds through native class compilation (" +
      profile.name +
      ")",
    testOptions,
    async () => {
      const capture = await runProbe(profile.noColor, "configured", "conditional-background");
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
      assert.equal(receipt.conditionalBackgroundActive, profile.active);
      assert.deepEqual(receipt.target, { column: 7, row: 0 });
      assert.equal(receipt.styleEnvironment.app.noColor, profile.noColor);
      assert.equal(receipt.routeBinding.cursorEvidence.state, "observed");
      assert.equal(receipt.routeBinding.cursorEvidence.source, "environment");
      assert.equal(receipt.app.initial.nativeFrame.rowText.startsWith(SENTINEL), true);
      assert.equal(receipt.app.open.nativeFrame.cellBackground, profile.cellBackground);
      assert.equal(receipt.app.open.nativeFrame.cell.kind === "empty", profile.noColor);
      assert.equal(receipt.app.open.nativeFrame.rowText.includes("SENTINEL"), !profile.noColor);
      assert.equal(capture.openScreen.join("\n").includes("SENTINEL"), !profile.noColor);
      assert.ok(capture.openRawPrefix.includes("\u001b["), "physical ANSI frame was not observed");
      saveEvidence(capture, "conditional-" + profile.name);
    },
  );
}

test(
  "rejects an unidentified physical cursor route before publishing a frame",
  testOptions,
  async () => {
    const capture = await runProbe(false, "unknown");
    assert.equal(capture.exitCode, 0);
    assert.equal(capture.signal, 0);
    assert.equal(capture.openReceipt, null);
    assert.ok(capture.rejectedReceipt !== null, "cursor authority rejection was not observed");
    assert.ok(capture.closedReceipt !== null, "startup-failure cleanup was not observed");
    assert.match(capture.rejectedReceipt.error, /SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED/u);
    assert.match(capture.rejectedReceipt.error, /current native route/u);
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
    saveEvidence(capture, "unknown-cursor");
  },
);

function runProbe(noColor, cursorAuthority = "configured", probeKind = "overlay") {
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

function saveEvidence(capture, profileName) {
  const directory = process.env.SYTUI_TEST_EVIDENCE_DIR;
  if (directory === undefined) return;
  writeFileSync(
    path.join(directory, `app-frame-occlusion-${profileName}.json`),
    JSON.stringify(
      {
        openReceipt: capture.openReceipt,
        rejectedReceipt: capture.rejectedReceipt,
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
