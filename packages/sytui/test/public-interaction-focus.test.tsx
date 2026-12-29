import { createElement, type ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { Button, type SytuiInteractionOptions } from "../src/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import {
  appOptions,
  namedNodeId,
  nodeIdOnRow,
  TestInput,
  TestOutput,
} from "./public-facade-fixtures.ts";

function tree(): ReactElement {
  return createElement(
    "view",
    { className: "flex flex-col" },
    createElement(Button, { size: "small" }, "first"),
    createElement(Button, { size: "small" }, "chosen field"),
    createElement(Button, { size: "small", isDisabled: true }, "disabled"),
    createElement("text", null, "label"),
  );
}

type HostedApp = ReturnType<typeof hostedApp>;

function hostedApp(interactionOptions?: SytuiInteractionOptions) {
  return createHostedApp({
    ...appOptions(new TestInput(), new TestOutput()),
    ...(interactionOptions === undefined ? {} : { interactionOptions }),
    element: tree(),
  });
}

describe("public interaction focus", () => {
  it("moves keyboard focus to a named target so the next key acts on it", async () => {
    const app = hostedApp();
    try {
      await app.start();
      await app.whenIdle();
      const first = namedNodeId(app, "first");
      const chosen = namedNodeId(app, "chosen field");
      expect(app.interaction.snapshot.focusedNodeId).toBe(first);

      expect(app.interaction.focus(chosen)).toEqual({ ok: true, value: chosen });
      expect(app.interaction.snapshot.focusedNodeId).toBe(chosen);
      // Focus order continues from the requested target, not from the initial fallback.
      const press = { type: "key", key: "Tab", modifiers: [], routeGeneration: "1" } as const;
      // The first Tab only shows the focus where it is.
      expect((await app.interaction.dispatchAsync(press)).ok).toBe(true);
      expect(app.interaction.snapshot.focusedNodeId).toBe(chosen);
      expect((await app.interaction.dispatchAsync(press)).ok).toBe(true);
      expect(app.interaction.snapshot.focusedNodeId).toBe(first);
    } finally {
      await app.close();
    }
  });

  it.each([
    ["disabled", (app: HostedApp) => namedNodeId(app, "disabled")],
    ["not focusable", (app: HostedApp) => nodeIdOnRow(app, 3)],
    ["unknown", () => 999n],
  ] as const)("refuses a %s target and keeps the current focus", async (_label, target) => {
    const app = hostedApp();
    try {
      await app.start();
      await app.whenIdle();
      const chosen = namedNodeId(app, "chosen field");
      expect(app.interaction.focus(chosen).ok).toBe(true);
      const nodeId = target(app);

      expect(app.interaction.focus(nodeId)).toMatchObject({
        ok: false,
        error: { code: "interaction-focus-invalid" },
      });
      expect(app.interaction.snapshot.focusedNodeId).toBe(chosen);
    } finally {
      await app.close();
    }
  });

  it("refuses focus while an asynchronous dispatch still owns input state", async () => {
    const held = Promise.withResolvers<void>();
    const app = hostedApp({
      onKeyAsync: async () => {
        await held.promise;
        return true;
      },
    });
    try {
      await app.start();
      await app.whenIdle();
      const first = namedNodeId(app, "first");
      const chosen = namedNodeId(app, "chosen field");
      const pending = app.interaction.dispatchAsync({
        type: "key",
        key: "h",
        modifiers: [],
        routeGeneration: "1",
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(app.interaction.focus(chosen)).toMatchObject({ ok: false });
      expect(app.interaction.snapshot.focusedNodeId).toBe(first);
      held.resolve();
      await pending;
      expect(app.interaction.focus(chosen)).toEqual({ ok: true, value: chosen });
    } finally {
      held.resolve();
      await app.close();
    }
  });
});
