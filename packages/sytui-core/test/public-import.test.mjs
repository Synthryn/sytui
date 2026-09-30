import assert from "node:assert/strict";
import test from "node:test";

const core = await import("@sytui/core");
const nativeBackgroundTrace = await import("@sytui/core/_private/native-background-trace");

const PUBLIC_FACTORIES = Object.freeze([
  "createAccessibilityBridge",
  "createCanvasPainter",
  "createCellSurface",
  "createCustomPainter",
  "createCustomPaintRegistry",
  "createCustomPaintPainter",
  "createPixelSurface",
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

function isPrivateSubpathResolutionError(error) {
  return error?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED";
}

test("private-subpath rejection does not accept a missing exported target", () => {
  assert.equal(
    isPrivateSubpathResolutionError({
      code: "ERR_MODULE_NOT_FOUND",
      message: "Cannot find module '/missing/internal.js'",
    }),
    false,
  );
});

test("compiled core entrypoint exposes public host and renderer factories", () => {
  for (const name of PUBLIC_FACTORIES) {
    assert.equal(typeof core[name], "function", `missing compiled @sytui/core export: ${name}`);
  }
});

test("private background trace shares identity with the compiled core entrypoint", () => {
  const compiled = core.compileStyle({
    className: "selected:bg-selection",
    state: { selected: true },
    environment: { noColor: true },
  });
  assert.equal(compiled.ok, true);
  assert.equal(nativeBackgroundTrace.nativeBackgroundTraceFor(compiled.value), "selection");
  assert.equal("nativeBackgroundTraceFor" in core, false);
});

test("compiled core entrypoint exposes arbitrary utility parsing", () => {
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

test("compiled core entrypoint does not expose the removed retained host", () => {
  for (const name of REMOVED_RETAINED_HOST_EXPORTS) {
    assert.equal(name in core, false, `removed @sytui/core export is still public: ${name}`);
  }
});

test("compiled core entrypoint does not expose removed TypeScript engine APIs", () => {
  for (const name of REMOVED_ENGINE_EXPORTS) {
    assert.equal(name in core, false, `removed @sytui/core export is still present: ${name}`);
  }
});

test("compiled core entrypoint exposes bounded keymap authoring", () => {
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

test("compiled core entrypoint keeps native receipt issuance private", async () => {
  assert.equal("admitCustomSurfaceSnapshot" in core, false);
  assert.equal("bindCustomSurfaceSnapshotDimensions" in core, false);
  assert.equal("isAdmittedCustomSurfaceSnapshot" in core, false);
  assert.equal("admitCustomSurfaceNativeReceipt" in core, false);
  assert.equal("createCustomSurfaceNativeReceipt" in core, false);
  await assert.rejects(import("@sytui/core/internal"), isPrivateSubpathResolutionError);

  const emittedReceiptPath = new URL("../dist/custom-surface-receipt.js", import.meta.url);
  const emittedInternalPath = new URL("../dist/internal.js", import.meta.url);
  await assert.rejects(import(emittedReceiptPath), /Cannot find module|ERR_MODULE_NOT_FOUND/u);
  await assert.rejects(import(emittedInternalPath), /Cannot find module|ERR_MODULE_NOT_FOUND/u);
});
