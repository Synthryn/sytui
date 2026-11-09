import { mkdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import process from "node:process";
import {
  CANONICAL_NODE_ENGINE,
  supportsCanonicalNodeVersion,
} from "../../../scripts/release/release-package-contract.mjs";
import { join, resolve } from "node:path";
import { canSpawnPty, captureOverlayCase, loadNodePty, OVERLAY_CASES } from "./overlay-pty.mjs";

if (!supportsCanonicalNodeVersion(process.versions.node)) {
  throw new Error(
    `overlay capture requires Node.js ${CANONICAL_NODE_ENGINE}; received ${process.versions.node}`,
  );
}
await stat(new URL("../dist/index.js", import.meta.url));

const outputDirectory = resolve(
  parseOutputDirectory(process.argv.slice(2)) ?? join(tmpdir(), "sytui-showcase-overlay-capture"),
);
const nodePty = await loadNodePty();
if (!canSpawnPty(nodePty)) throw new Error("node-pty cannot allocate a local PTY");
await mkdir(outputDirectory, { recursive: true });

const manifest = [];
for (const testCase of OVERLAY_CASES) {
  const capture = await captureOverlayCase(testCase, nodePty);
  const stem = `showcase-${testCase.name}-${String(testCase.columns)}x${String(testCase.rows)}`;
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
await writeFile(
  join(outputDirectory, "manifest.json"),
  JSON.stringify({ node: process.versions.node, overlays: manifest }, null, 2) + "\n",
  "utf8",
);
process.stdout.write(`overlay captures: ${outputDirectory}\n`);

function parseOutputDirectory(arguments_) {
  const index = arguments_.indexOf("--output");
  if (index < 0) return undefined;
  const value = arguments_[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error("capture output requires a path after --output");
  }
  return value;
}
