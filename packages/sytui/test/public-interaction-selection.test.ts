import { describe, expect, it, vi } from "vitest";
import { TextSelectionController, type TextSelectionFrame } from "../src/controllers/index.ts";
import {
  createActionInteractionOptions,
  type SytuiInputInteractionOptions,
} from "../src/input-binding.ts";
import {
  createSytuiInteractionLifecycle,
  type SytuiInteractionLifecycle,
} from "../src/app-lifecycle.ts";
import { createPublicInteraction } from "../src/public-interaction.ts";

const frame: TextSelectionFrame = {
  unicodeProfile: "sytui-unicode-17-narrow-v1",
  columns: 4,
  rows: 1,
  spans: [
    { row: 0, column: 0, width: 1, text: "a" },
    { row: 0, column: 1, width: 1, text: "b" },
    { row: 0, column: 2, width: 1, text: "c" },
    { row: 0, column: 3, width: 1, text: "d" },
  ],
};

function keyEvent(key: string, modifiers: readonly ("ctrl" | "shift")[] = []) {
  return { key, modifiers, routeGeneration: "1", type: "key" as const };
}

function pointer(action: "press" | "move" | "release", column: number) {
  return {
    action,
    button: "primary" as const,
    column,
    delta: 0 as const,
    modifiers: [],
    routeGeneration: "1",
    row: 0,
    type: "mouse" as const,
  };
}

function interactionFixture(
  textSelection: TextSelectionController,
  interactionOptions?: ReturnType<typeof createActionInteractionOptions>,
  customInteractionOptions?: SytuiInputInteractionOptions,
): Readonly<{
  readonly dispatch: ReturnType<typeof createPublicInteraction>[1];
  readonly lifecycle: SytuiInteractionLifecycle;
}> {
  const lifecycle = createSytuiInteractionLifecycle();
  const [, dispatch] = createPublicInteraction({
    existingInteractionOptions: undefined,
    interactionOptions,
    dimensions: { columns: 4, rows: 1 },
    currentKeymap: () => null,
    onInterrupt: () => undefined,
    interactionLifecycle: lifecycle,
    onNativeResize: () => undefined,
    onLifecycleInvalidate: () => undefined,
    textSelection,
    onSelectionChange: () => undefined,
    customInteractionOptions: customInteractionOptions ?? interactionOptions,
  });
  return Object.freeze({ dispatch, lifecycle });
}

function customOptions(
  options: SytuiInputInteractionOptions,
): ReturnType<typeof createActionInteractionOptions> {
  return createActionInteractionOptions(
    options,
    undefined,
    "allow-unmanaged",
    [],
    () => null,
    () => null,
  );
}

function dynamicCustomOptions(
  options: SytuiInputInteractionOptions,
): ReturnType<typeof createActionInteractionOptions> {
  return createActionInteractionOptions(
    options,
    undefined,
    "allow-unmanaged",
    () => [],
    () => null,
    () => null,
  );
}

