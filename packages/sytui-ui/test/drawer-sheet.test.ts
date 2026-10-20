import { describe, expect, it } from "vitest";

import { DialogController } from "@sytui/controllers";
import { Button, Text, type UIElement } from "../src/index.ts";
import { Drawer, Sheet } from "../src/drawer.ts";
import { getElement, isBackdrop } from "./helpers.ts";

function sheetPanel(sheet: UIElement): UIElement {
  const panels = sheet.children.filter((child) => !isBackdrop(child));
  const panel = panels[0];
  if (panels.length !== 1 || panel === undefined) throw new Error("expected one sheet panel");
  return panel;
}

describe("edge overlay surfaces", () => {
  it.each([
    [
      "left",
      "row",
      4,
      0,
      { width: { kind: "cells", value: 4 } },
      { width: { kind: "fraction", weight: 1 } },
    ],
    [
      "right",
      "row",
      4,
      1,
      { width: { kind: "cells", value: 4 } },
      { width: { kind: "fraction", weight: 1 } },
    ],
    [
      "top",
      "column",
      3,
      0,
      { height: { kind: "cells", value: 3 } },
      { height: { kind: "fraction", weight: 1 } },
    ],
    [
      "bottom",
      "column",
      3,
      1,
      { height: { kind: "cells", value: 3 } },
      { height: { kind: "fraction", weight: 1 } },
    ],
  ] as const)(
    "attaches a %s sheet to the viewport edge",
    (side, direction, size, panelIndex, panelLayout, backdropLayout) => {
      const sheet = Sheet({
        columns: 20,
        rows: 8,
        side,
        size,
        open: true,
        children: Text({ text: side }),
      });
      expect(sheet).toMatchObject({
        kind: "overlay",
        props: { layer: "modal", style: { layout: { direction } } },
      });

      const panel = sheetPanel(sheet);
      // Child order is the edge contract: leading edges place the panel before the backdrop.
      expect(sheet.children.indexOf(panel)).toBe(panelIndex);
      expect(panel.props.style).toMatchObject({ layout: panelLayout });
      expect(getElement(sheet, isBackdrop, "sheet backdrop").props.style).toMatchObject({
        layout: backdropLayout,
      });
    },
  );

  it("bounds explicit sizes and uses a deterministic cell fallback", () => {
    const oversized = Sheet({
      columns: 20,
      rows: 8,
      side: "right",
      size: 99,
      open: true,
      children: Text({ text: "wide" }),
    });
    expect(sheetPanel(oversized).props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 20 } },
    });

    const invalid = Sheet({
      columns: 20,
      side: "left",
      size: Number.NaN,
      open: true,
      children: Text({ text: "fallback" }),
    });
    expect(sheetPanel(invalid).props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 0 } },
    });
  });

  it("keeps drawer styling, dismissal, focus, and cleanup on Dialog", () => {
    const controller = new DialogController({ focusableIds: ["drawer-action"] });
    expect(controller.open("open-drawer")).toMatchObject({ ok: true });
    const drawer = Drawer({
      columns: 20,
      controller,
      invokerId: "open-drawer",
      panelWidth: 7,
      label: "navigation",
      description: "navigation links",
      partStyles: {
        root: { className: "border-accent" },
        content: { className: "p-1" },
        backdrop: { className: "dim" },
      },
      children: Button({ id: "drawer-action", label: "home" }),
    });
    expect(drawer).toMatchObject({
      kind: "overlay",
      props: {
        layer: "modal",
        className: "bg-surface border-accent",
        semantics: { role: "menu", relationships: ["open-drawer"] },
      },
    });
    expect(sheetPanel(drawer).props.className).toBe("p-1");
    expect(getElement(drawer, isBackdrop, "drawer backdrop").props).toMatchObject({
      className: "dim",
      style: { interaction: { focusable: false, pointerEvents: "auto" } },
    });

    expect(controller.close()).toMatchObject({ ok: true, value: { open: false } });
    expect(Drawer({ controller, open: true, children: Text({ text: "hidden" }) })).toMatchObject({
      kind: "view",
      children: [],
      props: { style: { interaction: { disabled: true, pointerEvents: "none" } } },
    });
  });

  it("describes static presentation for reduced-motion and remote sessions", () => {
    for (const props of [
      { reducedMotion: true },
      { remoteSession: true },
      { motion: "none" },
    ] as const) {
      expect(
        Sheet({ ...props, columns: 20, open: true, children: Text({ text: "stable" }) }).props
          .semantics,
      ).toMatchObject({ role: "dialog", description: "static presentation" });
    }
  });
});
