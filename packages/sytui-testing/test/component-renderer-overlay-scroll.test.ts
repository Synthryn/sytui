import { describe, expect, it } from "vitest";
import { VirtualizationController } from "@sytui/controllers";
import { Dialog, Input, List, ScrollArea, Stack, Text } from "@sytui/ui";
import { Fragment, type UIElement } from "@sytui/jsx";
import { renderComponent } from "../src/index.ts";

function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("required scroll placement is missing");
  return value;
}

function scrollScene(modal: boolean, offset: number, nestedClip = false): UIElement {
  const scroll = ScrollArea({
    id: 44n,
    offsetRow: offset,
    style: { layout: { height: { kind: "cells", value: 4 } } },
    children: Stack({
      children: Array.from({ length: 100 }, (_, row) =>
        Text({
          text: `row-${String(row).padStart(2, "0")}`,
          style: { layout: { height: { kind: "cells", value: 1 } } },
        }),
      ),
    }),
  });
  const content = nestedClip
    ? Stack({
        style: { layout: { height: { kind: "cells", value: 2 }, overflow: "clip" } },
        children: scroll,
      })
    : scroll;
  const props = {
    id: 33n,
    style: {
      layout: {
        width: { kind: "cells" as const, value: 20 },
        height: { kind: "cells" as const, value: 6 },
      },
    },
    children: [
      Text({ text: "HEADER", style: { layout: { height: { kind: "cells", value: 1 } } } }),
      content,
      Text({ text: "FOOTER", style: { layout: { height: { kind: "cells", value: 1 } } } }),
    ],
  };
  return modal ? Dialog(props) : Stack(props);
}

