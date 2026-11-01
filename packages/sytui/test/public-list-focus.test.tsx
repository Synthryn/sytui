import { describe, expect, it } from "vitest";

import { ListController } from "@sytui/controllers";
import { Button, List, dispatchControllerAction } from "@sytui/ui";
import type { AppSource, UIActionContext } from "@sytui/jsx";
import { createApp } from "../src/index.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.tsx";

const ITEMS = Array.from({ length: 30 }, (_, index) => ({
  id: `row-${index}`,
  label: `row ${index}`,
  commandId: "rows.select",
}));

function focusedName(app: ReturnType<typeof createApp>): string | undefined {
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

describe("public List keyboard focus", () => {
  it("keeps focus on the active row when End replaces the virtual window", async () => {
    const controller = new ListController({ items: ITEMS.map(({ id, label }) => ({ id, label })) });
    let refresh: (() => void) | undefined;
    let selections = 0;
    const source: AppSource<null> = {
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
    const app = createApp({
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
});
