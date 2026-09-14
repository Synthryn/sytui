import { renderNative } from "./helpers.ts";
import { describe, expect, it } from "vitest";

import {
  Button,
  Drawer,
  List,
  ResponsiveShell,
  Stack,
  Text,
  type UIElement,
} from "../src/index.ts";

function childAt(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error(`missing child ${index}`);
  return child;
}

function requireRender<Value>(result: { readonly ok: boolean; readonly value?: Value }): Value {
  if (!result.ok || result.value === undefined) throw new Error("render failed");
  return result.value;
}

function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("expected a rendered node");
  return value;
}

function semanticNode(
  scene: ReturnType<typeof renderNative>["value"]["scene"],
  role: string,
  name: string,
) {
  return scene.nodes.find((node) => node.semantics?.name === name && node.semantics.role === role);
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
      const overlay = required(
        rendered.scene.nodes.find((node) => node.semantics?.role === "menu"),
      );
      const panel = required(rendered.scene.nodes.find((node) => node.id === overlay.children[0]));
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
      const primaryPlacement = placement(required(panel.children[1]));
      expect(primaryPlacement.clippedRect).toMatchObject({
        x: panelPlacement.contentRect.x,
        y: panelPlacement.contentRect.y + 1,
        width: panelPlacement.contentRect.width,
        height: 3,
      });
      expect(
        rendered.scene.nodes.filter((node) => node.semantics?.role === "heading"),
      ).toHaveLength(1);
      expect(
        rendered.scene.nodes
          .filter((node) => node.semantics?.role === "button")
          .filter((node) => node.semantics?.name === "close navigation"),
      ).toHaveLength(1);
      expect(rendered.scene.nodes.some((node) => node.semantics?.name === "primary action")).toBe(
        true,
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
    const panel = childAt(drawer, 0);
    const backdrop = childAt(drawer, 1);
    expect(panel.props).toMatchObject({ style: { layout: { direction: "column" } } });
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
    expect(modal.nodeIds.length).toBeGreaterThan(0);
    const backgroundButton = required(
      rendered.scene.nodes.find((node) => node.semantics?.name === "open sidebar"),
    );
    expect(modal.nodeIds).not.toContain(BigInt(backgroundButton.id));
    const backdropNode = required(semanticNode(rendered.scene, "region", "close sidebar"));
    expect(backdropNode?.style.interaction.focusable).toBe(false);
    expect(backdropNode?.bindings).toMatchObject([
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
    const backdropBindings = childAt(drawer, 1).props.bindings;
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
    expect(childAt(drawer, 1).props).toMatchObject({
      semantics: { role: "region", name: "dismiss files" },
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
    expect(childAt(drawer, 1).props).toHaveProperty("label", "");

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
