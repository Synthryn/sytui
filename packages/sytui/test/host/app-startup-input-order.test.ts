import { setImmediate as drainMicrotasks } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";

import {
  createTerminalAppFacade,
  createTerminalApp,
  type TerminalAppFacade,
  TerminalAppError,
  type TerminalAppRenderContext,
  type TerminalAppRenderResult,
  type TerminalFrameSource,
} from "../../src/host/index.ts";
import { frame } from "./frame-fixture.ts";
import {
  fixture,
  resource,
  acceptedPlatformRoute,
  settlementTailCallbackRepaint,
  type AppFixture,
} from "./app-fixture.ts";
import { invokeRender, heldRunFixture, consumeDelay } from "./app-support.ts";

/** A run whose close is over while its start is still held up. */
async function closedWhileStarting() {
  const { host, interaction } = fixture();
  const held = Promise.withResolvers<void>();
  const starting = Promise.withResolvers<void>();
  const app = createTerminalApp({
    host,
    interaction,
    profile: { kind: "plain" },
    resourceProfile: resource(),
    beforeInitialRender: () => {
      starting.resolve();
      return held.promise;
    },
    render: () => frame("1", "1   "),
  });
  const running = app.run();
  await starting.promise;
  await expect(app.close()).resolves.toMatchObject({ outcome: "closed" });
  return { held, running };
}

