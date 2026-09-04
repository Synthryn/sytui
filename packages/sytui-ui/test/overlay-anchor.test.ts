import { renderNative, requireRender } from "./helpers.ts";
import { describe, expect, it } from "vitest";

import { Text, View } from "@sytui/jsx";
import { Popover } from "../src/overlays.ts";

describe("Popover placement admission", () => {
  it("projects an explicit anchor separately from caller relationships", () => {
    const root = View({
      children: [
        View({
          id: "anchor",
          semantics: { role: "button", name: "anchor" },
          style: {
            layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 4 } },
          },
        }),
        View({
          id: "description",
          semantics: { role: "status", name: "description" },
          children: Text({ text: "description" }),
        }),
        Popover({
          anchorId: "anchor",
          id: "commands",
          label: "commands",
          open: true,
          semantics: { role: "region", relationships: ["description"] },
          children: Text({ text: "MENU" }),
        }),
      ],
    });
    const options = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 8 },
    } as const;
    const rendered = requireRender(renderNative(root, options));
    const outer = rendered.scene.nodes.find((node) => node.semantics?.name === "commands");
    const panel = rendered.scene.nodes.find((node) => node.semantics?.name === "commands surface");
    const anchor = rendered.scene.nodes.find((node) => node.semantics?.name === "anchor");
    const description = rendered.scene.nodes.find((node) => node.semantics?.name === "description");
    expect(outer?.semantics?.relationships).toEqual([description?.id]);
    expect(panel?.semantics?.relationships).toEqual([]);
    expect(panel?.anchorId).toBe(anchor?.id);
    expect(outer?.anchorId).toBe(anchor?.id);
    expect(
      rendered.result.layout.placements.find((placement) => placement.id === panel?.id)?.rect,
    ).toEqual({
      height: 1,
      width: 4,
      x: 0,
      y: 2,
    });
    expect(rendered.result.frame.spans.map((span) => span.text).join("")).toContain("MENU");
  });

  it("flips an anchored surface above the trigger when the preferred side collides", () => {
    const root = View({
      children: [
        View({
          style: {
            layout: { width: { kind: "cells", value: 20 }, height: { kind: "cells", value: 8 } },
          },
        }),
        View({
          style: {
            layout: { direction: "row", width: { kind: "cells", value: 20 } },
          },
          children: [
            View({
              style: { layout: { width: { kind: "cells", value: 12 } } },
            }),
            View({
              id: "anchor",
              semantics: { role: "button", name: "anchor" },
              style: {
                layout: {
                  width: { kind: "cells", value: 4 },
                  height: { kind: "cells", value: 1 },
                },
              },
            }),
          ],
        }),
        Popover({
          id: "popover",
          anchorId: "anchor",
          open: true,
          style: {
            layout: {
              width: { kind: "cells", value: 8 },
              height: { kind: "cells", value: 3 },
            },
          },
          children: Text({ text: "MENU" }),
        }),
      ],
    });
    const rendered = requireRender(
      renderNative(root, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 20, rows: 10 },
      }),
    );
    const popover = rendered.scene.nodes.find((node) => node.semantics?.name === "popover");
    expect(
      rendered.result.layout.placements.find((placement) => placement.id === popover?.id),
    ).toMatchObject({ rect: { x: 12, y: 4, width: 8, height: 3 }, isOverlay: true });
  });

  it("keeps root focus policy configurable without adding a second focus stop", () => {
    const popover = Popover({
      anchorId: "anchor",
      open: true,
      style: { interaction: { focusable: false } },
      children: Text({ text: "MENU" }),
    });

    expect(popover.props.style).toMatchObject({ interaction: { focusable: false } });
    expect(popover.children[0]?.props.style).toMatchObject({
      interaction: { focusable: false },
    });
  });
});
