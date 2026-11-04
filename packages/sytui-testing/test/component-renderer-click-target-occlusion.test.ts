import { describe, expect, it } from "vitest";
import { Overlay, Text, View, type UIElement } from "@sytui/jsx";

import { testRender } from "../src/component-renderer.ts";

function activatable(
  id: bigint,
  name: string,
  commandId: string,
  width: number,
  height: number,
): UIElement {
  return View({
    bindings: [{ commandId, pointerRoutes: [{ button: "primary", gesture: "activate" }] }],
    children: Text({ text: name }),
    id,
    semantics: { name, role: "button" },
    style: {
      interaction: { focusable: true, pointerEvents: "auto" },
      layout: { height: { kind: "cells", value: height }, width: { kind: "cells", value: width } },
    },
  });
}

function backdrop(id: bigint, commandId: string): UIElement {
  return View({
    bindings: [{ commandId, pointerRoutes: [{ button: "primary", gesture: "activate" }] }],
    id,
    semantics: { name: "dismiss", role: "region" },
    stacking: "backdrop",
    style: {
      interaction: { focusable: false, pointerEvents: "auto" },
      layout: { height: { kind: "cells", value: 4 }, width: { kind: "fraction", weight: 1 } },
    },
  });
}

function scene(modalOpen: boolean): UIElement {
  return View({
    children: [
      activatable(2n, "Older", "feed.older", 20, 1),
      ...(modalOpen
        ? [
            Overlay({
              children: [
                activatable(11n, "Cover", "cover.activate", 16, 4),
                backdrop(13n, "cover.dismiss"),
              ],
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
            }),
          ]
        : []),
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

describe("clickTarget occlusion", () => {
  it("fails without activating anything when another node covers the target", async () => {
    const commands: string[] = [];
    const renderer = testRender(scene(true), {
      actions: {
        "cover.activate": () => undefined,
        "cover.dismiss": () => undefined,
        "feed.older": () => undefined,
      },
      onCommand: (command) => {
        commands.push(command.commandId);
      },
      viewport: { columns: 20, rows: 4 },
    });
    try {
      const older = renderer.screen.getByRole("button", { name: "Older" });
      const result = await renderer.user.clickTarget(older);

      expect(result).toMatchObject({
        error: {
          operation: "user.clickTarget",
          received: [expect.stringMatching(/^node \d+$/u)],
        },
        ok: false,
      });
      expect(commands).toEqual([]);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("still dispatches an uncovered target and a control inside the covering surface", async () => {
    const commands: string[] = [];
    const handlers = {
      "cover.activate": () => undefined,
      "cover.dismiss": () => undefined,
      "feed.older": () => undefined,
    };
    const open = testRender(scene(true), {
      actions: handlers,
      onCommand: (command) => {
        commands.push(command.commandId);
      },
      viewport: { columns: 20, rows: 4 },
    });
    const closed = testRender(scene(false), {
      actions: handlers,
      onCommand: (command) => {
        commands.push(command.commandId);
      },
      viewport: { columns: 20, rows: 4 },
    });
    try {
      await expect(
        closed.user.clickTarget(closed.screen.getByRole("button", { name: "Older" })),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        open.user.clickTarget(open.screen.getByRole("button", { name: "Cover" })),
      ).resolves.toMatchObject({ ok: true });
      expect(commands).toEqual(["feed.older", "cover.activate"]);
    } finally {
      expect(open.dispose().ok).toBe(true);
      expect(closed.dispose().ok).toBe(true);
    }
  });
});
