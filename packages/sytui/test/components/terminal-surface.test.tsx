import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import type { CellSurfaceFrame } from "@sytui/core";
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
    expect(view.legacyUsage()).toMatchObject({
      bridgeMounts: 0,
      bridgeUpdates: 0,
      rootFallbacks: 0,
    });
    expect(view.legacyUsage().byComponent).toEqual({});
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
});
