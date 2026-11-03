import { childAt, renderNative } from "./helpers.ts";
import { describe, expect, it } from "vitest";

import { Breadcrumb, MAX_BREADCRUMB_ITEMS } from "../src/index.ts";

describe("@sytui/ui Breadcrumb", () => {
  it("renders navigable ancestors and a semantic current link", () => {
    const breadcrumb = Breadcrumb({
      id: "path",
      currentId: "src",
      items: [
        { id: "workspace", label: "workspace", commandId: "workspace.open" },
        { id: "src", label: "src" },
      ],
    });

    expect(breadcrumb.props).toMatchObject({
      semantics: { role: "list", name: "breadcrumb", value: "2 breadcrumb items" },
    });
    expect(childAt(breadcrumb, 0).props).toMatchObject({
      semantics: { role: "button", name: "workspace" },
      bindings: [{ commandId: "workspace.open" }],
    });
    expect(childAt(breadcrumb, 1).props).toMatchObject({
      semantics: { role: "separator", value: "›" },
    });
    expect(childAt(breadcrumb, 2).props).toMatchObject({
      semantics: { role: "link", name: "src", value: "current", state: { selected: true } },
    });
  });

  it("keeps each ancestor link as wide as its label with the separators beside it", () => {
    const rendered = renderNative(
      Breadcrumb({
        items: [
          { id: "a", label: "home", commandId: "go" },
          { id: "b", label: "projects", commandId: "go" },
          { id: "c", label: "sytui" },
        ],
      }),
      { viewport: { columns: 60, rows: 4 } },
    ).value;
    const rects = ["home", "projects"].map((name) => {
      const node = rendered.scene.nodes.find((candidate) => candidate.semantics?.name === name);
      return rendered.result.layout.placements.find((item) => item.id === node?.id)?.rect;
    });
    // A stretched link would claim a share of the 60 columns; a link is its label.
    expect(rects.map((rect) => rect?.width)).toEqual([4, 8]);
    // The row reads as one path: "home › projects › sytui".
    expect(rendered.cellFrame.spans.map((span) => span.text).join("")).toContain("home›projects›");
  });

  it("keeps path materialization bounded and renders inside narrow viewports", () => {
    const breadcrumb = Breadcrumb({
      items: Array.from({ length: MAX_BREADCRUMB_ITEMS + 3 }, (_, index) => ({
        id: `item-${index}`,
        label: `item ${index}`,
      })),
    });
    expect(breadcrumb.children).toHaveLength(MAX_BREADCRUMB_ITEMS * 2 - 1);
    const rendered = renderNative(breadcrumb, { viewport: { columns: 20, rows: 8 } }).value;
    expect(rendered.cellFrame.columns).toBeGreaterThan(0);
    expect(rendered.cellFrame.columns).toBeLessThanOrEqual(20);
  });

  it("keeps item identity when the path is reordered", () => {
    const first = Breadcrumb({
      id: "path",
      items: [
        { id: "workspace", label: "workspace" },
        { id: "src", label: "src" },
      ],
    });
    const reordered = Breadcrumb({
      id: "path",
      items: [
        { id: "src", label: "src" },
        { id: "workspace", label: "workspace" },
      ],
    });

    expect(first.children[0]?.props.id).toBe("path:breadcrumb-item:key-workspace");
    expect(reordered.children[2]?.props.id).toBe("path:breadcrumb-item:key-workspace");
  });
});
