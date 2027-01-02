import { createElement, useRef, type ReactElement } from "react";
import { Item, useListState, type Key } from "react-stately";
import { describe, expect, it } from "vitest";

import { useCollectionDnd } from "../src/components/shared/dnd/collection-dnd.ts";
import type { InputInteractionReceipt, NativeGeometryPlacement } from "../src/host/index.ts";
import type { DirectHandle } from "../src/react/index.ts";
import { createFixture, h } from "./direct-events-helpers.ts";
import { nativeHitTest, nativeInputRecord } from "./host/native-interaction-fixtures.ts";

const CELL = { width: 10, height: 22 };

interface PixelBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A square of 22 pixels drawn from the third pixel of a cell; it rounds to columns 7 and 8 of row 1. */
const SQUARE: PixelBox = { x: 72, y: 22, width: 22, height: 22 };

/** The placement of a box solved in pixels: the nearest whole cells, and where it is drawn from there. */
function placement(node: bigint, box: PixelBox, inPixels: boolean): NativeGeometryPlacement {
  const column = Math.round(box.x / CELL.width);
  const row = Math.round(box.y / CELL.height);
  const rect = {
    column,
    row,
    width: Math.round((box.x + box.width) / CELL.width) - column,
    height: Math.round((box.y + box.height) / CELL.height) - row,
  };
  const pixelBox = {
    left: box.x - column * CELL.width,
    top: box.y - row * CELL.height,
    width: box.width,
    height: box.height,
    cellWidth: CELL.width,
    cellHeight: CELL.height,
  };
  return {
    node: String(node),
    generation: "1",
    owner: null,
    nativeNode: String(node),
    nativeOwner: null,
    rect,
    contentRect: rect,
    clippedRect: rect,
    scrollExtent: { width: rect.width, height: rect.height },
    scrollOffset: { columns: 0, rows: 0 },
    visible: true,
    isOverlay: false,
    zIndex: 0,
    sourceOrder: 0,
    ...(inPixels ? { pixelBox } : {}),
  };
}

const PRESSED: InputInteractionReceipt = {
  command: null,
  event: { type: "focus", focused: true, routeGeneration: "native-source" },
  handled: false,
  keyboard: null,
  pointer: null,
  route: "pointer",
  targetId: null,
  terminalFocused: true,
  viewport: null,
};

/** How far into its cell a pixel is, in 256ths. */
const offset = (at: number, size: number): number => Math.floor((((at % size) + 0.5) * 256) / size);

/** Mounts `element`, places the elements with the given ids and reports the mouse by pixels. */
function stage(element: ReactElement, boxes: Record<string, PixelBox>, inPixels = true) {
  // As in the engine: the last box drawn where the pointer is, to the pixel.
  const shown = Object.entries(boxes).map(([id, box], paintOrder) => ({ id, box, paintOrder }));
  const fixture = createFixture({
    hitAt: ({ column, row, columnFraction = 0, rowFraction = 0 }) => {
      const x = (column + columnFraction) * CELL.width;
      const y = (row + rowFraction) * CELL.height;
      const hit = shown.findLast(
        ({ box }) => x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height,
      );
      if (hit === undefined) return null;
      return { node: fixture.node(hit.id), layer: "content", paintOrder: hit.paintOrder };
    },
  });
  fixture.render(element);
  const witness = {
    transaction: "1",
    sessionGeneration: "1",
    sceneRevision: "1",
    rootEpoch: "1",
    columns: 80,
    rows: 24,
  };
  fixture.events.acceptCommit({
    ...witness,
    geometry: {
      geometryHash: "1",
      witness,
      hitRegions: [],
      placements: Object.entries(boxes).map(([id, box]) =>
        placement(fixture.node(id), box, inPixels),
      ),
    },
  });
  let sequence = 0;
  const report =
    (action: "press" | "move" | "release", button: "primary" | "middle") =>
    (target: string | null, x: number, y: number): void => {
      sequence += 1;
      const record = nativeInputRecord(
        sequence,
        {
          type: "mouse",
          action,
          button,
          column: Math.floor(x / CELL.width),
          row: Math.floor(y / CELL.height),
          offsetColumn: offset(x, CELL.width),
          offsetRow: offset(y, CELL.height),
          delta: 0,
          modifiers: [],
          pointerId: 1,
          routeGeneration: "native-source",
        },
        target === null ? null : nativeHitTest(fixture.node(target), sequence),
      );
      fixture.events.postRouteRecord(record, action === "press" ? PRESSED : null);
    };
  const press = report("press", "primary");
  const release = report("release", "primary");
  return {
    press,
    release,
    move: report("move", "primary"),
    middle: {
      press: report("press", "middle"),
      release: report("release", "middle"),
    },
    click(target: string, x: number, y: number): void {
      press(target, x, y);
      release(target, x, y);
    },
  };
}

