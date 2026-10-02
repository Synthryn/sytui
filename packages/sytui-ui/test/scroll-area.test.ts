import { describe, expect, it } from "vitest";

import { lowerSemanticTree } from "@sytui/jsx";
import {
  VirtualizationController,
  type VirtualizationMeasuredCommit,
  type VirtualizationMeasuredTarget,
} from "@sytui/controllers";
import type { NativeAppliedCommit, NativeGeometryTarget } from "@sytui/host-node";
import { createScrollBarModel, MAX_SCROLLBAR_TRACK, ScrollArea, Text } from "../src/index.ts";

type ProjectResult = ReturnType<typeof lowerSemanticTree>;

type Assert<Value extends true> = Value;

export type NativeAppliedCommitFitsScrollArea = Assert<
  NativeAppliedCommit extends VirtualizationMeasuredCommit ? true : false
>;
export type NativeGeometryTargetFitsScrollArea = Assert<
  NativeGeometryTarget extends VirtualizationMeasuredTarget ? true : false
>;

function requireScrollViewport(result: ProjectResult) {
  if (!result.ok) throw new Error(result.error.code);
  const viewport = result.value.nodes.find((node) => node.kind === "ScrollArea");
  if (viewport === undefined) throw new Error("missing scroll viewport");
  return viewport;
}

function requireScrollBinding(result: ProjectResult) {
  const viewport = requireScrollViewport(result);
  const binding = viewport.bindings[0];
  if (binding === undefined) throw new Error("missing scroll binding");
  return binding;
}

function hasKeyboardRoute(
  routes: readonly { readonly keys: readonly string[] }[],
  key: string,
): boolean {
  return routes.some((route) => route.keys[0] === key);
}

function hasPointerRoute(
  routes: readonly {
    readonly gesture: string;
    readonly button?: string | null;
  }[],
  gesture: string,
  button: string | null,
): boolean {
  return routes.some((route) => route.gesture === gesture && route.button === button);
}

describe("ScrollBarModel", () => {
  it("keeps paging and Home/End movement bounded", () => {
    const model = createScrollBarModel({ contentSize: 100, viewportSize: 10 });

    expect(model).toMatchObject({
      contentSize: 100,
      viewportSize: 10,
      offset: 0,
      maxOffset: 90,
      canScrollUp: false,
      canScrollDown: true,
      geometry: {
        trackSize: 10,
        thumbSize: 1,
        thumbStart: 0,
        maxThumbStart: 9,
        narrow: false,
      },
    });
    expect(model.pageDown().offset).toBe(10);
    expect(model.pageDown().pageUp().offset).toBe(0);
    expect(model.end().offset).toBe(90);
    expect(model.end().pageDown().offset).toBe(90);
    expect(model.end().home().offset).toBe(0);
    expect(model.scrollBy(Number.NaN).offset).toBe(0);
    expect(model.scrollBy(Number.MAX_SAFE_INTEGER).offset).toBe(90);
  });

  it("pages track clicks and preserves the pointer grab offset during drag", () => {
    const model = createScrollBarModel({
      contentSize: 200,
      viewportSize: 20,
      offset: 40,
      trackSize: 20,
    });
    const thumb = model.geometry;

    expect(model.trackPage(thumb.thumbStart)).toBe(model);
    expect(model.trackPage(0).offset).toBeLessThan(model.offset);
    expect(model.trackPage(thumb.trackSize - 1).offset).toBeGreaterThan(model.offset);
    expect(model.dragThumb(thumb.maxThumbStart + 1, 1).offset).toBe(model.maxOffset);
    expect(model.dragThumb(-100, 100).offset).toBe(0);
  });

  it("uses a one-cell narrow fallback and keeps oversized inputs bounded", () => {
    const model = createScrollBarModel({
      contentSize: Number.MAX_SAFE_INTEGER,
      viewportSize: 1,
      offset: Number.MAX_SAFE_INTEGER,
      trackSize: MAX_SCROLLBAR_TRACK + 1,
    });

    expect(model.contentSize).toBe(1_000_000);
    expect(model.offset).toBe(999_999);
    expect(model.geometry.trackSize).toBe(MAX_SCROLLBAR_TRACK);
    expect(model.geometry.narrow).toBe(false);

    const narrow = createScrollBarModel({ contentSize: 100, viewportSize: 2, trackSize: 2 });
    expect(narrow.geometry).toMatchObject({ narrow: true, thumbSize: 1 });
    expect(narrow.trackPage(narrow.geometry.thumbStart)).toBe(narrow);
  });
});

