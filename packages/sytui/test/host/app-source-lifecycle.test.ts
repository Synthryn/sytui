import { setImmediate as drainMicrotasks } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { type CommandInvocation } from "../../src/core/interaction-shared.ts";
import {
  createTerminalAppFacade,
  createTerminalApp,
  TerminalInputDecoder,
  type TerminalAppRenderResult,
  type TerminalFrameSource,
  TerminalAppError,
} from "../../src/host/index.ts";
import { frame } from "./frame-fixture.ts";
import { fixture, resource, signalSecondWrite } from "./app-fixture.ts";
import {
  consumeDelay,
  expectCombinedFailure,
  interactionArtifacts,
  artifactA,
  artifactB,
  renderSequence,
  invokeRender,
  preparedArtifact,
  delaySecondWrite,
} from "./app-support.ts";

describe("SyTUI terminal app runner", () => {
  it("does not translate a forged requested-close error from a handler", async () => {
    const handlerStarted = Promise.withResolvers<void>();
    const handlerGate = Promise.withResolvers<void>();
    const fixtureState = fixture({
      onCommandAsync: async () => {
        handlerStarted.resolve();
        await handlerGate.promise;
        throw new TerminalAppError(
          "SYTUI_APP_INVALID_STATE",
          "a terminal app that can continue",
          "closing",
          "repair the forged lifecycle error",
        );
      },
    });
    const { app } = fixtureState;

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

  it("does not admit the next input after a concurrent app close", async () => {
    const handlerStarted = Promise.withResolvers<void>();
    const handlerGate = Promise.withResolvers<void>();
    const invocations: CommandInvocation[] = [];
    const fixtureState = fixture({
      reads: [{ outcome: "input", input: "\r\r" }],
      onCommandAsync: async (invocation) => {
        invocations.push(invocation);
        handlerStarted.resolve();
        await handlerGate.promise;
      },
    });

    const step = fixtureState.app.step();
    await handlerStarted.promise;
    const close = fixtureState.app.close();

    await expect(step).rejects.toMatchObject({
      code: "SYTUI_APP_INVALID_STATE",
    });
    expect([fixtureState.app.snapshot.state, invocations.length]).toEqual(["closing", 1]);
    handlerGate.resolve();
    await expect(close).resolves.toMatchObject({ outcome: "closed" });
    expect(invocations).toHaveLength(1);
  });

  it("mounts a source and invalidates the terminal app when state changes", async () => {
    const fixtureState = fixture();
    const listeners = new Set<() => void>();
    let value = "before";
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const reasons: string[] = [];
    let renderCount = 0;
    const app = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: (root, context) => {
        reasons.push(context.reason);
        renderCount += 1;
        return frame(String(renderCount), root.slice(0, 4).padEnd(4));
      },
    });

    await app.start();
    value = "after";
    for (const listener of listeners) listener();
    await app.whenIdle();

    expect(reasons).toEqual(["initial", "refresh"]);
    expect(app.snapshot).toMatchObject({
      frameId: "2",
      framesWritten: 2,
      inputEvents: 0,
    });
    await app.close();
  });

  it("disposes source-owned resources exactly once when the app closes", async () => {
    const fixtureState = fixture();
    const dispose = vi.fn<() => void>();
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => "ready",
      render: (state) => state,
      subscribe: () => () => undefined,
      dispose,
    };
    const app = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: (root) => frame("1", root.padEnd(4)),
    });

    await app.start();
    await Promise.all([app.close(), app.close()]);

    expect(dispose).toHaveBeenCalledTimes(1);
    expect(fixtureState.closeCalls).toHaveLength(1);
  });

  it("surfaces subscription cleanup after awaited host restoration", async () => {
    const fixtureState = fixture();
    const order: string[] = [];
    const unsubscribeFailure = new Error("source unsubscribe failed");
    const originalClose = fixtureState.host.close.bind(fixtureState.host);
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => "ready",
      render: (state) => state,
      subscribe: () => () => {
        order.push("unsubscribe");
        throw unsubscribeFailure;
      },
      dispose: () => {
        order.push("dispose");
      },
    };
    vi.spyOn(fixtureState.host, "close").mockImplementation(async () => {
      order.push("host-close");
      const report = await originalClose();
      order.push("host-restored");
      return report;
    });
    const app = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: (root) => frame("1", root.padEnd(4)),
    });

    await app.start();
    const failure = await app.close().then(
      () => new Error("expected close failure"),
      (cause: unknown) => cause,
    );

    expect(failure).toBe(unsubscribeFailure);
    expect(order).toEqual(["host-close", "host-restored", "unsubscribe", "dispose"]);
    expect(fixtureState.host.snapshot.state).toBe("closed");
  });

  it("combines host close and source cleanup failures", async () => {
    const fixtureState = fixture();
    const hostFailure = new Error("host close failed");
    const cleanupFailure = new Error("source disposal failed");
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => "ready",
      render: (state) => state,
      subscribe: () => () => undefined,
      dispose: () => {
        throw cleanupFailure;
      },
    };
    vi.spyOn(fixtureState.host, "close").mockRejectedValue(hostFailure);
    const app = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: (root) => frame("1", root.padEnd(4)),
    });

    await app.start();
    const failure = await app.close().then(
      () => new Error("expected close failure"),
      (cause: unknown) => cause,
    );

    expect(failure).toBeInstanceOf(AggregateError);
    expectCombinedFailure(failure, { message: "host close failed" }, cleanupFailure);
  });

  it("preserves a render failure when source disposal also fails", async () => {
    const fixtureState = fixture();
    const cleanupFailure = new Error("source disposal failed");
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => "broken",
      render: (state) => state,
      subscribe: () => () => undefined,
      dispose: () => {
        throw cleanupFailure;
      },
    };
    const app = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: () => {
        throw new Error("initial render failed");
      },
    });

    const failure = await app.start().then(
      () => new Error("expected start failure"),
      (cause: unknown) => cause,
    );
    expectCombinedFailure(
      failure,
      { code: "SYTUI_APP_RENDER_FAILURE", received: "initial render failed" },
      cleanupFailure,
    );
    expect(app.lastError).toBe(cleanupFailure);
    expect(fixtureState.closeCalls).toHaveLength(1);
  });

  it("coalesces source invalidation raised by one input action", async () => {
    const listeners = new Set<() => void>();
    let value = "before";
    const fixtureState = fixture({
      onKey: () => {
        value = "after";
        for (const listener of listeners) {
          listener();
          listener();
          listener();
        }
        return true;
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
    const reasons: string[] = [];
    const app = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: (root, context) => {
        reasons.push(context.reason);
        return frame(String(reasons.length), root.slice(0, 4).padEnd(4));
      },
    });

    await app.start();
    await app.app.step();
    const framesBeforeAction = app.snapshot.framesWritten;
    const write = vi.spyOn(fixtureState.host, "write");
    const step = await app.app.step();
    await app.whenIdle();

    expect(step.events.at(-1)?.event.type).toBe("key");
    expect(app.snapshot.framesWritten).toBe(framesBeforeAction + 1);
    expect(reasons).toHaveLength(framesBeforeAction + 1);
    expect(write).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("waits for an external repaint before tearing down the terminal", async () => {
    const renderStarted = Promise.withResolvers<void>();
    const renderGate = Promise.withResolvers<void>();
    const fixtureState = fixture();
    const listeners = new Set<() => void>();
    const renderWaits: Array<(() => Promise<void>) | undefined> = [
      undefined,
      async () => {
        renderStarted.resolve();
        await renderGate.promise;
      },
    ];
    let value = "before";
    let renderCount = 0;
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const app = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: async (root) => {
        renderCount += 1;
        const wait = renderWaits.shift();
        await wait?.();
        return frame(String(renderCount), root.slice(0, 4).padEnd(4));
      },
    });

    await app.start();
    value = "after";
    for (const listener of listeners) listener();
    await renderStarted.promise;

    let teardownSettled = false;
    const teardown = app.close().then(
      (report) => {
        teardownSettled = true;
        return report;
      },
      (cause: unknown) => {
        teardownSettled = true;
        throw cause;
      },
    );
    // One macrotask turn drains every microtask, so a close that does not wait has settled by now.
    await drainMicrotasks();
    expect(teardownSettled).toBe(false);
    expect(fixtureState.closeCalls).toHaveLength(0);

    renderGate.resolve();
    await expect(teardown).resolves.toMatchObject({ outcome: "closed" });
    expect(fixtureState.closeCalls).toHaveLength(1);
    expect(app.snapshot).toMatchObject({ state: "closed", inputEvents: 0 });
  });

  it("coalesces concurrent refresh requests to one trailing rerun", async () => {
    const writeGate = Promise.withResolvers<void>();
    const writeStarted = Promise.withResolvers<void>();
    const fixtureState = fixture({
      onWriteStart: (writeNumber) => signalSecondWrite(writeNumber, writeStarted.resolve),
      writeDelay: (writeNumber) => delaySecondWrite(writeNumber, writeGate.promise),
    });

    await fixtureState.app.start();
    const first = fixtureState.app.requestRender();
    await writeStarted.promise;
    const second = fixtureState.app.requestRender();
    expect(second).toBe(first);
    writeGate.resolve();
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(fixtureState.frames).toEqual(["initial:0:none", "refresh:0:1", "refresh:0:2"]);
    expect(fixtureState.app.snapshot).toMatchObject({
      framesWritten: 3,
      frameId: "3",
    });
    await fixtureState.app.close();
  });

  it("reruns one refresh invalidated during a deferred write", async () => {
    const writeGate = Promise.withResolvers<void>();
    const writeStarted = Promise.withResolvers<void>();
    let app: ReturnType<typeof createTerminalApp> | undefined;
    let rerun: ReturnType<ReturnType<typeof createTerminalApp>["requestRender"]> | undefined;
    const writeStartActions: Array<(() => void) | undefined> = [
      undefined,
      () => {
        writeStarted.resolve();
        rerun = app?.requestRender();
      },
    ];
    const fixtureState = fixture({
      onWriteStart: () => writeStartActions.shift()?.(),
      writeDelay: (writeNumber) => delaySecondWrite(writeNumber, writeGate.promise),
    });
    let renderCount = 0;
    app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        renderCount += 1;
        return frame(String(renderCount), `${renderCount}   `);
      },
    });

    await app.start();
    const refresh = app.requestRender();
    await writeStarted.promise;
    writeGate.resolve();

    await expect(refresh).resolves.toMatchObject({
      session: { outcome: "completed" },
    });
    expect(rerun).toBe(refresh);
    expect(renderCount).toBe(3);
    expect(app.snapshot).toMatchObject({ framesWritten: 3, frameId: "3" });
    await app.close();
  });

  it("serializes concurrent steps across delayed reads and writes", async () => {
    const readGate = Promise.withResolvers<void>();
    const writeGate = Promise.withResolvers<void>();
    const firstStepWriteStarted = Promise.withResolvers<void>();
    const readDelays: Array<Promise<void>> = [readGate.promise];
    const writeDelays: Array<Promise<void>> = [Promise.resolve(), writeGate.promise];
    const writeStartSignals: Array<(() => void) | undefined> = [
      undefined,
      firstStepWriteStarted.resolve,
    ];
    const fixtureState = fixture({
      onWriteStart: () => writeStartSignals.shift()?.(),
      readDelay: () => consumeDelay(readDelays),
      writeDelay: () => consumeDelay(writeDelays),
    });

    await fixtureState.app.start();
    const first = fixtureState.app.step();
    const second = fixtureState.app.step();
    await drainMicrotasks();
    expect(fixtureState.frames).toEqual(["initial:0:none"]);

    readGate.resolve();
    await firstStepWriteStarted.promise;
    await drainMicrotasks();
    expect(fixtureState.frames).toEqual(["initial:0:none", "input:2:1"]);

    writeGate.resolve();
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(fixtureState.frames).toEqual(["initial:0:none", "input:2:1", "input:1:2"]);
    expect(fixtureState.app.snapshot).toMatchObject({
      frameId: "3",
      framesWritten: 3,
    });
    await fixtureState.app.close();
  });

  it("publishes a complete interaction snapshot with each dynamic frame", async () => {
    const fixtureState = fixture();
    let renderCount = 0;
    let column = 2;
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        renderCount += 1;
        const artifacts = interactionArtifacts(column, BigInt(renderCount));
        column = 8;
        return {
          artifacts,
          frame: frame(String(renderCount), `${renderCount}   `),
        };
      },
    });

    await app.start();
    expect(fixtureState.interaction.artifacts).toMatchObject({
      accessibility: { revision: "1" },
      focusOrder: [2n],
      hitRegions: [{ rect: { column: 2 } }],
      targets: [{ nodeId: 2n }],
    });

    await app.step();
    expect(fixtureState.interaction.artifacts).toMatchObject({
      accessibility: { revision: "2" },
      focusScopes: [{ id: "root", nodeIds: [2n] }],
      hitRegions: [{ rect: { column: 8 } }],
      parents: [{ childId: 2n, parentId: null }],
    });
  });

  it("publishes frame B registries together and dispatches them immediately", async () => {
    const invocations: CommandInvocation[] = [];
    const fixtureState = fixture({
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });
    let renderCount = 0;
    const sequence = [
      { artifacts: artifactA(2, 1n), frame: frame("1", "1   ") },
      { artifacts: artifactB(2n), frame: frame("2", "2   ") },
    ];
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        renderCount += 1;
        return renderSequence(sequence, renderCount - 1);
      },
    });

    await app.start();
    await expect(app.step()).resolves.toMatchObject({
      outcome: "events",
      output: { session: {} },
    });
    expect(fixtureState.interaction.artifacts).toMatchObject({
      bindings: [{ id: "button.activate" }, { id: "child.activate" }],
      focusScopes: [{ id: "root", nodeIds: [2n, 3n] }],
      targets: [{ nodeId: 2n }, { nodeId: 3n, parentId: 2n }],
    });

    expect(fixtureState.focus.focus(3n)).toEqual({ ok: true, value: 3n });
    expect(
      fixtureState.interaction.dispatch({
        type: "key",
        key: "space",
        modifiers: [],
        routeGeneration: "1",
      }),
    ).toMatchObject({
      ok: true,
      value: {
        handled: true,
        command: { commandId: "child.activate" },
        targetId: 3n,
      },
    });
    const pointerEvents = new TerminalInputDecoder({ routeGeneration: "1" }).feed(
      `${String.fromCharCode(0x1b)}[<0;9;2M${String.fromCharCode(0x1b)}[<0;9;2m`,
      { atMs: 1 },
    );
    expect(fixtureState.interaction.dispatchBatch(pointerEvents)).toMatchObject([
      { ok: true, value: { targetId: 3n } },
      {
        ok: true,
        value: { command: { commandId: "child.activate" }, targetId: 3n },
      },
    ]);
    expect(invocations.map((invocation) => invocation.commandId)).toContain("child.activate");
  });

  it("rejects a frame-only render after publishing interaction artifacts", async () => {
    const fixtureState = fixture();
    const renders: readonly (() => TerminalAppRenderResult)[] = [
      () => ({ artifacts: artifactA(2, 1n), frame: frame("1", "1   ") }),
      () => frame("2", "2   "),
    ];
    let renderCount = 0;
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => invokeRender(renders, renderCount++),
    });

    await app.start();
    const writesBefore = fixtureState.writes.length;
    await expect(app.step()).rejects.toMatchObject({
      code: "SYTUI_APP_ARTIFACT_FAILURE",
      expected: "a complete interaction artifact snapshot or explicit artifact reuse",
    });
    expect(fixtureState.writes.length).toBe(writesBefore);
    expect(fixtureState.interaction.artifacts).toMatchObject({
      sceneRevision: "1",
    });
    expect(app.snapshot).toMatchObject({ state: "failed", frameId: "1" });
    await fixtureState.app.close();
  });

  it("leases publication while a delayed write blocks artifact replacement", async () => {
    const writeGate = Promise.withResolvers<void>();
    const writeStarted = Promise.withResolvers<void>();
    const fixtureState = fixture({
      onWriteStart: (writeNumber) => signalSecondWrite(writeNumber, writeStarted.resolve),
      writeDelay: (writeNumber) => delaySecondWrite(writeNumber, writeGate.promise),
    });
    let renderCount = 0;
    const sequence = [
      { artifacts: artifactA(2, 1n), frame: frame("1", "1   ") },
      { artifacts: artifactB(2n), frame: frame("2", "2   ") },
    ];
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        const rendered = renderSequence(sequence, renderCount);
        renderCount += 1;
        return rendered;
      },
    });

    await app.start();
    const bypassPreparation = preparedArtifact(
      fixtureState.interaction.prepareArtifacts(artifactA(2, 3n)),
    );
    const step = app.step();
    await writeStarted.promise;
    expect(fixtureState.interaction.prepareArtifacts(artifactB(2n))).toMatchObject({
      ok: false,
      error: { operation: "interaction.artifacts.prepare" },
    });
    expect(fixtureState.interaction.commitArtifacts(bypassPreparation)).toMatchObject({
      ok: false,
      error: { operation: "interaction.artifacts.commit" },
    });
    expect(fixtureState.interaction.replaceArtifacts(artifactA(2, 3n))).toMatchObject({
      ok: false,
      error: {
        operation: "interaction.artifacts.replace",
        received: ["renderer publication is in progress"],
      },
    });
    writeGate.resolve();
    await expect(step).resolves.toMatchObject({
      output: { session: { outcome: "completed" } },
    });
    expect(fixtureState.interaction.artifacts).toMatchObject({
      sceneRevision: "2",
    });
    await fixtureState.app.close();
  });
});
