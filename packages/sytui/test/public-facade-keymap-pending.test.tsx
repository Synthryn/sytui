import { createElement, useState, type ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { Button } from "../src/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";

const press = (key: string) => ({ type: "key", key, modifiers: [], routeGeneration: "1" }) as const;

describe("a waiting key sequence", () => {
  it("survives a command appearing and disappearing", async () => {
    const calls: string[] = [];
    let toggle = (): void => undefined;
    function Page(): ReactElement {
      const [busy, setBusy] = useState(false);
      toggle = () => setBusy((value) => !value);
      return createElement(
        "view",
        null,
        createElement(Button, { onPress: () => undefined }, "Catalogue"),
        busy ? createElement(Button, { onPress: () => undefined }, "Stop") : null,
      );
    }
    const app = createHostedApp({
      ...appOptions(new TestInput(), new TestOutput()),
      actions: { "page.Catalogue": (): void => void calls.push("Catalogue") },
      keymap: [
        { id: "page.Catalogue", title: "open catalogue", source: "application", keys: "f9 f7" },
      ],
      element: createElement(Page),
    });
    try {
      await app.start();
      await app.whenIdle();
      for (let turn = 0; turn < 2; turn += 1) {
        await app.interaction.dispatchAsync(press("f9"));
        toggle();
        await app.whenIdle();
        await app.interaction.dispatchAsync(press("f7"));
      }
      expect(calls).toEqual(["Catalogue", "Catalogue"]);
    } finally {
      await app.close();
    }
  });
});
