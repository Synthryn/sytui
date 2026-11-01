import { describe, expect, it } from "vitest";

import { Button } from "@sytui/ui";
import type { AppSource } from "@sytui/jsx";
import { createApp } from "../src/index.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.tsx";

function source(): AppSource<null> {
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
    const app = createApp({ ...appOptions(new TestInput(), new TestOutput()), source: source() });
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

  it("refuses focus until the app is active", async () => {
    const app = createApp({ ...appOptions(new TestInput(), new TestOutput()), source: source() });
    try {
      expect(app.interaction.focus(22n)).toMatchObject({
        ok: false,
        error: { code: "interaction-focus-invalid" },
      });
      await app.start();
      expect(app.interaction.focus(22n)).toEqual({ ok: true, value: 22n });
    } finally {
      await app.close();
    }
  });

  it.each([
    ["disabled", 23n],
    ["not focusable", 24n],
    ["unknown", 999n],
  ] as const)("refuses a %s target and keeps the current focus", async (_label, nodeId) => {
    const app = createApp({ ...appOptions(new TestInput(), new TestOutput()), source: source() });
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
});
