import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";
import type { StdioInputStream, StdioOutputStream } from "@sytui/host-node";
import {
  type SytuiAdvancedAppOptions,
  type SytuiInputMouseEvent,
  type UIActionContext,
} from "../src/index.ts";
import { createSourceApp } from "../src/host-app.ts";

const resourceProfile = {
  profileId: "pointer-publication-overlap",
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

/** Accepts every write immediately, except one that waits for `drain` once armed. */
class GatedOutput extends EventEmitter implements StdioOutputStream {
  isTTY = true;
  columns = 20;
  rows = 20;
  heldWrites = 0;
  #armed = false;

  armNextWrite(): void {
    this.#armed = true;
  }

  write(): boolean {
    if (!this.#armed) return true;
    this.#armed = false;
    this.heldWrites += 1;
    return false;
  }
}

function mouse(
  action: "press" | "move" | "release",
  column: number,
  row: number,
): SytuiInputMouseEvent {
  return {
    action,
    button: "primary",
    column,
    row,
    delta: 0,
    modifiers: [],
    routeGeneration: "1",
    type: "mouse",
  };
}

function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("pointer overlap fixture did not provide a value");
  return value;
}

function pointerPhase(context: UIActionContext): string {
  return required(context.pointer).phase;
}

function advanced(input: TestInput, output: GatedOutput): SytuiAdvancedAppOptions {
  return {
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
  };
}

describe("pointer press during a publication's terminal write", () => {
  it("retires a pointer the committed scene made ineligible without failing the publication", async () => {
    let disabled = false;
    const output = new GatedOutput();
    const phases: string[] = [];
    const app = createSourceApp({
      advanced: advanced(new TestInput(), output),
      actions: {
        "pane.resize": (context: UIActionContext) => {
          phases.push(pointerPhase(context));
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
            <view
              id={100n}
              style={{
                interaction: { disabled, focusable: true },
                layout: {
                  height: { kind: "cells", value: 4 },
                  width: { kind: "cells", value: 20 },
                },
              }}
              bindings={[
                {
                  commandId: "pane.resize",
                  title: "resize pane",
                  disabled,
                  keyboardRoutes: [],
                  pointerRoutes: [{ gesture: "drag", button: "primary" }],
                },
              ]}
            >
              <text text="left" />
            </view>
          </view>
        ),
        subscribe: () => () => undefined,
        dispose: () => undefined,
      },
    });
    try {
      await app.start();
      const before = app.interaction.artifacts;
      const target = before?.commandTargets?.find(
        (entry) => entry.semanticCommandId === "pane.resize",
      );
      const region = required(
        before?.hitRegions.find((candidate) => candidate.ownerId === target?.nodeId),
      );

      disabled = true;
      output.armNextWrite();
      const publishing = app.invalidate();
      await expect.poll(() => output.heldWrites).toBe(1);
      // The pre-write cancellation already ran; this press targets the soon-replaced control.
      await app.interaction.dispatchAsync(mouse("press", region.rect.column, region.rect.row));
      output.emit("drain");

      await publishing;
      await app.whenIdle();
      expect(app.lastError).toBeNull();
      expect(app.interaction.artifacts).not.toBe(before);
      expect(phases).toEqual(["press", "cancel"]);
      await expect(
        app.interaction.dispatchAsync(mouse("release", region.rect.column, region.rect.row)),
      ).resolves.toMatchObject({ ok: true, value: { command: null } });
      expect(phases).toEqual(["press", "cancel"]);
    } finally {
      output.emit("drain");
      await app.close();
    }
  });
});
