import { describe, expect, it } from "vitest";

import { Button } from "./support/native-elements.ts"

import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.tsx";
import { createSourceApp } from "../src/host-app.ts";
import type { FrameSource } from "../src/host-source.ts";

function source(): FrameSource<null> {
  return {
    getSnapshot: () => null,
    render: () => (
      <view>
        <Button id={21}>first</Button>
        <Button id={22}>chosen field</Button>
        <Button id={23} disabled>
          disabled
        </Button>
        <text id={24}>label</text>
      </view>
    ),
    subscribe: () => () => undefined,
    dispose: () => undefined,
  };
}

describe("public interaction focus", () => {
  it("moves keyboard focus to a named target so the next key acts on it", async () => {
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      source: source(),
    });
    try {
      await app.start();
      expect(app.interaction.snapshot.focusedNodeId).toBe(21n);

      expect(app.interaction.focus(22n)).toEqual({ ok: true, value: 22n });
      expect(app.interaction.snapshot.focusedNodeId).toBe(22n);
      // Focus order continues from the requested target, not from the initial fallback.
      const tab = await app.interaction.dispatchAsync({
        type: "key",
        key: "Tab",
        modifiers: [],
        routeGeneration: "1",
      });
      expect(tab.ok).toBe(true);
      expect(app.interaction.snapshot.focusedNodeId).toBe(21n);
    } finally {
      await app.close();
    }
  });

  it.each([
    ["disabled", 23n],
    ["not focusable", 24n],
    ["unknown", 999n],
  ] as const)("refuses a %s target and keeps the current focus", async (_label, nodeId) => {
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      source: source(),
    });
    try {
      await app.start();
      expect(app.interaction.focus(22n).ok).toBe(true);

      expect(app.interaction.focus(nodeId)).toMatchObject({
        ok: false,
        error: { code: "interaction-focus-invalid" },
      });
      expect(app.interaction.snapshot.focusedNodeId).toBe(22n);
    } finally {
      await app.close();
    }
  });

  it("refuses focus while an asynchronous dispatch still owns input state", async () => {
    const held = Promise.withResolvers<void>();
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      source: source(),
      interactionOptions: {
        onKeyAsync: async () => {
          await held.promise;
          return true;
        },
      },
    });
    try {
      await app.start();
      const pending = app.interaction.dispatchAsync({
        type: "key",
        key: "h",
        modifiers: [],
        routeGeneration: "1",
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(app.interaction.focus(22n)).toMatchObject({ ok: false });
      expect(app.interaction.snapshot.focusedNodeId).toBe(21n);
      held.resolve();
      await pending;
      expect(app.interaction.focus(22n)).toEqual({ ok: true, value: 22n });
    } finally {
      held.resolve();
      await app.close();
    }
  });
});