describe("public renderer selection interaction", () => {
  it("routes synchronous keyboard events like async selection dispatch", async () => {
    const controller = new TextSelectionController({ frame, active: true });
    controller.select({ column: 0, row: 0 });
    const fixture = interactionFixture(controller);

    const syncArrow = fixture.dispatch.dispatch(keyEvent("ArrowRight"));
    expect(syncArrow).toMatchObject({ ok: true, value: { handled: true } });
    const syncSelection = controller.snapshot.selection;
    expect(syncSelection).toEqual({
      anchor: { column: 1, row: 0 },
      extent: { column: 1, row: 0 },
    });

    const syncCopy = fixture.dispatch.dispatch(keyEvent("c", ["ctrl"]));
    expect(syncCopy).toMatchObject({ ok: true, value: { handled: true } });
    expect(controller.copy()).toBe("b");

    const syncEscape = fixture.dispatch.dispatch(keyEvent("Escape"));
    expect(syncEscape).toMatchObject({ ok: true, value: { handled: true } });
    expect(controller.snapshot.hasSelection).toBe(false);
    await fixture.lifecycle.close();

    const asyncController = new TextSelectionController({ frame, active: true });
    asyncController.select({ column: 0, row: 0 });
    const asyncFixture = interactionFixture(asyncController);
    const asyncArrow = await asyncFixture.dispatch.dispatchAsync(keyEvent("ArrowRight"));
    expect(asyncArrow).toMatchObject({ ok: true, value: { handled: true } });
    expect(asyncController.snapshot.selection).toEqual(syncSelection);
    expect(await asyncFixture.dispatch.dispatchAsync(keyEvent("c", ["ctrl"]))).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(asyncController.copy()).toBe("b");
    expect(await asyncFixture.dispatch.dispatchAsync(keyEvent("Escape"))).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(asyncController.snapshot.hasSelection).toBe(false);
    await asyncFixture.lifecycle.close();
  });

  it("routes synchronous pointer press and drag like async selection dispatch", async () => {
    const controller = new TextSelectionController({ frame });
    const fixture = interactionFixture(controller);

    const syncResults = [
      fixture.dispatch.dispatch(pointer("press", 0)),
      fixture.dispatch.dispatch(pointer("move", 2)),
      fixture.dispatch.dispatch(pointer("release", 2)),
    ];
    expect(syncResults).toMatchObject([
      { ok: true, value: { handled: true } },
      { ok: true, value: { handled: true } },
      { ok: true, value: { handled: true } },
    ]);
    expect(controller.copy()).toBe("abc");
    await fixture.lifecycle.close();

    const asyncController = new TextSelectionController({ frame });
    const asyncFixture = interactionFixture(asyncController);
    const asyncResults = [
      await asyncFixture.dispatch.dispatchAsync(pointer("press", 0)),
      await asyncFixture.dispatch.dispatchAsync(pointer("move", 2)),
      await asyncFixture.dispatch.dispatchAsync(pointer("release", 2)),
    ];
    expect(asyncResults).toMatchObject([
      { ok: true, value: { handled: true } },
      { ok: true, value: { handled: true } },
      { ok: true, value: { handled: true } },
    ]);
    expect(asyncController.copy()).toBe("abc");
    await asyncFixture.lifecycle.close();
  });

  it("keeps custom handlers first and makes an inactive selection no-op", async () => {
    const controller = new TextSelectionController({ frame, active: true });
    controller.select({ column: 0, row: 0 });
    const keyCalls: string[] = [];
    const mouseCalls: string[] = [];
    const fixture = interactionFixture(
      controller,
      customOptions({
        onKey: (event) => {
          keyCalls.push(event.key);
          return true;
        },
        onMouse: (event) => {
          mouseCalls.push(event.action);
          return true;
        },
      }),
    );

    expect(fixture.dispatch.dispatch(keyEvent("ArrowRight"))).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(fixture.dispatch.dispatch(pointer("press", 1))).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(keyCalls).toEqual(["ArrowRight"]);
    expect(mouseCalls).toEqual(["press"]);
    expect(controller.snapshot.selection).toEqual({
      anchor: { column: 0, row: 0 },
      extent: { column: 0, row: 0 },
    });
    await fixture.lifecycle.close();

    const inactive = interactionFixture(new TextSelectionController());
    expect(inactive.dispatch.dispatch(keyEvent("F1"))).toMatchObject({
      ok: true,
      value: { handled: false },
    });
    expect(inactive.dispatch.dispatch(pointer("press", 0))).toMatchObject({
      ok: true,
      value: { handled: false },
    });
    await inactive.lifecycle.close();
  });

  it("does not bypass async-only custom keyboard or pointer handlers", async () => {
    const keyboardController = new TextSelectionController({ frame, active: true });
    keyboardController.select({ column: 0, row: 0 });
    const keyCalls: string[] = [];
    const keyboardOptions: SytuiInputInteractionOptions = {
      onKeyAsync: (event) => {
        keyCalls.push(event.key);
        return false;
      },
    };
    const keyboard = interactionFixture(
      keyboardController,
      dynamicCustomOptions(keyboardOptions),
      keyboardOptions,
    );
    expect(keyboard.dispatch.dispatch(keyEvent("ArrowRight"))).toMatchObject({
      ok: false,
      error: {
        code: "interaction-event-failed",
        operation: "interaction.input.key",
        expected: ["a synchronous key input handler"],
        received: ["an asynchronous key handler is configured"],
      },
    });
    expect(keyCalls).toEqual([]);
    expect(keyboardController.snapshot.selection).toEqual({
      anchor: { column: 0, row: 0 },
      extent: { column: 0, row: 0 },
    });
    await expect(keyboard.dispatch.dispatchAsync(keyEvent("ArrowRight"))).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(keyCalls).toEqual(["ArrowRight"]);
    expect(keyboardController.snapshot.selection).toEqual({
      anchor: { column: 1, row: 0 },
      extent: { column: 1, row: 0 },
    });
    await keyboard.lifecycle.close();

    const pointerController = new TextSelectionController({ frame });
    const mouseCalls: string[] = [];
    const pointerOptions: SytuiInputInteractionOptions = {
      onMouseAsync: (event) => {
        mouseCalls.push(event.action);
        return false;
      },
    };
    const pointerFixture = interactionFixture(
      pointerController,
      dynamicCustomOptions(pointerOptions),
      pointerOptions,
    );
    expect(pointerFixture.dispatch.dispatch(pointer("press", 0))).toMatchObject({
      ok: false,
      error: {
        code: "interaction-event-failed",
        operation: "interaction.input.mouse",
        expected: ["a synchronous mouse input handler"],
        received: ["an asynchronous mouse handler is configured"],
      },
    });
    expect(mouseCalls).toEqual([]);
    expect(pointerController.snapshot.hasSelection).toBe(false);
    await expect(pointerFixture.dispatch.dispatchAsync(pointer("press", 0))).resolves.toMatchObject(
      {
        ok: true,
        value: { handled: true },
      },
    );
    expect(mouseCalls).toEqual(["press"]);
    expect(pointerController.snapshot.hasSelection).toBe(true);
    await pointerFixture.lifecycle.close();
  });

  it("continues an active drag after handled and throwing release owners", async () => {
    const handledController = new TextSelectionController({ frame });
    const handledDispatch = vi.spyOn(handledController, "dispatchPointer");
    const handledOptions: SytuiInputInteractionOptions = {
      onMouse: (event) => event.action === "release",
    };
    const handled = interactionFixture(
      handledController,
      customOptions(handledOptions),
      handledOptions,
    );
    expect(handled.dispatch.dispatch(pointer("press", 0))).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(handled.dispatch.dispatch(pointer("release", 2))).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(handledController.snapshot.dragging).toBe(false);
    expect(handledController.copy()).toBe("abc");
    expect(handledDispatch.mock.calls.map(([event]) => event.action)).toEqual(["press", "release"]);
    await handled.lifecycle.close();

    const failedController = new TextSelectionController({ frame });
    const failedDispatch = vi.spyOn(failedController, "dispatchPointer");
    const failedMouse = vi
      .fn<() => boolean>(() => false)
      .mockImplementationOnce(() => false)
      .mockImplementationOnce(() => {
        throw new Error("release owner failed");
      });
    const failedOptions: SytuiInputInteractionOptions = {
      onMouse: failedMouse,
    };
    const failed = interactionFixture(
      failedController,
      customOptions(failedOptions),
      failedOptions,
    );
    expect(failed.dispatch.dispatch(pointer("press", 0))).toMatchObject({ ok: true });
    expect(failed.dispatch.dispatch(pointer("release", 2))).toMatchObject({
      ok: false,
      error: { operation: "interaction.input.mouse" },
    });
    expect(failedController.snapshot.dragging).toBe(false);
    expect(failedController.copy()).toBe("abc");
    expect(failedDispatch.mock.calls.map(([event]) => event.action)).toEqual(["press", "release"]);
    await failed.lifecycle.close();
  });
});
