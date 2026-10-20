import {
  getElementByRole,
  isBackdrop,
  renderNative,
  requireRender,
  sceneNodeByRole,
} from "./helpers.ts";
import { describe, expect, it } from "vitest";

import { Button, Drawer, List, ResponsiveShell, Stack, Text } from "../src/index.ts";

function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("expected a rendered node");
  return value;
}

describe("@sytui/ui drawer interaction", () => {
  it.each([20, 120])(
    "bounds a populated drawer and occludes its underlay at %i columns",
    (columns) => {
      const rows = 8;
      const panelWidth = Math.min(40, Math.max(1, columns - 5));
      const drawer = Drawer({
        open: true,
        label: "navigation",
        panelWidth,
        title: Text({ text: "Navigation" }),
        children: [
          Button({
            label: "primary action",
            commandId: "primary",
            children: Text({ text: "primary" }),
          }),
          ...Array.from({ length: 12 }, (_, index) => Text({ text: `row-${String(index)}` })),
        ],
      });
      const rendered = requireRender(
        renderNative(
          Stack({
            direction: "column",
            style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
            children: [Text({ text: "UNDERLAY" }), drawer],
          }),
          { sessionGeneration: 1n, revision: 1n, baseRevision: null, viewport: { columns, rows } },
        ),
      );
      const overlay = sceneNodeByRole(rendered.scene, "menu", "navigation");
      const backdrop = sceneNodeByRole(rendered.scene, "region", "close navigation");
      const [panelId, ...extraPanels] = overlay.children.filter((id) => id !== backdrop.id);
      expect(extraPanels).toEqual([]);
      const panel = required(rendered.scene.nodes.find((node) => node.id === panelId));
      const placement = (id: string) =>
        required(rendered.result.layout.placements.find((item) => item.id === id));
      const overlayPlacement = placement(overlay.id);
      const panelPlacement = placement(panel.id);
      expect(overlayPlacement.rect).toEqual({ x: 0, y: 0, width: columns, height: rows });
      expect(panelPlacement.rect).toEqual({
        x: 0,
        y: 0,
        width: panelWidth,
        height: rows,
      });
      const primaryPlacement = placement(
        sceneNodeByRole(rendered.scene, "button", "primary action").id,
      );
      expect(primaryPlacement.clippedRect).toMatchObject({
        x: panelPlacement.contentRect.x,
        y: panelPlacement.contentRect.y + 1,
        width: panelPlacement.contentRect.width,
        height: 3,
      });
      expect(sceneNodeByRole(rendered.scene, "heading").semantics?.name).toBe("navigation title");
      expect(sceneNodeByRole(rendered.scene, "button", "close navigation").bindings).toEqual(
        expect.arrayContaining([expect.objectContaining({ commandId: "popover.close" })]),
      );
      expect(rendered.result.frame.spans.some((span) => span.text.includes("UNDERLAY"))).toBe(
        false,
      );
    },
  );

  it("renders a full-width modal with a non-focusable primary-click backdrop", () => {
    const drawer = Drawer({
      id: "drawer",
      open: true,
      label: "navigation",
      children: List({
        label: "navigation items",
        items: [{ id: "home", label: "home" }],
      }),
    });

    expect(drawer).toMatchObject({
      kind: "overlay",
      props: {
        layer: "modal",
        style: {
          layout: {
            direction: "row",
            width: { kind: "percent", basisPoints: 10_000 },
            height: { kind: "percent", basisPoints: 10_000 },
          },
        },
      },
    });
    const backdrop = getElementByRole(drawer, "region", "close navigation");
    expect(isBackdrop(backdrop)).toBe(true);
    const [panel, ...extraPanels] = drawer.children.filter((child) => child !== backdrop);
    expect(extraPanels).toEqual([]);
    expect(panel?.props).toMatchObject({ style: { layout: { direction: "column" } } });
    expect(backdrop).toMatchObject({
      kind: "view",
      props: {
        semantics: { role: "region", name: "close navigation" },
        style: {
          layout: {
            width: { kind: "fraction", weight: 1 },
            height: { kind: "percent", basisPoints: 10_000 },
          },
          interaction: { disabled: false, focusable: false, pointerEvents: "auto" },
        },
        bindings: [
          {
            commandId: "popover.close",
            pointerRoutes: [
              { gesture: "activate", button: "primary" },
              { gesture: "context", button: "secondary" },
            ],
          },
        ],
      },
    });

    const rendered = requireRender(
      renderNative(
        ResponsiveShell({
          id: "shell",
          columns: 20,
          drawerOpen: true,
          sidebar: List({
            label: "navigation",
            items: [{ id: "home", label: "home" }],
          }),
          children: Text({ text: "content" }),
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 8 },
        },
      ),
    );
    const modal = required(rendered.interaction.focusScopes.find((scope) => scope.modal === true));
    const drawerItem = sceneNodeByRole(rendered.scene, "listitem", "home");
    expect(modal.nodeIds).toContain(BigInt(drawerItem.id));
    const backgroundButton = required(
      rendered.scene.nodes.find((node) => node.semantics?.name === "open sidebar"),
    );
    expect(modal.nodeIds).not.toContain(BigInt(backgroundButton.id));
    const backdropNode = sceneNodeByRole(rendered.scene, "region", "close sidebar");
    expect(backdropNode.style.interaction.focusable).toBe(false);
    expect(modal.nodeIds).not.toContain(BigInt(backdropNode.id));
    expect(backdropNode.bindings).toMatchObject([
      {
        commandId: "shell.drawer.close",
        pointerRoutes: [
          { gesture: "activate", button: "primary" },
          { gesture: "context", button: "secondary" },
        ],
      },
    ]);
    const backdropPlacement = required(
      rendered.result.layout.placements.find((placement) => placement.id === backdropNode.id),
    );
    expect(backdropPlacement.rect).toMatchObject({ x: 15, y: 0, width: 5, height: 8 });
  });

  it("keeps Escape and primary backdrop clicks on one close command", () => {
    const drawer = Drawer({
      open: true,
      label: "quick menu",
      closeCommandId: "drawer.dismiss",
      children: Text({ text: "menu" }),
    });
    const rootBindings = drawer.props.bindings;
    const backdropBindings = getElementByRole(drawer, "region", "close quick menu").props.bindings;
    expect(rootBindings).toMatchObject([
      {
        commandId: "drawer.dismiss",
        keyboardRoutes: [{ keys: ["Escape"] }],
      },
    ]);
    expect(backdropBindings).toMatchObject([
      {
        commandId: "drawer.dismiss",
        pointerRoutes: [
          { gesture: "activate", button: "primary" },
          { gesture: "context", button: "secondary" },
        ],
      },
    ]);
  });

  it("allows callers to replace the backdrop command without losing modal semantics", () => {
    const drawer = Drawer({
      open: true,
      label: "files",
      closeCommandId: "files.close",
      backdropCommandId: "files.backdrop",
      backdropLabel: "dismiss files",
      children: Button({ label: "Open file", commandId: "files.open" }),
    });

    expect(drawer.props).toMatchObject({ layer: "modal", semantics: { role: "menu" } });
    const backdrop = getElementByRole(drawer, "region", "dismiss files");
    expect(backdrop.props).toMatchObject({
      label: "",
      bindings: [
        {
          commandId: "files.backdrop",
          pointerRoutes: [
            { gesture: "activate", button: "primary" },
            { gesture: "context", button: "secondary" },
          ],
        },
      ],
    });

    const rendered = requireRender(
      renderNative(drawer, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 120, rows: 8 },
      }),
    );
    const frameText = rendered.result.frame.spans.map((span) => span.text).join("");
    expect(frameText).not.toContain("dismiss files");
    expect(
      rendered.result.accessibility.nodes
        .filter((node) => node.role === "region")
        .find((node) => node.name === "dismiss files"),
    ).toBeDefined();
  });

  it.each([20, 120])("keeps the drawer close name semantic-only at %i columns", (columns) => {
    const drawer = Drawer({
      columns,
      open: true,
      label: "drawer",
      panelWidth: 20,
      children: Text({ text: "content" }),
    });
    const rendered = requireRender(
      renderNative(drawer, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns, rows: 8 },
      }),
    );
    const closeName = "close drawer";
    const frameText = rendered.result.frame.spans.map((span) => span.text).join("");

    expect(
      rendered.result.accessibility.nodes
        .filter((node) => node.role === "button")
        .filter((node) => node.name === closeName),
    ).toHaveLength(1);
    const backdrop = rendered.result.accessibility.nodes.find((node) => node.role === "region");
    expect(backdrop?.name).toBe(closeName);
    expect(frameText.match(/close drawer/gu)).toHaveLength(1);
  });
});
