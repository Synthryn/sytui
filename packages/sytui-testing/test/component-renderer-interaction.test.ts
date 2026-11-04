import type { ComponentTestSource } from "../src/index.ts";
import { describe, expect, it } from "vitest";
import { Text, View } from "@sytui/jsx";

import { testRender } from "../src/component-renderer.ts";
import { boundedButton, button, sourceElement } from "./support/component-renderer-fixtures.ts";

describe("component test renderer", () => {
  it("provides visible text and accessibility-backed screen queries", () => {
    const renderer = testRender(button);

    expect(renderer.screen.text).toBe("");
    expect(renderer.screen.captureText()).toBe("");
    expect(renderer.screen.queryByText("Activate")).toBeNull();
    expect(() => renderer.screen.getByText("Activate")).toThrow(
      'screen: text "Activate" not found',
    );
    expect(renderer.screen.getByRole("button", { name: "Activate" })).toMatchObject({
      nodeId: "1",
      role: "button",
    });
    expect(renderer.screen.queryByRole("button", { name: "Activate" })).toMatchObject({
      nodeId: "1",
      role: "button",
    });
    expect(renderer.screen.queryByRole("button", { name: "missing" })).toBeNull();
    expect(renderer.screen.queryByText("missing")).toBeNull();
    expect(() => renderer.screen.getByText("missing")).toThrow('screen: text "missing" not found');
    expect(() => renderer.screen.getByRole("button", { name: "missing" })).toThrow(
      'screen: no button named "missing" accessibility node found',
    );

    expect(renderer.dispose().ok).toBe(true);
  });

  it("clicks an accessibility match at its bounded center", async () => {
    const commands: string[] = [];
    const handled: string[] = [];
    const renderer = testRender(boundedButton(), {
      actions: {
        "button.activate": ({ commandId }) => {
          handled.push(commandId);
        },
      },
      onCommand: (command) => {
        commands.push(command.commandId);
      },
      viewport: { columns: 20, rows: 4 },
    });
    const target = renderer.screen.getByRole("button", { name: "Activate" });
    expect(target.node?.bounds).toMatchObject({ column: 0, row: 0, width: 10, height: 1 });

    await expect(renderer.user.clickTarget(target)).resolves.toMatchObject({ ok: true });
    expect(commands).toEqual(["button.activate"]);
    expect(handled).toEqual(["button.activate"]);
    expect(renderer.dispose().ok).toBe(true);
  });

  it("rejects semantic commands without a handler by default", async () => {
    const renderer = testRender(boundedButton(), { onCommand: () => undefined });
    const target = renderer.screen.getByRole("button", { name: "Activate" });

    await expect(renderer.user.clickTarget(target)).resolves.toMatchObject({
      error: {
        cause: { name: "ComponentTestActionHandlerMissing" },
        operation: "user.dispatch",
      },
      ok: false,
    });
    expect(renderer.dispose().ok).toBe(true);
  });

  it("allows unmanaged commands only in explicit render-only mode", async () => {
    const renderer = testRender(boundedButton(), { actionPolicy: "allow-unmanaged" });
    const target = renderer.screen.getByRole("button", { name: "Activate" });

    await expect(renderer.user.clickTarget(target)).resolves.toMatchObject({ ok: true });
    expect(renderer.dispose().ok).toBe(true);
  });

  it("rejects semantic clicks without bounded accessibility geometry", async () => {
    const renderer = testRender(button());
    const target = renderer.screen.getByRole("button", { name: "Activate" });

    await expect(renderer.user.clickTarget(target)).resolves.toMatchObject({
      error: {
        operation: "user.clickTarget",
        remedy: "query a visible semantic node before clicking it",
        received: ["1"],
      },
      ok: false,
    });
    expect(renderer.dispose().ok).toBe(true);
  });

  it("captures unlabelled terminal text and waits with a bounded microtask budget", async () => {
    let value = "before";
    let notify: (() => void) | undefined;
    const source: ComponentTestSource<null> = {
      dispose: () => undefined,
      getSnapshot: () => null,
      render: () => Text({ text: value }),
      subscribe: (listener) => {
        notify = listener;
        return () => {
          notify = undefined;
        };
      },
    };
    const renderer = testRender(source);

    expect(renderer.screen.text).toBe("before");
    expect(renderer.screen.queryByText("before")).toMatchObject({
      nodeId: null,
      text: "before",
    });

    const waited = renderer.screen.waitForText("after", { attempts: 4 });
    value = "after";
    notify?.();
    await expect(waited).resolves.toMatchObject({ nodeId: null, text: "after" });
    await expect(renderer.screen.waitForText("never", { attempts: 2 })).rejects.toThrow(
      'screen: text "never" not found',
    );
    expect(renderer.dispose().ok).toBe(true);
  });

  it("serializes concurrent async user events", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const order: string[] = [];
    const keyGates = new Map<string, Promise<void>>([["a", gate]]);
    const renderer = testRender(View({}), {
      onKey: async (event) => {
        order.push(`start:${event.key}`);
        await Promise.resolve(keyGates.get(event.key));
        order.push(`end:${event.key}`);
        return true;
      },
    });

    const first = renderer.user.keyboard("a");
    const second = renderer.user.keyboard("b");
    await Promise.resolve();
    expect(order).toEqual(["start:a"]);

    release?.();
    await expect(first).resolves.toMatchObject({ ok: true });
    await expect(second).resolves.toMatchObject({ ok: true });
    expect(order).toEqual(["start:a", "end:a", "start:b", "end:b"]);
    expect(renderer.dispose().ok).toBe(true);
  });

  it("does not publish a late resize failure after disposal", async () => {
    let calls = 0;
    let rejectResize: ((cause: unknown) => void) | undefined;
    const pending = new Promise<void>((_resolve, reject) => {
      rejectResize = reject;
    });
    const callbacks: readonly (void | Promise<void>)[] = [undefined, pending];
    const renderer = testRender(button, {
      onResize: () => callbacks[calls++],
    });

    const resizing = renderer.user.resize({ columns: 30, rows: 5 });
    await Promise.resolve();
    expect(renderer.dispose()).toMatchObject({ ok: true });
    rejectResize?.(new Error("late resize failure"));

    await expect(resizing).resolves.toMatchObject({
      error: { code: "component-test-interaction-failed" },
      ok: false,
    });
    expect(renderer.snapshot).toMatchObject({ error: null, status: "disposed" });
    expect(renderer.dispose()).toMatchObject({ ok: true });
  });

  it("surfaces an asynchronous source render failure without retrying a failed renderer", async () => {
    let renderIndex = 0;
    let renders = 0;
    let notify: (() => void) | undefined;
    const renderFailure = new Error("render failed");
    const source: ComponentTestSource<null> = {
      dispose: () => undefined,
      getSnapshot: () => null,
      render: () => {
        renders += 1;
        return sourceElement(renderIndex, renderFailure);
      },
      subscribe: (listener) => {
        notify = listener;
        return () => {
          notify = undefined;
        };
      },
    };
    const renderer = testRender(source);

    renderIndex = 1;
    notify?.();
    await expect(renderer.user.idle()).resolves.toMatchObject({
      error: { code: "component-test-render-failed", operation: "render.scheduled" },
      ok: false,
    });
    expect(renders).toBe(2);
    await expect(renderer.user.flush()).resolves.toMatchObject({
      error: { code: "component-test-render-failed", operation: "render.scheduled" },
      ok: false,
    });
    expect(renders).toBe(2);
    expect(renderer.dispose().ok).toBe(true);
  });
});
