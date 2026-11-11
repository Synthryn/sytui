import { createElement } from "react";
import { describe, expect, it } from "vitest";

import type { UIActionContext } from "@sytui/jsx";
import { Button } from "../src/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import {
  appOptions,
  namedNodeId,
  TestInput,
  TestOutput,
} from "./public-facade-fixtures.ts";

/** Two buttons plus an application shortcut: the shortcut is global, the buttons keep their own presses. */
function appWithGlobalShortcut(calls: UIActionContext[], presses: string[]) {
  return createHostedApp({
    ...appOptions(new TestInput(), new TestOutput()),
    actions: {
      "page.Catalogue": (context): void => {
        calls.push(context);
      },
    },
    keymap: [{ id: "page.Catalogue", title: "open catalogue", source: "application", keys: "F2" }],
    element: createElement(
      "view",
      { className: "flex-col" },
      createElement(Button, { onPress: () => presses.push("Catalogue") }, "Catalogue"),
      createElement(Button, { onPress: () => presses.push("Welcome") }, "Welcome"),
    ),
  });
}

describe("application shortcut next to scene buttons", () => {
  it("dispatches from an unrelated focused node exactly once", async () => {
    const calls: UIActionContext[] = [];
    const presses: string[] = [];
    const app = appWithGlobalShortcut(calls, presses);
    try {
      await app.start();
      await app.whenIdle();
      const welcome = namedNodeId(app, "Welcome");
      expect(app.interaction.focus(welcome)).toEqual({ ok: true, value: welcome });

      const result = await app.interaction.dispatchAsync({
        type: "key",
        key: "F2",
        modifiers: [],
        routeGeneration: "1",
      });

      expect(result).toMatchObject({ ok: true, value: { handled: true } });
      expect(calls).toEqual([
        expect.objectContaining({
          commandId: "page.Catalogue",
          inputRoute: "keyboard",
          nodeId: String(welcome),
        }),
      ]);
      expect(presses).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it("keeps the focused button's own Enter press and leaves the shortcut idle", async () => {
    const calls: UIActionContext[] = [];
    const presses: string[] = [];
    const app = appWithGlobalShortcut(calls, presses);
    try {
      await app.start();
      await app.whenIdle();
      expect(app.interaction.focus(namedNodeId(app, "Catalogue")).ok).toBe(true);

      const result = await app.interaction.dispatchAsync({
        type: "key",
        key: "Enter",
        modifiers: [],
        routeGeneration: "1",
      });

      expect(result).toMatchObject({ ok: true, value: { handled: true } });
      expect(presses).toEqual(["Catalogue"]);
      expect(calls).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