describe("ScrollArea", () => {
  it("routes paging and edge keys through a controller without a scrollbar", () => {
    const controller = new VirtualizationController({
      itemCount: 180,
      viewportSize: 80,
      offset: 55,
    });
    const scene = lowerSemanticTree(ScrollArea({ controller, children: Text({ text: "prose" }) }), {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns: 80, rows: 24 },
    });

    expect(requireScrollViewport(scene)).toMatchObject({
      props: { offsetRow: 55 },
      semantics: { value: "row 55 of 180" },
    });
    const binding = requireScrollBinding(scene);
    for (const key of ["PageUp", "PageDown", "Home", "End"]) {
      expect(hasKeyboardRoute(binding.keyboardRoutes, key)).toBe(true);
    }
    expect(hasKeyboardRoute(binding.keyboardRoutes, "ArrowDown")).toBe(true);
    expect(hasPointerRoute(binding.pointerRoutes, "scroll", null)).toBe(true);
    expect(hasPointerRoute(binding.pointerRoutes, "drag", "primary")).toBe(false);
  });

  it("fails closed when measured scrolling has a noncanonical public id", () => {
    const controller = new VirtualizationController({ itemCount: 20, viewportSize: 5 });
    const commit: VirtualizationMeasuredCommit = {
      transaction: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      columns: 80,
      rows: 24,
    };
    const scene = lowerSemanticTree(
      ScrollArea({
        id: "01",
        measuredScroll: {
          controller,
          commit,
          target: { node: "1", generation: "1", nativeNode: "1" },
        },
        semantics: { role: "region", value: "stale geometry" },
        children: Text({ text: "prose" }),
      }),
      {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 80, rows: 24 },
      },
    );

    const viewport = requireScrollViewport(scene);
    expect(viewport.semantics?.value).toBe("scroll geometry rejected");
    expect(viewport.semantics?.description?.includes("canonical decimal node id")).toBe(true);
    expect(viewport.semantics?.state.disabled).toBe(true);
    expect(viewport.style.interaction.disabled).toBe(true);
    expect(viewport.bindings[0]?.disabled).toBe(true);
    expect(controller.snapshot.itemCount).toBe(20);
  });

  it("projects accessible scroll position and keyboard/mouse routes", () => {
    const scrollbar = createScrollBarModel({ contentSize: 100, viewportSize: 10, offset: 20 });
    const element = ScrollArea({
      id: "results-scroll",
      label: "results",
      scrollbar,
      children: Text({ text: "results" }),
    });
    const scene = lowerSemanticTree(element, {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns: 80, rows: 24 },
    });

    const viewport = requireScrollViewport(scene);
    expect(viewport.semantics).toMatchObject({
      role: "region",
      name: "results",
      value: "row 20 of 100",
    });
    const binding = requireScrollBinding(scene);
    const keyboardRoutes = binding.keyboardRoutes;
    const pointerRoutes = binding.pointerRoutes;
    expect(hasKeyboardRoute(keyboardRoutes, "Home")).toBe(true);
    expect(hasKeyboardRoute(keyboardRoutes, "End")).toBe(true);
    expect(hasKeyboardRoute(keyboardRoutes, "PageUp")).toBe(true);
    expect(hasKeyboardRoute(keyboardRoutes, "PageDown")).toBe(true);
    expect(hasPointerRoute(pointerRoutes, "scroll", null)).toBe(true);
    expect(hasPointerRoute(pointerRoutes, "drag", "primary")).toBe(true);
  });
});
