import { renderNative, type NativeRendered } from "./helpers.ts";
import { describe, expect, it } from "vitest";
import {
  Box,
  Column,
  Overlay,
  Panel,
  Row,
  ScrollArea,
  Spacer,
  Text,
  createViewportElement,
} from "../src/index.ts";
import { type UIElement } from "@sytui/jsx";

const VIEWPORT = Object.freeze({ columns: 20, rows: 8 });

describe("public layout primitives", () => {
  it("renders zero-content grow and fraction spacers within narrow bounds", () => {
    const grow = Spacer({ id: 302, className: "row grow" });
    const fraction = Spacer({
      id: 303,
      style: {
        layout: { width: { kind: "fraction", weight: 1 }, height: { kind: "cells", value: 1 } },
      },
    });
    const root = Row({
      id: 300,
      style: {
        layout: { width: { kind: "cells", value: 20 }, height: { kind: "cells", value: 1 } },
      },
      children: [
        Box({ id: 301, style: { layout: { width: { kind: "cells", value: 4 } } } }),
        grow,
        fraction,
      ],
    });

    expect(grow).toMatchObject({ kind: "view", children: [], props: { className: "row grow" } });
    expect(fraction).toMatchObject({
      kind: "view",
      children: [],
      props: { style: { layout: { width: { kind: "fraction", weight: 1 } } } },
    });

    const rendered = renderAt(root);
    expectBounded(rendered);
    expect(placement(rendered, 301)).toMatchObject({ rect: { x: 0, width: 4, height: 1 } });
    expect(placement(rendered, 302)).toMatchObject({ rect: { x: 4, width: 8, height: 1 } });
    expect(placement(rendered, 303)).toMatchObject({ rect: { x: 12, width: 8, height: 1 } });
    expect(rendered.scene.nodes.some((node) => node.props.kind === "text")).toBe(false);
  });

  it("composes one root through the canonical renderer at the narrow viewport", () => {
    const root = Column({
      id: 100,
      style: {
        layout: { width: { kind: "cells", value: 20 }, height: { kind: "cells", value: 8 } },
      },
      children: [
        Row({
          id: 101,
          style: {
            layout: { width: { kind: "cells", value: 20 }, height: { kind: "cells", value: 2 } },
          },
          children: [
            Box({
              id: 102,
              style: {
                layout: { width: { kind: "cells", value: 8 }, height: { kind: "cells", value: 2 } },
              },
              children: Text({ id: 103, text: "left" }),
            }),
            Panel({
              id: 104,
              style: {
                layout: {
                  width: { kind: "cells", value: 12 },
                  height: { kind: "cells", value: 2 },
                },
              },
              children: Text({ id: 105, text: "right" }),
            }),
          ],
        }),
        ScrollArea({
          id: 106,
          offsetRow: 1,
          style: {
            layout: { width: { kind: "cells", value: 20 }, height: { kind: "cells", value: 2 } },
          },
          children: Column({
            id: 107,
            children: [
              Text({ id: 108, text: "first" }),
              Text({ id: 109, text: "second" }),
              Text({ id: 110, text: "third" }),
            ],
          }),
        }),
        Overlay({
          id: 111,
          style: {
            layout: { width: { kind: "cells", value: 10 }, height: { kind: "cells", value: 2 } },
          },
          children: Panel({ id: 112, children: Text({ id: 113, text: "overlay" }) }),
        }),
      ],
    });

    const rendered = renderAt(root);
    expectBounded(rendered);
    expect(placement(rendered, 100)).toMatchObject({ rect: { x: 0, y: 0, width: 20, height: 8 } });
    expect(placement(rendered, 101)).toMatchObject({ rect: { x: 0, y: 0, width: 20, height: 2 } });
    expect(placement(rendered, 102)).toMatchObject({ rect: { x: 0, y: 0, width: 8, height: 2 } });
    expect(placement(rendered, 104)).toMatchObject({ rect: { x: 8, y: 0, width: 12, height: 2 } });
    expect(placement(rendered, 106)).toMatchObject({ rect: { x: 0, y: 2, width: 20, height: 2 } });
    expect(placement(rendered, 111)).toMatchObject({
      isOverlay: true,
      rect: { x: 0, y: 0, width: 10, height: 2 },
    });
    expect(rendered.scene.nodes.find((node) => node.id === "111")?.props.kind).toBe("overlay");
    expect(rendered.scene.nodes.find((node) => node.id === "106")?.props.kind).toBe("scroll-area");
  });

  it("resolves viewport-aware roots without moving geometry into the component layer", () => {
    const observed: Array<Readonly<{ readonly columns: number; readonly rows: number }>> = [];
    const root = createViewportElement(({ viewport }) => {
      observed.push(viewport);
      return Row({
        id: 200,
        style: {
          layout: {
            width: { kind: "cells", value: viewport.columns },
            height: { kind: "cells", value: 1 },
          },
        },
        children: Text({ id: 201, text: `viewport ${String(viewport.columns)}` }),
      });
    });

    const rendered = renderAt(root);
    expectBounded(rendered);
    // Layout settling resolves the factory more than once; every resolution sees the frame viewport.
    expect(observed.length).toBeGreaterThan(0);
    expect(new Set(observed.map((viewport) => JSON.stringify(viewport)))).toEqual(
      new Set([JSON.stringify(VIEWPORT)]),
    );
    expect(placement(rendered, 200)).toMatchObject({
      rect: { x: 0, y: 0, width: 20, height: 1 },
    });
  });
});

function renderAt(element: UIElement): NativeRendered {
  const rendered = renderNative(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: VIEWPORT,
  });
  return rendered.value;
}

function placement(
  rendered: NativeRendered,
  id: number,
): NativeRendered["result"]["layout"]["placements"][number] {
  const value = rendered.result.layout.placements.find((candidate) => candidate.id === String(id));
  if (value === undefined) throw new Error(`missing placement ${String(id)}`);
  return value;
}

function expectBounded(rendered: NativeRendered): void {
  expect(rendered.cellFrame).toMatchObject({ columns: VIEWPORT.columns, rows: VIEWPORT.rows });
  expect(rendered.cellFrame.cells).toHaveLength(VIEWPORT.columns * VIEWPORT.rows);
  for (const current of rendered.result.layout.placements) {
    const rect = current.clippedRect;
    if (rect === null) continue;
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.y).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(VIEWPORT.columns);
    expect(rect.y + rect.height).toBeLessThanOrEqual(VIEWPORT.rows);
  }
}
