import { describe, expect, it } from "vitest";

import { VirtualizationController } from "@sytui/controllers";
import { View, type UIElement } from "@sytui/jsx";
import {
  ScrollBar,
  ScrollBarCorner,
  createScrollBarGeometry,
  createScrollBarModel,
  createScrollBarPointerState,
} from "../src/index.ts";
import { childAt, projectUi, semanticName } from "./helpers.ts";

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

function byName(element: UIElement, name: string): UIElement {
  const queue = [...element.children];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) continue;
    if (semanticName(current) === name) return current;
    queue.push(...current.children);
  }
  throw new Error(`missing ${name}`);
}

describe("ScrollBar geometry and lifecycle", () => {
  it("exposes the decorative corner as a separator", () => {
    expect(ScrollBarCorner({}).props.semantics).toMatchObject({
      role: "separator",
      name: "scrollbar corner",
    });
  });

  it("maps bounded content into a deterministic thumb", () => {
    expect(
      createScrollBarGeometry({ contentSize: 100, viewportSize: 10, offset: 45, trackSize: 20 }),
    ).toMatchObject({
      contentSize: 100,
      viewportSize: 10,
      trackSize: 20,
      thumbSize: 2,
      thumbStart: 9,
      maxThumbStart: 18,
      maxOffset: 90,
      visible: true,
      interactive: true,
      visibility: "auto",
    });
  });

  it("keeps hidden and decorative indicators inert without changing scroll state", () => {
    const hidden = createScrollBarModel({
      contentSize: 100,
      viewportSize: 10,
      offset: 20,
      visibility: "hidden",
    });
    const decorative = createScrollBarModel({
      contentSize: 100,
      viewportSize: 10,
      offset: 20,
      visibility: "decorative",
    });

    expect(hidden.geometry).toMatchObject({ visible: false, interactive: false });
    expect(hidden.scrollBy(1).offset).toBe(21);
    expect(decorative.geometry).toMatchObject({ visible: true, interactive: false });
    expect(decorative.dragThumb(10)).toBe(decorative);
  });

  it("recomputes geometry after extent and visibility changes", () => {
    const model = createScrollBarModel({
      contentSize: 100,
      viewportSize: 10,
      offset: 90,
      trackSize: 10,
    });
    const resized = model.resize(20, 10);

    expect(resized).toMatchObject({ offset: 10, maxOffset: 10, geometry: { thumbSize: 5 } });
    expect(resized.withVisibility("hidden").geometry).toMatchObject({
      visible: false,
      interactive: false,
    });
  });

  it("preserves grab offset and clears capture on release, cancel, and resize", () => {
    const model = createScrollBarModel({
      contentSize: 200,
      viewportSize: 20,
      offset: 40,
      trackSize: 20,
    });
    const state = createScrollBarPointerState(model);
    const pressed = state.press(7, model.geometry.thumbStart + 1);

    expect(pressed).toMatchObject({ dragging: true, pointerId: 7, grabOffset: 1 });
    const moved = pressed.move(7, model.geometry.maxThumbStart + 1);
    expect(moved.model.offset).toBe(model.maxOffset);
    expect(moved.release(7)).toMatchObject({ dragging: false, pointerId: null });
    expect(moved.cancel(7)).toMatchObject({ dragging: false, pointerId: null, model });
    expect(moved.resize(model.scrollBy(1))).toMatchObject({ dragging: false, pointerId: null });
  });
});

