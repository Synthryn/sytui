import assert from "node:assert/strict";
import test from "node:test";

const core = await import("../../src/core/index.ts");
const nativeBackgroundTrace = await import("../../src/core/native-background-trace-private.ts");

const PUBLIC_FACTORIES = Object.freeze([
  "createAccessibilityBridge",
  "createCellSurface",
  "createSemanticHost",
  "createStyleCompiler",
  "compileKeymap",
  "defineKeymap",
  "formatCanonicalKeySequence",
  "formatKeySequence",
  "parseKeySequence",
  "VirtualList",
]);

const REMOVED_RETAINED_HOST_EXPORTS = Object.freeze([
  "FaultingWriter",
  "MemoryHost",
  "MemoryTerminal",
  "createFaultingWriter",
  "createMemoryHost",
  "createMemoryTerminal",
]);
const REMOVED_ENGINE_EXPORTS = Object.freeze([
  "createCustomPainter",
  "createCustomPaintPainter",
  "createCustomPaintRegistry",
  "createPixelSurface",
  "analyzeLineBreaks",
  "auto",
  "cellWidth",
  "createSceneRenderCache",
  "fixed",
  "flex",
  "getUnicodeProfile",
  "inputLineBreakLength",
  "inputLineRanges",
  "LINE_BREAK_PROFILE",
  "percent",
  "renderUnicode",
  "segmentUnicode",
  "solveLayout",
  "truncateGraphemes",
  "truncateToCells",
  "UNICODE_PROFILES",
  "wrapLineBreaks",
  "wrapToCells",
]);

test("core barrel exposes public host and renderer factories", () => {
  for (const name of PUBLIC_FACTORIES) {
    assert.equal(typeof core[name], "function", `missing core barrel export: ${name}`);
  }
});

test("private background trace shares identity with the core barrel", () => {
  const compiled = core.compileStyle({
    className: "selected:bg-selection",
    state: { selected: true },
    environment: { noColor: true },
  });
  assert.equal(compiled.ok, true);
  assert.equal(nativeBackgroundTrace.nativeBackgroundTraceFor(compiled.value), "selection");
  assert.equal("nativeBackgroundTraceFor" in core, false);
});

test("core barrel exposes arbitrary utility parsing", () => {
  assert.equal(typeof core.parseArbitraryUtility, "function");
  const parsed = core.parseArbitraryUtility("bg-[#0a141e]");
  assert.equal(parsed?.property, "background-color");
  assert.equal(parsed?.value.kind, "color");
});

test("arbitrary utility entrypoints reject non-string JavaScript input explicitly", () => {
  for (const token of [null, {}, 1]) {
    assert.throws(() => core.validateArbitraryUtility(token), {
      code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    });
    assert.throws(() => core.applyArbitraryUtility({}, token), {
      code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    });
  }
});

test("core barrel does not expose the removed retained host", () => {
  for (const name of REMOVED_RETAINED_HOST_EXPORTS) {
    assert.equal(name in core, false, `removed core barrel export is still public: ${name}`);
  }
});

test("core barrel does not expose removed TypeScript engine APIs", () => {
  for (const name of REMOVED_ENGINE_EXPORTS) {
    assert.equal(name in core, false, `removed core barrel export is still present: ${name}`);
  }
});

test("core barrel exposes bounded keymap authoring", () => {
  const parsed = core.parseKeySequence("ctrl+p");
  assert.equal(parsed.ok, true);
  assert.equal(core.formatKeySequence(parsed.value).value, "Ctrl+P");
  const compiled = core.compileKeymap([
    {
      id: "palette.open",
      title: "open command palette",
      source: "application",
      keys: "ctrl+p",
    },
  ]);
  assert.equal(compiled.ok, true);
  assert.equal(compiled.value.commands.length, 1);
  const defined = core.defineKeymap([
    {
      id: "save",
      title: "save file",
      source: "application",
      keys: "mod+s",
    },
  ]);
  assert.equal(defined.ok, true);
  assert.equal(core.formatCanonicalKeySequence("g g").value.signature, "g>g");
});

test("core barrel keeps native receipt issuance private", async () => {
  assert.equal("admitCustomSurfaceSnapshot" in core, false);
  assert.equal("bindCustomSurfaceSnapshotDimensions" in core, false);
  assert.equal("isAdmittedCustomSurfaceSnapshot" in core, false);
  assert.equal("admitCustomSurfaceNativeReceipt" in core, false);
  assert.equal("createCustomSurfaceNativeReceipt" in core, false);

  const emittedReceiptPath = new URL("../../dist/core/custom-surface-receipt.js", import.meta.url);
  const emittedInternalPath = new URL("../../dist/core/internal.js", import.meta.url);
  await assert.rejects(import(emittedReceiptPath), /Cannot find module|ERR_MODULE_NOT_FOUND/u);
  await assert.rejects(import(emittedInternalPath), /Cannot find module|ERR_MODULE_NOT_FOUND/u);
});
