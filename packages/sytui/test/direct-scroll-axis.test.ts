import { describe, expect, it } from "vitest";
import { createDirectScroll, type DirectScroll } from "../src/direct-scroll.ts";

const graph = { topModal: () => undefined };

/** A 10 by 5 container over content 30 columns wide and 5 rows high, scrolled to column 4. */
function sideways(): DirectScroll {
  const scroll = createDirectScroll({ graph });
  const box = { column: 0, row: 0, width: 10, height: 5 };
  scroll.accept({
    geometry: {
      placements: [
        {
          node: "1",
          generation: "1",
          owner: null,
          nativeNode: "1",
          nativeOwner: null,
          clippedRect: null,
          visible: true,
          isOverlay: false,
          zIndex: 0,
          sourceOrder: 0,
          rect: box,
          contentRect: box,
          scrollOffset: { rows: 0, columns: 4 },
          scrollExtent: { width: 30, height: 5 },
        },
      ],
    },
  });
  return scroll;
}

const sent = (scroll: DirectScroll) =>
  scroll.take()?.commands.map(({ kind, amount, axis }) => ({ kind, amount, axis }));

describe("horizontal scroll commands", () => {
  it.each([
    ["ArrowLeft", { kind: "line", amount: -1, axis: "x" }],
    ["ArrowRight", { kind: "line", amount: 1, axis: "x" }],
    ["End", { kind: "end", amount: undefined, axis: "x" }],
  ])("turns %s on a container that only scrolls sideways into columns", (key, command) => {
    const scroll = sideways();
    expect(scroll.key(1n, key)).toBe(true);
    expect(sent(scroll)).toEqual([command]);
  });

  it("leaves a key that cannot move the container free", () => {
    const scroll = sideways();
    expect(scroll.key(1n, "ArrowDown")).toBe(false);
  });

  it("marks a sideways wheel report and a move to a column", () => {
    const scroll = sideways();
    scroll.wheel(1n, -1, 500, "x");
    scroll.scrollContainer(1n, 12, true, "x");
    expect(sent(scroll)).toEqual([
      { kind: "wheel", amount: -1, axis: "x" },
      { kind: "to", amount: 12, axis: "x" },
    ]);
  });

  it("leaves a locked axis to the next container but still reveals into it", () => {
    const scroll = createDirectScroll({ graph });
    const placed = {
      generation: "1",
      owner: null,
      clippedRect: null,
      visible: true,
      isOverlay: false,
      zIndex: 0,
      sourceOrder: 0,
      scrollOffset: { rows: 0, columns: 0 },
    };
    const box = { column: 0, row: 0, width: 10, height: 5 };
    const child = { column: 20, row: 8, width: 4, height: 1 };
    scroll.accept({
      geometry: {
        placements: [
          {
            ...placed,
            node: "1",
            nativeNode: "1",
            nativeOwner: null,
            rect: box,
            contentRect: box,
            scrollExtent: { width: 30, height: 20 },
            scrollLocked: { columns: true, rows: true },
          },
          {
            ...placed,
            node: "2",
            nativeNode: "2",
            nativeOwner: "1",
            rect: child,
            contentRect: child,
            scrollExtent: { width: 4, height: 1 },
            scrollMargin: { top: 0, right: 2, bottom: 1, left: 0 },
          },
        ],
      },
    });
    expect(scroll.key(2n, "ArrowDown")).toBe(false);
    expect(scroll.reveal(2n, { block: "nearest" })).toEqual([{ scroller: 1n, row: 5, column: 16 }]);
  });
});
