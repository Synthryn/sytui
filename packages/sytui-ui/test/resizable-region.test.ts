import { describe, expect, it } from "vitest";

import { childAt, projectUi, propArrayItem } from "./helpers.ts";
import { ResizableRegion, Text } from "../src/index.ts";

describe("@sytui/ui resizable region", () => {
  it("renders a bounded horizontal region with an accessible cell handle", () => {
    const region = ResizableRegion({
      id: "panel",
      label: "details",
      columns: 80,
      size: 50,
      minSize: 10,
      maxSize: 60,
      children: Text({ text: "content" }),
    });
    const content = childAt(region, 0);
    const handle = childAt(region, 1);

    expect(region.props).toMatchObject({
      id: "panel",
      semantics: {
        role: "region",
        name: "details",
        relationships: ["panel:content", "panel:handle"],
      },
      style: { layout: { direction: "row", width: { kind: "cells", value: 51 } } },
    });
    expect(content.props).toMatchObject({
      id: "panel:content",
      style: { layout: { width: { kind: "cells", value: 50 }, height: { kind: "fraction" } } },
    });
    expect(handle.props).toMatchObject({
      id: "panel:handle",
      semantics: {
        role: "separator",
        name: "details resize handle",
        state: { disabled: false },
      },
      style: {
        layout: { width: { kind: "cells", value: 1 } },
        interaction: { focusable: true, disabled: false },
      },
      bindings: [
        {
          commandId: "resizable-region.resize-decrease",
          keyboardRoutes: [{ keys: ["ArrowLeft"] }],
        },
        {
          commandId: "resizable-region.resize-increase",
          keyboardRoutes: [{ keys: ["ArrowRight"] }],
        },
        { commandId: "resizable-region.resize-reset", keyboardRoutes: [{ keys: ["Home"] }] },
        {
          commandId: "resizable-region.resize",
          pointerRoutes: [{ gesture: "drag", button: "primary" }],
        },
        { commandId: "resizable-region.cancel", keyboardRoutes: [{ keys: ["Escape"] }] },
      ],
    });
    expect(childAt(handle, 0)).toMatchObject({ props: { text: "│" } });
  });

  it("clamps unsafe dimensions and uses vertical routes and leading edges", () => {
    const region = ResizableRegion({
      id: "console",
      orientation: "vertical",
      edge: "top",
      rows: Number.MAX_SAFE_INTEGER,
      size: Number.MAX_SAFE_INTEGER,
      minSize: 9,
      maxSize: 4,
      children: "content",
    });
    const handle = childAt(region, 0);
    const content = childAt(region, 1);

    expect(region.props.style).toMatchObject({
      layout: { direction: "column", height: { kind: "cells", value: 5 } },
    });
    expect(content.props.style).toMatchObject({
      layout: { height: { kind: "cells", value: 4 } },
    });
    expect(propArrayItem(handle, "bindings", 0)).toMatchObject({
      commandId: "resizable-region.resize-decrease",
      keyboardRoutes: [{ keys: ["ArrowUp"] }],
    });
    expect(propArrayItem(handle, "bindings", 1)).toMatchObject({
      commandId: "resizable-region.resize-increase",
      keyboardRoutes: [{ keys: ["ArrowDown"] }],
    });
  });

  it("keeps a corner handle to one cell and preserves part overrides", () => {
    const region = ResizableRegion({
      id: "inspector",
      axis: "horizontal",
      corner: "bottom-right",
      columns: 20,
      size: 8,
      className: "border-border",
      partStyles: {
        root: { className: "bg-surface", style: { layout: { padding: 1 } } },
        content: { className: "underline" },
        handle: { className: "bold", style: { paint: { foreground: "accent" } } },
      },
      children: "content",
    });
    const content = childAt(region, 0);
    const handle = childAt(region, 1);

    expect(region.props.className).toContain("border-border bg-surface");
    expect(region.props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 9 }, padding: 1 } },
    });
    expect(content.props).toMatchObject({ className: "underline" });
    expect(handle.props).toMatchObject({
      className: "bold",
      style: {
        layout: { width: { kind: "cells", value: 1 }, height: { kind: "cells", value: 1 } },
        paint: { foreground: "accent" },
      },
    });
  });

  it("disables generated and caller-provided handle routes without removing them", () => {
    const region = ResizableRegion({
      disabled: true,
      handleBindings: [{ commandId: "resize.custom" }],
      bindings: [{ commandId: "region.custom" }],
      children: "content",
    });
    const handle = childAt(region, 1);

    expect(region.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: false } },
      bindings: [{ commandId: "region.custom", disabled: true }],
    });
    expect(handle.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: false } },
      bindings: [{ commandId: "resize.custom", disabled: true }],
    });
  });

  it("keeps the handle in the projected semantic tree for viewport fallback", () => {
    const scene = projectUi(ResizableRegion({ columns: 20, rows: 8, children: "content" }));
    expect(scene.nodes.find((node) => node.semantics?.role === "separator")).toBeDefined();
  });
});
