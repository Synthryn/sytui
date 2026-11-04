import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const specimens = [
  {
    name: "Grid",
    expression: 'h(UI.Grid, { key: "grid", columns: [20] }, h("text", null, "ready"))',
  },
  {
    name: "Menu",
    expression: 'h(UI.Menu, { key: "menu", items: [{ id: "item", label: "ready" }] })',
  },
  {
    name: "DataGrid",
    expression:
      'h(UI.DataGrid, { key: "data", columns: [{ id: "name", label: "Name" }], rows: [{ id: "row", cells: ["ready"] }], viewportColumns: 20 })',
  },
  {
    name: "VirtualizedList",
    expression:
      'h(UI.VirtualizedList, { key: "list", source: { count: 1, getKey: () => "row", getItem: () => "ready" }, viewport: { rows: 1, columns: 20 }, overscan: 0, renderItem: item => h("text", null, item) })',
  },
];

describe("compiled keyed catalogue consumers", () => {
  it.each(specimens)("renders $name without reserved-prop diagnostics", ({ expression }) => {
    // React warns once per module instance, so each independent binding needs a fresh consumer.
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
          import assert from "node:assert/strict";
          import { createElement as h } from "react";
          import * as UI from ${JSON.stringify(new URL("../dist/index.js", import.meta.url).href)};
          import { lowerSemanticTreeWithMetadata } from ${JSON.stringify(new URL("../../sytui-jsx/dist/index.js", import.meta.url).href)};
          const root = UI.createRoot();
          try {
            root.render(${expression});
            const projected = lowerSemanticTreeWithMetadata(root.snapshot.element, {
              baseRevision: null, revision: root.snapshot.revision, sessionGeneration: 1n,
              viewport: { columns: 20, rows: 8 },
            });
            assert.equal(projected.ok, true);
            const text = projected.value.scene.nodes.find(node => node.props.kind === "text" && node.props.text.includes("ready"));
            assert.ok(text, "keyed catalogue content must reach the native scene");
            process.stdout.write(text.props.text);
          } finally {
            root.unmount();
          }
        `,
      ],
      {
        encoding: "utf8",
        env: { NODE_ENV: "development" },
        timeout: 10_000,
        maxBuffer: 131_072,
      },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("ready");
    expect(result.stderr).toBe("");
  });
});
