import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { createTerminalModel } from "../../../examples/sytui-showcase/test/terminal-model.mjs";
import { loadGuardedNodePty as loadNodePty } from "../../../examples/sytui-pty-smoke/test/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const COLUMNS = 80;
const ROWS = 8;
const RESIZED_COLUMNS = 90;
const RESIZED_ROWS = 10;
const TIMEOUT_MS = 20_000;
const RECEIPT_PREFIX = "\u001b]9;sytui-native-selection:";
const RECEIPT_SUFFIX = "\u0007";
const CHILD = join(import.meta.dirname, "native-selection-pty-child.mjs");

const supportedRuntime = supportsCanonicalNodeVersion(process.versions.node);
const supportedPlatform = process.platform === "darwin" && process.arch === "arm64";
const nodePty = await loadNodePty();
if (supportedRuntime && supportedPlatform && nodePty === null) {
  throw new Error("node-pty is required for the supported native selection PTY probe");
}
const testOptions = Object.freeze({
  skip: skipReason() ?? undefined,
  timeout: TIMEOUT_MS + 5_000,
});
const noAddonsTestOptions = Object.freeze({ skip: skipReason() ?? undefined });
const failureTestOptions = Object.freeze({
  skip: skipReason() ?? undefined,
  timeout: TIMEOUT_MS + 5_000,
});

