import { describe, expect, it } from "vitest";
import { Button, Input, Text, TextInputController, VirtualizedList } from "@sytui/ui";
import { createInputRef, type SytuiApp } from "../src/index.ts";
import { TestInput, TestOutput, appOptions } from "./public-facade-fixtures.tsx";
import { createSourceApp } from "../src/host-app.ts";
import { createTestFrameSource } from "./support/frame-producer.ts";

function glyphPoint<State>(app: SytuiApp<State>, text: string) {
  const frame = app.textSelection?.frame;
  if (frame === undefined || frame === null) throw new Error("missing native frame");
  for (let row = 0; row < frame.rows; row += 1) {
    const spans = frame.spans
      .filter((span) => span.row === row)
      .toSorted((a, b) => a.column - b.column);
    const offset = spans
      .map((span) => span.text)
      .join("")
      .indexOf(text);
    const first = spans[0];
    if (offset >= 0 && first !== undefined) return { column: first.column + offset, row };
  }
  throw new Error(`missing painted text: ${text}`);
}

async function click<State>(app: SytuiApp<State>, text: string): Promise<void> {
  const point = glyphPoint(app, text);
  for (const action of ["press", "release"] as const) {
    await expect(
      app.interaction.dispatchAsync({
        ...point,
        type: "mouse",
        action,
        button: "primary",
        delta: 0,
        modifiers: [],
        routeGeneration: app.capabilities.snapshot.routeGeneration,
      }),
    ).resolves.toMatchObject({ ok: true });
    await app.whenIdle();
  }
}

describe("ordinary public component routing", () => {
  it("activates a nested Button label once and paints semantic state without repair flags", async () => {
    const source = createTestFrameSource({
      initialState: { activations: 0 },
      render: (state) => (
        <view>
          <Button commandId="activate">
            <Text text="Activate" />
          </Button>
          <Text text={`Count ${state.activations}`} />
        </view>
      ),
    });
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      source,
      actions: {
        activate: () => source.setState({ activations: source.getSnapshot().activations + 1 }),
      },
    });
    try {
      await app.start();
      await click(app, "Activate");
      expect(source.getSnapshot().activations).toBe(1);
      expect(app.textSelection?.copy()).toBe("");
      expect(glyphPoint(app, "Count 1")).toBeDefined();
      expect(app.lastError).toBeNull();
    } finally {
      await expect(app.close()).resolves.toMatchObject({ outcome: "closed", issues: [] });
    }
  });

  it("edits an attached Input and paints its bound controller without caller invalidation", async () => {
    const controller = new TextInputController();
    const input = createInputRef(controller);
    const source = createTestFrameSource({
      initialState: null,
      render: () => input.attach(<Input controller={controller} label="Query" />),
    });
    const app = createSourceApp({ ...appOptions(new TestInput(), new TestOutput()), source });
    try {
      await app.start();
      await expect(
        app.interaction.dispatchAsync({ type: "text", text: "query", routeGeneration: "1" }),
      ).resolves.toMatchObject({ ok: true, value: { handled: true } });
      await app.whenIdle();
      expect(controller.snapshot.value).toBe("query");
      expect(glyphPoint(app, "query")).toBeDefined();
      expect(app.textSelection?.copy()).toBe("");
      expect(app.lastError).toBeNull();
    } finally {
      await expect(app.close()).resolves.toMatchObject({ outcome: "closed", issues: [] });
      controller.dispose();
    }
  });

  it("activates a virtualized row and repaints selected semantic state with bounded materialization", async () => {
    const source = createTestFrameSource({
      initialState: { selected: -1 },
      render: (state) =>
        VirtualizedList({
          id: "results",
          label: "Results",
          viewport: { columns: 20, rows: 4 },
          overscan: 0,
          rowHeight: 3,
          selectedId: String(state.selected),
          source: { count: 10000, getKey: (index) => String(index), getItem: (index) => index },
          renderItem: (item) =>
            Button({
              commandId: `row.${item}`,
              children: Text({
                text: `Row ${item} selected ${state.selected}`,
              }),
            }),
        }),
    });
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      source,
      actions: { "row.0": () => source.setState({ selected: 0 }) },
    });
    try {
      await app.start();
      await click(app, "Row 0");
      expect(source.getSnapshot().selected).toBe(0);
      expect(glyphPoint(app, "Row 0 selected 0")).toBeDefined();
      expect(
        app.interaction.artifacts?.accessibility.nodes.filter((node) => node.role === "listitem")
          .length,
      ).toBeLessThanOrEqual(4);
      expect(app.textSelection?.copy()).toBe("");
      expect(app.lastError).toBeNull();
    } finally {
      await expect(app.close()).resolves.toMatchObject({ outcome: "closed", issues: [] });
    }
  });
});
