/** @jsxImportSource @sytui-test/native-jsx */

import { describe, expect, it } from "vitest";

import { TextInputController } from "../src/controllers/index.ts";
import { type InputKeyEvent } from "../src/host/index.ts";

import { artifactsFor } from "./support/artifacts-for.ts";

import { createActionInteractionOptions } from "../src/input-binding.ts";

import {
  key,
  mouse,
  requireMouseHandler,
  requireAsyncMouseHandler,
  requiredValue,
  pointerInvocation,
  pointerArtifacts,
  bridge,
  requireActionCommandHandler,
  requirePasteHandler,
  requireAsyncPasteHandler,
  requireInputHandlers,
  structuralPasteController,
} from "./input-binding-keyboard-support.tsx";

describe("public input keyboard bridge", () => {
  it("maps primary clicks to grapheme-safe carets and drag selections", () => {
    const controller = new TextInputController({
      value: "A😀B",
      viewport: { width: 20, height: 1 },
    });
    const artifacts = artifactsFor(
      <input
        id={20n}
        semantics={{ name: "pointer input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={controller.snapshot.value}
      />,
    );
    const options = createActionInteractionOptions(
      undefined,
      undefined,
      undefined,
      [{ nodeId: 20n, controller }],
      () => artifacts,
      () => 20n,
    );
    const onMouse = requireMouseHandler(options);

    expect(onMouse(mouse("press", 0))).toBe(true);
    expect(onMouse(mouse("move", 4))).toBe(true);
    expect(onMouse(mouse("release", 4))).toBe(true);
    expect(controller.snapshot).toMatchObject({
      cursor: "A😀B".length,
      selectionStart: 0,
      selectionEnd: "A😀B".length,
      selectedText: "A😀B",
    });

    expect(onMouse(mouse("press", 2))).toBe(true);
    expect(onMouse(mouse("release", 2))).toBe(true);
    expect(controller.snapshot.cursor).toBe("A😀".length);
    expect(controller.snapshot.selectionStart).toBe("A😀".length);
    expect(controller.snapshot.selectionEnd).toBe("A😀".length);

    expect(onMouse(mouse("press", 0))).toBe(true);
    expect(onMouse(mouse("move", 999))).toBe(true);
    expect(onMouse(mouse("release", 999))).toBe(true);
    expect(controller.snapshot.selectedText).toBe("A😀B");
  });

  it("pins async pointer input to the committed target and geometry", async () => {
    const first = new TextInputController({ value: "first" });
    const second = new TextInputController({ value: "second" });
    const initialArtifacts = pointerArtifacts(0);
    const swappedArtifacts = pointerArtifacts(8);
    let committedArtifacts = initialArtifacts;
    const enteredPress = Promise.withResolvers<void>();
    const releasePress = Promise.withResolvers<void>();
    const enteredRelease = Promise.withResolvers<void>();
    const releaseRelease = Promise.withResolvers<void>();
    const gates = [
      { entered: enteredPress, release: releasePress },
      { entered: enteredRelease, release: releaseRelease },
    ];
    const options = createActionInteractionOptions(
      {
        onMouseAsync: async () => {
          const gate = requiredValue(gates.shift());
          gate.entered.resolve();
          await gate.release.promise;
          return false;
        },
      },
      undefined,
      undefined,
      [
        { nodeId: 30n, controller: first },
        { nodeId: 31n, controller: second },
      ],
      () => committedArtifacts,
      () => null,
    );
    const onMouseAsync = requireAsyncMouseHandler(options);

    const press = onMouseAsync(mouse("press", 3));
    await enteredPress.promise;
    committedArtifacts = swappedArtifacts;
    releasePress.resolve();
    await expect(press).resolves.toBe(true);
    expect(first.snapshot).toMatchObject({ cursor: 3, selectionStart: 3, selectionEnd: 3 });
    expect(second.snapshot.cursor).toBe("second".length);

    committedArtifacts = initialArtifacts;
    const release = onMouseAsync(mouse("release", 3));
    await enteredRelease.promise;
    committedArtifacts = swappedArtifacts;
    releaseRelease.resolve();
    await expect(release).resolves.toBe(true);
    expect(first.snapshot).toMatchObject({ cursor: 3, selectionStart: 3, selectionEnd: 3 });
    expect(second.snapshot.cursor).toBe("second".length);
  });

  it("preserves a synchronous mouse owner in the synthesized async bridge", async () => {
    const controller = new TextInputController({ value: "input" });
    const nodeId = 32n;
    const calls: string[] = [];
    const options = createActionInteractionOptions(
      {
        onMouse: (event) => {
          calls.push(event.action);
          return true;
        },
      },
      undefined,
      undefined,
      [
        {
          nodeId,
          controller,
          clipboard: {
            capability: {
              writeText: () =>
                Promise.resolve({
                  ok: true as const,
                  value: {
                    operation: "write-text" as const,
                    status: "accepted" as const,
                    bytes: 0,
                    removedControls: 0,
                  },
                }),
            },
          },
        },
      ],
      () => pointerArtifacts(0),
      () => null,
    );
    const onMouseAsync = requireAsyncMouseHandler(options);

    await expect(onMouseAsync(mouse("press", 0))).resolves.toBe(true);
    expect(calls).toEqual(["press"]);
  });

  it("supports shift-click extension and deterministic double-click word selection", () => {
    const controller = new TextInputController({
      value: "hello world",
      viewport: { width: 20, height: 1 },
    });
    const artifacts = artifactsFor(
      <input
        id={21n}
        semantics={{ name: "word pointer input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={controller.snapshot.value}
      />,
    );
    const options = createActionInteractionOptions(
      undefined,
      undefined,
      undefined,
      [{ nodeId: 21n, controller }],
      () => artifacts,
      () => 21n,
    );
    const onMouse = requireMouseHandler(options);

    expect(onMouse(mouse("press", 0))).toBe(true);
    expect(onMouse(mouse("release", 0))).toBe(true);
    expect(onMouse(mouse("press", 5, 0, ["shift"]))).toBe(true);
    expect(onMouse(mouse("release", 5, 0, ["shift"]))).toBe(true);
    expect(controller.snapshot.selectedText).toBe("hello");

    expect(onMouse(mouse("press", 1))).toBe(true);
    expect(onMouse(mouse("release", 1))).toBe(true);
    expect(onMouse(mouse("press", 1))).toBe(true);
    expect(onMouse(mouse("release", 1))).toBe(true);
    expect(controller.snapshot.selectedText).toBe("hello");
  });

  it("handles pointer command metadata without treating selection as submit", async () => {
    const controller = new TextInputController({
      value: "draft text",
      viewport: { width: 20, height: 1 },
    });
    const artifacts = artifactsFor(
      <input
        id={22n}
        semantics={{ name: "command pointer input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={controller.snapshot.value}
      />,
    );
    const options = createActionInteractionOptions(
      undefined,
      undefined,
      undefined,
      [{ nodeId: 22n, controller }],
      () => artifacts,
      () => 22n,
    );
    const onCommand = requireActionCommandHandler(options);

    await expect(onCommand(pointerInvocation(22n, "release", 0))).resolves.toBeUndefined();
    await expect(onCommand(pointerInvocation(22n, "move", 0))).resolves.toBeUndefined();
    await expect(onCommand(pointerInvocation(22n, "move", 5))).resolves.toBeUndefined();
    await expect(onCommand(pointerInvocation(22n, "release", 5))).resolves.toBeUndefined();
    expect(controller.snapshot.selectedText).toBe("draft");
  });

  it("uses the structural input.paste command for sync and async paste routes", async () => {
    const commandIds: string[] = [];
    const controller = structuralPasteController(commandIds);
    const artifacts = artifactsFor(
      <input
        id={15n}
        semantics={{ name: "paste input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const event = { routeGeneration: "1", text: "over-limit", type: "paste" as const };
    const syncOptions = createActionInteractionOptions(
      undefined,
      undefined,
      undefined,
      [{ nodeId: 15n, controller }],
      () => artifacts,
      () => 15n,
    );
    expect(requirePasteHandler(syncOptions)(event)).toBe(true);

    const asyncOptions = createActionInteractionOptions(
      { onPasteAsync: () => Promise.resolve(false) },
      undefined,
      undefined,
      [{ nodeId: 15n, controller }],
      () => artifacts,
      () => 15n,
    );
    await expect(requireAsyncPasteHandler(asyncOptions)(event)).resolves.toBe(true);
    expect(commandIds).toEqual(["input.paste", "input.paste"]);
  });

  it("preserves supported modifier chords and named editing keys", () => {
    const controller = new TextInputController({ value: "abcd" });
    const artifacts = artifactsFor(
      <input
        id={1n}
        semantics={{ name: "single-line input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value="abcd"
      />,
    );
    const onKey = bridge({ nodeId: 1n, controller }, artifacts);

    expect(onKey(key("a", ["ctrl"]))).toBe(true);
    expect(controller.snapshot.cursor).toBe(0);
    expect(onKey(key("f", ["ctrl", "shift"]))).toBe(true);
    expect(controller.snapshot.cursor).toBe(1);
    expect(onKey(key("left"))).toBe(true);
    expect(controller.snapshot.cursor).toBe(0);
    expect(onKey(key("up"))).toBe(true);
    expect(onKey(key("c", ["ctrl"]))).toBe(false);
  });

  it("routes vertical movement, word editing, and shift selection", () => {
    const controller = new TextInputController({ value: "one, two 😀three" });
    const artifacts = artifactsFor(
      <input
        id={9n}
        semantics={{ name: "editor input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={controller.snapshot.value}
      />,
    );
    const onKey = bridge({ nodeId: 9n, controller }, artifacts);

    expect(onKey(key("home"))).toBe(true);
    expect(onKey(key("right", ["alt"]))).toBe(true);
    expect(controller.snapshot.cursor).toBe(3);
    expect(onKey(key("right", ["alt"]))).toBe(true);
    expect(controller.snapshot.cursor).toBe(4);
    expect(onKey(key("end"))).toBe(true);
    expect(onKey(key("backspace", ["alt"]))).toBe(true);
    expect(controller.snapshot.value).toBe("one, two 😀");

    const selected = new TextInputController({ value: "A😀B" });
    const selectedArtifacts = artifactsFor(
      <input
        id={10n}
        semantics={{ name: "selection input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={selected.snapshot.value}
      />,
    );
    const selectKey = bridge({ nodeId: 10n, controller: selected }, selectedArtifacts);
    expect(selectKey(key("home"))).toBe(true);
    expect(selectKey(key("right", ["shift"]))).toBe(true);
    expect(selected.snapshot).toMatchObject({ selectionStart: 0, selectionEnd: 1 });
  });

  it("routes Ctrl and Cmd history shortcuts without duplicating associated text", () => {
    const controller = new TextInputController();
    const artifacts = artifactsFor(
      <input
        id={11n}
        semantics={{ name: "history input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const options = createActionInteractionOptions(
      undefined,
      undefined,
      undefined,
      [{ nodeId: 11n, controller }],
      () => artifacts,
      () => 11n,
    );
    const handlers = requireInputHandlers(options);

    expect(handlers.onKey(key("x"))).toBe(true);
    expect(controller.snapshot.value).toBe("x");
    expect(handlers.onKey(key("z", ["ctrl"]))).toBe(true);
    expect(controller.snapshot.value).toBe("");
    expect(handlers.onKey(key("z", ["meta", "shift"]))).toBe(true);
    expect(controller.snapshot.value).toBe("x");

    const associated = { ...key("e"), text: "e\u0301" };
    expect(handlers.onKey(associated)).toBe(false);
    expect(
      handlers.onText({
        routeGeneration: "1",
        sourceKeyEvent: associated,
        text: "e\u0301",
        type: "text",
      }),
    ).toBe(true);
    expect(controller.snapshot.value).toBe("xe\u0301");
  });

  it("requires an accepted clipboard write before routing copy or cut", () => {
    const controller = new TextInputController({ value: "A😀B" });
    expect(controller.setSelection(1, "A😀".length)).toMatchObject({ ok: true });
    const copied: string[] = [];
    let acceptCut = false;
    const artifacts = artifactsFor(
      <input
        id={13n}
        semantics={{ name: "clipboard input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={controller.snapshot.value}
      />,
    );
    const onKey = bridge(
      {
        nodeId: 13n,
        controller,
        clipboard: {
          copy: (text) => {
            copied.push(text);
            return true;
          },
          cut: (text) => {
            copied.push(`cut:${text}`);
            return acceptCut;
          },
        },
      },
      artifacts,
    );

    expect(onKey(key("c", ["ctrl"]))).toBe(true);
    expect(copied).toEqual(["😀"]);
    expect(controller.snapshot).toMatchObject({ value: "A😀B", selectedText: "😀" });

    expect(onKey(key("x", ["ctrl"]))).toBe(false);
    expect(controller.snapshot).toMatchObject({ value: "A😀B", selectedText: "😀" });

    acceptCut = true;
    expect(onKey(key("x", ["ctrl"]))).toBe(true);
    expect(copied).toEqual(["😀", "cut:😀", "cut:😀"]);
    expect(controller.snapshot).toMatchObject({ value: "AB", selectedText: "" });
  });

  it("does not overwrite the clipboard for a copy with no selection", () => {
    const controller = new TextInputController({ value: "unchanged" });
    const copied: string[] = [];
    const artifacts = artifactsFor(
      <input
        id={16n}
        semantics={{ name: "empty selection input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={controller.snapshot.value}
      />,
    );
    const onKey = bridge(
      {
        nodeId: 16n,
        controller,
        clipboard: { copy: (text) => (copied.push(text), true) },
      },
      artifacts,
    );

    expect(onKey(key("c", ["ctrl"]))).toBe(true);
    expect(copied).toEqual([]);
    expect(controller.snapshot.value).toBe("unchanged");
  });

  it("consumes a cut with no selection without invoking the clipboard writer", () => {
    const controller = new TextInputController({ value: "unchanged" });
    let writes = 0;
    const artifacts = artifactsFor(
      <input
        id={18n}
        semantics={{ name: "empty cut input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={controller.snapshot.value}
      />,
    );
    const onKey = bridge(
      {
        nodeId: 18n,
        controller,
        clipboard: { cut: () => ((writes += 1), true) },
      },
      artifacts,
    );

    expect(onKey(key("x", ["ctrl"]))).toBe(true);
    expect(writes).toBe(0);
    expect(controller.snapshot.value).toBe("unchanged");
  });

  it("does not treat conflicting or repeated modifier chords as clipboard commands", () => {
    const controller = new TextInputController({ value: "A" });
    const copied: string[] = [];
    const artifacts = artifactsFor(
      <input
        id={19n}
        semantics={{ name: "modifier input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={controller.snapshot.value}
      />,
    );
    const onKey = bridge(
      {
        nodeId: 19n,
        controller,
        clipboard: { copy: (text) => (copied.push(text), true) },
      },
      artifacts,
    );

    expect(onKey(key("c", ["ctrl", "meta"]))).toBe(false);
    expect(onKey(key("c", ["ctrl", "ctrl"]))).toBe(false);
    expect(copied).toEqual([]);
  });

  it("maps Enter to a newline only for an explicitly multiline binding", () => {
    const singleLine = new TextInputController();
    const singleLineArtifacts = artifactsFor(
      <input
        id={2n}
        semantics={{ name: "single-line input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const singleLineKey = bridge({ nodeId: 2n, controller: singleLine }, singleLineArtifacts);
    expect(singleLineKey(key("enter"))).toBe(false);
    expect(singleLine.snapshot.value).toBe("");

    const multiline = new TextInputController();
    const multilineArtifacts = artifactsFor(
      <input
        id={3n}
        multiline
        semantics={{ name: "multiline input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const multilineKey = bridge(
      { nodeId: 3n, controller: multiline, multiline: true },
      multilineArtifacts,
    );
    expect(multilineKey(key("enter"))).toBe(true);
    expect(multiline.snapshot.value).toBe("\n");
    expect(multilineKey(key("enter", ["shift"]))).toBe(true);
    expect(multiline.snapshot.value).toBe("\n\n");
    expect(multilineKey(key("enter", ["ctrl"]))).toBe(false);
    expect(multiline.snapshot.value).toBe("\n\n");
  });

  it("matches controller shortcuts through Kitty base-layout metadata", () => {
    const controller = new TextInputController({ value: "abcd" });
    const artifacts = artifactsFor(
      <input
        id={4n}
        semantics={{ name: "base-layout input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value="abcd"
      />,
    );
    const seen: InputKeyEvent[] = [];
    const options = createActionInteractionOptions(
      {
        onKey: (event) => {
          seen.push(event);
          return false;
        },
      },
      undefined,
      undefined,
      [{ nodeId: 4n, controller }],
      () => artifacts,
      () => 4n,
    );
    const event = {
      ...key("ф", ["ctrl"]),
      baseLayoutKey: "a",
      shiftedKey: "A",
    } satisfies InputKeyEvent;
    expect(requireInputHandlers(options).onKey(event)).toBe(true);
    expect(controller.snapshot.cursor).toBe(0);
    expect(seen).toEqual([event]);
  });

  it("leaves Kitty associated text to the host text route", () => {
    const controller = new TextInputController();
    const artifacts = artifactsFor(
      <input
        id={5n}
        semantics={{ name: "associated text input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const onKey = bridge({ nodeId: 5n, controller }, artifacts);

    expect(onKey({ ...key("&"), text: "e\u0301" })).toBe(false);
    expect(controller.snapshot.value).toBe("");
  });

  it("routes native IME commits to the composition-end command", () => {
    const controller = new TextInputController({ value: "base" });
    expect(controller.startComposition()).toMatchObject({ ok: true });
    const artifacts = artifactsFor(
      <input
        id={12n}
        semantics={{ name: "composition input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const options = createActionInteractionOptions(
      undefined,
      undefined,
      undefined,
      [{ nodeId: 12n, controller }],
      () => artifacts,
      () => 12n,
    );
    const onText = requireInputHandlers(options).onText;

    expect(
      onText({
        composition: "end",
        compositionCursor: 2,
        routeGeneration: "1",
        text: "日本",
        type: "text",
      }),
    ).toBe(true);
    expect(controller.snapshot).toMatchObject({ value: "base日本", composition: null });
  });
});
