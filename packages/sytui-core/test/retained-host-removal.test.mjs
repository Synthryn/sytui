import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { assertRetainedHostRemoval } from "../../../scripts/check-retained-host-removal.mjs";

const PACKAGE_ROOT = new URL("..", import.meta.url);
const RETIRED_MODULES = Object.freeze([
  "src/faulting-writer.ts",
  "src/lifecycle-state-support.ts",
  "src/lifecycle-state.ts",
  "src/lifecycle-types.ts",
  "src/lifecycle.ts",
  "src/memory-host-support.ts",
  "src/memory-host-types.ts",
  "src/memory-host.ts",
  "src/memory-terminal.ts",
]);
const RETIRED_ARTIFACTS = Object.freeze([
  "dist/faulting-writer.js",
  "dist/faulting-writer.d.ts",
  "dist/faulting-writer.js.map",
  "dist/lifecycle-state-support.js",
  "dist/lifecycle-state-support.d.ts",
  "dist/lifecycle-state-support.js.map",
  "dist/lifecycle-state.js",
  "dist/lifecycle-state.d.ts",
  "dist/lifecycle-state.js.map",
  "dist/lifecycle-types.js",
  "dist/lifecycle-types.d.ts",
  "dist/lifecycle-types.js.map",
  "dist/lifecycle.js",
  "dist/lifecycle.d.ts",
  "dist/lifecycle.js.map",
  "dist/memory-host-support.js",
  "dist/memory-host-support.d.ts",
  "dist/memory-host-support.js.map",
  "dist/memory-host-types.js",
  "dist/memory-host-types.d.ts",
  "dist/memory-host-types.js.map",
  "dist/memory-host.js",
  "dist/memory-host.d.ts",
  "dist/memory-host.js.map",
  "dist/memory-terminal.js",
  "dist/memory-terminal.d.ts",
  "dist/memory-terminal.js.map",
]);
const RETIRED_EXPORTS = Object.freeze([
  "FaultingWriter",
  "MemoryHost",
  "MemoryTerminal",
  "createFaultingWriter",
  "createMemoryHost",
  "createMemoryTerminal",
  "createRetainedHost",
  "createRetainedHostState",
  "reduceRetainedHostState",
]);

test("retained host source and compiled modules stay deleted", () => {
  for (const modulePath of [...RETIRED_MODULES, ...RETIRED_ARTIFACTS]) {
    assert.equal(
      existsSync(new URL(modulePath, PACKAGE_ROOT)),
      false,
      `retired @sytui/core module still exists: ${modulePath}`,
    );
  }
});

test("compiled core entrypoint keeps retired host exports private", async () => {
  const core = await import("../dist/index.js");
  for (const name of RETIRED_EXPORTS) {
    assert.equal(name in core, false, `retired @sytui/core export is still public: ${name}`);
  }
});

test("retained host guard scans live identifiers inside template interpolations", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-retained-host-"));
  try {
    const sourceDirectory = join(root, "packages", "sytui-core", "src");
    mkdirSync(sourceDirectory, { recursive: true });
    writeFileSync(
      join(sourceDirectory, "template-interpolation.ts"),
      ["const removed = `${", "RetainedHost", "}`;\n"].join(""),
    );
    assert.throws(() => assertRetainedHostRemoval(root), new RegExp(["Retained", "Host"].join("")));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
