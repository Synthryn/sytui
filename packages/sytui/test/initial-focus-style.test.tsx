import { createElement, type ReactElement } from "react";
import { describe, expect, it } from "vitest";

import {
  createVirtualScreen,
  type VirtualCell,
  type VirtualScreenSnapshot,
} from "../../sytui-host-node/test/virtual-screen.ts";
import { Button } from "../src/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import type { SytuiInteractionOptions } from "../src/index.ts";
import { appOptions, namedNodeId, TestInput, TestOutput } from "./public-facade-fixtures.ts";

const FOCUSED = "focus:bg-red-500 focus:text-white";

function tree(): ReactElement {
  return createElement(
    "view",
    { className: "flex-col" },
    createElement(Button, { className: FOCUSED }, "alpha"),
    createElement(Button, { className: FOCUSED }, "beta"),
  );
}

function hostedApp(output: TestOutput, interactionOptions?: SytuiInteractionOptions) {
  output.columns = 30;
  output.rows = 6;
  const app = createHostedApp({
    ...appOptions(new TestInput(), output),
    ...(interactionOptions === undefined ? {} : { interactionOptions }),
    element: tree(),
  });
  return app;
}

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
    expect(cell).toMatchObject({ foreground: 15, background: 197 });
  }
  for (const cell of labelCells(screen, unfocused)) {
    expect(cell.background).not.toBe(197);
  }
}

describe("initial focus styling", () => {
  it("paints the initially focused target with its focus style without input", async () => {
    const output = new TestOutput();
    const app = hostedApp(output);
    try {
      await app.start();
      await app.whenIdle();
      expect(app.interaction.snapshot.focusedNodeId).toBe(namedNodeId(app, "alpha"));
      expectFocus(renderedScreen(output), "alpha", "beta");
    } finally {
      await app.close();
    }
  });

  it("focuses and paints the application's default target in the first frame", async () => {
    const output = new TestOutput();
    let beta: bigint | null = null;
    const app = hostedApp(output, { defaultFocusTarget: () => beta });
    try {
      // Node ids are allocated in tree order, so a throwaway start names the second button.
      const probe = hostedApp(new TestOutput());
      await probe.start();
      beta = namedNodeId(probe, "beta");
      await probe.close();

      await app.start();
      await app.whenIdle();
      expect(app.interaction.snapshot.focusedNodeId).toBe(beta);
      expectFocus(renderedScreen(output), "beta", "alpha");
    } finally {
      await app.close();
    }
  });

  it("focuses a target requested while rendering when that frame publishes", async () => {
    const output = new TestOutput();
    const app = hostedApp(output);
    try {
      await app.start();
      await app.whenIdle();
      const alpha = namedNodeId(app, "alpha");
      const beta = namedNodeId(app, "beta");
      expect(app.interaction.snapshot.focusedNodeId).toBe(alpha);

      app.interaction.focusOnPublish(beta);
      await app.invalidate();
      await app.whenIdle();
      expect(app.interaction.snapshot.focusedNodeId).toBe(beta);
      expectFocus(renderedScreen(output), "beta", "alpha");
    } finally {
      await app.close();
    }
  });
});
