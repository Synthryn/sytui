import { describe, expect, it } from "vitest";
import { Overlay, Text, View, type UIElement } from "@sytui/jsx";
import type { NativeGeometryPlacement } from "@sytui/host-node";

import { renderComponent, type ComponentTestSource } from "../src/index.ts";

interface ModalState {
  readonly nestedOpen: boolean;
  readonly open: boolean;
}

describe("component renderer modal stacking", () => {
  it("keeps native cells, modal focus traps, backdrop ownership, and teardown aligned", async () => {
    let state: ModalState = { nestedOpen: false, open: true };
    let notify: (() => void) | undefined;
    const source: ComponentTestSource<ModalState> = {
      dispose: () => undefined,
      getSnapshot: () => state,
      render: (snapshot) => modalScene(snapshot),
      subscribe: (listener) => {
        notify = listener;
        return () => {
          notify = undefined;
        };
      },
    };
    const renderer = renderComponent(source, {
      actions: {
        "modal.open-nested": () => {
          state = { ...state, nestedOpen: true };
          notify?.();
        },
        "modal.dismiss-inner": () => {
          state = { ...state, nestedOpen: false };
          notify?.();
        },
        "modal.dismiss-outer": () => {
          state = { nestedOpen: false, open: false };
          notify?.();
        },
      },
      viewport: { columns: 20, rows: 4 },
    });
    try {
      expect(modalPlacementIds(renderer)).toEqual(["10", "13", "15", "11", "12"]);
      expect(nativePlacement(renderer, "13")).toMatchObject({ backdrop: true });
      const initialNativeText = renderer.native.applied.nativeFrame?.spans
        .map((span) => span.text)
        .join("");
      expect(initialNativeText).toContain("OUTER");
      expect(initialNativeText).toContain("SECOND");
      expect(renderer.output.interaction.focusScopes).toEqual([
        { id: "root", inert: true, nodeIds: [2n] },
        { id: "modal", modal: true, nodeIds: [11n, 12n], parentId: "root" },
      ]);
      expect(renderer.semantic.focusedNodeId).toBe("11");

      await expect(renderer.user.keyboard("Tab")).resolves.toMatchObject({ ok: true });
      expect(renderer.semantic.focusedNodeId).toBe("12");
      await expect(renderer.user.keyboard("Tab")).resolves.toMatchObject({ ok: true });
      expect(renderer.semantic.focusedNodeId).toBe("11");

      await expect(
        renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "outer panel" })),
      ).resolves.toMatchObject({ ok: true });
      expect(modalPlacementIds(renderer)).toEqual([
        "10",
        "13",
        "15",
        "11",
        "12",
        "20",
        "23",
        "21",
        "22",
      ]);
      expect(nativePlacement(renderer, "23")).toMatchObject({ backdrop: true });
      expect(renderer.output.interaction.focusScopes.at(-1)).toEqual({
        id: "modal:20",
        modal: true,
        nodeIds: [21n, 22n],
        parentId: "modal",
      });
      expect(renderer.semantic.focusedNodeId).toBe("21");

      await expect(renderer.user.keyboard("Tab")).resolves.toMatchObject({ ok: true });
      expect(renderer.semantic.focusedNodeId).toBe("22");
      await expect(renderer.user.keyboard("Tab")).resolves.toMatchObject({ ok: true });
      expect(renderer.semantic.focusedNodeId).toBe("21");

      await expect(
        renderer.user.clickTarget(renderer.screen.getByRole("region", { name: "dismiss inner" })),
      ).resolves.toMatchObject({
        ok: true,
        value: { pointer: { activated: true, ownerId: 20n, targetId: 23n } },
      });
      expect(modalPlacementIds(renderer)).toEqual(["10", "13", "15", "11", "12"]);
      expect(renderer.semantic.focusedNodeId).toBe("11");

      await expect(
        renderer.user.clickTarget(renderer.screen.getByRole("region", { name: "dismiss outer" })),
      ).resolves.toMatchObject({
        ok: true,
        value: { pointer: { activated: true, ownerId: 10n, targetId: 13n } },
      });
      expect(modalPlacementIds(renderer)).toEqual([]);
      expect(renderer.screen.text).toContain("BACKGROUND");
      expect(renderer.screen.text).not.toContain("OUTER");
      expect(renderer.native.applied.nativeFrame?.spans.map((span) => span.text).join("")).toBe(
        "BACKGROUND",
      );
      expect(renderer.native.output.byteLength).toBeGreaterThan(0);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });
});