describe("retained overlay scrolling", () => {
  it("keeps default-stacked fragment input and list reachable inside a modal", () => {
    const renderer = renderComponent(
      Dialog({
        id: 33n,
        style: {
          layout: { width: { kind: "cells", value: 20 }, height: { kind: "cells", value: 8 } },
        },
        children: Fragment({
          children: [
            Input({
              id: 41n,
              value: "filter",
              style: { layout: { height: { kind: "cells", value: 3 } } },
            }),
            List({
              id: 44n,
              items: [
                { id: "a", label: "alpha" },
                { id: "b", label: "beta" },
                { id: "c", label: "gamma" },
              ],
              style: { layout: { height: { kind: "cells", value: 3 } } },
            }),
          ],
        }),
      }),
      { viewport: { columns: 20, rows: 8 } },
    );
    try {
      const input = required(
        renderer.native.applied.geometry?.placements.find((entry) => entry.node === "41"),
      );
      const list = required(
        renderer.native.applied.geometry?.placements.find((entry) => entry.node === "44"),
      );
      expect(input).toMatchObject({ visible: true, rect: { height: 3 } });
      expect(list).toMatchObject({
        visible: true,
        rect: { height: 3 },
        scrollExtent: { height: 3 },
        scrollOffset: { rows: 0 },
      });
      expect(list.rect.row).toBeGreaterThanOrEqual(input.rect.row + input.rect.height);
      expect(renderer.screen.text).toContain("filter");
      expect(renderer.screen.text).toContain("alpha");
      expect(renderer.screen.text).toContain("beta");
      expect(renderer.screen.text).toContain("gamma");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it.each([
    { modal: false, offset: 0 },
    { modal: false, offset: 50 },
    { modal: true, offset: 0 },
    { modal: true, offset: 50 },
  ])(
    "keeps modal=$modal offset=$offset chrome, paint and geometry coherent",
    ({ modal, offset }) => {
      const renderer = renderComponent(scrollScene(modal, offset), {
        viewport: { columns: 20, rows: 8 },
      });
      try {
        const placement = required(
          renderer.native.applied.geometry?.placements.find((entry) => entry.node === "44"),
        );
        const measured = new VirtualizationController({ itemCount: 0, viewportSize: 1 });
        expect(measured.syncMeasuredCommit(renderer.native.applied, placement, "44")).toMatchObject(
          {
            ok: true,
            value: {
              itemCount: 100,
              viewportSize: 4,
              offset,
              visibleChildAnchor: { intraChildRow: offset, viewportRow: 0 },
            },
          },
        );
        expect(placement).toMatchObject({
          scrollExtent: { height: 100 },
          scrollOffset: { rows: offset },
        });
        expect(renderer.screen.text).toContain("HEADER");
        expect(renderer.screen.text).toContain("FOOTER");
        expect(renderer.screen.text.match(/row-\d{2}/gu)).toEqual(
          Array.from({ length: 4 }, (_, row) => `row-${String(offset + row).padStart(2, "0")}`),
        );
        expect(renderer.output.interaction.focusScopes.some((scope) => scope.modal)).toBe(modal);
      } finally {
        expect(renderer.dispose().ok).toBe(true);
      }
    },
  );

  it("keeps nested ancestor clipping coherent after a public source offset update", async () => {
    let offset = 0;
    let notify: (() => void) | undefined;
    const renderer = renderComponent(
      {
        getSnapshot: () => offset,
        render: (value) => scrollScene(true, value, true),
        subscribe: (listener) => {
          notify = listener;
          return () => {
            notify = undefined;
          };
        },
        dispose: () => undefined,
      },
      { viewport: { columns: 20, rows: 8 } },
    );
    try {
      expect(renderer.screen.text.match(/row-\d{2}/gu)).toEqual(["row-00", "row-01"]);
      offset = 50;
      notify?.();
      expect((await renderer.idle()).ok).toBe(true);
      const placement = renderer.native.applied.geometry?.placements.find(
        (entry) => entry.node === "44",
      );
      expect(placement).toMatchObject({
        scrollExtent: { height: 100 },
        scrollOffset: { rows: 50 },
        clippedRect: { height: 2 },
      });
      expect(renderer.screen.text).toContain("HEADER");
      expect(renderer.screen.text).toContain("FOOTER");
      expect(renderer.screen.text.match(/row-\d{2}/gu)).toEqual(["row-50", "row-51"]);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });
});

function explicitChildScene(modal: boolean, offset: number): UIElement {
  const scroll = ScrollArea({
    id: 44n,
    offsetRow: offset,
    style: { layout: { height: { kind: "cells", value: 6 } } },
    children: Stack({
      id: 45n,
      style: { layout: { height: { kind: "cells", value: 40 } } },
      children: [
        Text({ text: "TOP", style: { layout: { height: { kind: "cells", value: 1 } } } }),
        Text({ text: "BOTTOM", style: { layout: { height: { kind: "cells", value: 1 } } } }),
      ],
    }),
  });
  const props = {
    id: 33n,
    style: {
      layout: {
        width: { kind: "cells" as const, value: 20 },
        height: { kind: "cells" as const, value: 8 },
      },
    },
    children: scroll,
  };
  return modal ? Dialog(props) : Stack(props);
}

describe("public ScrollArea extent for an explicitly sized overflowing child", () => {
  it.each([
    { modal: false, offset: 0 },
    { modal: false, offset: 20 },
    { modal: true, offset: 0 },
    { modal: true, offset: 20 },
  ])(
    "reports the explicit child extent and the requested offset for modal=$modal offset=$offset",
    ({ modal, offset }) => {
      const renderer = renderComponent(explicitChildScene(modal, offset), {
        viewport: { columns: 20, rows: 10 },
      });
      try {
        const placement = required(
          renderer.native.applied.geometry?.placements.find((entry) => entry.node === "44"),
        );
        expect(placement).toMatchObject({
          rect: { height: 6 },
          scrollExtent: { height: 40 },
          scrollOffset: { rows: offset },
        });
        expect(renderer.screen.text.includes("TOP")).toBe(offset === 0);
      } finally {
        expect(renderer.dispose().ok).toBe(true);
      }
    },
  );
});
