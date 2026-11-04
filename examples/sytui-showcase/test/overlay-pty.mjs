import assert from "node:assert/strict";
import process from "node:process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createTerminalModel } from "./terminal-model.mjs";
import { loadGuardedNodePty as loadIsolatedNodePty } from "../../sytui-pty-smoke/test/node-pty-test-helper.mjs";

const PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));
const CHILD = join(PACKAGE_ROOT, "test", "overlay-pty-child.mjs");
const MARKER_PREFIX = "\u001b]9;sytui-showcase-";
const MARKER_SUFFIX = "\u0007";
const OVERLAY_TIMEOUT_MS = 15_000;
const TEXT_DECODER = new TextDecoder();

export const OVERLAY_CASES = Object.freeze([
  Object.freeze({
    columns: 120,
    name: "popover",
    openText: "popover content",
    rows: 32,
    underlay: "visible",
    underlayText: "120 columns",
    closedText: "SyTUI showcase",
  }),
  Object.freeze({
    columns: 20,
    name: "drawer",
    openText: "surfaces",
    rows: 16,
    underlay: "occluded",
    underlayText: "SyTUI showcase",
    closedText: "content",
  }),
]);

/**
 * Capture one public-facade overlay transition through a real PTY.
 * Markers are OSC control strings and are removed from the returned ANSI.
 */
export async function captureOverlayCase(testCase, nodePty) {
  nodePty ??= await loadNodePty();
  if (nodePty === null) throw new Error("node-pty cannot allocate a local PTY");
  const environment = { ...process.env };
  delete environment.NO_COLOR;
  environment.COLORTERM = "truecolor";
  environment.TERM = "xterm-256color";
  const terminal = nodePty.spawn(process.execPath, [CHILD, testCase.name], {
    cols: testCase.columns,
    cwd: PACKAGE_ROOT,
    env: environment,
    name: "xterm-256color",
    rows: testCase.rows,
  });
  const model = createTerminalModel(testCase.columns, testCase.rows);
  let raw = "";
  let scanned = 0;
  let openScreen;
  let closeScreen;
  let styleEnvironment;
  const markers = [];
  let timeout;
  const result = await new Promise((resolve, reject) => {
    timeout = setTimeout(() => {
      terminal.kill();
      reject(new Error(`${testCase.name} overlay PTY exceeded ${OVERLAY_TIMEOUT_MS}ms`));
    }, OVERLAY_TIMEOUT_MS);
    terminal.onData((chunk) => {
      raw += chunk;
      model.replay(chunk);
      for (const marker of readMarkers()) {
        markers.push(marker);
        if (marker === "open") openScreen = model.snapshot();
        if (marker === "close") closeScreen = model.snapshot();
        if (marker.startsWith("style:")) {
          styleEnvironment = JSON.parse(marker.slice("style:".length));
        }
      }
    });
    terminal.onExit(({ exitCode, signal }) => {
      clearTimeout(timeout);
      if (exitCode !== 0 || signal !== 0) {
        reject(
          new Error(
            `${testCase.name} overlay PTY exited with code ${String(exitCode)} signal ${String(signal)}`,
          ),
        );
        return;
      }
      resolve({
        closeScreen,
        markers,
        openScreen,
        rawAnsi: stripMarkers(raw),
        screen: model.finalSnapshot(),
        styleEnvironment,
      });
    });
  });

  assert.ok(result.openScreen, `${testCase.name} did not publish an open marker`);
  assert.ok(result.closeScreen, `${testCase.name} did not publish a close marker`);
  assert.deepEqual(
    result.markers.map((marker) => marker.split(":", 1)[0]),
    ["open", "style", "close", "done"],
  );
  assert.deepEqual(result.styleEnvironment, {
    ascii: false,
    colorDepth: "truecolor",
    mouse: true,
    noColor: false,
  });
  assertCellBounds(result.openScreen, testCase.columns, testCase.rows, "open");
  assertCellBounds(result.closeScreen, testCase.columns, testCase.rows, "close");
  assertRawAnsiBounds(result.rawAnsi, testCase.columns, testCase.rows);
  assert.match(result.openScreen.join("\n"), new RegExp(escapeRegExp(testCase.openText), "u"));
  if (testCase.underlay === "visible") {
    assert.match(
      result.openScreen.join("\n"),
      new RegExp(escapeRegExp(testCase.underlayText), "u"),
    );
  } else {
    assert.doesNotMatch(
      result.openScreen.join("\n"),
      new RegExp(escapeRegExp(testCase.underlayText), "u"),
    );
  }
  assert.doesNotMatch(
    result.closeScreen.join("\n"),
    new RegExp(escapeRegExp(testCase.openText), "u"),
  );
  assert.match(result.closeScreen.join("\n"), new RegExp(escapeRegExp(testCase.closedText), "u"));
  return result;

  function readMarkers() {
    const foundMarkers = [];
    while (true) {
      const start = raw.indexOf(MARKER_PREFIX, scanned);
      if (start < 0) break;
      const end = raw.indexOf(MARKER_SUFFIX, start + MARKER_PREFIX.length);
      if (end < 0) break;
      foundMarkers.push(raw.slice(start + MARKER_PREFIX.length, end));
      scanned = end + MARKER_SUFFIX.length;
    }
    return foundMarkers;
  }
}

