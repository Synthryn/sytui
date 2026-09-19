import assert from "node:assert/strict";
import test from "node:test";

const { projectSytuiCellFrame } = await import("sytui");
const { Text } = await import("sytui/ui");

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
    /viewport must contain positive integer columns and rows/u,
  );
});
