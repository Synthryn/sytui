import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import type { CellSurfaceFrame } from "../../src/core/index.ts";
import { validateContractValue } from "../../src/spec/index.ts";
import { TerminalSurface } from "../../src/components/index.ts";
import doc from "../../src/components/terminal-surface/terminal-surface.doc.ts";
import { defineLeafCells } from "./matrix.ts";
import { mountedInstances, spokenValue } from "./media-support.ts";
import { mount } from "./support.ts";

const DIGEST = "0".repeat(64);

/** A frame of `columns` cells whose rows are `rows` texts (one span per character); the first row is red and bold. */
function frame(rows: readonly string[], columns = 10): CellSurfaceFrame {
  const spans: CellSurfaceFrame["spans"][number][] = [];
  const cells: CellSurfaceFrame["cells"][number][] = [];
  rows.forEach((text, row) => {
    for (let column = 0; column < columns; column += 1) {
      const char = text[column];
      if (char === undefined) {
        cells.push({ kind: "empty", styleId: "1", linkId: null });
        continue;
      }
      const id = String(spans.length + 1);
      spans.push({
        id,
        row,
        startColumn: column,
        width: 1,
        text: char,
        styleId: row === 0 ? "2" : "1",
        linkId: null,
        semanticOwner: "1",
        hitOwner: null,
        sourceStart: null,
        sourceEnd: null,
      });
      cells.push({ kind: "head", spanId: id });
    }
  });
  return {
    spec: { contractId: "CellFrame", revision: "0.6" },
    frameId: "1",
    sceneRevision: "1",
    columns,
    rows: rows.length,
    unicodeProfileHash: DIGEST,
    themeProfileHash: DIGEST,
    cursor: null,
    styles: [
      { id: "1", foreground: "default", background: "default", attributes: [] },
      { id: "2", foreground: "red", background: "default", attributes: ["bold"] },
    ],
    links: [],
    spans,
    cells,
    frameHash: DIGEST,
  };
}

describe("TerminalSurface", () => {
  defineLeafCells({
    doc,
    docFile: new URL(
      "../../src/components/terminal-surface/terminal-surface.doc.ts",
      import.meta.url,
    ).pathname,
    element: h(TerminalSurface, { frame: frame(["$ ls"]), label: "shell" }),
    text: "$ ls",
    token: null,
  });

  it("lays the frame out as styled text rows in a native custom-surface node", async () => {
    const view = await mount(
      h(TerminalSurface, { frame: frame(["$ ls", "done"]), label: "shell", columns: 12, rows: 3 }),
    );
    expect(view.frame()).toContain("$ ls");
    expect(view.frame()).toContain("done");
    const surface = mountedInstances().find((instance) => instance.type === "custom-surface");
    expect(surface?.kind).toBe("custom-surface");
    expect(surface?.emitted).toBe(true);
    expect(surface?.props.protocol).toBe("sytui.child-vt/0.1");
    expect(surface?.props.style).toMatchObject({ width: "12ch", height: "3ch" });
    const styles = mountedInstances().map((instance) => JSON.stringify(instance.props.style));
    expect(styles).toContainEqual(expect.stringContaining('"color":"red"'));
    expect(spokenValue(view, "region", "shell")).toBe("running 10x2");
  });

  it("keeps the style runs of one row side by side", async () => {
    const base = frame(["$ ls"]);
    const mixed = {
      ...base,
      spans: [
        ...base.spans.slice(0, 2),
        ...base.spans.slice(2).map((span) => ({ ...span, styleId: "1" })),
      ],
    };
    const view = await mount(h(TerminalSurface, { frame: mixed, label: "shell" }));
    expect(view.frame().split("\n")).toContain("$ ls");
  });

  it("shows the next frame, a scrollback window and the state labels", async () => {
    const view = await mount(
      h(TerminalSurface, { frame: frame(["one"]), label: "shell", rows: 2 }),
    );
    await view.rerender(h(TerminalSurface, { frame: frame(["two"]), label: "shell", rows: 2 }));
    expect(view.frame()).toContain("two");
    expect(view.frame()).not.toContain("one");
    await view.rerender(
      h(TerminalSurface, {
        frame: frame(["live"]),
        scrollback: ["old 1", "old 2"],
        label: "shell",
        rows: 2,
        offsetRow: 1,
      }),
    );
    expect(view.frame()).toContain("old 2");
    expect(view.frame()).toContain("live");
    expect(view.frame()).not.toContain("old 1");
    await view.rerender(h(TerminalSurface, { label: "shell", columns: 30, rows: 2 }));
    expect(view.frame()).toContain("loading terminal...");
    await view.rerender(
      h(TerminalSurface, {
        label: "shell",
        state: "failed",
        error: "pty gone",
        columns: 30,
        rows: 2,
      }),
    );
    expect(view.frame()).toContain("pty gone");
    await view.rerender(
      h(TerminalSurface, {
        frame: frame(["x"]),
        state: "closed",
        closedLabel: "bye",
        columns: 30,
        rows: 2,
      }),
    );
    expect(view.frame()).toContain("bye");
    expect(view.frame()).not.toContain("x ");
  });

  it("rejects a box outside 1 to 512 cells", () => {
    expect(() => TerminalSurface({ columns: 0 })).toThrow("columns");
    expect(() => TerminalSurface({ rows: 513 })).toThrow("rows");
  });

  it("documents a shell session whose frame the CellFrame contract accepts", async () => {
    const demo = doc.Demo();
    expect(validateContractValue("CellFrame", demo.props.frame)).toMatchObject({ ok: true });
    expect(demo.props.frame).toMatchObject({ columns: 56, rows: 8 });
    const view = await mount(demo);
    expect(view.frame()).toContain("app on main $ npm test");
    expect(view.frame()).toContain(" WARN  test/cache.test.ts: 1 test skipped");
    expect(view.frame()).toContain("91 passed | 1 skipped (92)");
    const styles = mountedInstances().map((instance) => JSON.stringify(instance.props.style));
    expect(styles).toContainEqual(expect.stringContaining('"color":"green"'));
    expect(styles).toContainEqual(expect.stringContaining('"color":"yellow"'));
  });
});
