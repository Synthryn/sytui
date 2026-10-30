import { describe, expect, it } from "vitest";
import { HostIdentityReconciler, lowerSemanticTreeWithMetadata, type UIElement } from "@sytui/jsx";
import { Navbar, Panel, Sidebar, Stack } from "../src/layout.ts";
import { Column, Row } from "../src/layout-primitives.ts";

function retained(element: UIElement, name: string): unknown {
  const projection = lowerSemanticTreeWithMetadata(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns: 20, rows: 8 },
  });
  if (!projection.ok) throw new Error(JSON.stringify(projection.error));
  const batch = new HostIdentityReconciler().reconcile(projection.value.nativeRoot).batch;
  const operation = batch.operations.find(
    (entry) => entry.kind === "set-style" && entry.name === name,
  );
  return operation?.kind === "set-style" ? operation.value : undefined;
}

const text = (value: string): Readonly<{ kind: "text"; value: string }> => ({
  kind: "text",
  value,
});

describe("component layout precedence", () => {
  it("lets utilities override component defaults without changing explicit direction", () => {
    expect(retained(Stack({ className: "flex-row" }), "direction")).toEqual(text("row"));
    expect(retained(Panel({ className: "flex-row" }), "direction")).toEqual(text("row"));
    expect(retained(Stack({ direction: "column", className: "flex-row" }), "direction")).toEqual(
      text("column"),
    );
    expect(retained(Column({ className: "flex-row" }), "direction")).toEqual(text("column"));
    expect(retained(Row({ className: "flex-col" }), "direction")).toEqual(text("row"));
  });

  it("preserves caller variant, inline and part overrides", () => {
    const spaced = Stack({ style: { layout: { gap: 3 } } });
    expect(retained(spaced, "direction")).toEqual(text("column"));
    expect(retained(spaced, "gap")).toEqual({ kind: "integer", value: 3n });
    expect(
      retained(Stack({ style: { variant: { layout: { direction: "row" } } } }), "direction"),
    ).toEqual(text("row"));
    expect(
      retained(
        Stack({ className: "flex-col", style: { layout: { direction: "row" } } }),
        "direction",
      ),
    ).toEqual(text("row"));
    const element = Stack({
      className: "flex-row",
      style: { layout: { direction: "row" }, variant: { layout: { gap: 2 } } },
      partStyles: { root: { style: { layout: { direction: "column" } } } },
    });
    expect(retained(element, "direction")).toEqual(text("column"));
    expect(retained(element, "gap")).toEqual({ kind: "integer", value: 2n });
  });

  it("keeps supplied and collapsed sidebar dimensions above utilities", () => {
    expect(retained(Sidebar({ className: "w-9" }), "width")).toEqual(text("cells:9"));
    expect(retained(Sidebar({ width: 12, className: "w-9" }), "width")).toEqual(text("cells:12"));
    expect(retained(Sidebar({ expanded: false, className: "w-9" }), "width")).toEqual(
      text("cells:3"),
    );
    expect(retained(Sidebar({ width: 2, collapsedWidth: 3, expanded: false }), "width")).toEqual(
      text("cells:2"),
    );
  });

  it("keeps responsive navbar defaults overridable in both branches", () => {
    expect(retained(Navbar({ columns: 20 }), "direction")).toEqual(text("column"));
    expect(retained(Navbar({ columns: 20 }), "width")).toEqual(text("percent:10000"));
    expect(retained(Navbar({ columns: 40 }), "height")).toEqual(text("cells:1"));
    expect(retained(Navbar({ columns: 40 }), "direction")).toEqual(text("row"));
    expect(retained(Navbar({ columns: 20, className: "flex-row w-9" }), "direction")).toEqual(
      text("row"),
    );
    expect(retained(Navbar({ columns: 20, className: "w-9" }), "width")).toEqual(text("cells:9"));
    expect(retained(Navbar({ columns: 40, className: "h-3" }), "height")).toEqual(text("cells:3"));
  });
});
