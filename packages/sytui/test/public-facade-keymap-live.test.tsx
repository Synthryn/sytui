import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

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

  it("applies a replacement chord time-out to the running app", async () => {
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const calls: string[] = [];
    const app = appOpeningCatalogueOn("g g", calls);
    const secondStrokeAfter = async (milliseconds: number): Promise<void> => {
      await app.interaction.dispatchAsync(press("g"));
      now += milliseconds;
      await app.interaction.dispatchAsync(press("g"));
      // A late second stroke starts a new prefix; drop it before the next attempt.
      await app.interaction.dispatchAsync(press("escape"));
    };
    const rebind = async (timeoutMs: number): Promise<void> => {
      app.setKeymap(
        compiled(
          compileKeymap(
            [{ id: "page.Catalogue", title: "open", source: "application", keys: "g g" }],
            { timeoutMs },
          ),
        ),
      );
      await app.whenIdle();
    };
    try {
      await app.start();
      await app.whenIdle();
      await secondStrokeAfter(5_000);
      expect(calls).toEqual([]);

      await rebind(10_000);
      await secondStrokeAfter(5_000);
      expect(calls).toEqual(["Catalogue"]);

      await rebind(0);
      await secondStrokeAfter(3_600_000);
      expect(calls).toEqual(["Catalogue", "Catalogue"]);

      expect(() =>
        app.setKeymap([{ id: "page.Catalogue", title: "x", source: "application", keys: "" }]),
      ).toThrow(expect.objectContaining({ code: "interaction-command-invalid" }));
    } finally {
      await app.close();
      clock.mockRestore();
    }
  });
});
