import { describe, expect, it } from "vitest";
import { TextInputController } from "../src/controllers/index.ts";
import { TerminalInputDecoder, type InputModifier, type InputEvent } from "../src/host/index.ts";
import { createElement } from "react";

import { type SytuiTextInputController } from "../src/index.ts";
import { appOptions, TestInput, TestOutput, waitForInput } from "./public-facade-fixtures.ts";
import { createSourceApp } from "../src/host-app.ts";
import { createTestFrameSource } from "./support/host-source.ts";

function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("parser did not emit an IME commit");
  return value;
}

function recordingController(
  controller: TextInputController,
  commandIds: string[],
): SytuiTextInputController {
  return {
    get snapshot(): TextInputController["snapshot"] {
      return controller.snapshot;
    },
    dispatch: (input) => {
      if (input.kind === "command") commandIds.push(input.commandId);
      else if (input.kind === "keyboard") commandIds.push(`keyboard:${input.key}`);
      return controller.dispatch(input);
    },
    copy: () => controller.copy(),
    cut: (writer) => controller.cut(writer),
  };
}

function inputSource(controller: TextInputController) {
  const source = createTestFrameSource({
    initialState: controller.snapshot,
    render: (state) => createElement("input", { focusable: true, value: state.value }),
  });
  controller.subscribe(() => source.setState(controller.snapshot));
  return source;
}

/** The native node the direct root gives the lone `input`; explicit bindings name it. */
async function inputNodeId(): Promise<bigint> {
  const probe = createSourceApp({
    ...appOptions(new TestInput(), new TestOutput()),
    source: inputSource(new TextInputController({ value: "probe" })),
  });
  try {
    await probe.start();
    await probe.whenIdle();
    const nodeId = probe.interaction.snapshot.focusedNodeId;
    if (nodeId === null) throw new Error("the input did not take initial focus");
    return nodeId;
  } finally {
    await probe.close();
  }
}

