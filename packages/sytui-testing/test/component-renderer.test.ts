import { describe, expect, it, vi } from "vitest";
import { createElement, createViewportElement, Text, View } from "@sytui/jsx";
import { NativeLayoutProbe } from "@sytui/host-node";
import * as nativeDisposal from "../../sytui-host-node/src/native-session-dispose.ts";

import {
  ComponentTestRendererException,
  renderComponent,
  VirtualClock,
  type ComponentTestSource,
} from "../src/index.ts";
import { testRender } from "../src/component-renderer.ts";
import { button, focusableButton, nativePanel } from "./support/component-renderer-fixtures.ts";

function requireClock(result: ReturnType<typeof VirtualClock.create>): VirtualClock {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("component test renderer", () => {
  it("advances source animation state only through the deterministic virtual clock", async () => {
    const clock = requireClock(VirtualClock.create());
    let disposed = 0;
    const source: ComponentTestSource<null> = {
      dispose: () => {
        disposed += 1;
      },
      getSnapshot: () => null,
      render: () => Text({ text: clock.nowMicros }),
      subscribe: () => () => undefined,
    };
    const renderer = testRender(source, { clock });

    expect(renderer.screen.captureText()).toBe("0");
    expect(clock.advanceBy(16)).toMatchObject({ ok: true, value: "16" });
    expect(renderer.screen.captureText()).toBe("0");
    expect((await renderer.user.idle()).ok).toBe(true);
    expect(renderer.screen.captureText()).toBe("16");
    expect(clock.advanceTo(32)).toMatchObject({ ok: true, value: "32" });
    await renderer.user.idle();
    expect(renderer.screen.captureText()).toBe("32");
    expect(renderer.dispose().ok).toBe(true);
    expect(disposed).toBe(1);
  });

  it("replays cell width approximations with retained layout evidence", () => {
    const renderer = testRender(
      View({
        style: { utilities: "w-px" },
        id: 90n,
        semantics: { name: "Approximate panel", role: "button" },
      }),
      { viewport: { columns: 20, rows: 4 } },
    );

    expect(renderer.output.styleLayoutApproximations.get("90")).toEqual([
      { property: "width", requested: "1px", utility: "w-px", value: { kind: "cells", value: 1 } },
    ]);
    expect(
      renderer.screen.getByRole("button", { name: "Approximate panel" }).node?.bounds,
    ).toMatchObject({
      width: 1,
    });

    const rerendered = renderer.rerender(
      View({
        style: { utilities: "w-screen" },
        id: 90n,
        semantics: { name: "Approximate panel", role: "button" },
      }),
    );
    expect(rerendered.ok).toBe(true);
    expect(renderer.output.styleLayoutApproximations.get("90")).toEqual([
      {
        property: "width",
        requested: "100vw",
        utility: "w-screen",
        value: { kind: "percent", basisPoints: 10_000 },
      },
    ]);
    expect(
      renderer.screen.getByRole("button", { name: "Approximate panel" }).node?.bounds,
    ).toMatchObject({
      width: 20,
    });
    expect(renderer.dispose().ok).toBe(true);
  });

  it("uses native reconciliation and geometry while retaining semantic projections", () => {
    const renderer = testRender(nativePanel("first", 7), {
      viewport: { columns: 20, rows: 4 },
    });

    expect(renderer.native.acknowledgement.accepted).toBe(true);
    expect(renderer.native.applied.sceneRevision).toBe("1");
    expect(renderer.native.applied.columns).toBe(20);
    expect(renderer.native.applied.rows).toBe(4);
    expect(renderer.native.diagnostics.pendingEvents).toBe(0);
    expect(renderer.native.diagnostics.pendingOutputBytes).toBe(0);
    expect(renderer.native.geometry?.placements.length).toBeGreaterThan(1);
    expect(renderer.native.output.byteLength).toBeGreaterThan(0);
    expect(
      renderer.screen.getByRole("button", { name: "Native panel" }).node?.bounds,
    ).toMatchObject({
      column: 0,
      row: 0,
      width: 7,
      height: 1,
    });

    const replacement = renderer.rerender(nativePanel("second", 9));
    expect(replacement.ok).toBe(true);
    expect(renderer.native.applied.sceneRevision).toBe("2");
    expect(renderer.native.output.byteLength).toBeGreaterThan(0);
    expect(renderer.screen.getByText("second")).toMatchObject({ text: "second" });
    expect(
      renderer.screen.getByRole("button", { name: "Native panel" }).node?.bounds,
    ).toMatchObject({
      width: 9,
    });

    expect(renderer.dispose().ok).toBe(true);
    expect(renderer.dispose().ok).toBe(true);
  });

  it("publishes semantic and frame projections and routes user events", async () => {
    const commands: string[] = [];
    const keys: string[] = [];
    const pastes: string[] = [];
    const text: string[] = [];
    const resizes: number[] = [];
    const renderer = renderComponent(button, {
      onCommand: (command) => {
        commands.push(command.commandId);
      },
      onKey: (event) => {
        keys.push(event.key);
        return event.key === "ArrowLeft";
      },
      onPaste: (event) => {
        pastes.push(event.text);
        return true;
      },
      onResize: (event) => {
        resizes.push(event.columns);
      },
      onText: (event) => {
        text.push(event.text);
        return true;
      },
      viewport: { columns: 20, rows: 4 },
    });

    expect(renderer.semantic.nodes).toHaveLength(1);
    expect(renderer.semantic.nodes[0]?.semantics.name).toBe("Activate");
    expect(renderer.frame.columns).toBe(20);
    expect(renderer.frame.rows).toBe(4);

    expect((await renderer.user.keyboard("ArrowLeft")).ok).toBe(true);
    expect((await renderer.user.text("a")).ok).toBe(true);
    expect((await renderer.user.paste("clip")).ok).toBe(true);
    expect((await renderer.user.pointer({ action: "move", column: 0, row: 0 })).ok).toBe(true);
    expect((await renderer.user.click(0, 0)).ok).toBe(true);
    expect((await renderer.user.resize({ columns: 10, rows: 3 })).ok).toBe(true);
    expect(keys).toEqual(["ArrowLeft", "a"]);
    expect(text).toEqual(["a"]);
    expect(pastes).toEqual(["clip"]);
    expect(resizes).toEqual([20, 10]);
    expect(renderer.frame.columns).toBe(10);
    expect(renderer.frame.rows).toBe(3);

    expect((await renderer.user.flush()).ok).toBe(true);
    expect((await renderer.user.idle()).ok).toBe(true);
    expect(commands).toEqual([]);
  });

  it("applies an explicitly requested initial focus", () => {
    const renderer = renderComponent(focusableButton, { focusedNodeId: 7n });

    expect(renderer.semantic.focusedNodeId).toBe("7");
    expect(renderer.accessibility.focusedNodeId).toBe("7");
    expect(renderer.snapshot.status).toBe("active");
    expect(renderer.dispose().ok).toBe(true);
  });

  it("awaits asynchronous resize callbacks before publishing the next frame", async () => {
    let calls = 0;
    let resolveResize: (() => void) | undefined;
    const resizeComplete = new Promise<void>((resolve) => {
      resolveResize = resolve;
    });
    const callbacks: readonly (void | Promise<void>)[] = [undefined, resizeComplete];
    const renderer = renderComponent(button, {
      onResize: () => callbacks[calls++],
    });

    let settled = false;
    const resize = renderer.user.resize({ columns: 30, rows: 5 }).then((result) => {
      settled = true;
      return result;
    });
    await vi.waitFor(() => expect(calls).toBe(2));
    expect(settled).toBe(false);

    resolveResize?.();
    expect((await resize).ok).toBe(true);
    expect(renderer.frame.columns).toBe(30);
    expect(renderer.frame.rows).toBe(5);
    expect(renderer.dispose().ok).toBe(true);
  });

  it("rerenders a test source after notification and disposes idempotently", async () => {
    let value = "before";
    let notify: (() => void) | undefined;
    let disposed = 0;
    const source: ComponentTestSource<null> = {
      dispose: () => {
        disposed += 1;
      },
      getSnapshot: () => null,
      render: () => Text({ text: value }),
      subscribe: (listener) => {
        notify = listener;
        return () => {
          notify = undefined;
        };
      },
    };
    const renderer = renderComponent(source);
    const initialRevision = renderer.snapshot.revision;
    value = "after";
    notify?.();
    expect((await renderer.user.idle()).ok).toBe(true);
    expect(renderer.snapshot.revision).toBeGreaterThan(initialRevision);
    expect(JSON.stringify(renderer.scene.nodes)).toContain('"text":"after"');
    expect(renderer.rerender(button())).toMatchObject({
      error: { code: "component-test-invalid-input" },
      ok: false,
    });

    expect(renderer.dispose()).toMatchObject({ ok: true });
    expect(renderer.dispose()).toMatchObject({ ok: true });
    expect(disposed).toBe(1);
    expect(await renderer.user.flush()).toMatchObject({
      error: { code: "component-test-disposed" },
      ok: false,
    });
  });

  it("accepts an already-created element and rejects invalid pointer input", async () => {
    const renderer = renderComponent(createElement("text", { text: "hello" }));
    const result = await renderer.user.pointer({ column: -1, row: 0 });
    expect(result).toMatchObject({
      error: { code: "component-test-invalid-input" },
      ok: false,
    });
    expect(renderer.dispose().ok).toBe(true);
  });

  it("cleans every subscription when construction fails", () => {
    let unsubscribed = 0;
    let disposed = 0;
    const source: ComponentTestSource<null> = {
      dispose: () => {
        disposed += 1;
      },
      getSnapshot: () => null,
      render: () => {
        throw new Error("render failed");
      },
      subscribe: () => {
        return () => {
          unsubscribed += 1;
          throw new Error("unsubscribe failed");
        };
      },
    };

    expect(() => renderComponent(source)).toThrowError(ComponentTestRendererException);
    expect(unsubscribed).toBe(1);
    expect(disposed).toBe(1);
  });

  it("retries unfinished native probe cleanup without repeating source cleanup", async () => {
    const disposeSource = vi.fn();
    const renderer = renderComponent({
      dispose: disposeSource,
      getSnapshot: () => null,
      render: () => createViewportElement(() => Text({ text: "ok" })),
      subscribe: () => () => undefined,
    });
    const original = NativeLayoutProbe.prototype.dispose;
    const disposeSession = vi.spyOn(nativeDisposal, "disposeNativeSessionWithRetry");
    let attempts = 0;
    const disposeProbe = vi
      .spyOn(NativeLayoutProbe.prototype, "dispose")
      .mockImplementation(function (this: NativeLayoutProbe) {
        attempts += 1;
        if (attempts <= 2) {
          disposeSession.mockImplementationOnce(() => {
            throw new Error("native cleanup pending");
          });
        }
        original.call(this);
      });
    try {
      expect(renderer.dispose()).toMatchObject({ ok: false });
      expect(renderer.dispose()).toMatchObject({ ok: false });
      expect(disposeProbe).toHaveBeenCalledTimes(2);
      expect(renderer.snapshot.status).toBe("disposed");
      await expect(renderer.user.flush()).resolves.toMatchObject({
        ok: false,
        error: { code: "component-test-disposed" },
      });
      expect(renderer.dispose()).toMatchObject({ ok: true });
      expect(renderer.dispose()).toMatchObject({ ok: true });
      expect(disposeProbe).toHaveBeenCalledTimes(3);
      expect(disposeSource).toHaveBeenCalledTimes(1);
    } finally {
      disposeProbe.mockRestore();
      disposeSession.mockRestore();
      renderer.dispose();
    }
  });

  it("attempts all disposal callbacks and stays disposed after a cleanup failure", async () => {
    let unsubscribed = 0;
    let disposed = 0;
    const source: ComponentTestSource<null> = {
      dispose: () => {
        disposed += 1;
        throw new Error("dispose failed");
      },
      getSnapshot: () => null,
      render: () => Text({ text: "ok" }),
      subscribe: () => {
        return () => {
          unsubscribed += 1;
          throw new Error("unsubscribe failed");
        };
      },
    };
    const renderer = renderComponent(source);

    const result = renderer.dispose();
    expect(result).toMatchObject({
      error: { code: "component-test-interaction-failed" },
      ok: false,
    });
    expect(renderer.snapshot.status).toBe("disposed");
    expect(unsubscribed).toBe(1);
    expect(disposed).toBe(1);
    await expect(renderer.user.flush()).resolves.toMatchObject({
      error: { code: "component-test-disposed" },
      ok: false,
    });
  });
});
