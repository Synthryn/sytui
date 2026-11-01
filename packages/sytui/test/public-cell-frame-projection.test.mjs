import assert from "node:assert/strict";
import test from "node:test";

const { cx, projectSytuiCellFrame, projectSytuiCellFrameWindow } = await import("sytui");
const { sha256CanonicalJson, validateContractValue } = await import("@sytui/spec");
const { Panel, Text } = await import("sytui/ui");
const { renderMarkdownRowWindow } = await import("@sytui/ui");

function frameSpanOrder(left, right) {
  const rowOrder = left.row - right.row;
  if (rowOrder !== 0) return rowOrder;
  return left.startColumn - right.startColumn;
}

const tableWindowCases = [
  {
    columns: 20,
    firstEnd: 34,
    totalRows: 202,
    dataRow: (index) => `Name: item-${index}Value: ready-${index}`,
  },
  {
    columns: 120,
    firstEnd: 17,
    totalRows: 101,
    dataRow: (index) => `item-${index}ready-${index}`,
  },
];

test("packed facade projects a UIElement through the native CellFrame path", async () => {
  const frame = await projectSytuiCellFrame(Text({ text: "ready" }), {
    viewport: { columns: 20, rows: 4 },
  });

  assert.deepEqual(frame.spec, { contractId: "CellFrame", revision: "0.3" });
  assert.deepEqual(Object.keys(frame).toSorted(), [
    "cells",
    "columns",
    "cursor",
    "frameHash",
    "frameId",
    "links",
    "rows",
    "sceneRevision",
    "spans",
    "spec",
    "styles",
    "themeProfileHash",
    "unicodeProfileHash",
  ]);
  assert.equal(validateContractValue("CellFrame", frame).ok, true);
  assert.equal(
    frame.frameHash,
    sha256CanonicalJson(
      Object.fromEntries(Object.entries(frame).filter(([key]) => key !== "frameHash")),
    ),
  );
  assert.equal(frame.columns, 20);
  assert.equal(frame.rows, 4);
  assert.equal(frame.spans.map((span) => span.text).join(""), "ready");
  assert.equal(frame.cells.length, 80);
  assert.equal(Object.isFrozen(frame), true);
});

test("public CellFrame projection rejects stale and forged contract revisions", async () => {
  const frame = await projectSytuiCellFrame(Text({ text: "ready" }), {
    viewport: { columns: 20, rows: 4 },
  });

  for (const revision of ["0.2", "99.0"]) {
    const payload = {
      ...Object.fromEntries(Object.entries(frame).filter(([key]) => key !== "frameHash")),
      spec: { contractId: "CellFrame", revision },
    };
    const candidate = { ...payload, frameHash: sha256CanonicalJson(payload) };

    assert.equal(validateContractValue("CellFrame", candidate).ok, false, revision);
  }
});

test("public ANSI cell frames reject active non-opaque opacity with a stable remedy", async () => {
  for (const columns of [20, 80]) {
    for (const opacity of [20, 40, 80]) {
      await assert.rejects(
        projectSytuiCellFrame(
          Text({ text: "opacity", className: cx("fg-accent", `opacity-${opacity}`) }),
          { viewport: { columns, rows: 2 } },
        ),
        (error) => {
          assert.equal(error.code, "SYTUI_STYLE_UNSUPPORTED_PROPERTY");
          assert.match(error.message, /cannot be represented by ANSI cells/u);
          assert.match(error.remedy, /opacity-100/u);
          assert.equal(error.redacted, true);
          return true;
        },
      );
    }

    const opaque = await projectSytuiCellFrame(
      Text({ text: "opaque", className: cx("fg-accent", "opacity-100") }),
      { viewport: { columns, rows: 2 } },
    );
    assert.equal(opaque.spans.map((span) => span.text).join(""), "opaque");
  }
});

