import { describe, expect, it } from "vitest";

import { childAt, nodeForCommand, projectUi, propArrayItem } from "./helpers.ts";
import { ResizableRegion, Text, createActionRegistry } from "../src/index.ts";
import type { UIElement } from "@sytui/jsx";

function byId(element: UIElement, id: string): UIElement {
  const queue = [...element.children];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) continue;
    if (current.props.id === id) return current;
    queue.push(...current.children);
  }
  throw new Error(`missing ${id}`);
}

function pointerButtonFor(
  scene: ReturnType<typeof projectUi>,
  label: string,
): ReturnType<typeof projectUi>["nodes"][number] {
  const node = scene.nodes.find(
    (candidate) => candidate.semantics?.name === label && candidate.semantics.role === "button",
  );
  if (node === undefined) throw new Error(`missing pointer affordance ${label}`);
  return node;
}

function separatorFor(
  scene: ReturnType<typeof projectUi>,
): ReturnType<typeof projectUi>["nodes"][number] {
  const node = scene.nodes.find((candidate) => candidate.semantics?.role === "separator");
  if (node === undefined) throw new Error("missing resize handle");
  return node;
}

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

  it("renders pointer buttons that dispatch the existing resize commands", async () => {
    const region = ResizableRegion({
      id: "panel",
      label: "details",
      columns: 20,
      rows: 8,
      size: 10,
      children: Text({ text: "content" }),
    });
    const handle = childAt(region, 1);
    const affordances = handle.children.slice(1);
    const commands = [
      ["resizable-region.resize-decrease", "decrease details resize handle", "ArrowLeft"],
      ["resizable-region.resize-increase", "increase details resize handle", "ArrowRight"],
      ["resizable-region.resize-reset", "reset details resize handle", "Home"],
      ["resizable-region.cancel", "cancel details resize handle", "Escape"],
    ] as const;

    expect(affordances).toHaveLength(commands.length);
    for (const [, label] of commands) {
      const button = affordances.find((candidate) => candidate.props.label === label);
      expect(button?.props.semantics).toMatchObject({
        role: "button",
        name: label,
      });
      expect(button?.props.style).toMatchObject({ interaction: { focusable: false } });
    }
    const scene = projectUi(region);
    const registry = createActionRegistry();
    for (const [commandId] of commands) {
      expect(registry.register(commandId, () => undefined)).toMatchObject({ ok: true });
    }
    for (const [commandId, label, key] of commands) {
      const keyboardNode = nodeForCommand(scene, commandId);
      const pointerNode = pointerButtonFor(scene, label);
      await expect(
        registry.dispatch(scene, keyboardNode.id, { kind: "keyboard", key }),
      ).resolves.toMatchObject({
        ok: true,
        value: { commandId },
      });
      await expect(
        registry.dispatch(scene, pointerNode.id, {
          kind: "pointer",
          gesture: "activate",
          button: "primary",
        }),
      ).resolves.toMatchObject({ ok: true, value: { commandId } });
    }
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
    const content = byId(region, "inspector:content");
    const handle = byId(region, "inspector:handle");

    expect(region.props.className).toContain("border-border bg-surface");
    expect(region.props).toMatchObject({
      style: {
        layout: {
          direction: "column",
          width: { kind: "cells", value: 9 },
          height: { kind: "cells", value: 9 },
          padding: 1,
        },
      },
      semantics: { value: "both bottom-right" },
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

  it.each([
    ["top-left", 0, 0],
    ["top-right", 0, 1],
    ["bottom-left", 1, 0],
    ["bottom-right", 1, 1],
  ] as const)(
    "places the %s corner handle and preserves both axis routes",
    (corner, row, column) => {
      const region = ResizableRegion({
        id: `corner-${corner}`,
        corner,
        columns: 20,
        rows: 12,
        width: 6,
        height: 4,
        minWidth: 3,
        maxWidth: 8,
        minHeight: 2,
        maxHeight: 6,
        children: "content",
      });
      const frame = childAt(region, row);
      const handleRow = childAt(frame, column);
      const handle = byId(region, `corner-${corner}:handle`);

      expect(handleRow).toBe(handle);
      expect(handle.props).toMatchObject({
        style: {
          layout: {
            width: { kind: "cells", value: 1 },
            height: { kind: "cells", value: 1 },
          },
        },
        semantics: { value: `both ${corner}` },
      });
      expect(propArrayItem(handle, "bindings", 0)).toMatchObject({
        commandId: "resizable-region.resize-decrease",
        keyboardRoutes: [{ keys: ["ArrowLeft"] }, { keys: ["ArrowUp"] }],
      });
      expect(propArrayItem(handle, "bindings", 1)).toMatchObject({
        commandId: "resizable-region.resize-increase",
        keyboardRoutes: [{ keys: ["ArrowRight"] }, { keys: ["ArrowDown"] }],
      });
    },
  );

  it("projects corner pointer affordances outside the one-cell handle", async () => {
    const region = ResizableRegion({
      id: "both",
      axis: "both",
      columns: 20,
      rows: 12,
      width: 6,
      height: 4,
      children: "content",
    });
    const handle = byId(region, "both:handle");
    const scene = projectUi(region);
    const registry = createActionRegistry();
    const commands = [
      ["resizable-region.resize-decrease", "decrease resizable region resize handle", "ArrowLeft"],
      ["resizable-region.resize-increase", "increase resizable region resize handle", "ArrowRight"],
      ["resizable-region.resize-reset", "reset resizable region resize handle", "Home"],
      ["resizable-region.cancel", "cancel resizable region resize handle", "Escape"],
    ] as const;

    expect(handle.children).toHaveLength(1);
    for (const [commandId] of commands) {
      expect(registry.register(commandId, () => undefined)).toMatchObject({ ok: true });
    }
    for (const [commandId, label, key] of commands) {
      const keyboardNode = separatorFor(scene);
      const pointerNode = pointerButtonFor(scene, label);
      expect(pointerNode.id).not.toBe(keyboardNode.id);
      await expect(
        registry.dispatch(scene, keyboardNode.id, { kind: "keyboard", key }),
      ).resolves.toMatchObject({ ok: true, value: { commandId } });
      await expect(
        registry.dispatch(scene, pointerNode.id, {
          kind: "pointer",
          gesture: "activate",
          button: "primary",
        }),
      ).resolves.toMatchObject({ ok: true, value: { commandId } });
    }
  });

  it("bounds independent corner axes and retains cancel after a drag route", () => {
    const region = ResizableRegion({
      id: "bounded-corner",
      corner: "top-left",
      columns: 20,
      rows: 12,
      width: Number.MAX_SAFE_INTEGER,
      height: Number.MAX_SAFE_INTEGER,
      minWidth: 9,
      maxWidth: 3,
      minHeight: 8,
      maxHeight: 2,
      children: "content",
    });
    const content = byId(region, "bounded-corner:content");
    const handle = byId(region, "bounded-corner:handle");

    expect(content.props.style).toMatchObject({
      layout: {
        width: { kind: "cells", value: 3 },
        height: { kind: "cells", value: 2 },
      },
    });
    expect(region.props.style).toMatchObject({
      layout: {
        width: { kind: "cells", value: 4 },
        height: { kind: "cells", value: 3 },
      },
    });
    expect(propArrayItem(handle, "bindings", 3)).toMatchObject({
      commandId: "resizable-region.resize",
      pointerRoutes: [{ gesture: "drag", button: "primary" }],
    });
    expect(propArrayItem(handle, "bindings", 4)).toMatchObject({
      commandId: "resizable-region.cancel",
      keyboardRoutes: [{ keys: ["Escape"] }],
    });
  });
});
