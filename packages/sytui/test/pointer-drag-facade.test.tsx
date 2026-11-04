import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScrollArea, Slider, SplitPane, Text, createScrollBarModel } from "@sytui/ui";
import {
  type SytuiAdvancedAppOptions,
  type UIActionContext,
  type SytuiInputMouseEvent,
  type UIElement,
  type SytuiInteractionArtifacts,
} from "../src/index.ts";
import { InputParser, type StdioInputStream, type StdioOutputStream } from "@sytui/host-node";
import * as nativeErrors from "../src/native-facade-error.ts";
import { stripAnsiCsi } from "./public-facade-fixtures.tsx";
import { createSourceApp } from "../src/host-app.ts";
import type { SourceAppOptions } from "../src/frame-producer.ts";

const resourceProfile = {
  profileId: "pointer-facade-test",
  revision: "0.1" as const,
  memoryBytes: 1_048_576,
  stackBytes: 65_536,
  executionMicros: 100_000,
  hostCallMicros: 10_000,
  messageBytes: 1_048_576,
  sceneNodes: 256,
  sceneDepth: 32,
  pendingTasks: 8,
  eventsPerSecond: 100,
  outputBytes: 1_048_576,
  terminalOperations: 4_096,
  writeBoundaries: 4_096,
  persistentStateBytes: 0,
  restartsPerMinute: 3,
};

class TestInput extends EventEmitter implements StdioInputStream {
  readonly isTTY = true;
  columns = 70;
  isRaw = false;
  rows = 20;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.isRaw = enabled;
    return this;
  }
}

class TestOutput extends EventEmitter implements StdioOutputStream {
  isTTY = true;
  columns = 20;
  rows = 20;

  readonly writes: string[] = [];

  write(chunk: string | Uint8Array): boolean {
    this.writes.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
    return true;
  }
}

function appOptions(
  input: TestInput,
  output: TestOutput,
  advanced: Partial<SytuiAdvancedAppOptions> = {},
): SourceAppOptions<null> {
  return {
    advanced: {
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      input,
      output,
      resourceProfile,
      ...advanced,
    },
    source: {
      getSnapshot: () => null,
      render: () => (
        <view
          style={{
            layout: { height: { kind: "cells", value: 20 }, width: { kind: "cells", value: 20 } },
          }}
        >
          <Text text="pointer" />
        </view>
      ),
      subscribe: () => () => undefined,
      dispose: () => undefined,
    },
  };
}

function required<Value>(value: Value | null | undefined): Value {
  if (value === undefined || value === null)
    throw new Error("pointer test fixture did not provide a value");
  return value;
}