test("ANSI opacity rejection ignores backdrop certainty and NO_COLOR", async () => {
  for (const className of [
    cx("fg-accent", "opacity-40"),
    cx("fg-accent", "bg-surface", "opacity-40"),
  ]) {
    await assert.rejects(
      projectSytuiCellFrame(Text({ text: "opacity", className }), {
        viewport: { columns: 20, rows: 2 },
        styleEnvironment: { noColor: true },
      }),
      (error) => {
        assert.equal(error.code, "SYTUI_STYLE_UNSUPPORTED_PROPERTY");
        assert.match(error.remedy, /opacity-100/u);
        return true;
      },
    );
  }

  const opaque = await projectSytuiCellFrame(
    Text({ text: "opaque", className: cx("fg-accent", "opacity-100") }),
    {
      viewport: { columns: 20, rows: 2 },
      styleEnvironment: { noColor: true },
    },
  );
  assert.equal(opaque.spans.map((span) => span.text).join(""), "opaque");
  assert.deepEqual(
    opaque.styles.map((style) => style.foreground),
    ["default"],
  );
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
  // Each `row` panel lays its 30 texts out horizontally: 30 rows of 30 single-cell spans.
  assert.equal(frame.spans.length, 900);
  assert.deepEqual(
    new Set(frame.spans.map((span) => span.row)),
    new Set(Array.from({ length: 30 }, (_, row) => row)),
  );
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

test("packed facade rejects a CellFrame viewport that disagrees with window evidence", async () => {
  const window = renderMarkdownRowWindow(
    { source: "one two three four" },
    { columns: 20, rows: 1 },
  );
  await assert.rejects(
    projectSytuiCellFrameWindow(window, { viewport: { columns: 20, rows: 2 } }),
    (error) => {
      assert.equal(error.name, "SytuiAppError");
      assert.equal(error.redacted, true);
      return true;
    },
  );
});

test("packed facade keeps ordered Markdown row windows bounded and numbered", async () => {
  const source = Array.from({ length: 100 }, (_, index) => `${index + 1}. item ${index}`).join(
    "\n",
  );
  const first = renderMarkdownRowWindow({ source }, { columns: 20, rows: 24 });
  let rendered = "";
  for (let offset = 0; offset < first.totalRows;) {
    const window = renderMarkdownRowWindow(
      { source },
      { columns: 20, rows: 24, offsetRow: offset },
    );
    const projected = await projectSytuiCellFrameWindow(window, {
      viewport: window.viewport,
    });
    rendered += projected.frame.spans
      .toSorted(frameSpanOrder)
      .map((span) => span.text)
      .join("");
    offset = window.end;
  }

  assert.equal(first.totalRows, 100);
  assert.equal(rendered, source.replaceAll("\n", ""));
  assert.match(rendered, /41\. item 40/u);
});

test("packed facade emits every Markdown table row once", async () => {
  const rows = Array.from({ length: 100 }, (_, index) => `| item-${index} | ready-${index} |`).join(
    "\n",
  );
  const source = `| Name | Value |\n| --- | --- |\n${rows}`;
  for (const { columns, dataRow, firstEnd, totalRows } of tableWindowCases) {
    const first = renderMarkdownRowWindow({ source }, { columns, rows: 64 });
    let rendered = "";
    let windows = 0;
    for (let offset = 0; offset < first.totalRows;) {
      const window = renderMarkdownRowWindow({ source }, { columns, rows: 64, offsetRow: offset });
      const projected = await projectSytuiCellFrameWindow(window, {
        viewport: window.viewport,
      });
      const text = projected.frame.spans
        .toSorted(frameSpanOrder)
        .map((span) => span.text)
        .join("");
      assert.equal(window.start, offset);
      assert.ok(window.end > window.start);
      assert.equal(window.viewport.rows, window.end - window.start);
      assert.deepEqual(window.continuation, {
        before: offset > 0,
        after: window.end < window.totalRows,
      });
      assert.notEqual(text, "");
      rendered += text;
      offset = window.end;
      windows += 1;
    }
    const expected = `NameValue${Array.from({ length: 100 }, (_, index) => dataRow(index)).join("")}`;
    assert.equal(first.end, firstEnd);
    assert.equal(first.totalRows, totalRows);
    assert.ok(windows > 1);
    assert.equal(rendered, expected);
  }
});
