import { describe, expect, it } from "vitest";

import { ListController } from "@sytui/controllers";
import { Button, List, dispatchControllerAction } from "@sytui/ui";
import type { UIActionContext } from "@sytui/jsx";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.tsx";
import { createSourceApp } from "../src/host-app.ts";
import type { FrameSource } from "../src/frame-producer.ts";

const ITEMS = Array.from({ length: 30 }, (_, index) => ({
  id: `row-${index}`,
  label: `row ${index}`,
  commandId: "rows.select",
}));

function focusedName(app: ReturnType<typeof createSourceApp>): string | undefined {
  const focused = app.interaction.snapshot.focusedNodeId;
  return app.interaction.artifacts?.accessibility.nodes.find((node) => node.id === String(focused))
    ?.name;
}

function moveToLast(
  controller: ListController,
  context: UIActionContext | undefined,
  refresh: (() => void) | undefined,
): void {
  if (context !== undefined) {
    dispatchControllerAction(controller, context, { commandId: "selection.last" });
  }
  refresh?.();
}

function visibleRowLine(app: ReturnType<typeof createSourceApp>, name: string): number {
  const artifacts = app.interaction.artifacts;
  const nodeId = artifacts?.accessibility.nodes.find((node) => node.name === name)?.id;
  const region = artifacts?.hitRegions.find((hit) => String(hit.targetId) === nodeId);
  if (region === undefined || !region.visible) throw new Error(`${name} has no visible hit region`);
  return region.rect.row;
}

function selectRow(
  controller: ListController,
  context: UIActionContext | undefined,
  refresh: (() => void) | undefined,
): void {
  if (context !== undefined) {
    dispatchControllerAction(controller, context, { commandId: "selection.select" });
  }
  refresh?.();
}

describe("public List keyboard focus", () => {
  it("keeps focus on the active row when End replaces the virtual window", async () => {
    const controller = new ListController({ items: ITEMS.map(({ id, label }) => ({ id, label })) });
    let refresh: (() => void) | undefined;
    let selections = 0;
    const source: FrameSource<null> = {
      getSnapshot: () => null,
      render: () => (
        <view>
          <Button id={11} label="header action">
            header action
          </Button>
          <List
            id="rows"
            label="rows"
            controller={controller}
            maxVisibleItems={4}
            items={ITEMS}
            style={{ layout: { height: { kind: "cells", value: 4 } } }}
          />
        </view>
      ),
      subscribe: (listener) => {
        refresh = listener;
        return () => {
          refresh = undefined;
        };
      },
      dispose: () => undefined,
    };
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      render: { defaultViewport: { columns: 30, rows: 8 } },
      source,
      actions: {
        "selection.last": (context) => moveToLast(controller, context, refresh),
        "rows.select": () => {
          selections += 1;
        },
      },
    });
    const key = (name: string) =>
      app.interaction.dispatchAsync({
        type: "key",
        key: name,
        modifiers: [],
        routeGeneration: "1",
      });
    try {
      await app.start();
      expect(focusedName(app)).toBe("header action");
      await key("Tab");
      expect(focusedName(app)).toBe("row 0");

      await key("End");
      await app.whenIdle();
      await app.invalidate();
      // The first focus-order node is the header; focus must stay in the list.
      expect(focusedName(app)).toBe("row 29");
      await key("Enter");
      expect(selections).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("focuses an inactive row the user clicks, so End and Enter stay in the list", async () => {
    const controller = new ListController({ items: ITEMS.map(({ id, label }) => ({ id, label })) });
    let refresh: (() => void) | undefined;
    let selections = 0;
    const source: FrameSource<null> = {
      getSnapshot: () => null,
      render: () => (
        <view>
          <Button id={11} label="header action">
            header action
          </Button>
          <List
            id="rows"
            label="rows"
            controller={controller}
            maxVisibleItems={4}
            items={ITEMS}
            style={{ layout: { height: { kind: "cells", value: 4 } } }}
          />
        </view>
      ),
      subscribe: (listener) => {
        refresh = listener;
        return () => {
          refresh = undefined;
        };
      },
      dispose: () => undefined,
    };
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      render: { defaultViewport: { columns: 30, rows: 8 } },
      source,
      actions: {
        "selection.last": (context) => moveToLast(controller, context, refresh),
        "rows.select": (context) => {
          selections += 1;
          selectRow(controller, context, refresh);
        },
      },
    });
    const press = (action: "press" | "release", row: number) =>
      app.interaction.dispatchAsync({
        type: "mouse",
        action,
        button: "primary",
        column: 2,
        row,
        delta: 0,
        modifiers: [],
        routeGeneration: "1",
      });
    try {
      await app.start();
      expect(focusedName(app)).toBe("header action");
      // Row 2 is visible but not the active row, so it is not focusable before the press.
      const line = visibleRowLine(app, "row 2");
      await press("press", line);
      await press("release", line);
      await app.whenIdle();
      await app.invalidate();
      expect(focusedName(app)).toBe("row 2");
      await app.interaction.dispatchAsync({
        type: "key",
        key: "End",
        modifiers: [],
        routeGeneration: "1",
      });
      await app.whenIdle();
      await app.invalidate();
      expect(focusedName(app)).toBe("row 29");
    } finally {
      await app.close();
    }
    expect(selections).toBe(1);
  });

  it("keeps a newer header click when a clicked row activates late", async () => {
    const controller = new ListController({ items: ITEMS.map(({ id, label }) => ({ id, label })) });
    let refresh: (() => void) | undefined;
    let pendingRow: UIActionContext | undefined;
    const source: FrameSource<null> = {
      getSnapshot: () => null,
      render: () => (
        <view>
          <Button id={11} label="header action">
            header action
          </Button>
          <List
            id="rows"
            label="rows"
            controller={controller}
            maxVisibleItems={4}
            items={ITEMS}
            style={{ layout: { height: { kind: "cells", value: 4 } } }}
          />
        </view>
      ),
      subscribe: (listener) => {
        refresh = listener;
        return () => {
          refresh = undefined;
        };
      },
      dispose: () => undefined,
    };
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      render: { defaultViewport: { columns: 30, rows: 8 } },
      source,
      actions: {
        // The row's selection publishes only after the user has already moved on.
        "rows.select": (context) => {
          pendingRow = context;
        },
      },
    });
    const click = async (row: number) => {
      for (const action of ["press", "release"] as const) {
        await app.interaction.dispatchAsync({
          type: "mouse",
          action,
          button: "primary",
          column: 2,
          row,
          delta: 0,
          modifiers: [],
          routeGeneration: "1",
        });
      }
      await app.whenIdle();
    };
    try {
      await app.start();
      const rowLine = visibleRowLine(app, "row 2");
      const headerLine = visibleRowLine(app, "header action");
      await click(rowLine);
      await click(headerLine);
      expect(focusedName(app)).toBe("header action");
      selectRow(controller, pendingRow, refresh);
      await app.whenIdle();
      await app.invalidate();
      expect(controller.snapshot.activeId).toBe("row-2");
      expect(focusedName(app)).toBe("header action");
    } finally {
      await app.close();
    }
  });
});
