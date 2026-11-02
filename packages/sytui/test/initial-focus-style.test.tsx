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
        <Button id={21}>alpha</Button>
        <Button id={22}>beta</Button>
      </view>
    ),
    subscribe: () => () => undefined,
    dispose: () => undefined,
  };
}

function noop(): void {}

describe("initial focus styling", () => {
  it("paints the initially focused target with its focus style without input", async () => {
    const output = new TestOutput();
    output.columns = 30;
    output.rows = 6;
    const app = createApp({ ...appOptions(new TestInput(), output), source: source() });
    try {
      await app.start();
      expect(app.interaction.snapshot.focusedNodeId).toBe(21n);
      const screen = Buffer.from(output.bytes).toString("utf8");
      // The Button focus variant paints the theme's focus color (ANSI yellow)
      // behind the focused label; the other button keeps the surface color.
      expect(screen).toContain("48;5;3ma");
      expect(screen).not.toContain("48;5;3mb");
    } finally {
      await app.close();
    }
  });

  it("focuses and paints the application's default target in the first frame", async () => {
    const output = new TestOutput();
    output.columns = 30;
    output.rows = 6;
    const app = createApp({
      ...appOptions(new TestInput(), output),
      source: source(),
      interactionOptions: { defaultFocusTarget: () => 22n },
    });
    try {
      await app.start();
      expect(app.interaction.snapshot.focusedNodeId).toBe(22n);
      const screen = Buffer.from(output.bytes).toString("utf8");
      // "beta" carries the focus color; no letter of "alpha" ever does.
      expect(screen).toContain("48;5;3mb");
      expect(screen).not.toContain("48;5;3ml");
    } finally {
      await app.close();
    }
  });

  it("focuses a target requested during render when that frame publishes", async () => {
    const output = new TestOutput();
    output.columns = 30;
    output.rows = 6;
    let onRender: () => void = noop;
    const app = createApp({
      ...appOptions(new TestInput(), output),
      source: {
        ...source(),
        render: () => {
          onRender();
          return source().render(null);
        },
      },
    });
    try {
      await app.start();
      expect(app.interaction.snapshot.focusedNodeId).toBe(21n);
      onRender = () => app.interaction.focusOnPublish(22n);
      await app.invalidate();
      expect(app.interaction.snapshot.focusedNodeId).toBe(22n);
    } finally {
      await app.close();
    }
  });
});
