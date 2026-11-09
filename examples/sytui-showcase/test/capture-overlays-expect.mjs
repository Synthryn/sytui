import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import process from "node:process";
import {
  CANONICAL_NODE_ENGINE,
  supportsCanonicalNodeVersion,
} from "../../../scripts/release/release-package-contract.mjs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { createTerminalModel } from "./terminal-model.mjs";
import { assertRawAnsiBounds, OVERLAY_CASES } from "./overlay-pty.mjs";

if (!supportsCanonicalNodeVersion(process.versions.node)) {
  throw new Error(
    `overlay capture requires Node.js ${CANONICAL_NODE_ENGINE}; received ${process.versions.node}`,
  );
}
await stat(new URL("../dist/index.js", import.meta.url));

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const child = join(packageRoot, "test", "overlay-pty-child.mjs");
const expectScript = join(packageRoot, "test", "overlay-pty-expect.tcl");
const expectPath = process.env.SYTUI_EXPECT ?? "/usr/bin/expect";
const outputDirectory = resolve(
  parseOutputDirectory(process.argv.slice(2)) ?? join(tmpdir(), "sytui-showcase-overlay-capture"),
);
await mkdir(outputDirectory, { recursive: true });
const temporaryDirectory = await mkdtemp(join(tmpdir(), "sytui-showcase-expect-"));
const run = promisify(execFile);
const manifest = [];

try {
  for (const testCase of OVERLAY_CASES) {
    const stem = `showcase-${testCase.name}-${String(testCase.columns)}x${String(testCase.rows)}`;
    const temporaryAnsi = join(temporaryDirectory, `${stem}.ansi`);
    await run(
      expectPath,
      [
        expectScript,
        process.execPath,
        child,
        testCase.name,
        String(testCase.columns),
        String(testCase.rows),
        temporaryAnsi,
      ],
      { cwd: packageRoot, maxBuffer: 8 * 1024 * 1024 },
    );
    const rawAnsi = await readFile(temporaryAnsi, "utf8");
    const capture = inspectCapture(rawAnsi, testCase);
    await writeFile(join(outputDirectory, `${stem}.ansi`), capture.rawAnsi, "utf8");
    await writeFile(
      join(outputDirectory, `${stem}.txt`),
      capture.openScreen.join("\n") + "\n",
      "utf8",
    );
    manifest.push({
      ansi: `${stem}.ansi`,
      columns: testCase.columns,
      name: testCase.name,
      rows: testCase.rows,
      screen: `${stem}.txt`,
      styleEnvironment: capture.styleEnvironment,
    });
  }
} finally {
  await rm(temporaryDirectory, { force: true, recursive: true });
}

await writeFile(
  join(outputDirectory, "manifest.json"),
  JSON.stringify({ node: process.versions.node, overlays: manifest }, null, 2) + "\n",
  "utf8",
);
process.stdout.write(`expect overlay captures: ${outputDirectory}\n`);

function inspectCapture(raw, testCase) {
  const model = createTerminalModel(testCase.columns, testCase.rows);
  let cursor = 0;
  const markers = [];
  let openScreen;
  let closeScreen;
  let styleEnvironment;
  while (true) {
    const markerStart = raw.indexOf("\u001b]9;sytui-showcase-", cursor);
    if (markerStart < 0) break;
    const markerEnd = raw.indexOf("\u0007", markerStart);
    if (markerEnd < 0) throw new Error(`${testCase.name} capture has an incomplete marker`);
    const end = markerEnd + 1;
    model.replay(raw.slice(cursor, end));
    const marker = raw.slice(markerStart + "\u001b]9;sytui-showcase-".length, markerEnd);
    markers.push(marker);
    if (marker === "open") openScreen = model.snapshot();
    if (marker === "close") closeScreen = model.snapshot();
    if (marker.startsWith("style:")) styleEnvironment = JSON.parse(marker.slice(6));
    cursor = end;
  }
  model.replay(raw.slice(cursor));
  assert.deepEqual(
    markers.map((marker) => marker.split(":", 1)[0]),
    ["open", "style", "close", "done"],
  );
  assert.ok(openScreen, `${testCase.name} did not publish an open marker`);
  assert.ok(closeScreen, `${testCase.name} did not publish a close marker`);
  assert.deepEqual(styleEnvironment, {
    ascii: false,
    colorDepth: "truecolor",
    mouse: true,
    noColor: false,
  });
  assertRawAnsiBounds(stripMarkers(raw), testCase.columns, testCase.rows);
  assert.equal(openScreen.length, testCase.rows);
  assert.equal(closeScreen.length, testCase.rows);
  assert.ok(openScreen.every((row) => row.length === testCase.columns));
  assert.ok(closeScreen.every((row) => row.length === testCase.columns));
  const openText = openScreen.join("\n");
  const closeText = closeScreen.join("\n");
  assert.match(openText, new RegExp(escapeRegExp(testCase.openText), "u"));
  const underlayPattern = new RegExp(escapeRegExp(testCase.underlayText), "u");
  if (testCase.underlay === "visible") assert.match(openText, underlayPattern);
  else assert.doesNotMatch(openText, underlayPattern);
  assert.doesNotMatch(closeText, new RegExp(escapeRegExp(testCase.openText), "u"));
  assert.match(closeText, new RegExp(escapeRegExp(testCase.closedText), "u"));
  return {
    closeScreen,
    openScreen,
    rawAnsi: stripMarkers(raw),
    styleEnvironment,
  };
}

function stripMarkers(value) {
  let result = "";
  let cursor = 0;
  while (true) {
    const start = value.indexOf("\u001b]9;sytui-showcase-", cursor);
    if (start < 0) return result + value.slice(cursor);
    const end = value.indexOf("\u0007", start);
    if (end < 0) return result + value.slice(cursor);
    result += value.slice(cursor, start);
    cursor = end + 1;
  }
}

function parseOutputDirectory(arguments_) {
  const index = arguments_.indexOf("--output");
  if (index < 0) return undefined;
  const value = arguments_[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error("capture output requires a path after --output");
  }
  return value;
}

function escapeRegExp(value) {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