describe("SyTUI terminal app runner", () => {
  it("runs the pre-close hook while the terminal host is still active", async () => {
    const hostStates: string[] = [];
    const fixtureState: AppFixture = fixture({
      beforeHostClose: () => {
        hostStates.push(fixtureState.host.snapshot.state);
      },
    });

    await fixtureState.app.run();

    expect(hostStates).toEqual(["active"]);
    expect(fixtureState.host.snapshot.state).toBe("closed");
  });

  it("waits for host teardown before surfacing a pre-close failure", async () => {
    const fixtureState = fixture({
      beforeHostClose: () => Promise.reject(new Error("native output cleanup failed")),
    });
    const [started, gate] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const originalClose = fixtureState.host.close.bind(fixtureState.host);
    vi.spyOn(fixtureState.host, "close").mockImplementation(() => {
      started.resolve();
      return gate.promise.then(() => originalClose());
    });
    await fixtureState.app.start();
    let settled = false;
    const closing = fixtureState.app.close();
    void closing.then(
      () => (settled = true),
      () => (settled = true),
    );
    await started.promise;
    await drainMicrotasks();
    expect(settled).toBe(false);
    gate.resolve();
    await expect(closing).rejects.toThrow("native output cleanup failed");
  });

  it("allows one pre-close hook to be registered before startup", async () => {
    const fixtureState = fixture();
    let hookCalls = 0;
    fixtureState.app.setBeforeHostClose(() => {
      hookCalls += 1;
    });

    expect(() => fixtureState.app.setBeforeHostClose(() => undefined)).toThrowError(
      /before-host-close hook already configured/u,
    );
    await fixtureState.app.run();
    expect(hookCalls).toBe(1);
  });

  it("drains native output before closing the host on EOF", async () => {
    const hookStarted = Promise.withResolvers<void>();
    const hookGate = Promise.withResolvers<void>();
    const hostStates: string[] = [];
    const nativeBytes = Uint8Array.from([0x1b, 0x5b, 0x32, 0x4a]);
    const fixtureState: AppFixture = fixture({
      reads: [{ outcome: "eof" }],
      beforeHostClose: async () => {
        hostStates.push(fixtureState.host.snapshot.state);
        hookStarted.resolve();
        await fixtureState.host.writeNativeOutput(nativeBytes);
        await hookGate.promise;
      },
    });

    const run = fixtureState.app.run();
    await hookStarted.promise;
    expect(hostStates).toEqual(["active"]);
    expect(fixtureState.closeCalls).toHaveLength(0);
    expect(fixtureState.host.snapshot.state).toBe("active");

    let settled = false;
    void run.then(
      () => {
        settled = true;
        return undefined;
      },
      () => {
        settled = true;
        return undefined;
      },
    );
    await drainMicrotasks();
    expect(settled).toBe(false);
    expect(fixtureState.closeCalls).toHaveLength(0);

    hookGate.resolve();
    await expect(run).resolves.toMatchObject({
      outcome: "eof",
      close: { outcome: "closed", issues: [] },
    });
    expect(fixtureState.writes.slice(-nativeBytes.byteLength)).toEqual([...nativeBytes]);
    expect(fixtureState.closeCalls).toHaveLength(1);
  });

  it("drains native output before closing the host on automatic failure", async () => {
    const fixtureState = fixture({
      reads: [{ outcome: "input", input: "\r" }],
      onKey: () => true,
    });
    const hookStarted = Promise.withResolvers<void>();
    const hostStates: string[] = [];
    const nativeBytes = Uint8Array.from([0x1b, 0x5b, 0x30, 0x6d]);
    let renderCount = 0;
    const renders: readonly (() => TerminalAppRenderResult)[] = [
      () => frame("1", "1   "),
      () => {
        throw new Error("automatic render failed");
      },
    ];
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      beforeHostClose: async () => {
        hostStates.push(fixtureState.host.snapshot.state);
        hookStarted.resolve();
        await fixtureState.host.writeNativeOutput(nativeBytes);
      },
      render: () => invokeRender(renders, renderCount++),
    });

    const run = app.run();
    await hookStarted.promise;
    expect(hostStates).toEqual(["active"]);
    expect(fixtureState.host.snapshot.state).toBe("active");
    await expect(run).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "automatic render failed",
    });
    expect(fixtureState.writes.slice(-nativeBytes.byteLength)).toEqual([...nativeBytes]);
    expect(fixtureState.closeCalls).toHaveLength(1);
    expect(fixtureState.host.snapshot.state).toBe("closed");
  });

  it("shares concurrent start callers while the initial frame is opening", async () => {
    const fixtureState = fixture();
    const first = fixtureState.app.start();
    const second = fixtureState.app.start();

    expect(second).toBe(first);
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(fixtureState.app.snapshot).toMatchObject({
      state: "active",
      framesWritten: 1,
    });
    await fixtureState.app.close();
  });

  it("fails closed before publishing a native-only render without an authority", async () => {
    const fixtureState = fixture({ reads: [] });
    let commits = 0;
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => ({
        nativeFrameId: "1",
        nativeOnly: true as const,
        onCommit: () => {
          commits += 1;
        },
      }),
    });

    await expect(app.start()).rejects.toMatchObject({
      code: "SYTUI_APP_WRITE_FAILURE",
      received: "native-only render has no attached native output authority",
    });
    expect(commits).toBe(0);
    expect(app.snapshot).toMatchObject({
      state: "closed",
      framesWritten: 0,
      frameId: null,
    });
  });

  it("cancels startup before a delayed host can render after close", async () => {
    const fixtureState = fixture();
    const openedSnapshot = Object.freeze({
      ...fixtureState.host.snapshot,
      acceptedRoute: acceptedPlatformRoute(),
    });
    const openGate = Promise.withResolvers<typeof openedSnapshot>();
    let writes = 0;
    let renders = 0;
    vi.spyOn(fixtureState.host, "open").mockReturnValue(openGate.promise);
    vi.spyOn(fixtureState.host, "snapshot", "get").mockReturnValue(openedSnapshot);
    vi.spyOn(fixtureState.host, "write").mockImplementation(() => {
      writes += 1;
      throw new Error("write after close");
    });
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        renders += 1;
        return frame("1", "1   ");
      },
    });

    const starting = app.start();
    const closing = app.close();
    openGate.resolve(openedSnapshot);

    await expect(closing).resolves.toMatchObject({ outcome: "closed" });
    await expect(starting).rejects.toMatchObject({
      code: "SYTUI_APP_INVALID_STATE",
    });
    expect(renders).toBe(0);
    expect(writes).toBe(0);
    expect(app.snapshot).toMatchObject({ framesWritten: 0, state: "closed" });
  });

  it("ends a run as closed whose start goes on only after the close", async () => {
    const { held, running } = await closedWhileStarting();
    held.resolve();
    await expect(running).resolves.toMatchObject({ outcome: "closed", framesWritten: 0 });
  });

  it("reports a start that fails by itself after the close", async () => {
    const { held, running } = await closedWhileStarting();
    held.reject(new Error("the start broke"));
    await expect(running).rejects.toMatchObject({ received: "the start broke" });
  });

  it("counts each input event once for single-event and batched reads", async () => {
    const fixtureState = fixture();
    await fixtureState.app.start();

    const batch = await fixtureState.app.step();
    expect(batch.input.events).toHaveLength(2);
    expect(batch.events).toHaveLength(2);
    expect(fixtureState.app.snapshot.inputEvents).toBe(2);

    const single = await fixtureState.app.step();
    expect(single.input.events).toHaveLength(1);
    expect(single.events).toHaveLength(1);
    expect(fixtureState.app.snapshot.inputEvents).toBe(3);

    await fixtureState.app.close();
  });

  it("runs input, interaction, resize, native frame admission, and cleanup in order", async () => {
    const fixtureState = fixture();
    const first = fixtureState.app.run();
    const duplicate = fixtureState.app.run();
    expect(duplicate).toBe(first);
    await expect(first).resolves.toMatchObject({
      outcome: "eof",
      steps: 4,
      framesWritten: 4,
      inputEvents: 4,
      close: { outcome: "closed", issues: [] },
    });
    expect(fixtureState.app.snapshot).toEqual({
      frameId: "4",
      framesWritten: 4,
      inputEvents: 4,
      state: "closed",
    });
    expect(fixtureState.frames).toEqual([
      "initial:0:none",
      "input:2:1",
      "input:1:2",
      "input:1:none",
    ]);
    expect(fixtureState.writes).toEqual([]);
    expect(fixtureState.closeCalls).toHaveLength(1);
  });

  it("waits for async interaction handlers before rerendering", async () => {
    const trace: string[] = [];
    const fixtureState = fixture({
      trace,
      onCommandAsync: async () => {
        await Promise.resolve();
        trace.push("handler");
      },
    });
    await expect(fixtureState.app.run()).resolves.toMatchObject({
      outcome: "eof",
    });
    expect(trace).toEqual(["render", "handler", "render", "handler", "render", "render"]);
  });

  it("acknowledges invalidation and rejects callback-owned idle waits", async () => {
    const handlerStarted = Promise.withResolvers<void>();
    const listeners = new Set<() => void>();
    let value = "before";
    let facade: TerminalAppFacade<string, string> | undefined;
    const fixtureState = fixture({
      reads: [{ outcome: "input", input: "\r" }, { outcome: "eof" }],
      onCommandAsync: async () => {
        value = "after";
        handlerStarted.resolve();
        for (const listener of listeners) listener();
        await facade?.invalidate();
        await expect(facade?.whenIdle()).rejects.toHaveProperty(
          "code",
          "SYTUI_REENTRANT_QUEUE_WAIT",
        );
      },
    });
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const reasons: TerminalAppRenderContext["reason"][] = [];
    facade = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: (root, context) => {
        reasons.push(context.reason);
        return frame(String(reasons.length), root.padEnd(4));
      },
    });

    await facade.start();
    const run = facade.run();
    await handlerStarted.promise;
    await expect(run).resolves.toMatchObject({
      outcome: "eof",
      framesWritten: 2,
    });
    expect(reasons).toEqual(["initial", "input"]);
  });

  it("makes external idle await an input-deferred repaint after a handler acknowledgement", async () => {
    const handlerStarted = Promise.withResolvers<void>();
    const renderStarted = Promise.withResolvers<void>();
    const renderGate = Promise.withResolvers<void>();
    const listeners = new Set<() => void>();
    let value = "before";
    let facade: TerminalAppFacade<string, string> | undefined;
    const fixtureState = fixture({
      reads: [{ outcome: "input", input: "\r" }, { outcome: "eof" }],
      onCommandAsync: async () => {
        value = "after";
        handlerStarted.resolve();
        for (const listener of listeners) listener();
        await facade?.invalidate();
      },
    });
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    let renderCount = 0;
    const renders: readonly (() => TerminalAppRenderResult | Promise<TerminalAppRenderResult>)[] = [
      () => frame("1", "before"),
      () => {
        renderStarted.resolve();
        return renderGate.promise.then(() => frame("2", "after"));
      },
    ];
    facade = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: () => invokeRender(renders, renderCount++),
    });

    await facade.start();
    const run = facade.run();
    await handlerStarted.promise;
    let idleSettled = false;
    const idle = facade.whenIdle().then(() => {
      idleSettled = true;
      return undefined;
    });
    await renderStarted.promise;
    expect(idleSettled).toBe(false);

    renderGate.resolve();
    await idle;
    await expect(run).resolves.toMatchObject({
      outcome: "eof",
      framesWritten: 2,
    });
  });

  it(
    "joins a callback repaint admitted during an active refresh series",
    activeSeriesCallbackRepaint,
  );

  it("reserves a callback repaint when the previous refresh series settles", async () => {
    expect(await settlementTailCallbackRepaint()).toMatchObject({
      rendered: ["init", "base", "edit"],
      snapshot: { state: "closed", framesWritten: 3, inputEvents: 0 },
      hostState: "closed",
      closeCalls: 1,
    });
  });

  it.each([false, true])(
    "repaints standalone callback edits after settlement (handler failure: %s)",
    standaloneEdits,
  );

  it.each(["close", "render failure", "success"] as const)(
    "settles a standalone acknowledged repaint on %s",
    standaloneSettlement,
  );

  it("makes external idle observe an input-deferred repaint failure", async () => {
    const handlerStarted = Promise.withResolvers<void>();
    const listeners = new Set<() => void>();
    let value = "before";
    let facade: TerminalAppFacade<string, string> | undefined;
    const fixtureState = fixture({
      reads: [{ outcome: "input", input: "\r" }],
      onCommandAsync: async () => {
        value = "after";
        handlerStarted.resolve();
        for (const listener of listeners) listener();
        await facade?.invalidate();
      },
    });
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    let renderCount = 0;
    const renders: readonly (() => TerminalAppRenderResult)[] = [
      () => frame("1", "ready"),
      () => {
        throw new Error("input repaint failed");
      },
    ];
    facade = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: () => invokeRender(renders, renderCount++),
    });

    await facade.start();
    const run = facade.run();
    await handlerStarted.promise;
    await expect(facade.whenIdle()).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "input repaint failed",
    });
    await expect(run).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "input repaint failed",
    });
  });

  it.each(["command", "renderer"] as const)("joins held %s before close", async (kind) => {
    const started = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const state = heldRunFixture(kind, () => started.resolve(), release.promise);
    const run = state.app.run();
    await started.promise;
    let closed = false;
    const close = state.app.close().finally(() => (closed = true));
    await expect(
      state.interaction.dispatchAsync({
        type: "text",
        text: "late",
        routeGeneration: "1",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: false } });
    await drainMicrotasks();
    expect(closed).toBe(false);
    release.resolve();
    await expect(close).resolves.toMatchObject({ outcome: "closed" });
    await expect(run).resolves.toMatchObject({
      outcome: "closed",
      close: { outcome: "closed" },
    });
    expect(state.app.snapshot.state).toBe("closed");
  });

  it("refreshes an active app for external state without input", async () => {
    const fixtureState = fixture();
    const reasons: string[] = [];
    const eventCounts: number[] = [];
    let value = "before";
    let renderCount = 0;
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: ({ events, reason }) => {
        reasons.push(reason);
        eventCounts.push(events.length);
        renderCount += 1;
        return frame(String(renderCount), value.padEnd(4));
      },
    });

    await app.start();
    value = "after";
    await expect(app.requestRender()).resolves.toMatchObject({
      session: { outcome: "completed" },
    });
    expect(reasons).toEqual(["initial", "refresh"]);
    expect(eventCounts).toEqual([0, 0]);
    expect(app.snapshot).toMatchObject({
      frameId: "2",
      framesWritten: 2,
      inputEvents: 0,
    });
    await app.close();
  });

  it("keeps a requested close distinct from a refresh cancelled by teardown", async () => {
    const renderStarted = Promise.withResolvers<void>();
    const renderGate = Promise.withResolvers<void>();
    const fixtureState = fixture();
    let renderCount = 0;
    const renders: readonly (() => TerminalAppRenderResult | Promise<TerminalAppRenderResult>)[] = [
      () => frame("1", "x   "),
      async () => {
        renderStarted.resolve();
        await renderGate.promise;
        return frame("2", "x   ");
      },
    ];
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => invokeRender(renders, renderCount++),
    });

    await app.start();
    const refresh = app.requestRender();
    await renderStarted.promise;

    const close = app.close();
    renderGate.resolve();

    await expect(refresh).rejects.toMatchObject({
      code: "SYTUI_APP_INVALID_STATE",
      received: "closing",
    });
    await expect(close).resolves.toMatchObject({ outcome: "closed" });
    expect(app.snapshot).toMatchObject({ state: "closed", framesWritten: 1 });
  });

  it("counts a frame whose bytes were written even when close lands before acceptance", async () => {
    const fixtureState = fixture();
    const { app, host } = fixtureState;
    const hostWrite = host.write.bind(host);
    let closing: Promise<unknown> | undefined;
    host.write = async (transaction) => {
      const output = await hostWrite(transaction);
      closing = app.close();
      return output;
    };

    await expect(app.start()).rejects.toMatchObject({ code: "SYTUI_APP_INVALID_STATE" });
    await closing;

    expect(app.snapshot.framesWritten).toBe(1);
  });

  it("rejects an input-deferred repaint when close interrupts dispatch", async () => {
    const handlerStarted = Promise.withResolvers<void>();
    let app: ReturnType<typeof createTerminalApp> | undefined;
    const fixtureState = fixture({
      onCommandAsync: async () => {
        handlerStarted.resolve();
        await app?.requestRender();
      },
    });
    app = fixtureState.app;

    await app.start();
    const step = app.step();
    await handlerStarted.promise;
    const close = app.close();

    await expect(step).rejects.toMatchObject({
      code: "SYTUI_APP_INPUT_FAILURE",
      received: "handler threw an Error",
    });
    await expect(close).resolves.toMatchObject({ outcome: "closed" });
    expect(app.snapshot).toMatchObject({ state: "closed" });
  });

  it("reports a same-handler repaint wait even when requested close follows", async () => {
    const handlerStarted = Promise.withResolvers<void>();
    let app: ReturnType<typeof createTerminalApp> | undefined;
    const fixtureState = fixture({
      onCommandAsync: async () => {
        handlerStarted.resolve();
        await app?.requestRender();
      },
    });
    app = fixtureState.app;

    const run = app.run();
    await handlerStarted.promise;
    const close = app.close();

    await expect(run).rejects.toMatchObject({
      code: "SYTUI_APP_INPUT_FAILURE",
      received: "handler threw an Error",
    });
    await expect(close).resolves.toMatchObject({ outcome: "closed" });
    expect(app.snapshot).toMatchObject({ state: "closed" });
  });

  it("preserves an unrelated handler failure during requested close", async () => {
    const handlerStarted = Promise.withResolvers<void>();
    const handlerGate = Promise.withResolvers<void>();
    let app: ReturnType<typeof createTerminalApp> | undefined;
    const fixtureState = fixture({
      onCommandAsync: async () => {
        handlerStarted.resolve();
        await handlerGate.promise;
        throw new Error("handler failed");
      },
    });
    app = fixtureState.app;

    const run = app.run();
    await handlerStarted.promise;
    const close = app.close();
    handlerGate.resolve();

    await expect(run).rejects.toMatchObject({
      code: "SYTUI_APP_INPUT_FAILURE",
      received: "handler threw an Error",
    });
    await expect(close).resolves.toMatchObject({ outcome: "closed" });
    expect(app.snapshot).toMatchObject({ state: "closed" });
  });
});

