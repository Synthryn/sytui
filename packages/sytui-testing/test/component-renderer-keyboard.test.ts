import { describe, expect, it } from "vitest";
import { View, type UIActionHandler, type UIElement } from "@sytui/jsx";

import { renderComponent } from "../src/index.ts";

function keyboardSurface(): UIElement {
  const bindings = [
    ["ArrowLeft", "left"],
    ["ArrowRight", "right"],
    ["ArrowUp", "up"],
    ["ArrowDown", "down"],
    ["Home", "home"],
    ["End", "end"],
    ["Enter", "enter"],
    ["Escape", "escape"],
    [" ", "space"],
    ["Control+ArrowRight", "modified"],
  ] as const;
  return View({
    children: [
      View({
        bindings: bindings.map(([key, commandId], index) => ({
          actionId: BigInt(index + 1),
          commandId: `keyboard.${commandId}`,
          keyboardRoutes: [{ keys: [key] }],
          title: commandId,
        })),
        id: 1n,
        semantics: { name: "first", role: "button" },
        style: {
          interaction: { focusable: true },
          layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 12 } },
        },
      }),
      View({
        id: 2n,
        semantics: { name: "second", role: "button" },
        style: {
          interaction: { focusable: true },
          layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 12 } },
        },
      }),
      View({
        id: 3n,
        semantics: { name: "third", role: "button" },
        style: {
          interaction: { focusable: true },
          layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 12 } },
        },
      }),
    ],
  });
}

function actionHandlers(commands: readonly string[]): Readonly<Record<string, UIActionHandler>> {
  return Object.freeze(
    Object.fromEntries(
      commands.map((command) => [`keyboard.${command}`, () => undefined]),
    ) as Record<string, UIActionHandler>,
  );
}

describe("component-test keyboard routes", () => {
  it("normalizes named keys and routes every Shift+Tab spelling", async () => {
    const renderer = renderComponent(keyboardSurface, {
      actions: actionHandlers([
        "left",
        "right",
        "up",
        "down",
        "home",
        "end",
        "enter",
        "escape",
        "space",
        "modified",
      ]),
      focusedNodeId: 1n,
    });
    try {
      await expect(renderer.user.keyboard("Tab")).resolves.toMatchObject({
        ok: true,
        value: { event: { key: "Tab" }, handled: true },
      });
      expect(renderer.accessibility.focusedNodeId).toBe("2");

      await expect(renderer.user.keyboard("TAB")).resolves.toMatchObject({
        ok: true,
        value: { handled: true },
      });
      expect(renderer.accessibility.focusedNodeId).toBe("3");

      await expect(renderer.user.keyboard("tab")).resolves.toMatchObject({
        ok: true,
        value: { handled: true },
      });
      expect(renderer.accessibility.focusedNodeId).toBe("1");

      await expect(renderer.user.keyboard("Shift+Tab")).resolves.toMatchObject({
        ok: true,
        value: { handled: true },
      });
      expect(renderer.accessibility.focusedNodeId).toBe("3");

      await expect(renderer.user.keyboard("{shift+TAB}")).resolves.toMatchObject({
        ok: true,
        value: { handled: true },
      });
      expect(renderer.accessibility.focusedNodeId).toBe("2");

      await expect(
        renderer.user.keyboard({ key: "TAB", modifiers: ["shift"] }),
      ).resolves.toMatchObject({ ok: true, value: { handled: true } });
      expect(renderer.accessibility.focusedNodeId).toBe("1");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("keeps named routes case-insensitive and modifiers structural", async () => {
    const commands = [
      "left",
      "right",
      "up",
      "down",
      "home",
      "end",
      "enter",
      "escape",
      "space",
      "modified",
    ];
    const renderer = renderComponent(keyboardSurface, {
      actions: actionHandlers(commands),
      focusedNodeId: 1n,
    });
    try {
      for (const key of ["arrowleft", "ARROWRIGHT", "aRrOwUp", "ARROWDOWN", "HOME", "end"]) {
        await expect(renderer.user.keyboard(key)).resolves.toMatchObject({
          ok: true,
          value: { handled: true },
        });
      }
      for (const key of ["ENTER", "escape", "SPACE"]) {
        await expect(renderer.user.keyboard(key)).resolves.toMatchObject({
          ok: true,
          value: { handled: true },
        });
      }
      await expect(
        renderer.user.keyboard({ key: "ARROWRIGHT", modifiers: ["ctrl"] }),
      ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("reports typed reasons for unknown and unbound keys without changing receipts", async () => {
    const seen: string[] = [];
    const renderer = renderComponent(keyboardSurface, {
      focusedNodeId: 1n,
      onKey: (event) => {
        seen.push(event.key);
        return false;
      },
    });
    try {
      const unknown = await renderer.user.keyboard("MysteryKey");
      expect(unknown).toMatchObject({
        ok: true,
        value: {
          event: { key: "MysteryKey" },
          handled: false,
          keyboard: { unhandledReason: "unknown-key" },
        },
      });
      const unbound = await renderer.user.keyboard("F1");
      expect(unbound).toMatchObject({
        ok: true,
        value: {
          event: { key: "F1" },
          handled: false,
          keyboard: { unhandledReason: "unmatched-route" },
        },
      });
      expect(seen).toEqual(["MysteryKey", "F1"]);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });
});
