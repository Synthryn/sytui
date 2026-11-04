import { describe, expect, it } from "vitest";

import { Button } from "@sytui/ui";

import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.tsx";
import { createSourceApp } from "../src/host-app.ts";
import type { FrameSource } from "../src/frame-producer.ts";

function source(): FrameSource<null> {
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

/** A label painted with the focus variant's inverse emphasis on the surface background. */
function inverse(label: string): string {
  return `\u001b[0;7;38;5;7;48;5;0m${label}`;
}

describe("initial focus styling", () => {
  it("paints the initially focused target with its focus style without input", async () => {
    const output = new TestOutput();
    output.columns = 30;
    output.rows = 6;
    const app = createSourceApp({ ...appOptions(new TestInput(), output), source: source() });
    try {
      await app.start();
      expect(app.interaction.snapshot.focusedNodeId).toBe(21n);
      const screen = Buffer.from(output.bytes).toString("utf8");
      // The Button focus variant draws the border in the theme's focus color (ANSI
      // yellow) and inverts the focused label; the other button keeps its border
      // color (ANSI blue) and a plain label.
      expect(screen).toContain(inverse("alpha"));
      expect(screen).not.toContain(inverse("beta"));
      expect(screen).toContain("\u001b[0;38;5;3;48;5;0m╭");
    } finally {
      await app.close();
    }
  });

  it("focuses and paints the application's default target in the first frame", async () => {
    const output = new TestOutput();
    output.columns = 30;
    output.rows = 6;
    const app = createSourceApp({
      ...appOptions(new TestInput(), output),
      source: source(),
      interactionOptions: { defaultFocusTarget: () => 22n },
    });
    try {
      await app.start();
      expect(app.interaction.snapshot.focusedNodeId).toBe(22n);
      const screen = Buffer.from(output.bytes).toString("utf8");
      // "beta" is inverted; "alpha" never is.
      expect(screen).toContain(inverse("beta"));
      expect(screen).not.toContain(inverse("alpha"));
    } finally {
      await app.close();
    }
  });

  it("focuses a target requested during render when that frame publishes", async () => {
    const output = new TestOutput();
    output.columns = 30;
    output.rows = 6;
    let onRender: () => void = noop;
    const app = createSourceApp({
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
      const before = output.bytes.length;
      const frames = app.snapshot.framesWritten;
      await app.invalidate();
      expect(app.interaction.snapshot.focusedNodeId).toBe(22n);
      // The frame painted before publication moved focus is followed by one that
      // paints the new focus: "beta" gains the inverted focus label.
      expect(Buffer.from(output.bytes.slice(before)).toString("utf8")).toContain(inverse("beta"));
      expect(app.snapshot.framesWritten).toBe(frames + 2);

      // Focus is now stable: requesting the focused target again repaints once.
      await app.invalidate();
      expect(app.snapshot.framesWritten).toBe(frames + 3);
    } finally {
      await app.close();
    }
  });
});