export async function loadNodePty() {
  if (process.platform === "win32") return null;
  return loadIsolatedNodePty();
}

export function canSpawnPty(nodePty) {
  if (nodePty === null || process.platform === "win32") return false;
  try {
    const terminal = nodePty.spawn(process.execPath, ["-e", ""], {
      cols: 20,
      cwd: PACKAGE_ROOT,
      env: { ...process.env, TERM: "xterm-256color" },
      name: "xterm-256color",
      rows: 16,
    });
    terminal.kill();
    return true;
  } catch {
    return false;
  }
}

export function assertRawAnsiBounds(value, columns, rows) {
  const text = typeof value === "string" ? value : TEXT_DECODER.decode(value);
  const cursorPattern = new RegExp(
    `${String.fromCodePoint(0x1b)}\\[(?:(\\d+);(\\d+)|(\\d+))([HfGd])`,
    "gu",
  );
  for (const match of text.matchAll(cursorPattern)) {
    if (match[4] === "H" || match[4] === "f") {
      const row = Number.parseInt(match[1], 10);
      const column = Number.parseInt(match[2], 10);
      assert.ok(row >= 1 && row <= rows, `ANSI cursor row escaped bounds: ${String(row)}`);
      assert.ok(
        column >= 1 && column <= columns,
        `ANSI cursor column escaped bounds: ${String(column)}`,
      );
    } else if (match[4] === "G") {
      const column = Number.parseInt(match[3], 10);
      assert.ok(column >= 1 && column <= columns, `ANSI column escaped bounds: ${String(column)}`);
    } else {
      const row = Number.parseInt(match[3], 10);
      assert.ok(row >= 1 && row <= rows, `ANSI row escaped bounds: ${String(row)}`);
    }
  }
}

function assertCellBounds(screen, columns, rows, phase) {
  assert.equal(screen.length, rows, `${phase} frame row count escaped bounds`);
  for (const [row, value] of screen.entries()) {
    assert.equal(value.length, columns, `${phase} frame row ${String(row)} escaped bounds`);
  }
}

function stripMarkers(value) {
  let result = "";
  let cursor = 0;
  while (true) {
    const start = value.indexOf(MARKER_PREFIX, cursor);
    if (start < 0) return result + value.slice(cursor);
    const end = value.indexOf(MARKER_SUFFIX, start + MARKER_PREFIX.length);
    if (end < 0) return result + value.slice(cursor);
    result += value.slice(cursor, start);
    cursor = end + MARKER_SUFFIX.length;
  }
}

function escapeRegExp(value) {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