async function bounded<Value>(operation: Promise<Value>, stage: string): Promise<Value> {
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(() => timeout.reject(new Error(stage)), 1_000);
  try {
    return await Promise.race([operation, timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
}

function commandRegion(
  artifacts: SytuiInteractionArtifacts,
  semanticCommandId: string,
): SytuiInteractionArtifacts["hitRegions"][number] {
  const target = required(
    artifacts.commandTargets?.find(
      (entry) =>
        entry.semanticCommandId === semanticCommandId &&
        (semanticCommandId !== "slider.drag" ||
          !artifacts.bindings.some(
            (binding) =>
              binding.targetId === entry.nodeId &&
              binding.pointerRoutes?.some((route) => route.gesture === "activate"),
          )),
    ),
  );
  return required(
    artifacts.hitRegions.find((region) =>
      semanticCommandId === "slider.drag"
        ? region.targetId === target.nodeId && region.pointerEvents === "auto" && !region.disabled
        : region.ownerId === target.nodeId,
    ),
  );
}

function commandIdForRegion(
  artifacts: SytuiInteractionArtifacts,
  semanticCommandId: string,
  region: SytuiInteractionArtifacts["hitRegions"][number],
): string {
  const nodeId = semanticCommandId === "slider.drag" ? region.targetId : region.ownerId;
  return required(
    artifacts.commandTargets?.find(
      (entry) => entry.semanticCommandId === semanticCommandId && entry.nodeId === nodeId,
    ),
  ).commandId;
}

function mouseEvent(
  action: "press" | "move" | "release",
  column: number,
  row: number,
  modifiers: readonly ("alt" | "ctrl" | "meta" | "shift")[] = [],
): SytuiInputMouseEvent {
  return {
    action,
    button: "primary" as const,
    column,
    delta: 0,
    modifiers,
    row,
    routeGeneration: "1",
    type: "mouse" as const,
  };
}

async function holdCancellation(
  context: UIActionContext,
  phases: string[],
  entered: () => void,
  release: Promise<void>,
): Promise<void> {
  const phase = required(context.pointer).phase;
  phases.push(phase);
  if (phase === "cancel") {
    entered();
    await release;
  }
}

function changedDragControl(command: string, changed: boolean, change: string): UIElement {
  if (changed && change === "remove") return <Text text="removed" />;
  return command === "slider.drag" ? (
    <Slider id="slider" columns={20} width={4} value={100} disabled={changed} />
  ) : (
    <SplitPane
      id={100n}
      columns={20}
      rows={4}
      compact={false}
      resizeCommandId="pane.resize"
      disabled={changed}
      primary={<Text text="left" />}
      secondary={<Text text="right" />}
    />
  );
}

function overlayMotionRoot(changed: boolean): UIElement {
  return (
    <view>
      <Text
        text="animated"
        className={`transition-[width] duration-200 ${changed ? "w-8" : "w-4"}`}
      />
      {changedDragControl("slider.drag", changed, "disable")}
      {changed ? (
        <overlay layer="modal">
          <Text text="final overlay" />
          <view
            stacking="backdrop"
            style={{
              layout: {
                width: { kind: "cells", value: 0 },
                height: { kind: "cells", value: 0 },
                overflow: "clip",
              },
              interaction: { disabled: false, focusable: false, pointerEvents: "none" },
            }}
          />
        </overlay>
      ) : null}
    </view>
  );
}

describe("public pointer drag facade", () => {
  beforeEach(() => {
    vi.spyOn(nativeErrors, "recordNativeFacadeError");
  });

  afterEach(() => {
    const errors = vi
      .mocked(nativeErrors.recordNativeFacadeError)
      .mock.calls.map(([error]) => error);
    if (errors.length !== 0) throw new AggregateError(errors, "native facade recorded failures");
  });
  it.each([
    [
      "slider.drag",
      () => <Slider id="slider" columns={20} width={4} value={100} />,
      [],
      (_commandId: string): null => null,
    ],
    [
      "pane.resize",
      () => (
        <SplitPane
          id={100n}
          columns={20}
          rows={4}
          compact={false}
          resizeCommandId="pane.resize"
          primary={<Text text="left" />}
          secondary={<Text text="right" />}
        />
      ),
      [{ pointer: { phase: "press" } }],
      (commandId: string): { readonly commandId: string } => ({ commandId }),
    ],
  ] as const)(
    "preserves %s capture outside its track across publication",
    async (command, render, pressCalls, pressCommand) => {
      const calls: UIActionContext[] = [];
      const app = createSourceApp({
        ...appOptions(new TestInput(), new TestOutput()),
        actions: {
          [command]: async (context) => {
            await Promise.resolve();
            calls.push(context);
          },
        },
        source: {
          getSnapshot: () => null,
          render: () => (
            <view
              style={{
                layout: {
                  height: { kind: "cells", value: 20 },
                  width: { kind: "cells", value: 20 },
                },
              }}
            >
              {render()}
            </view>
          ),
          subscribe: () => () => undefined,
          dispose: () => undefined,
        },
      });
      try {
        await app.start();
        const before = required(app.interaction.artifacts);
        const track = commandRegion(before, command);
        const routedCommand = commandIdForRegion(before, command, track);
        const column = track.rect.column;
        const row = track.rect.row;
        await expect(
          app.interaction.dispatchAsync(mouseEvent("press", column, row)),
        ).resolves.toMatchObject({
          ok: true,
          value: { command: pressCommand(routedCommand) },
        });
        await expect(
          app.interaction.dispatchAsync(mouseEvent("move", column, row + 6)),
        ).resolves.toMatchObject({ ok: true, value: { command: { commandId: routedCommand } } });
        await app.invalidate();
        await app.whenIdle();
        expect(required(app.interaction.artifacts).hitRegions).toEqual(before.hitRegions);
        expect(calls).toMatchObject([...pressCalls, { pointer: { phase: "move" } }]);
        await expect(
          app.interaction.dispatchAsync(mouseEvent("release", column, row + 6)),
        ).resolves.toMatchObject({ ok: true, value: { command: { commandId: routedCommand } } });
        expect(calls).toMatchObject([
          ...pressCalls,
          { pointer: { phase: "move" } },
          { pointer: { phase: "release" } },
        ]);
      } finally {
        await app.close();
      }
    },
  );

  it.each([
    ["slider.drag", "disable", { handled: false, command: null }, ["move", "cancel"]],
    ["slider.drag", "remove", { handled: false, command: null }, ["move", "cancel"]],
    ["pane.resize", "disable", { handled: true }, ["press", "move", "cancel"]],
    ["pane.resize", "remove", { handled: true }, ["press", "move", "cancel"]],
  ] as const)(
    "awaits %s cancellation before publishing %s",
    async (command, change, pressReceipt, dragPhases) => {
      const errors = vi.spyOn(nativeErrors, "recordNativeFacadeError");
      let changed = false;
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const phases: string[] = [];
      const app = createSourceApp({
        ...appOptions(new TestInput(), new TestOutput()),
        actions: {
          [command]: (context) =>
            holdCancellation(context, phases, entered.resolve, release.promise),
        },
        source: {
          getSnapshot: () => null,
          render: () => (
            <view
              style={{
                layout: {
                  height: { kind: "cells", value: 20 },
                  width: { kind: "cells", value: 20 },
                },
              }}
            >
              {changedDragControl(command, changed, change)}
            </view>
          ),
          subscribe: () => () => undefined,
          dispose: () => undefined,
        },
      });
      try {
        await bounded(app.start(), "start");
        const before = required(app.interaction.artifacts);
        const region = commandRegion(before, command);
        const press = await bounded(
          app.interaction.dispatchAsync(mouseEvent("press", region.rect.column, region.rect.row)),
          "press",
        );
        expect(press).toMatchObject({
          ok: true,
          value: pressReceipt,
        });
        expect(
          await bounded(
            app.interaction.dispatchAsync(
              mouseEvent("move", region.rect.column, region.rect.row + 6),
            ),
            "move",
          ),
        ).toMatchObject({ ok: true, value: { handled: true } });
        changed = true;
        const invalidating = app.invalidate();
        await expect.poll(() => phases).toContain("cancel");
        await entered.promise;
        expect(app.interaction.artifacts).toBe(before);
        expect(phases).toEqual(dragPhases);
        expect(errors).not.toHaveBeenCalled();
        release.resolve();
        await bounded(invalidating, "replacement publication did not settle");
        await bounded(app.whenIdle(), "idle");
        expect(app.interaction.artifacts).not.toBe(before);
        expect(
          await app.interaction.dispatchAsync(
            mouseEvent("release", region.rect.column, region.rect.row),
          ),
        ).toMatchObject({ ok: true, value: { command: null } });
        expect(phases).toEqual(dragPhases);
        expect(errors).not.toHaveBeenCalled();
      } finally {
        release.resolve();
        await bounded(app.close(), "close");
      }
    },
  );

  it("discards overlay probe motion before awaiting drag cancellation and presenting the final frame", async () => {
    const errors = vi.spyOn(nativeErrors, "recordNativeFacadeError");
    let changed = false;
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const output = new TestOutput();
    const phases: string[] = [];
    const app = createSourceApp({
      ...appOptions(new TestInput(), output),
      actions: {
        "slider.drag": (context) =>
          holdCancellation(context, phases, entered.resolve, release.promise),
      },
      source: {
        getSnapshot: () => null,
        render: () => overlayMotionRoot(changed),
        subscribe: () => () => undefined,
        dispose: () => undefined,
      },
    });
    try {
      await bounded(app.start(), "start");
      const before = required(app.interaction.artifacts);
      const region = commandRegion(before, "slider.drag");
      await app.interaction.dispatchAsync(mouseEvent("press", region.rect.column, region.rect.row));
      await app.interaction.dispatchAsync(
        mouseEvent("move", region.rect.column, region.rect.row + 6),
      );
      await app.whenIdle();
      const writesBefore = output.writes.length;
      changed = true;
      const invalidating = app.invalidate();
      await bounded(
        Promise.race([
          entered.promise,
          invalidating.catch((cause: unknown) => {
            throw new AggregateError(errors.mock.calls, "publication failed", { cause });
          }),
        ]),
        "cancellation did not start",
      );
      expect(output.writes).toHaveLength(writesBefore);
      expect(app.interaction.artifacts).toBe(before);
      release.resolve();
      await bounded(invalidating, "final overlay publication did not settle");
      await bounded(app.whenIdle(), "idle");
      expect(output.writes.length).toBeGreaterThan(writesBefore);
      expect(stripAnsiCsi(output.writes.slice(writesBefore).join(""))).toContain("final overlay");
      expect(app.interaction.artifacts).not.toBe(before);
      expect(phases).toEqual(["move", "cancel"]);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await bounded(app.close(), "close");
    }
  });

  it("forwards unclaimed pointer samples", async () => {
    const seen: Array<{
      readonly action: string;
      readonly axis: string | undefined;
      readonly delta: number;
      readonly deltaColumn: number | undefined;
      readonly deltaRow: number | undefined;
    }> = [];
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      interactionOptions: {
        onMouse: (event) => {
          seen.push({
            action: event.action,
            axis: event.axis,
            delta: event.delta,
            deltaColumn: event.deltaColumn,
            deltaRow: event.deltaRow,
          });
          return true;
        },
      },
    });

    await app.start();
    const dispatched = await app.interaction.dispatchAsync({
      action: "wheel",
      button: "none",
      column: 0,
      delta: 0,
      deltaColumn: -1,
      modifiers: ["alt"],
      row: 0,
      routeGeneration: "1",
      type: "mouse",
    });
    expect(dispatched).toMatchObject({
      ok: true,
      value: {
        event: {
          action: "wheel",
          axis: "horizontal",
          deltaColumn: -1,
          deltaRow: 0,
        },
        handled: true,
      },
    });
    expect(seen).toEqual([
      { action: "wheel", axis: "horizontal", delta: 0, deltaColumn: -1, deltaRow: 0 },
    ]);
    await app.close();
  });

  it("preserves horizontal and diagonal wheel metadata for async and batch callbacks", async () => {
    const seen: Array<Pick<SytuiInputMouseEvent, "axis" | "deltaColumn" | "deltaRow">> = [];
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      interactionOptions: {
        onMouseAsync: async (event) => {
          await Promise.resolve();
          seen.push({ axis: event.axis, deltaColumn: event.deltaColumn, deltaRow: event.deltaRow });
          return true;
        },
      },
    });
    await app.start();
    const horizontal: SytuiInputMouseEvent = {
      action: "wheel",
      button: "none",
      column: 2,
      delta: 0,
      deltaColumn: -1,
      modifiers: [],
      row: 1,
      routeGeneration: "1",
      type: "mouse",
    };
    const diagonal: SytuiInputMouseEvent = {
      ...horizontal,
      delta: 1,
      deltaColumn: 1,
    };
    await expect(app.interaction.dispatchAsync(horizontal)).resolves.toMatchObject({
      ok: true,
      value: {
        event: { axis: "horizontal", deltaColumn: -1, deltaRow: 0 },
      },
    });
    await expect(app.interaction.dispatchBatchAsync([horizontal, diagonal])).resolves.toMatchObject(
      [
        {
          ok: true,
          value: { event: { axis: "horizontal", deltaColumn: -1, deltaRow: 0 } },
        },
        {
          ok: true,
          value: { event: { axis: "both", deltaColumn: 1, deltaRow: 1 } },
        },
      ],
    );
    expect(seen).toEqual([
      { axis: "horizontal", deltaColumn: -1, deltaRow: 0 },
      { axis: "horizontal", deltaColumn: -1, deltaRow: 0 },
      { axis: "both", deltaColumn: 1, deltaRow: 1 },
    ]);
    await app.close();
  });

  it("carries parsed SGR wheel direction through public action contexts", async () => {
    const calls: UIActionContext[] = [];
    const input = new TestInput();
    const output = new TestOutput();
    const app = createSourceApp({
      ...appOptions(input, output),
      actions: {
        "pointer.scroll": (context) => {
          calls.push(context);
        },
      },
      source: {
        getSnapshot: () => null,
        render: () => (
          <ScrollArea
            id={100n}
            scrollbar={createScrollBarModel({ contentSize: 100, viewportSize: 10 })}
            scrollCommandId="pointer.scroll"
            style={{
              layout: {
                height: { kind: "cells", value: 10 },
                width: { kind: "cells", value: 20 },
              },
            }}
          >
            <Text text="pointer" />
          </ScrollArea>
        ),
        subscribe: () => () => undefined,
        dispose: () => undefined,
      },
    });

    await app.start();
    const artifacts = required(app.interaction.artifacts);
    const target = commandRegion(artifacts, "pointer.scroll");
    const parser = new InputParser({ routeGeneration: "1" });
    const events = parser.feed(
      `\x1b[<64;${target.rect.column + 1};${target.rect.row + 1}M\x1b[<66;${target.rect.column + 1};${target.rect.row + 1}M`,
      { atMs: 1 },
    );
    expect(events).toMatchObject([
      { type: "mouse", action: "wheel", delta: -1 },
      { type: "mouse", action: "wheel", delta: 0, deltaColumn: -1 },
    ]);
    expect(events[0]).not.toHaveProperty("deltaColumn");

    const results = await app.interaction.dispatchBatchAsync(events);
    expect(results).toMatchObject([
      {
        ok: true,
        value: {
          command: {
            commandId: "pointer.scroll",
            gesture: "scroll",
            pointer: {
              phase: "wheel",
              deltaColumn: 0,
              deltaRow: -1,
              axis: "vertical",
            },
          },
        },
      },
      {
        ok: true,
        value: {
          command: {
            commandId: "pointer.scroll",
            gesture: "scroll",
            pointer: {
              phase: "wheel",
              deltaColumn: -1,
              deltaRow: 0,
              axis: "horizontal",
            },
          },
        },
      },
    ]);
    expect(calls.map((context) => context.pointer)).toEqual([
      expect.objectContaining({
        phase: "wheel",
        dx: 0,
        dy: -1,
        axis: "vertical",
        wheel: {
          axis: "vertical",
          delta: -1,
          deltaColumn: 0,
          deltaRow: -1,
          direction: "up",
        },
      }),
      expect.objectContaining({
        phase: "wheel",
        dx: -1,
        dy: 0,
        axis: "horizontal",
        wheel: {
          axis: "horizontal",
          delta: -1,
          deltaColumn: -1,
          deltaRow: 0,
          direction: "left",
        },
      }),
    ]);
    await app.close();
  });

  it("keeps split-pane and scrollbar drags alive across hit-region boundaries", async () => {
    const calls: UIActionContext[] = [];
    const output = new TestOutput();
    const app = createSourceApp({
      ...appOptions(new TestInput(), output),
      actions: {
        "pane.resize": (context) => {
          calls.push(context);
        },
        "scroll.drag": (context) => {
          calls.push(context);
        },
      },
      source: {
        getSnapshot: () => null,
        render: () => (
          <view
            style={{
              layout: { height: { kind: "cells", value: 20 }, width: { kind: "cells", value: 20 } },
            }}
          >
            <SplitPane
              id={100n}
              columns={20}
              rows={4}
              compact={false}
              style={{
                layout: {
                  height: { kind: "cells", value: 4 },
                  width: { kind: "cells", value: 20 },
                },
              }}
              resizeCommandId="pane.resize"
              primary={<Text text="left" />}
              secondary={<Text text="right" />}
            />
            <ScrollArea
              id={200n}
              scrollbar={createScrollBarModel({ contentSize: 100, viewportSize: 4 })}
              scrollCommandId="scroll.drag"
              style={{
                layout: {
                  height: { kind: "cells", value: 4 },
                  width: { kind: "cells", value: 20 },
                },
              }}
            >
              <Text text="items" />
            </ScrollArea>
          </view>
        ),
        subscribe: () => () => undefined,
        dispose: () => undefined,
      },
    });

    await app.start();
    const artifacts = required(app.interaction.artifacts);
    const pane = commandRegion(artifacts, "pane.resize");
    const scroll = commandRegion(artifacts, "scroll.drag");
    const paneColumn = pane.rect.column;
    const paneRow = pane.rect.row;
    const scrollColumn = scroll.rect.column;
    const scrollRow = scroll.rect.row;
    await expect(
      app.interaction.dispatchAsync(mouseEvent("press", paneColumn, paneRow)),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      app.interaction.dispatchAsync(mouseEvent("move", paneColumn + 4, paneRow + 1, ["ctrl"])),
    ).resolves.toMatchObject({
      ok: true,
      value: {
        command: {
          commandId: "pane.resize",
          gesture: "drag",
          pointer: { phase: "move", deltaColumn: 4, deltaRow: 1, modifiers: ["control"] },
        },
      },
    });
    await expect(
      app.interaction.dispatchAsync(mouseEvent("release", paneColumn + 4, paneRow + 1)),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      app.interaction.dispatchAsync(mouseEvent("press", scrollColumn, scrollRow)),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      app.interaction.dispatchAsync(mouseEvent("move", scrollColumn + 3, scrollRow, ["shift"])),
    ).resolves.toMatchObject({
      ok: true,
      value: {
        command: {
          commandId: "scroll.drag",
          gesture: "drag",
          pointer: { phase: "move", deltaColumn: 3, deltaRow: 0, modifiers: ["shift"] },
        },
      },
    });
    expect(calls.map((context) => context.commandId)).toEqual([
      "pane.resize",
      "pane.resize",
      "pane.resize",
      "scroll.drag",
      "scroll.drag",
    ]);
    expect(calls.map((context) => context.pointer?.phase)).toEqual([
      "press",
      "move",
      "release",
      "press",
      "move",
    ]);
    await app.close();
  });
});
