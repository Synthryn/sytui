import { describe, expect, it } from "vitest";
import { type CommandInvocation } from "../../src/core/interaction-shared.ts";
import {
  createTerminalAppFacade,
  createTerminalApp,
  type TerminalAppRenderResult,
  type TerminalFrameSource,
} from "../../src/host/index.ts";
import { frame } from "./frame-fixture.ts";
import { fixture, resource } from "./app-fixture.ts";
import {
  expectCombinedFailure,
  requireAggregateFailure,
  renderRefreshFailureAfterStateChange,
  withSessionGeneration,
  artifactA,
  artifactB,
  renderSequence,
  invokeRender,
  duplicateTargetArtifact,
  failSecondWrite,
  refreshFailureRender,
} from "./app-support.ts";

describe("SyTUI terminal app runner", () => {
  it("pins artifact identity across a delayed write and rejects a stale revision", async () => {
    const writeGate = Promise.withResolvers<void>();
    const writeStarted = Promise.withResolvers<void>();
    const fixtureState = fixture({
      onWriteStart: () => writeStarted.resolve(),
      writeDelay: () => writeGate.promise,
    });
    const firstArtifacts = artifactA(2, 1n);
    let renderCount = 0;
    const sequence = [
      { artifacts: firstArtifacts, frame: frame("1", "1   ") },
      { artifacts: artifactA(2, 3n), frame: frame("2", "2   ") },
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

    const start = app.start();
    await writeStarted.promise;
    Object.assign(firstArtifacts, {
      sceneRevision: "99",
      sessionGeneration: "8",
    });
    writeGate.resolve();
    await start;

    expect(fixtureState.interaction.artifacts).toMatchObject({
      sceneRevision: "1",
      sessionGeneration: "1",
    });
    const writesBefore = fixtureState.writes.length;
    await expect(app.step()).rejects.toMatchObject({
      code: "SYTUI_APP_ARTIFACT_FAILURE",
      expected: "artifacts with the same scene revision as the rendered frame",
    });
    expect(fixtureState.writes.length).toBe(writesBefore);
    expect(app.snapshot).toMatchObject({ frameId: "1", framesWritten: 1 });
    await fixtureState.app.close();
  });

  it("rejects a new artifact session generation before writing", async () => {
    const fixtureState = fixture();
    let renderCount = 0;
    const sequence = [
      { artifacts: artifactA(2, 1n), frame: frame("1", "1   ") },
      {
        artifacts: withSessionGeneration(artifactA(2, 2n), "2"),
        frame: frame("2", "2   "),
      },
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
    const writesBefore = fixtureState.writes.length;
    await expect(app.step()).rejects.toMatchObject({
      code: "SYTUI_APP_ARTIFACT_FAILURE",
      expected: "artifacts with the same session generation as the active terminal app",
    });
    expect(fixtureState.writes.length).toBe(writesBefore);
    expect(app.snapshot).toMatchObject({ frameId: "1", framesWritten: 1 });
    await fixtureState.app.close();
  });

  it("rejects an invalid frame B before writing and keeps frame A dispatchable", async () => {
    const invocations: CommandInvocation[] = [];
    const fixtureState = fixture({
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });
    let renderCount = 0;
    const sequence = [
      { artifacts: artifactA(2, 1n), frame: frame("1", "1   ") },
      {
        artifacts: duplicateTargetArtifact(artifactB(2n)),
        frame: frame("2", "2   "),
      },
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
    const writesBefore = fixtureState.writes.length;
    const failure: unknown = await app.step().then(
      () => undefined,
      (cause: unknown) => cause,
    );
    expect(failure).toMatchObject({ code: "SYTUI_APP_ARTIFACT_FAILURE" });
    expect(failure).toHaveProperty("cause.message", expect.stringMatching(/^interaction-/u));
    expect(fixtureState.writes.length).toBe(writesBefore);
    expect(fixtureState.interaction.artifacts).toMatchObject({
      accessibility: { revision: "1" },
      bindings: [{ id: "button.activate" }, { id: "legacy.activate" }],
      targets: [{ nodeId: 2n }, { nodeId: 4n }],
    });
    expect(
      fixtureState.interaction.dispatch({
        type: "key",
        key: "enter",
        modifiers: [],
        routeGeneration: "1",
      }),
    ).toMatchObject({
      ok: true,
      value: {
        handled: true,
        command: { commandId: "button.activate" },
        targetId: 2n,
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toContain("button.activate");
  });

  it("keeps frame A registries when frame B write fails", async () => {
    const fixtureState = fixture({ writeDelay: failSecondWrite });
    let commits = 0;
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
        const rendered = renderSequence(sequence, renderCount - 1);
        return {
          ...rendered,
          onCommit: () => {
            commits += 1;
          },
        };
      },
    });

    await app.start();
    expect(commits).toBe(1);
    await expect(app.step()).rejects.toMatchObject({
      code: "SYTUI_APP_WRITE_FAILURE",
    });
    expect(commits).toBe(1);
    expect(fixtureState.interaction.artifacts).toMatchObject({
      accessibility: { revision: "1" },
      bindings: [{ id: "button.activate" }, { id: "legacy.activate" }],
      targets: [{ nodeId: 2n }, { nodeId: 4n }],
    });
    expect(app.snapshot).toMatchObject({ frameId: "1", framesWritten: 1 });
  });

  it("marks an input-step render failure as terminally failed", async () => {
    const fixtureState = fixture();
    const renders: readonly (() => TerminalAppRenderResult)[] = [
      () => ({ artifacts: artifactA(2, 1n), frame: frame("1", "1   ") }),
      () => {
        throw new Error("step render failed");
      },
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
    await expect(app.step()).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
    });
    expect(app.snapshot).toMatchObject({
      frameId: "1",
      framesWritten: 1,
      state: "failed",
    });
    await expect(fixtureState.app.close()).resolves.toMatchObject({
      outcome: "closed",
    });
    expect(fixtureState.closeCalls).toHaveLength(1);
    expect(fixtureState.app.snapshot.state).toBe("closed");
  });

  it("rejects refresh requests after close", async () => {
    const fixtureState = fixture();
    await fixtureState.app.start();
    await fixtureState.app.close();

    await expect(fixtureState.app.requestRender()).rejects.toMatchObject({
      code: "SYTUI_APP_INVALID_STATE",
      received: "closed",
    });
  });

  it("fails refresh and rejects later requests after the app enters failed state", async () => {
    const fixtureState = fixture();
    let renderCount = 0;
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => refreshFailureRender((renderCount += 1)),
    });

    await app.start();
    await expect(app.requestRender()).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "refresh render failed",
    });
    expect(app.snapshot).toMatchObject({
      state: "closed",
      framesWritten: 1,
      frameId: "1",
    });
    await expect(app.requestRender()).rejects.toMatchObject({
      code: "SYTUI_APP_INVALID_STATE",
      received: "closed",
    });
    await app.close();
  });

  it("records the committed frame before a post-publication callback fails", async () => {
    const fixtureState = fixture();
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => ({
        artifacts: artifactA(2, 1n),
        frame: frame("1", "1   "),
        onCommit: () => {
          throw new Error("commit failed");
        },
      }),
    });

    await expect(app.start()).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "commit failed",
    });
    expect(app.snapshot).toMatchObject({
      frameId: "1",
      framesWritten: 1,
      state: "closed",
    });
    expect(fixtureState.interaction.artifacts).toMatchObject({
      accessibility: { revision: "1" },
      bindings: [{ id: "button.activate" }, { id: "legacy.activate" }],
    });
    expect(fixtureState.closeCalls).toHaveLength(1);
  });

  it("closes the host when rendering fails", async () => {
    const fixtureState = fixture();
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        throw new Error("render failed");
      },
    });
    await expect(app.run()).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
    });
    expect(fixtureState.closeCalls).toHaveLength(1);
  });

  it("disposes a source subscription when initial mounting fails", async () => {
    const fixtureState = fixture();
    const listeners = new Set<() => void>();
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => "broken",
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
      renderRoot: () => {
        throw new Error("initial render failed");
      },
    });

    await expect(app.start()).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "initial render failed",
    });
    expect(listeners).toHaveLength(0);
    expect(fixtureState.closeCalls).toHaveLength(1);
    expect(fixtureState.host.snapshot.state).toBe("closed");
    expect(fixtureState.host.snapshot.session.state).toBe("closed");
    expect(fixtureState.host.snapshot.session.mode.leases).toHaveLength(0);
    expect(() => app.invalidate()).toThrowError(/SYTUI_APP_INVALID_STATE/);
  });

  it("waits for the lifecycle join before source cleanup after initial failure", async () => {
    const fixtureState = fixture();
    const beforeStarted = Promise.withResolvers<void>();
    const beforeGate = Promise.withResolvers<void>();
    const order: string[] = [];
    const listeners = new Set<() => void>();
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => "broken",
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          order.push("unsubscribe");
          listeners.delete(listener);
        };
      },
      dispose: () => {
        order.push("dispose");
      },
    };
    const app = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      beforeSourceCleanup: async () => {
        order.push("before");
        beforeStarted.resolve();
        await beforeGate.promise;
        order.push("before-complete");
      },
      renderRoot: () => {
        throw new Error("initial render failed");
      },
    });

    const starting = app.start();
    await beforeStarted.promise;
    expect(order).toEqual(["before"]);
    expect(listeners).toHaveLength(1);

    beforeGate.resolve();
    await expect(starting).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "initial render failed",
    });
    expect(order).toEqual(["before", "before-complete", "unsubscribe", "dispose"]);
    expect(listeners).toHaveLength(0);
  });

  it("joins lifecycle cleanup before disposing after a background refresh failure", async () => {
    const fixtureState = fixture();
    const beforeStarted = Promise.withResolvers<void>();
    const beforeGate = Promise.withResolvers<void>();
    const cleanupFinished = Promise.withResolvers<void>();
    const order: string[] = [];
    const listeners = new Set<() => void>();
    let failed = false;
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => "state",
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          order.push("unsubscribe");
          listeners.delete(listener);
        };
      },
      dispose: () => {
        order.push("dispose");
        cleanupFinished.resolve();
      },
    };
    const app = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      beforeSourceCleanup: async () => {
        order.push("before");
        beforeStarted.resolve();
        await beforeGate.promise;
        order.push("before-complete");
      },
      renderRoot: (root, context) => renderRefreshFailureAfterStateChange(root, context, failed),
    });

    await app.start();
    failed = true;
    for (const listener of listeners) listener();
    const idle = app.whenIdle();
    await beforeStarted.promise;
    expect(order).toEqual(["before"]);
    expect(listeners).toHaveLength(1);
    expect(app.lastError).toBeNull();

    beforeGate.resolve();
    await expect(idle).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "refresh render failed",
    });
    await cleanupFinished.promise;
    for (let index = 0; index < 4; index += 1) await Promise.resolve();
    expect(order).toEqual(["before", "before-complete", "unsubscribe", "dispose"]);
    expect(listeners).toHaveLength(0);
    expect(app.lastError).toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "refresh render failed",
    });
    expect(() => app.invalidate()).toThrowError(/SYTUI_APP_INVALID_STATE/);
  });

  it("runs lifecycle cleanup once for explicit low-level disposal", async () => {
    const fixtureState = fixture();
    const beforeStarted = Promise.withResolvers<void>();
    const beforeGate = Promise.withResolvers<void>();
    const order: string[] = [];
    let disposeCalls = 0;
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => "state",
      render: (state) => state,
      subscribe: () => () => {
        order.push("unsubscribe");
      },
      dispose: () => {
        disposeCalls += 1;
        order.push("dispose");
      },
    };
    const app = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      beforeSourceCleanup: async () => {
        order.push("before");
        beforeStarted.resolve();
        await beforeGate.promise;
      },
      renderRoot: () => frame("1", "1   "),
    });

    app.dispose();
    app.dispose();
    await beforeStarted.promise;
    expect(order).toEqual(["before"]);
    beforeGate.resolve();
    for (let index = 0; index < 4; index += 1) await Promise.resolve();
    expect(order).toEqual(["before", "unsubscribe", "dispose"]);
    expect(disposeCalls).toBe(1);
    expect(() => app.start()).toThrowError(/SYTUI_APP_INVALID_STATE/);
  });

  it("preserves the primary failure when lifecycle and source cleanup both fail", async () => {
    const fixtureState = fixture();
    const beforeFailure = new Error("interaction lifecycle cleanup failed");
    const sourceFailure = new Error("source cleanup failed");
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => "broken",
      render: (state) => state,
      subscribe: () => () => undefined,
      dispose: () => {
        throw sourceFailure;
      },
    };
    const app = createTerminalAppFacade({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      beforeSourceCleanup: () => {
        throw beforeFailure;
      },
      renderRoot: () => {
        throw new Error("initial render failed");
      },
    });

    const failure = await app.start().then(
      () => new Error("expected start failure"),
      (cause: unknown) => cause,
    );
    const combined = requireAggregateFailure(failure, "expected combined start failure");
    expect(combined.errors[0]).toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "initial render failed",
    });
    const cleanup = requireAggregateFailure(
      combined.errors[1],
      "expected combined cleanup failure",
    );
    expect(cleanup.errors).toContain(beforeFailure);
    expect(cleanup.errors).toContain(sourceFailure);
  });

  it("preserves the start failure when source cleanup also fails", async () => {
    const fixtureState = fixture();
    const listeners = new Set<() => void>();
    const cleanupFailure = new Error("source cleanup failed");
    const source: TerminalFrameSource<string, string> = {
      getSnapshot: () => "broken",
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
          throw cleanupFailure;
        };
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
    expect(listeners).toHaveLength(0);
    expect(fixtureState.closeCalls).toHaveLength(1);
  });
});
