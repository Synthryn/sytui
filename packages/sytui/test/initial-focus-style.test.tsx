import { describe, expect, it } from "vitest";

import { Button } from "./support/native-elements.ts"

import {
  createVirtualScreen,
  type VirtualCell,
  type VirtualScreenSnapshot,
} from "../../sytui-host-node/test/virtual-screen.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.tsx";
import { createSourceApp } from "../src/host-app.ts";
import type { FrameSource } from "../src/host-source.ts";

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

function renderedScreen(output: TestOutput): VirtualScreenSnapshot {
  const screen = createVirtualScreen(output.columns, output.rows);
  screen.apply(Uint8Array.from(output.bytes));
  return screen.snapshot();
}

function labelCells(screen: VirtualScreenSnapshot, label: string): readonly VirtualCell[] {
  const row = screen.rows.findIndex((text) => text.includes(label));
  const column = screen.rows[row]?.indexOf(label);
  if (column === undefined || column < 0) throw new Error(`missing rendered label: ${label}`);
  return screen.cells[row].slice(column, column + label.length);
}

function expectFocus(screen: VirtualScreenSnapshot, focused: string, unfocused: string): void {
  for (const cell of labelCells(screen, focused)) {
    expect(cell).toMatchObject({ inverse: true, foreground: 7, background: 0 });
  }
  for (const cell of labelCells(screen, unfocused)) {
    expect(cell).toMatchObject({ inverse: false, foreground: 7, background: 0 });
  }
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
      const screen = renderedScreen(output);
      expectFocus(screen, "alpha", "beta");
      expect(screen.cells.flat().filter((cell) => cell.text === "╭")).toEqual([
        expect.objectContaining({ foreground: 3, background: 0 }),
        expect.objectContaining({ foreground: 4, background: 0 }),
      ]);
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
      expectFocus(renderedScreen(output), "beta", "alpha");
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
      const frames = app.snapshot.framesWritten;
      await app.invalidate();
      expect(app.interaction.snapshot.focusedNodeId).toBe(22n);
      expectFocus(renderedScreen(output), "beta", "alpha");
      expect(app.snapshot.framesWritten).toBe(frames + 2);

      // Focus is now stable: requesting the focused target again repaints once.
      await app.invalidate();
      expect(app.snapshot.framesWritten).toBe(frames + 3);
    } finally {
      await app.close();
    }
  });
});