describe("ScrollBar presentation", () => {
  it("renders stable track and thumb parts with cell-only geometry", () => {
    const bar = ScrollBar({
      id: "results-scrollbar",
      contentSize: 100,
      viewportSize: 10,
      offset: 20,
      trackSize: 10,
      partStyles: {
        track: { className: "bg-surface" },
        thumb: { className: "bg-accent", style: { paint: { foreground: "warning" } } },
      },
    });
    const track = byId(bar, "results-scrollbar:track");
    const thumb = byId(bar, "results-scrollbar:thumb");

    expect(bar.props.style).toMatchObject({
      layout: {
        direction: "column",
        width: { kind: "cells", value: 1 },
        height: { kind: "cells", value: 10 },
      },
    });
    expect(track.props.className).toContain("bg-surface");
    expect(thumb.props).toMatchObject({
      className: "fg-accent bg-accent",
      style: {
        layout: { width: { kind: "cells", value: 1 } },
        paint: { foreground: "warning" },
        interaction: { focusable: true },
      },
      bindings: [
        {
          pointerRoutes: [{ gesture: "drag", button: "primary" }],
          keyboardRoutes: [{ keys: ["Escape"] }],
        },
      ],
    });
  });

  it("retains accessibility text and disables pointer routes for hidden bars", () => {
    const scene = projectUi(
      ScrollBar({
        id: "hidden-scrollbar",
        label: "results",
        contentSize: 100,
        viewportSize: 10,
        trackSize: 10,
        visibility: "hidden",
      }),
    );
    const root = scene.nodes.find((node) => node.semantics?.name === "results");
    const thumb = scene.nodes.find((node) => node.semantics?.name === "results thumb");

    expect(root).toMatchObject({
      semantics: { role: "region", name: "results", value: "0 of 100" },
      style: {
        layout: {
          width: { kind: "cells", value: 0 },
          height: { kind: "cells", value: 0 },
        },
        interaction: { pointerEvents: "none" },
      },
    });
    expect(thumb).toMatchObject({
      semantics: { name: "results thumb", description: "drag results to scroll" },
      bindings: [{ disabled: true }],
    });
  });

  it("keeps an explicit corner within the requested cell length", () => {
    const bar = ScrollBar({
      id: "bar",
      contentSize: 100,
      viewportSize: 10,
      trackSize: 10,
      showCorner: true,
    });
    expect(bar.props.style).toMatchObject({ layout: { height: { kind: "cells", value: 11 } } });
    expect(childAt(bar, 1).props).toMatchObject({ id: "bar:corner" });
  });

  it.each([
    { orientation: "vertical", rows: 10, axis: "height" },
    { orientation: "horizontal", columns: 10, axis: "width" },
  ] as const)(
    "reserves a corner cell in the $orientation viewport fallback",
    ({ axis, ...props }) => {
      const withCorner = ScrollBar({
        ...props,
        contentSize: 100,
        showCorner: true,
      });
      expect(withCorner.props.style).toMatchObject({
        layout: { [axis]: { kind: "cells", value: 10 } },
      });
      expect(withCorner.children).toHaveLength(2);

      const withoutCorner = ScrollBar({
        ...props,
        contentSize: 100,
      });
      expect(withoutCorner.props.style).toMatchObject({
        layout: { [axis]: { kind: "cells", value: 10 } },
      });
      expect(withoutCorner.children).toHaveLength(1);
    },
  );

  it("uses horizontal cell geometry and accepts a ScrollArea option object", () => {
    const bar = ScrollBar({
      orientation: "horizontal",
      scrollbar: { contentSize: 100, viewportSize: 10, offset: 50, trackSize: 20 },
    });
    expect(bar.props.style).toMatchObject({
      layout: {
        direction: "row",
        width: { kind: "cells", value: 20 },
        height: { kind: "cells", value: 1 },
      },
    });
    expect(byName(bar, "scrollbar thumb").props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 2 }, height: { kind: "cells", value: 1 } },
    });
  });

  it("derives content and offset from a live ScrollArea controller", () => {
    const controller = new VirtualizationController({
      itemCount: 100,
      viewportSize: 10,
      offset: 20,
    });
    const bar = ScrollBar({ controller, visibility: "always" });
    const thumb = byName(bar, "scrollbar thumb");

    expect(bar.props.semantics).toMatchObject({ value: "20 of 100" });
    expect(thumb.props.semantics).toMatchObject({ value: "20 of 100" });
    expect(controller.dispose()).toMatchObject({ ok: true });
  });

  it("derives path identities for multiple ID-less bars", () => {
    const scene = projectUi(
      View({
        children: [
          ScrollBar({ contentSize: 40, viewportSize: 4, visibility: "always" }),
          ScrollBar({ contentSize: 80, viewportSize: 8, visibility: "always" }),
        ],
      }),
    );
    const ids = scene.nodes.map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(scene.nodes.filter((node) => node.semantics?.name === "scrollbar")).toHaveLength(2);
  });
});