async function standaloneEdits(failHandler: boolean): Promise<void> {
  const acknowledged = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const listeners = new Set<() => void>();
  const rendered: string[] = [];
  let value = "init";
  let edits = 0;
  let facade: TerminalAppFacade<string, string> | undefined;
  const state = fixture({
    onCommandAsync: async () => {
      edits += 1;
      value = edits === 1 ? "edit" : "next";
      for (const listener of listeners) listener();
      await facade?.invalidate();
      await expect(facade?.whenIdle()).rejects.toHaveProperty("code", "SYTUI_REENTRANT_QUEUE_WAIT");
      if (edits === 1) {
        acknowledged.resolve();
        await release.promise;
        if (failHandler) throw new Error("edit callback failed");
      }
    },
  });
  facade = createTerminalAppFacade({
    host: state.host,
    interaction: state.interaction,
    profile: { kind: "plain" },
    resourceProfile: resource(),
    source: {
      getSnapshot: () => value,
      render: (snapshot) => snapshot,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    renderRoot: (root) => {
      rendered.push(root);
      return frame(String(rendered.length), root);
    },
  });
  const pending: Promise<unknown>[] = [];
  let failed = false;
  try {
    await facade.start();
    expect(state.focus.focus(2n)).toEqual({ ok: true, value: 2n });
    const dispatch = state.interaction.dispatchAsync({
      type: "key",
      key: "enter",
      modifiers: [],
      routeGeneration: "1",
    });
    pending.push(Promise.allSettled([dispatch]));
    await acknowledged.promise;
    let idleSettled = false;
    const idle = facade.whenIdle().then(() => {
      idleSettled = true;
      return undefined;
    });
    pending.push(Promise.allSettled([idle]));
    // One macrotask turn drains every admitted continuation while the callback gate stays held.
    await drainMicrotasks();
    expect(idleSettled).toBe(false);
    expect(rendered).toEqual(["init"]);
    release.resolve();
    await expect(dispatch).resolves.toMatchObject(
      failHandler
        ? { ok: false, error: { code: "interaction-event-failed" } }
        : { ok: true, value: { handled: true } },
    );
    await idle;
    expect(rendered).toEqual(["init", "edit"]);
    await expect(
      state.interaction.dispatchAsync({
        type: "key",
        key: "enter",
        modifiers: [],
        routeGeneration: "1",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await facade.whenIdle();
    expect(rendered).toEqual(["init", "edit", "next"]);
    expect(facade.snapshot).toMatchObject({ framesWritten: 3, inputEvents: 0 });
    await facade.close();
  } catch (cause: unknown) {
    failed = true;
    throw cause;
  } finally {
    release.resolve();
    await Promise.all(pending);
    await facade.close().catch((cause: unknown) => {
      if (!failed) throw cause;
    });
  }
}

async function standaloneSettlement(
  outcome: "close" | "render failure" | "success",
): Promise<void> {
  const acknowledged = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let app: ReturnType<typeof createTerminalApp> | undefined;
  const state = fixture({
    onCommandAsync: async () => {
      await app?.requestRender({ settleDuringInput: "acknowledge" });
      await app?.requestRender({ settleDuringInput: "acknowledge" });
      acknowledged.resolve();
      await release.promise;
    },
  });
  let renders = 0;
  app = createTerminalApp({
    host: state.host,
    interaction: state.interaction,
    profile: { kind: "plain" },
    resourceProfile: resource(),
    render: () => {
      renders += 1;
      if (renders > 1 && outcome === "render failure") throw new Error("standalone repaint failed");
      return frame(String(renders), "init");
    },
  });
  const pending: Promise<unknown>[] = [];
  let failed = false;
  try {
    await app.start();
    expect(state.focus.focus(2n)).toEqual({ ok: true, value: 2n });
    const dispatch = state.interaction.dispatchAsync({
      type: "key",
      key: "enter",
      modifiers: [],
      routeGeneration: "1",
    });
    pending.push(Promise.allSettled([dispatch]));
    await acknowledged.promise;
    const idle = app.whenIdle();
    pending.push(Promise.allSettled([idle]));
    const idleResult = idle.catch((cause: unknown) => cause);
    const expectedFailure =
      outcome === "close"
        ? { code: "SYTUI_APP_INVALID_STATE", received: "closing" }
        : outcome === "render failure"
          ? {
              code: "SYTUI_APP_RENDER_FAILURE",
              received: "standalone repaint failed",
            }
          : undefined;
    const closing = outcome === "close" ? app.close() : null;
    if (closing !== null) pending.push(Promise.allSettled([closing]));
    expect(renders).toBe(1);
    release.resolve();
    await dispatch;
    const result = await idleResult;
    expect(
      result instanceof TerminalAppError
        ? { code: result.code, received: result.received }
        : result,
    ).toEqual(expectedFailure);
    await expect(closing ?? app.close()).resolves.toMatchObject({
      outcome: "closed",
    });
    expect(renders).toBe(outcome === "close" ? 1 : 2);
    expect(app.snapshot).toMatchObject({
      state: "closed",
      framesWritten: outcome === "success" ? 2 : 1,
    });
  } catch (cause: unknown) {
    failed = true;
    throw cause;
  } finally {
    release.resolve();
    await Promise.all(pending);
    await app.close().catch((cause: unknown) => {
      if (!failed) throw cause;
    });
  }
}

async function activeSeriesCallbackRepaint(): Promise<void> {
  const firstWrite = Promise.withResolvers<void>();
  const repaintWrite = Promise.withResolvers<void>();
  const callback = Promise.withResolvers<void>();
  const releaseCallback = Promise.withResolvers<void>();
  const writes = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
  const delays = [Promise.resolve(), firstWrite.promise, repaintWrite.promise];
  let app: ReturnType<typeof createTerminalApp> | undefined;
  const state = fixture({
    onWriteStart: (number) => writes.at(number - 1)?.resolve(),
    writeDelay: () => consumeDelay(delays),
    onCommandAsync: async () => {
      await app?.requestRender({ settleDuringInput: "acknowledge" });
      callback.resolve();
      await releaseCallback.promise;
    },
  });
  app = state.app;
  const pending: Promise<unknown>[] = [];
  let failed = false;
  try {
    await app.start();
    expect(state.focus.focus(2n)).toEqual({ ok: true, value: 2n });
    const refresh = app.requestRender();
    pending.push(Promise.allSettled([refresh]));
    await writes[1]?.promise;
    const dispatch = state.interaction.dispatchAsync({
      type: "key",
      key: "enter",
      modifiers: [],
      routeGeneration: "1",
    });
    pending.push(Promise.allSettled([dispatch]));
    await callback.promise;
    let idleSettled = false;
    const idle = app.whenIdle().then(() => {
      idleSettled = true;
      return undefined;
    });
    pending.push(Promise.allSettled([idle]));
    firstWrite.resolve();
    await drainMicrotasks();
    expect(state.frames).toHaveLength(2);
    expect(idleSettled).toBe(false);
    releaseCallback.resolve();
    await writes[2]?.promise;
    expect(idleSettled).toBe(false);
    repaintWrite.resolve();
    await expect(dispatch).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    await refresh;
    await idle;
    expect(app.snapshot).toMatchObject({ framesWritten: 3, inputEvents: 0 });
    expect(state.frames).toHaveLength(3);
  } catch (cause: unknown) {
    failed = true;
    throw cause;
  } finally {
    firstWrite.resolve();
    releaseCallback.resolve();
    repaintWrite.resolve();
    await Promise.all(pending);
    await app.close().catch((cause: unknown) => {
      if (!failed) throw cause;
    });
  }
}
