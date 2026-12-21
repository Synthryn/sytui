import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { Button } from "../src/index.ts";
import { compileKeymap } from "../src/keymap.ts";
import { createHostedApp } from "../src/react-app.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";

function appOpeningCatalogueOn(keys: string, calls: string[]) {
  return createHostedApp({
    ...appOptions(new TestInput(), new TestOutput()),
    actions: {
      "page.Catalogue": (): void => {
        calls.push("Catalogue");
      },
    },
    keymap: [{ id: "page.Catalogue", title: "open catalogue", source: "application", keys }],
    element: createElement(Button, { onPress: () => undefined }, "Catalogue"),
  });
}

const press = (key: string) => ({ type: "key", key, modifiers: [], routeGeneration: "1" }) as const;

function compiled(result: ReturnType<typeof compileKeymap>) {
  if (!result.ok) throw new Error("fixture keymap must compile");
  return result.value;
}

describe("replacing the application keymap of a running app", () => {
  it("routes the new keys and drops the old ones without a restart", async () => {
    const calls: string[] = [];
    const app = appOpeningCatalogueOn("F2", calls);
    try {
      await app.start();
      await app.whenIdle();

      app.setKeymap([
        { id: "page.Catalogue", title: "open catalogue", source: "application", keys: "F3" },
      ]);
      await app.whenIdle();

      expect(app.keymap?.commands.map((command) => command.id)).toEqual(["page.Catalogue"]);
      expect(await app.interaction.dispatchAsync(press("F2"))).toMatchObject({
        ok: true,
        value: { handled: false },
      });
      expect(calls).toEqual([]);
      expect(await app.interaction.dispatchAsync(press("F3"))).toMatchObject({
        ok: true,
        value: { handled: true },
      });
      expect(calls).toEqual(["Catalogue"]);

      // Clearing it leaves no application shortcut at all.
      app.setKeymap(null);
      await app.whenIdle();
      expect(app.keymap).toBeNull();
      await app.interaction.dispatchAsync(press("F3"));
      expect(calls).toEqual(["Catalogue"]);
    } finally {
      await app.close();
    }
  });

  it("refuses a keymap with other deadlines and keeps routing the running one", async () => {
    const calls: string[] = [];
    const app = appOpeningCatalogueOn("F2", calls);
    try {
      await app.start();
      await app.whenIdle();
      const slower = compiled(
        compileKeymap(
          [{ id: "page.Catalogue", title: "open catalogue", source: "application", keys: "F3" }],
          { timeoutMs: 5_000 },
        ),
      );

      expect(() => app.setKeymap(slower)).toThrow(
        expect.objectContaining({ code: "SYTUI_KEYMAP_TIMING_CHANGED" }),
      );
      expect(() =>
        app.setKeymap([{ id: "page.Catalogue", title: "x", source: "application", keys: "" }]),
      ).toThrow(expect.objectContaining({ code: "SYTUI_KEYMAP_COMPILE_FAILED" }));

      await app.interaction.dispatchAsync(press("F2"));
      expect(calls).toEqual(["Catalogue"]);
    } finally {
      await app.close();
    }
  });
});