test("proves published native frame to physical PTY selection and copy", testOptions, async (t) => {
  const evidenceDirectory = await mkdtemp(join(tmpdir(), "sytui-native-selection-"));
  t.after(() => rm(evidenceDirectory, { force: true, recursive: true }));
  const host = await import("../../sytui-host-node/dist/index.js");
  const artifactPath = host.resolveNativeArtifactPath();
  assert.equal(existsSync(artifactPath), true, `native artifact is missing: ${artifactPath}`);

  const capture = await runProbe();
  const ready = requireStage(capture.receipts, "ready");
  const resized = requireStage(capture.receipts, "resized");
  const selected = requireStage(capture.receipts, "selected");
  const done = requireStage(capture.receipts, "done");

  assert.equal(ready.controllerStartedEmpty, true);
  assert.equal(ready.frameBinding.frameBound, true);
  assert.equal(ready.frameBinding.controllerSnapshot.frameHash, ready.frameBinding.frameHash);
  assert.equal(ready.styleMouse, true);
  assert.deepEqual([resized.columns, resized.rows], [RESIZED_COLUMNS, RESIZED_ROWS]);
  assert.equal(ready.artifactIdentity.cell, "darwin-arm64");
  assert.equal(ready.artifactIdentity.target, "aarch64-apple-darwin");
  assert.equal(ready.artifactIdentity.runtimeAbi, "node-api-4");
  assert.match(ready.artifactIdentity.sourceRevision, /^[a-f0-9]{40}$/u);
  assert.match(ready.artifactIdentity.sha256, /^[a-f0-9]{64}$/u);
  assert.equal(selected.copiedText, "native PTY selection proof");
  assert.equal(selected.source, selected.copiedText);
  assert.equal(selected.frameBound, true);
  assert.deepEqual(
    selected.physicalMouseEvents.map((event) => event.action),
    ["press", "move", "release"],
  );
  assert.deepEqual(
    selected.physicalMouseEvents.map((event) => [event.column, event.row]),
    [
      [ready.source.start.column, ready.source.start.row],
      [ready.source.end.column, ready.source.end.row],
      [ready.source.end.column, ready.source.end.row],
    ],
  );
  assert.equal(done.closeOutcome, "closed");
  assert.equal(done.sessionDisposed, true);
  assertMouseModeLifecycle(capture);
  assert.match(capture.selectedScreen.join("\n"), /native PTY selection proof/u);

  const evidencePath = join(evidenceDirectory, "evidence.json");
  writeFileSync(
    evidencePath,
    `${JSON.stringify(
      {
        artifactPath,
        receipts: capture.receipts,
        screen: capture.selectedScreen,
        rawAnsi: capture.rawAnsi,
      },
      null,
      2,
    )}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
  assert.equal(existsSync(evidencePath), true);
});

// Native-owned output must enable DEC 1002/1006 exactly once before the first
// pointer byte reaches the application and restore each exactly once on close.
function assertMouseModeLifecycle({ rawAnsi, rawAnsiAtFirstPointer }) {
  assert.notEqual(rawAnsiAtFirstPointer, null, "the probe never sent pointer input");
  for (const mode of ["1002", "1006"]) {
    const enable = `\u001b[?${mode}h`;
    const restore = `\u001b[?${mode}l`;
    assert.equal(countOccurrences(rawAnsi, enable), 1, `DEC ${mode} must be enabled exactly once`);
    assert.equal(
      countOccurrences(rawAnsi, restore),
      1,
      `DEC ${mode} must be restored exactly once`,
    );
    const enabledAt = rawAnsi.indexOf(enable);
    assert.ok(
      enabledAt >= 0 && enabledAt < rawAnsiAtFirstPointer,
      `DEC ${mode} enable must precede the first pointer ingress`,
    );
    assert.ok(
      rawAnsi.indexOf(restore) > rawAnsiAtFirstPointer,
      `DEC ${mode} restore must follow pointer ingress`,
    );
  }
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

function skipReason() {
  if (!supportedRuntime) return "requires supported Node 22 runtime";
  if (!supportedPlatform) return "requires darwin-arm64 for the native physical witness";
  return null;
}

test(
  "does not hide a native node-pty load failure on the supported target",
  noAddonsTestOptions,
  () => {
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'import("node-pty").then((module) => { const nodePty = module.default ?? module; nodePty.spawn(process.execPath, ["-e", ""]); process.exitCode = 2; }).catch((error) => { console.error(error?.stack ?? error); process.exitCode = 1; })',
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          NODE_OPTIONS: appendNodeOption(process.env.NODE_OPTIONS, "--no-addons"),
        },
      },
    );
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(`${result.stdout}\n${result.stderr}`, /node-pty|addon|native/iu);
  },
);

test("cleans up the PTY when output parsing fails", failureTestOptions, async () => {
  await assert.rejects(
    runProbe({ failOutput: true }),
    /forced native selection output parse failure/u,
  );
});

test("cleans up the PTY when a mouse write fails", failureTestOptions, async () => {
  await assert.rejects(runProbe({ failWrite: true }), /forced native selection PTY write failure/u);
});

function appendNodeOption(existing, option) {
  return existing === undefined || existing.length === 0 ? option : `${existing} ${option}`;
}

function requireStage(receipts, stage) {
  const receipt = receipts.find((candidate) => candidate.stage === stage);
  if (receipt === undefined) throw new Error(`native selection probe omitted ${stage} receipt`);
  return receipt;
}

async function runProbe({ failOutput = false, failWrite = false } = {}) {
  const terminal = nodePty.spawn(process.execPath, [CHILD], {
    cols: COLUMNS,
    cwd: join(import.meta.dirname, "../.."),
    env: {
      ...process.env,
      COLORTERM: "truecolor",
      TERM: "xterm-256color",
    },
    name: "xterm-256color",
    rows: ROWS,
  });
  if (failWrite) {
    terminal.write = () => {
      throw new Error("forced native selection PTY write failure");
    };
  }
  const model = createTerminalModel(COLUMNS, ROWS);
  const receipts = [];
  let rawAnsi = "";
  let scanOffset = 0;
  let selectedScreen = null;
  let pointerStarted = false;
  let rawAnsiAtFirstPointer = null;
  let ready = null;
  let exited = false;

  const result = await new Promise((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(
      () =>
        rejectOnce(
          new Error(
            `native selection PTY exceeded ${TIMEOUT_MS}ms after stages ${JSON.stringify(receipts.map(({ stage }) => stage))}: ${JSON.stringify(rawAnsi.slice(-4_000))}`,
          ),
        ),
      TIMEOUT_MS,
    );

    function cleanup() {
      clearTimeout(timeout);
      if (!exited) {
        try {
          terminal.kill();
        } catch {
          // Preserve the original probe failure when the PTY is already gone.
        }
      }
    }

    function rejectOnce(cause) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(cause);
    }

    function resolveOnce(value) {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    }

    terminal.onData((chunk) => {
      if (settled) return;
      try {
        if (failOutput) throw new Error("forced native selection output parse failure");
        rawAnsi += chunk;
        model.replay(chunk);
        for (const receipt of readReceipts()) {
          receipts.push(receipt);
          if (receipt.stage === "ready" && !pointerStarted) {
            ready = receipt;
            model.resize(RESIZED_COLUMNS, RESIZED_ROWS);
            terminal.resize(RESIZED_COLUMNS, RESIZED_ROWS);
          }
          if (receipt.stage === "resized" && !pointerStarted) {
            if (ready === null) throw new Error("native resize arrived before readiness");
            pointerStarted = true;
            rawAnsiAtFirstPointer = rawAnsi.length;
            sendDrag(terminal, ready.source);
          }
          if (receipt.stage === "selected") selectedScreen = model.snapshot();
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
          new Error(
            `native selection PTY exited with code ${String(exitCode)} signal ${String(signal)}: ${JSON.stringify(rawAnsi.slice(-4_000))}`,
          ),
        );
        return;
      }
      resolveOnce({
        rawAnsi,
        rawAnsiAtFirstPointer,
        receipts,
        selectedScreen: selectedScreen ?? model.finalSnapshot(),
      });
    });
  });
  return result;

  function readReceipts() {
    const found = [];
    while (true) {
      const start = rawAnsi.indexOf(RECEIPT_PREFIX, scanOffset);
      if (start < 0) break;
      const end = rawAnsi.indexOf(RECEIPT_SUFFIX, start + RECEIPT_PREFIX.length);
      if (end < 0) break;
      const payload = rawAnsi.slice(start + RECEIPT_PREFIX.length, end);
      scanOffset = end + RECEIPT_SUFFIX.length;
      try {
        found.push(JSON.parse(payload));
      } catch (cause) {
        throw new Error("native selection probe emitted invalid JSON receipt", { cause });
      }
    }
    return found;
  }
}

function sendDrag(terminal, source) {
  // One real PTY write preserves focus, press, motion, and release in the
  // native parser's event batch before the repaint turn.
  terminal.write(
    "\u001b[I" + point(0, source.start) + point(32, source.end) + point(0, source.end, "m"),
  );
}

function point(code, position, suffix = "M") {
  return `\u001b[<${String(code)};${String(position.column + 1)};${String(position.row + 1)}${suffix}`;
}
