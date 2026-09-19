import assert from "node:assert/strict";
import test from "node:test";

const { projectSytuiCellFrame, projectSytuiCellFrameWindow } = await import("sytui");
const { Panel, Text } = await import("sytui/ui");
const { renderMarkdownRowWindow } = await import("@sytui/ui");

test("packed facade projects a UIElement through the native CellFrame path", async () => {
  const frame = await projectSytuiCellFrame(Text({ text: "ready" }), {
    viewport: { columns: 20, rows: 4 },
  });

  assert.deepEqual(frame.spec, { contractId: "CellFrame", revision: "0.2" });
  assert.equal(frame.columns, 20);
  assert.equal(frame.rows, 4);
  assert.equal(frame.spans.map((span) => span.text).join(""), "ready");
  assert.equal(frame.cells.length, 80);
  assert.equal(Object.isFrozen(frame), true);
});

test("packed facade rejects an invalid projection viewport", async () => {
  await assert.rejects(
    projectSytuiCellFrame(Text({ text: "ready" }), {
      viewport: { columns: 0, rows: 4 },
    }),
    (error) => {
      assert.equal(error.name, "SytuiAppError");
      assert.equal(error.redacted, true);
      assert.equal(typeof error.code, "string");
      assert.doesNotMatch(String(error), /viewport must contain positive integer/u);
      return true;
    },
  );
});

test("packed facade bounds hostile input and freezes nested frame style data", async () => {
  const hostileViewport = {
    get columns() {
      throw new Error("projection-secret");
    },
    rows: 4,
  };
  await assert.rejects(
    projectSytuiCellFrame(Text({ text: "ready" }), { viewport: hostileViewport }),
    (error) => {
      assert.equal(error.name, "SytuiAppError");
      assert.equal(error.redacted, true);
      assert.doesNotMatch(String(error), /projection-secret/u);
      return true;
    },
  );

  const frame = await projectSytuiCellFrame(Text({ text: "ready" }), {
    viewport: { columns: 20, rows: 4 },
  });
  assert.equal(Object.isFrozen(frame.styles[0].attributes), true);
  assert.throws(() => frame.styles[0].attributes.push("bold"), TypeError);
});

test("packed facade handles a large valid cell-frame viewport", async () => {
  const rows = Array.from({ length: 30 }, () =>
    Panel({
      className: "row",
      children: Array.from({ length: 30 }, () => Text({ text: "a" })),
    }),
  );
  const frame = await projectSytuiCellFrame(Panel({ children: rows }), {
    viewport: { columns: 100, rows: 100 },
  });
  assert.equal(frame.cells.length, 10_000);
  assert.equal(frame.spans.length, 100);
});

test("packed facade preserves clipped overlap ownership", async () => {
  const clipped = Panel({
    style: {
      layout: {
        width: { kind: "cells", value: 4 },
        height: { kind: "cells", value: 1 },
        overflow: "clip",
      },
    },
    children: Panel({
      style: {
        layout: { width: { kind: "cells", value: 8 }, height: { kind: "cells", value: 1 } },
        paint: { background: "red" },
      },
      children: Text({ text: "abcdefgh" }),
    }),
  });
  const frame = await projectSytuiCellFrame(clipped, { viewport: { columns: 20, rows: 4 } });
  assert.equal(frame.spans.map((span) => span.text).join(""), "abcd");
  assert.equal(new Set(frame.spans.map((span) => span.semanticOwner)).size, 1);
  assert.equal(new Set(frame.spans.map((span) => span.hitOwner)).size, 1);
});

test("packed facade rejects an overflow-sized viewport before native work", async () => {
  await assert.rejects(
    projectSytuiCellFrame(Text({ text: "ready" }), {
      viewport: { columns: 1_001, rows: 1_000 },
    }),
    (error) => {
      assert.equal(error.name, "SytuiAppError");
      assert.equal(error.redacted, true);
      return true;
    },
  );
});

test("packed facade projects public Markdown row-window evidence", async () => {
  const window = renderMarkdownRowWindow(
    { source: "A **bold** [link](https://example.test/docs) and more words" },
    { columns: 20, rows: 1 },
  );
  const projected = await projectSytuiCellFrameWindow(window, {
    viewport: { columns: 20, rows: 1 },
  });

  assert.equal(projected.totalRows, window.totalRows);
  assert.equal(projected.start, 0);
  assert.equal(projected.end, 1);
  assert.equal(projected.continuation.after, true);
  assert.equal(projected.frame.columns, 20);
  assert.equal(projected.frame.rows, 1);
});