const square = (seen: string[], extra: Record<string, unknown> = {}): ReactElement =>
  h("view", {
    id: "square",
    onPress: () => seen.push("press"),
    onDoubleClick: () => seen.push("dblclick"),
    onAuxClick: () => seen.push("auxclick"),
    ...extra,
  });

describe("clicks on a box drawn between cells", () => {
  it.each([72, 80, 93])("takes double and middle clicks at pixel %i", (x) => {
    const seen: string[] = [];
    const mouse = stage(square(seen), { square: SQUARE });
    mouse.click("square", x, 30);
    mouse.click("square", x, 30);
    mouse.middle.press("square", x, 30);
    mouse.middle.release("square", x, 30);
    expect(seen).toEqual(["press", "press", "dblclick", "auxclick"]);
  });

  it("presses on a captured release on its last pixels, and not on one past them", () => {
    const seen: string[] = [];
    const mouse = stage(square(seen, { onPointerDown: () => seen.push("down") }), {
      square: SQUARE,
    });
    mouse.click("square", 92, 30);
    expect(seen).toEqual(["down", "press"]);
    for (const outside of [71, 94]) {
      seen.length = 0;
      mouse.press("square", 80, 30);
      mouse.release("square", outside, 30);
      expect(seen, `released at ${String(outside)}`).toEqual(["down"]);
    }
  });

  it("goes by whole cells where layout does", () => {
    const seen: string[] = [];
    const mouse = stage(
      square(seen, { onPointerDown: () => seen.push("down") }),
      { square: SQUARE },
      false,
    );
    mouse.press("square", 80, 30);
    mouse.release("square", 71, 30);
    mouse.press("square", 80, 30);
    mouse.release("square", 92, 30);
    expect(seen).toEqual(["down", "press", "down"]);
  });
});

describe("a drag over items drawn between cells", () => {
  interface Entry {
    readonly id: string;
  }
  const ENTRIES: readonly Entry[] = [{ id: "a" }, { id: "b" }];

  function List({ seen }: { readonly seen: string[] }): ReactElement {
    const root = useRef<DirectHandle>(null);
    const items = useRef(new Map<Key, DirectHandle>());
    const state = useListState<Entry>({
      items: ENTRIES,
      children: ({ id }) => createElement(Item<Entry>, { children: id }),
    });
    const dnd = useCollectionDnd({
      hooks: {
        options: {
          getItems: () => [{ "text/plain": "a" }],
          onReorder: ({ target }) =>
            seen.push(target.type === "item" ? `${target.dropPosition} ${String(target.key)}` : ""),
          onDragEnd: ({ isDropped }) => seen.push(isDropped ? "dropped" : "cancelled"),
        },
      },
      keys: () => ENTRIES.map((entry) => entry.id),
      handleOf: (key) => items.current.get(key),
      root: () => root.current,
      textOf: String,
      isDisabled: () => false,
      parentOf: () => null,
      manager: state.selectionManager,
      orientation: "vertical",
      label: "Letters",
      hasAction: () => false,
      locale: "en",
      direction: "ltr",
      scrollToKey: undefined,
      coveredRows: () => 0,
    });
    const item = ({ id }: Entry): ReactElement =>
      h("view", {
        key: id,
        id,
        ref: (handle: DirectHandle) => void items.current.set(id, handle),
        ...dnd.itemProps(id),
      });
    return h("view", { id: "list", ref: root }, ...ENTRIES.map(item));
  }

  const drag = (x: number, y: number): string[] => {
    const seen: string[] = [];
    const mouse = stage(createElement(List, { seen }), {
      list: { x: 72, y: 22, width: 22, height: 66 },
      a: { x: 72, y: 22, width: 22, height: 33 },
      b: { x: 72, y: 55, width: 22, height: 33 },
    });
    mouse.press("a", 80, 30);
    mouse.move("a", x, y);
    mouse.release("a", x, y);
    return seen;
  };

  it("drops on the half of the item that is under the pointer", () => {
    expect(drag(80, 60)).toEqual(["dropped", "before b"]);
    expect(drag(80, 80)).toEqual(["dropped", "after b"]);
  });

  it("ends at the edge of the list as it is drawn", () => {
    expect(drag(92, 80)).toEqual(["dropped", "after b"]);
    expect(drag(71, 80)).toEqual(["cancelled"]);
  });
});
