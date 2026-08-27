import assert from "node:assert/strict";
import test from "node:test";

const core = await import("@sytui/core");

const PUBLIC_FACTORIES = Object.freeze([
  "createAccessibilityBridge",
  "createSceneRenderCache",
  "createSemanticHost",
  "createStyleCompiler",
  "compileKeymap",
  "defineKeymap",
  "formatCanonicalKeySequence",
  "formatKeySequence",
  "parseKeySequence",
  "VirtualList",
  "renderVirtualList",
]);

const REMOVED_RETAINED_HOST_EXPORTS = Object.freeze([
  "FaultingWriter",
  "MemoryHost",
  "MemoryTerminal",
  "createFaultingWriter",
  "createMemoryHost",
  "createMemoryTerminal",
]);

test("compiled core entrypoint exposes public host and renderer factories", () => {
  for (const name of PUBLIC_FACTORIES) {
    assert.equal(typeof core[name], "function", `missing compiled @sytui/core export: ${name}`);
  }
});

test("compiled core entrypoint does not expose the removed retained host", () => {
  for (const name of REMOVED_RETAINED_HOST_EXPORTS) {
    assert.equal(name in core, false, `removed @sytui/core export is still public: ${name}`);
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

test("compiled core entrypoint exposes the bounded render cache lifecycle", () => {
  const cache = core.createSceneRenderCache({ maxEntries: 1 });
  assert.equal(cache.maxEntries, 1);
  assert.equal(cache.size, 0);
  assert.equal(typeof cache.render, "function");
  assert.deepEqual(cache.stats, { bypasses: 0, evictions: 0, hits: 0, misses: 0 });
  cache.clear();
  assert.equal(cache.size, 0);
});
