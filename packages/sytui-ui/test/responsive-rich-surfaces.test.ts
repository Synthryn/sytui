import { describe, expect, it } from "vitest";

import { jsx, resolveViewportElement, Text, type UIElement } from "@sytui/jsx";
import {
  Combobox,
  ContextMenu,
  Image,
  Menu,
  Popover,
  RichText,
  StatusBar,
  ToastStack,
  Tooltip,
} from "../src/index.ts";
import { ProcessView } from "../src/process-view.ts";
import { TerminalSurface } from "../src/terminal-surface.ts";

const VIEWPORTS = [20, 40] as const;

describe("responsive rich surfaces", () => {
  it.each([
    [20, { width: { kind: "percent", basisPoints: 10_000 } }],
    [40, {}],
  ] as const)("resolves menu and popover policy at %i columns", (columns, narrowLayout) => {
    const menu = Menu({
      columns,
      items: [{ id: "run", label: "run command" }],
    });
    const popover = Popover({
      columns,
      open: true,
      children: menu,
    });

    expect(menu.props.style).toMatchObject({
      layout: narrowLayout,
    });
    expect(popover.props.style).toMatchObject({
      layout: narrowLayout,
    });
    expect(menu.children[0]?.props.style).toMatchObject({ interaction: { focusable: true } });
  });

  it("keeps composite menu surfaces on one shared viewport policy", () => {
    const context = ContextMenu({
      columns: 20,
      items: [{ id: "open", label: "open" }],
      open: true,
      children: Text({ text: "file" }),
    });
    const combobox = Combobox({
      columns: 20,
      items: [{ id: "one", label: "one" }],
      open: true,
    });

    expect(combobox.props.style).toMatchObject({
      layout: { width: { kind: "fraction", weight: 1 } },
    });
    expect(context.props).not.toHaveProperty("columns");
    expect(context.children.some((child) => child.kind === "overlay")).toBe(true);
    expect(combobox.children.some((child) => child.kind === "overlay")).toBe(true);
  });

  it("keeps an explicit combobox width local inside a wide renderer viewport", () => {
    const combobox = Combobox({
      columns: 20,
      items: [{ id: "one", label: "one" }],
      open: true,
    });
    const wideViewport = { viewport: { columns: 80, rows: 8 } } as const;
    const resolvedCombobox = resolveViewportElement(combobox, wideViewport);
    const popover = requireChild(combobox, 1);
    const panel = requireChild(popover, 0);
    const menu = requireChild(panel, 0);

    expect(resolvedCombobox).toBe(combobox);
    expect(resolveViewportElement(popover, wideViewport)).toBe(popover);
    expect(resolveViewportElement(menu, wideViewport)).toBe(menu);
    expect(menu.props.style).toMatchObject({
      layout: { width: { kind: "percent", basisPoints: 10_000 } },
    });
  });

  it("bounds media fallbacks without changing the rich lease contract", () => {
    const image = Image({
      alt: "wide preview",
      bounds: { columns: 80, rows: 4 },
      columns: 20,
      cellFallback: "wide preview",
    });

    expect(image.props.style).toMatchObject({
      layout: {
        width: { kind: "cells", value: 20 },
        height: { kind: "cells", value: 4 },
      },
    });
    expect(image.children[0]?.children[0]?.children[0]?.props).toMatchObject({
      text: "wide preview",
    });
    expect(image.props.semantics).toMatchObject({
      role: "region",
      value: "wide preview",
    });
  });

  it.each(VIEWPORTS)("keeps status, process, terminal, and toast roots local at %i", (columns) => {
    const surfaces = [
      StatusBar({ columns, items: [{ id: "branch", label: "branch", value: "main" }] }),
      ProcessView({ columns, lines: ["running"], showControls: false }),
      TerminalSurface({ columns, rows: 4, status: "unsupported" }),
      ToastStack({
        columns,
        items: [{ id: "notice", title: "notice", message: "ready" }],
      }),
    ];

    for (const surface of surfaces) {
      expect(surface.props.style).toBeDefined();
      expect(surface.props.semantics).toBeDefined();
    }
    expect(TerminalSurface({ columns, rows: 4, status: "unsupported" }).props.style).toMatchObject({
      layout: { height: { kind: "cells", value: 4 } },
    });
  });

  it("re-resolves omitted columns from the renderer viewport", () => {
    const surfaces = [
      Menu({ items: [{ id: "run", label: "run" }] }),
      Popover({ open: true, children: Text({ text: "details" }) }),
      Tooltip({ id: "hint", content: "details", open: true }),
      RichText({ runs: [{ text: "details" }] }),
    ];

    for (const surface of surfaces) {
      const resolved = resolveViewportElement(surface, {
        viewport: { columns: 20, rows: 8 },
      });
      expect(resolved.kind).toBe(surface.kind);
    }
  });

  it("keeps keyed responsive surfaces live across a resize", () => {
    const menu = jsx(Menu, { items: [{ id: "run", label: "run" }] }, "keyed-menu");
    const popover = jsx(
      Popover,
      { open: true, children: Text({ text: "details" }) },
      "keyed-popover",
    );
    const rich = jsx(RichText, { runs: [{ text: "details" }] }, "keyed-rich");
    const image = jsx(Image, { alt: "preview", bounds: { columns: 80, rows: 2 } }, "keyed-image");
    expect(resolveAt(menu, 20).props.style).toMatchObject({
      layout: { width: { kind: "percent", basisPoints: 10_000 } },
    });
    expect(resolveAt(menu, 40).props.style).not.toMatchObject({
      layout: { width: { kind: "percent", basisPoints: 10_000 } },
    });
    expect(resolveAt(popover, 20).props.style).toMatchObject({
      layout: { width: { kind: "percent", basisPoints: 10_000 } },
    });
    expect(resolveAt(popover, 40).props.style).not.toMatchObject({
      layout: { width: { kind: "percent", basisPoints: 10_000 } },
    });
    expect(resolveAt(rich, 20).props.style).toMatchObject({ conditions: ["narrow"] });
    expect(resolveAt(rich, 40).props.style).toMatchObject({ conditions: ["wide"] });
    expect(resolveAt(image, 20).props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 20 } },
    });
    expect(resolveAt(image, 40).props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 40 } },
    });
  });
});

function requireChild(parent: UIElement, index: number): UIElement {
  const child = parent.children[index];
  if (child === undefined) throw new Error(`missing child ${String(index)}`);
  return child;
}

function resolveAt(surface: UIElement, columns: number): UIElement {
  return resolveViewportElement(surface, { viewport: { columns, rows: 8 } });
}
