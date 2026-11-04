import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";
import { DialogController, TextInputController } from "@sytui/controllers";
import { collectSceneNodeIds, View } from "@sytui/jsx";
import { Button, CommandPalette, Input } from "@sytui/ui";

import {
  createControllerSource,
  createInputRef,
  type AppSource,
  type SytuiApp,
  type SytuiInputMouseEvent,
  type SytuiInputStream,
  type SytuiOutputStream,
} from "../src/index.ts";
import { createSourceApp } from "../src/host-app.ts";
import { createAppSource } from "./support/app-source.ts";

class TestInput extends EventEmitter implements SytuiInputStream {
  readonly isTTY = true;
  readonly columns = 30;
  readonly rows = 8;
  isRaw = false;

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

class TestOutput extends EventEmitter implements SytuiOutputStream {
  readonly isTTY = true;
  readonly columns = 30;
  readonly rows = 8;

  write(_bytes: Uint8Array): boolean {
    return true;
  }
}

function startApp(source: AppSource<null>): SytuiApp<null> {
  return createSourceApp({
    source,
    advanced: {
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      input: new TestInput(),
      output: new TestOutput(),
    },
  });
}

function mouse(action: "press" | "release", column: number, row: number): SytuiInputMouseEvent {
  return {
    action,
    button: "primary",
    column,
    delta: 0,
    modifiers: [],
    row,
    routeGeneration: "1",
    type: "mouse",
  };
}

function required<Value>(value: Value | undefined, what: string): Value {
  if (value === undefined) throw new Error(`missing ${what}`);
  return value;
}

/** Click `offset` cells into the hit region that belongs to `targetId`. */
async function clickInto(app: SytuiApp<null>, targetId: string, offset: number): Promise<void> {
  const region = app.interaction.artifacts?.hitRegions.find(
    (candidate) => candidate.targetId.toString(10) === targetId,
  );
  if (region === undefined) throw new Error(`no native hit region for ${targetId}`);
  const column = region.rect.column + offset;
  for (const action of ["press", "release"] as const) {
    await expect(
      app.interaction.dispatchAsync(mouse(action, column, region.rect.row)),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
  }
}

describe("native pointer caret placement on public text inputs", () => {
  it("places the caret of an attached Input where the pointer lands", async () => {
    const controller = new TextInputController({ value: "Profiles" });
    const ref = createInputRef(controller);
    const app = startApp({
      getSnapshot: () => null,
      render: () => ref.attach(<Input controller={controller} label="query" />),
      subscribe: () => () => undefined,
      dispose: () => undefined,
    });
    try {
      await app.start();
      const textbox = required(
        app.interaction.artifacts?.accessibility.nodes.find((node) => node.role === "textbox"),
        "textbox node",
      );
      expect(controller.snapshot.cursor).toBe("Profiles".length);
      await clickInto(app, textbox.id, 2);
      expect(controller.snapshot).toMatchObject({ cursor: 2, selectionStart: 2, selectionEnd: 2 });
    } finally {
      await app.close();
    }
  });

  it("places the caret of a CommandPalette query bound by queryController", async () => {
    const queryController = new TextInputController({ value: "Profiles" });
    const dialogController = new DialogController({ invokerId: "palette-invoker", open: true });
    const app = startApp(
      createControllerSource({
        controllers: { dialog: dialogController, query: queryController },
        source: createAppSource({
          initialState: null,
          render: () =>
            View({
              children: [
                Button({ id: "palette-invoker", label: "open command palette" }),
                CommandPalette({
                  id: "command-palette",
                  items: [{ id: "profiles", label: "Profiles" }],
                  open: true,
                  queryController,
                  dialogController,
                  invokerId: "palette-invoker",
                }),
              ],
            }),
        }),
      }),
    );
    try {
      await app.start();
      const queryId = required(
        [...collectSceneNodeIds(Input({ id: "command-palette:query" }))][0],
        "query scene ID",
      );
      expect(queryController.snapshot.cursor).toBe("Profiles".length);
      await clickInto(app, BigInt(queryId).toString(10), 3);
      expect(queryController.snapshot).toMatchObject({
        cursor: 3,
        selectionStart: 3,
        selectionEnd: 3,
      });
    } finally {
      await app.close();
    }
  });
});