describe("public input facade editor routes", () => {
  it("routes a native IME commit through the live host facade without a pre-seeded composition", async () => {
    const controller = new TextInputController({ value: "base" });
    const input = new TestInput();
    const nodeId = await inputNodeId();
    const app = createSourceApp({
      ...appOptions(input, new TestOutput()),
      inputBinding: { nodeId, controller },
      source: inputSource(controller),
    });

    await app.start();
    expect(controller.snapshot.focused).toBe(true);
    const running = app.run();
    await waitForInput(input);
    const parser = new TerminalInputDecoder({ routeGeneration: "1" });
    const event = required(parser.compositionEnd("日本", 2, 1)[0]);
    expect(event).toMatchObject({
      type: "text",
      composition: "end",
      compositionCursor: 2,
      text: "日本",
    });
    await expect(app.interaction.dispatchAsync(event)).resolves.toMatchObject({
      ok: true,
      value: { route: "text", handled: true },
    });
    await app.whenIdle();
    expect(controller.snapshot).toMatchObject({ value: "base日本", composition: null });
    await app.close();
    await expect(running).resolves.toMatchObject({ outcome: "closed" });
  });

  it("routes native preedit phases through sync and async public interactions", async () => {
    const controller = new TextInputController({ value: "base" });
    const commandIds: string[] = [];
    const nodeId = await inputNodeId();
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId, controller: recordingController(controller, commandIds) },
      source: inputSource(controller),
    });

    await app.start();
    const parser = new TerminalInputDecoder({ routeGeneration: "1" });
    const started: InputEvent = {
      type: "text",
      text: "かな",
      composition: "start",
      preedit: "かな",
      compositionCursor: 2,
      selectionStart: 1,
      selectionEnd: 2,
      routeGeneration: "1",
    };
    expect(app.interaction.dispatch(started)).toMatchObject({
      ok: true,
      value: { route: "text", handled: true },
    });
    await app.whenIdle();
    expect(controller.snapshot.composition).toMatchObject({
      text: "かな",
      selectionStart: 1,
      selectionEnd: 2,
    });

    const updated: InputEvent = {
      type: "text",
      text: "漢字",
      composition: "update",
      preedit: "漢字",
      compositionCursor: 2,
      selectionStart: 0,
      selectionEnd: 1,
      routeGeneration: "1",
    };
    await expect(app.interaction.dispatchAsync(updated)).resolves.toMatchObject({
      ok: true,
      value: { route: "text", handled: true },
    });
    await app.whenIdle();
    expect(controller.snapshot.composition).toMatchObject({
      text: "漢字",
      selectionStart: 0,
      selectionEnd: 1,
    });

    // Native suspend cancels only a composition the parser itself has seen.
    parser.compositionUpdate("漢字", 2, 2);
    const suspended = parser.signal("suspend", 3);
    await expect(app.interaction.dispatchBatchAsync(suspended)).resolves.toHaveLength(2);
    await app.whenIdle();
    expect(controller.snapshot).toMatchObject({ value: "base", composition: null });
    expect(commandIds).toContain("input.composition-start");
    expect(commandIds).toContain("input.composition-update");
    expect(commandIds).toContain("input.composition-cancel");
    await app.close();
  });

  it("replaces a host-routed selection, undoes it, and pastes through input.paste", async () => {
    const controller = new TextInputController({ value: "abcd" });
    const commandIds: string[] = [];
    const boundController = recordingController(controller, commandIds);
    const nodeId = await inputNodeId();
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId, controller: boundController },
      source: inputSource(controller),
    });

    await app.start();
    for (const event of [
      { key: "home", modifiers: [] },
      { key: "right", modifiers: [] },
      { key: "right", modifiers: ["shift"] },
      { key: "right", modifiers: ["shift"] },
    ] satisfies readonly { readonly key: string; readonly modifiers: readonly InputModifier[] }[]) {
      await expect(
        app.interaction.dispatchAsync({ ...event, routeGeneration: "1", type: "key" }),
      ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    }
    expect(controller.snapshot.selectedText).toBe("bc");

    const parser = new TerminalInputDecoder({ routeGeneration: "1" });
    const composition = required(parser.compositionEnd("日", 1, 2)[0]);
    await expect(app.interaction.dispatchAsync(composition)).resolves.toMatchObject({
      ok: true,
      value: { route: "text", handled: true },
    });
    await app.whenIdle();
    expect(controller.snapshot).toMatchObject({ value: "a日d", composition: null });
    expect(commandIds).toContain("input.composition-end");

    await expect(
      app.interaction.dispatchAsync({
        key: "z",
        modifiers: ["ctrl"],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.whenIdle();
    expect(controller.snapshot).toMatchObject({ value: "abcd", selectedText: "bc" });
    expect(commandIds.at(-1)).toBe("keyboard:z");

    const paste = required(parser.feed("\x1b[200~A👩‍💻e\u0301\x1b[201~", { atMs: 3 })[0]);
    expect(paste).toMatchObject({ type: "paste", text: "A👩‍💻e\u0301" });
    await expect(app.interaction.dispatchAsync(paste)).resolves.toMatchObject({
      ok: true,
      value: { route: "paste", handled: true },
    });
    await app.whenIdle();
    expect(controller.snapshot).toMatchObject({ value: "aA👩‍💻e\u0301d", selectedText: "" });
    expect(commandIds.at(-1)).toBe("input.paste");
    await app.close();
  });

  it("preserves a host-routed selection through copy, rejected cut, and accepted cut", async () => {
    const controller = new TextInputController({ value: "A😀B" });
    const clipboard: string[] = [];
    let acceptCut = false;
    const nodeId = await inputNodeId();
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: {
        nodeId,
        controller,
        clipboard: {
          copy: (text) => {
            clipboard.push(`copy:${text}`);
            return true;
          },
          cut: (text) => {
            clipboard.push(`cut:${text}`);
            return acceptCut;
          },
        },
      },
      source: inputSource(controller),
    });

    await app.start();
    await expect(
      app.interaction.dispatchAsync({
        key: "home",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await expect(
      app.interaction.dispatchAsync({
        key: "right",
        modifiers: ["shift"],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(controller.snapshot.selectedText).toBe("A");

    await expect(
      app.interaction.dispatchAsync({
        key: "c",
        modifiers: ["ctrl"],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await expect(
      app.interaction.dispatchAsync({
        key: "x",
        modifiers: ["ctrl"],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: false } });
    expect(controller.snapshot).toMatchObject({ value: "A😀B", selectedText: "A" });

    acceptCut = true;
    await expect(
      app.interaction.dispatchAsync({
        key: "x",
        modifiers: ["ctrl"],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(clipboard).toEqual(["copy:A", "cut:A", "cut:A"]);
    expect(controller.snapshot).toMatchObject({ value: "😀B", selectedText: "" });
    await app.close();
  });

  it("leaves a bound input's keys and paste to its controller, not the direct input", async () => {
    const controller = new TextInputController({ value: "ab" });
    const directChanges: string[] = [];
    const source = createTestFrameSource({
      initialState: controller.snapshot,
      render: (state) =>
        createElement("input", {
          focusable: true,
          value: state.value,
          onChange: (value: string) => directChanges.push(value),
        }),
    });
    controller.subscribe(() => source.setState(controller.snapshot));
    const nodeId = await inputNodeId();
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId, controller },
      source,
    });

    await app.start();
    await app.interaction.dispatchAsync({
      key: "left",
      modifiers: ["shift"],
      routeGeneration: "1",
      type: "key",
    });
    expect(controller.snapshot.selectedText).toBe("b");
    const paste = required(
      new TerminalInputDecoder({ routeGeneration: "1" }).feed("\x1b[200~Z\x1b[201~", {
        atMs: 1,
      })[0],
    );
    await app.interaction.dispatchAsync(paste);
    await app.whenIdle();
    expect(controller.snapshot.value).toBe("aZ");
    expect(directChanges).toEqual([]);
    await app.close();
  });
});