function modalScene(state: ModalState): UIElement {
  return View({
    children: [
      View({
        id: 2n,
        children: Text({ text: "BACKGROUND" }),
        semantics: { name: "background", role: "button" },
        style: {
          interaction: { focusable: true },
          layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 20 } },
        },
      }),
      ...(state.open ? [outerModal(state.nestedOpen)] : []),
    ],
    id: 1n,
    style: {
      layout: {
        direction: "column",
        height: { kind: "cells", value: 4 },
        width: { kind: "cells", value: 20 },
      },
    },
  });
}

function outerModal(nestedOpen: boolean): UIElement {
  return Overlay({
    id: 10n,
    layer: "modal",
    style: {
      layout: {
        direction: "row",
        height: { kind: "cells", value: 4 },
        width: { kind: "cells", value: 20 },
      },
      paint: { background: "surface" },
    },
    children: [
      View({
        id: 15n,
        children: [
          modalButton(11n, "outer panel", "OUTER", "modal.open-nested", 16, 1),
          modalButton(12n, "outer second", "SECOND", undefined, 16, 1),
          ...(nestedOpen ? [innerModal()] : []),
        ],
        style: {
          layout: {
            direction: "column",
            height: { kind: "cells", value: 4 },
            overflow: "visible",
            overflowX: "visible",
            overflowY: "visible",
            scrollbarWidth: 0,
            width: { kind: "cells", value: 16 },
          },
        },
      }),
      backdrop(13n, "dismiss outer", "modal.dismiss-outer", 4),
    ],
  });
}

function innerModal(): UIElement {
  return Overlay({
    id: 20n,
    layer: "modal",
    style: {
      layout: {
        direction: "row",
        height: { kind: "cells", value: 2 },
        width: { kind: "cells", value: 16 },
      },
      paint: { background: "surface" },
    },
    children: [
      modalButton(21n, "inner panel", "INNER", undefined, 5, 2),
      modalButton(22n, "inner second", "INNER-SECOND", undefined, 6, 2),
      backdrop(23n, "dismiss inner", "modal.dismiss-inner", 2),
    ],
  });
}

function modalButton(
  id: bigint,
  name: string,
  text: string,
  commandId: string | undefined,
  width: number,
  height: number,
): UIElement {
  return View({
    ...(commandId === undefined
      ? {}
      : {
          bindings: [
            {
              commandId,
              pointerRoutes: [{ button: "primary", gesture: "activate" }],
            },
          ],
        }),
    id,
    children: Text({ text }),
    semantics: { name, role: "button" },
    style: {
      interaction: { focusable: true },
      layout: { height: { kind: "cells", value: height }, width: { kind: "cells", value: width } },
    },
  });
}

function backdrop(id: bigint, name: string, commandId: string, height: number): UIElement {
  return View({
    bindings: [
      {
        commandId,
        pointerRoutes: [
          { button: "primary", gesture: "activate" },
          { button: "secondary", gesture: "context" },
        ],
      },
    ],
    id,
    stacking: "backdrop",
    semantics: { name, role: "region" },
    style: {
      interaction: { focusable: false, pointerEvents: "auto" },
      layout: {
        height: { kind: "cells", value: height },
        width: { kind: "fraction", weight: 1 },
      },
    },
  });
}

function modalPlacementIds(renderer: ReturnType<typeof renderComponent>): readonly string[] {
  const modalIds = new Set(["10", "11", "12", "13", "15", "20", "21", "22", "23"]);
  return (renderer.native.geometry?.placements ?? [])
    .filter((placement) => modalIds.has(placement.node))
    .map((placement) => placement.node);
}

function nativePlacement(
  renderer: ReturnType<typeof renderComponent>,
  node: string,
): NativeGeometryPlacement {
  const placement = renderer.native.geometry?.placements.find(
    (candidate) => candidate.node === node,
  );
  if (placement === undefined) throw new Error(`native modal placement ${node} is missing`);
  return placement;
}
