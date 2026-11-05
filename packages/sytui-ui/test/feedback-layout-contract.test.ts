import {
  childAt,
  propArrayItem,
  renderNative,
  requireRender,
  type NativeRendered,
} from "./helpers.ts";
import { type UIElement } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import { Alert, ConfirmDialog, Progress, SplitPane, Text, Toast } from "../src/index.ts";

const ROWS = 16;

function renderAt(element: UIElement, columns: number): NativeRendered {
  return requireRender(
    renderNative(element, {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns, rows: ROWS },
    }),
  );
}

function expectBounded(rendered: NativeRendered, columns: number): void {
  expect(rendered.cellFrame).toMatchObject({ columns, rows: ROWS });
  expect(rendered.cellFrame.cells).toHaveLength(columns * ROWS);
  for (const placement of rendered.result.layout.placements) {
    const rect = placement.clippedRect ?? { x: 0, y: 0, width: 0, height: 0 };
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.y).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(columns);
    expect(rect.y + rect.height).toBeLessThanOrEqual(ROWS);
  }
}

function requiredSceneNode(rendered: NativeRendered, nodeId: string | undefined) {
  if (nodeId === undefined) throw new Error("native toast scene node is missing");
  const node = rendered.scene.nodes.find((candidate) => candidate.id === nodeId);
  if (node === undefined) throw new Error(`native toast scene node ${nodeId} is missing`);
  return node;
}

function requiredNativePlacement(rendered: NativeRendered, nodeId: string) {
  const placement = rendered.native.geometry?.placements.find(
    (candidate) => candidate.node === nodeId,
  );
  if (placement === undefined) throw new Error(`native toast placement ${nodeId} is missing`);
  return placement;
}

function requiredOverlayNode(rendered: NativeRendered) {
  const node = rendered.scene.nodes.find((candidate) => candidate.props.kind === "overlay");
  if (node === undefined) throw new Error("native toast overlay node is missing");
  return node;
}

describe("@sytui/ui feedback and layout contracts", () => {
  it("uses theme defaults while preserving caller classes", () => {
    // The tone carries the border colour, the caller's class lands last so it wins.
    const danger = Alert({ tone: "danger", className: "underline", message: "failed" }).props
      .className;
    expect(danger).toContain("border-danger");
    expect(danger).toMatch(/ underline$/u);
    // Every tone frames the surface in its own colour; warning is not folded into accent.
    for (const [tone, border] of [
      ["info", "border-accent"],
      ["success", "border-success"],
      ["warning", "border-warning"],
    ] as const) {
      expect(Alert({ tone, message: "m" }).props.className).toContain(border);
    }
    const loading = Toast({ loading: true, className: "underline", message: "working" }).props
      .className;
    expect(loading).toContain("border-accent");
    expect(loading).toContain("dim");
    expect(loading).toMatch(/ underline$/u);
    expect(ConfirmDialog({ open: true, className: "p-2" }).props.className).toContain(
      "border-accent",
    );
    expect(ConfirmDialog({ open: true, className: "p-2" }).props.className).toContain("p-2");
    expect(Progress({ value: 25, className: "bold" }).props.className).toBe("col fg-text bold");
    expect(Progress({ value: 25, className: "bold", noColor: true }).props.className).toContain(
      "p-1",
    );
    expect(
      SplitPane({ panes: [Text({ text: "a" }), Text({ text: "b" })] }).props.className,
    ).toContain("bg-surface");
  });

  it("keeps feedback and progress usable at the 20-column boundary", () => {
    expect.hasAssertions();
    const surfaces = [
      Alert({ tone: "danger", title: "failure", message: "retry", dismissible: true }),
      Toast({ open: true, loading: true, message: "uploading" }),
      ConfirmDialog({ open: true, columns: 20, message: "continue?" }),
      Progress({ value: 42, columns: 20, label: "upload" }),
    ];
    for (const surface of surfaces) expectBounded(renderAt(surface, 20), 20);
  });

  it("keeps modal toast scope evidence layout-neutral", () => {
    const modalToast = Toast({
      id: "toast",
      layer: "modal",
      message: "toast",
      open: true,
    });
    const popoverToast = Toast({
      id: "toast",
      layer: "popover",
      message: "toast",
      open: true,
    });
    const modal = renderAt(modalToast, 20);
    const popover = renderAt(popoverToast, 20);
    const modalRoot = requiredOverlayNode(modal);
    const popoverRoot = requiredOverlayNode(popover);
    expect(modalRoot.props).toMatchObject({ kind: "overlay", layer: "modal" });
    expect(popoverRoot.props).toMatchObject({ kind: "overlay", layer: "popover" });

    const modalPlacement = requiredNativePlacement(modal, modalRoot.id);
    const popoverPlacement = requiredNativePlacement(popover, popoverRoot.id);
    expect({
      rect: modalPlacement.rect,
      contentRect: modalPlacement.contentRect,
      clippedRect: modalPlacement.clippedRect,
      scrollExtent: modalPlacement.scrollExtent,
      scrollOffset: modalPlacement.scrollOffset,
      visible: modalPlacement.visible,
      isOverlay: modalPlacement.isOverlay,
    }).toEqual({
      rect: popoverPlacement.rect,
      contentRect: popoverPlacement.contentRect,
      clippedRect: popoverPlacement.clippedRect,
      scrollExtent: popoverPlacement.scrollExtent,
      scrollOffset: popoverPlacement.scrollOffset,
      visible: popoverPlacement.visible,
      isOverlay: popoverPlacement.isOverlay,
    });
    expect(modalPlacement.zIndex).toBe(2);
    expect(popoverPlacement.zIndex).toBe(1);

    const modalBackdrop = requiredSceneNode(modal, modal.scene.nodes.at(-1)?.id);
    expect(modalBackdrop.semantics).toBeNull();
    expect(modalBackdrop.style).toMatchObject({
      layout: {
        width: { kind: "cells", value: 0 },
        height: { kind: "cells", value: 0 },
        overflow: "clip",
      },
      interaction: { focusable: false, pointerEvents: "none" },
    });
    expect(modal.accessibility.nodes).not.toContainEqual(
      expect.objectContaining({ id: modalBackdrop.id }),
    );
    expect(modal.interaction.targets).toContainEqual(
      expect.objectContaining({
        nodeId: BigInt(modalBackdrop.id),
        focusable: false,
        pointerEvents: "none",
        visible: false,
      }),
    );
    expect(modal.interaction.hitRegions).toContainEqual(
      expect.objectContaining({
        targetId: BigInt(modalBackdrop.id),
        pointerEvents: "none",
        visible: false,
      }),
    );
    expect(requiredNativePlacement(modal, modalBackdrop.id)).toMatchObject({
      backdrop: true,
      rect: { width: 0, height: 0 },
      visible: false,
    });
  });

  it("keeps the compact split pane inert and pairs divider keyboard and pointer routes", () => {
    const split = SplitPane({
      columns: 20,
      panes: [Text({ text: "left" }), Text({ text: "right" })],
    });
    const divider = childAt(split, 1);
    expect(divider.props).toMatchObject({
      semantics: { role: "separator", value: "stacked", state: { disabled: true } },
      style: { interaction: { disabled: true, focusable: false } },
    });
    expect(propArrayItem(divider, "bindings", 3)).toMatchObject({
      commandId: "split-pane.resize",
      disabled: true,
      keyboardRoutes: [{ keys: ["Enter"] }],
      pointerRoutes: [{ gesture: "drag", button: "primary" }],
    });
    expectBounded(renderAt(split, 20), 20);
  });
});
