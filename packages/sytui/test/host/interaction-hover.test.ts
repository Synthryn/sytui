import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { getRenderPublicationControl } from "../../src/host/render-publication-control.ts";
import {
  InputInteractionHost,
  type InputInteractionHostOptions,
} from "../../src/host/interaction-host.ts";
import {
  type InputInteractionLifecycle,
  bindInteractionCallbackSignal,
  joinInteractionWork,
  runInputCallback,
  acknowledgeInteractionWorkFailure,
  getInteractionHandlerCause,
  handlerError,
} from "../../src/host/interaction-handlers.ts";
import type { HoverMotionQueue } from "../../src/host/interaction-mouse-model.ts";
import type { InputMouseEvent } from "../../src/host/input-types.ts";
import { omitUndefinedFor } from "../../src/runtime/optional.ts";

function mouse(action: InputMouseEvent["action"], column: number, row: number): InputMouseEvent {
  return Object.freeze({
    type: "mouse",
    action,
    button: action === "release" ? "none" : "primary",
    column,
    row,
    delta: 0,
    modifiers: Object.freeze([]),
    routeGeneration: "hover",
  });
}

interface HoverHandlers {
  readonly onTextAsync?: InputInteractionHostOptions["onTextAsync"];
  readonly onMouse?: (event: InputMouseEvent) => boolean | void;
  readonly onMouseAsync?: (
    event: InputMouseEvent,
    context?: { readonly signal: AbortSignal },
  ) => boolean | void | Promise<boolean | void>;
  readonly lifecycle?: InputInteractionLifecycle;
}

interface HoverLifecycleFixture {
  readonly controller: AbortController;
  readonly lifecycle: InputInteractionLifecycle;
  readonly state: { active: number };
}

function hoverLifecycle(): HoverLifecycleFixture {
  const controller = new AbortController();
  const state = { active: 0 };
  const lifecycle: InputInteractionLifecycle = {
    signal: controller.signal,
    beginCallback: () => {
      state.active += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        state.active -= 1;
      };
    },
  };
  return { controller, lifecycle, state };
}

function uninitializedMotionGate(): never {
  throw new Error("first pointer motion gate was not initialized");
}

function createHost(
  onCommand: (commandId: string) => void,
  handlers: HoverHandlers = {},
): InputInteractionHost {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  expect(
    dispatcher.registerTarget({
      nodeId: 2n,
      parentId: null,
      layer: "content",
      visible: true,
      pointerEvents: "auto",
      focusable: true,
      disabled: false,
    }),
  ).toMatchObject({ ok: true });
  expect(focus.registerScope({ id: "main", nodeIds: [2n] })).toMatchObject({ ok: true });
  expect(
    hitTester.replace([
      {
        targetId: 2n,
        ownerId: 2n,
        rect: { column: 2, row: 1, width: 8, height: 3 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]),
  ).toMatchObject({ ok: true });
  expect(
    commands.register({
      id: "canvas.drag",
      title: "drag canvas",
      source: "focused-component",
      targetId: 2n,
      pointerRoutes: [{ gesture: "drag", button: "primary" }],
    }),
  ).toMatchObject({ ok: true });
  return new InputInteractionHost(
    omitUndefinedFor<InputInteractionHostOptions>({
      commands,
      dispatcher,
      focus,
      hitTester,
      onCommand: (invocation) => {
        onCommand(invocation.commandId);
      },
      onTextAsync: handlers.onTextAsync,
      onMouse: handlers.onMouse,
      onMouseAsync: handlers.onMouseAsync,
      lifecycle: handlers.lifecycle,
    }),
  );
}

const HOVER_FAILURE = new Error("late hover failed");
const HOVER_RELEASE_FAILURE = new Error("hover release failed");

function failingReleaseLifecycle(
  source: HoverLifecycleFixture,
  failure: Error | null,
): InputInteractionLifecycle {
  if (failure === null) return source.lifecycle;
  return {
    signal: source.lifecycle.signal,
    beginCallback: () => {
      const finish = source.lifecycle.beginCallback();
      return () => {
        finish();
        throw failure;
      };
    },
  };
}

function reportedFailures(cause: unknown): readonly unknown[] {
  if (!(cause instanceof AggregateError)) return [cause];
  const errors: readonly unknown[] = cause.errors;
  return errors.flatMap(reportedFailures);
}

function callbackFailure(
  result: Awaited<ReturnType<InputInteractionHost["dispatchAsync"]>>,
): unknown {
  if (result.ok) throw new Error("expected callback failure delivery");
  return getInteractionHandlerCause(result.error) ?? result.error;
}

function nextHoverPromise(pending: Promise<void>[]): Promise<void> {
  const promise = pending.shift();
  if (promise === undefined) throw new Error("unexpected hover callback admission");
  return promise;
}

function discardHoverQueue(host: InputInteractionHost, clearPointer: boolean): void {
  if (!clearPointer) return;
  const cancelled = host.cancelPointer();
  if (!cancelled.ok) throw new Error(cancelled.error.code);
}

function conditionalReleaseFailure(
  source: HoverLifecycleFixture,
  fails: () => boolean,
  cause: Error,
): InputInteractionLifecycle {
  return {
    signal: source.lifecycle.signal,
    beginCallback: () => {
      const release = source.lifecycle.beginCallback();
      return () => {
        release();
        if (fails()) throw cause;
      };
    },
  };
}

function pendingSynchronousFailure(
  first: Promise<void>,
  entered: () => void,
  cause: Error,
  calls: number[],
): NonNullable<HoverHandlers["onMouseAsync"]> {
  return (event) => {
    calls.push(event.column);
    if (event.column === 3) return first;
    if (event.column === 4) {
      entered();
      throw cause;
    }
    return false;
  };
}

describe("SyTUI pointer hover host bridge", () => {
  it("hit-tests bare motion, reports owner transitions, and never arms drag", () => {
    const commands: string[] = [];
    const host = createHost((commandId) => commands.push(commandId));

    expect(host.dispatch(mouse("move", 3, 1))).toMatchObject({
      ok: true,
      value: {
        handled: true,
        pointer: { ownerId: 2n, targetId: 2n },
        targetId: 2n,
      },
    });
    expect(host.dispatch(mouse("move", 4, 1))).toMatchObject({
      ok: true,
      value: {
        handled: false,
        pointer: { ownerId: 2n, targetId: 2n },
        targetId: 2n,
      },
    });
    expect(host.dispatch(mouse("move", 20, 1))).toMatchObject({
      ok: true,
      value: {
        handled: true,
        pointer: { ownerId: null, targetId: null },
        targetId: null,
      },
    });
    expect(host.dispatch(mouse("move", 20, 1))).toMatchObject({
      ok: true,
      value: {
        handled: false,
        pointer: { ownerId: null, targetId: null },
        targetId: null,
      },
    });
    expect(commands).toEqual([]);
  });

  it("invokes sync and async fallback handlers after idle-motion hit testing", async () => {
    const syncEvents: InputMouseEvent[] = [];
    const syncHost = createHost(() => undefined, {
      onMouse: (event) => {
        syncEvents.push(event);
        return false;
      },
    });
    expect(syncHost.dispatch(mouse("move", 3, 1))).toMatchObject({
      ok: true,
      value: { handled: true, pointer: { ownerId: 2n } },
    });
    expect(syncHost.dispatch(mouse("move", 4, 1))).toMatchObject({
      ok: true,
      value: { handled: false, pointer: { ownerId: 2n } },
    });
    expect(syncEvents.map((event) => event.action)).toEqual(["move", "move"]);

    const asyncEvents: InputMouseEvent[] = [];
    const asyncHost = createHost(() => undefined, {
      onMouseAsync: (event) => {
        asyncEvents.push(event);
        return Promise.resolve(false);
      },
    });
    expect(await asyncHost.dispatchAsync(mouse("move", 3, 1))).toMatchObject({
      ok: true,
      value: { handled: true, pointer: { ownerId: 2n } },
    });
    expect(await asyncHost.dispatchAsync(mouse("move", 4, 1))).toMatchObject({
      ok: true,
      value: { handled: false, pointer: { ownerId: 2n } },
    });
    expect(asyncEvents.map((event) => event.action)).toEqual(["move", "move"]);
  });

  it("coalesces a raw motion flood behind one slow async callback", async () => {
    let releaseFirst: () => void = uninitializedMotionGate;
    const firstDone = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const events: InputMouseEvent[] = [];
    let callbackIndex = 0;
    const callbackGates: readonly [Promise<void>, Promise<void>, Promise<void>, Promise<void>] = [
      firstDone,
      Promise.resolve(),
      Promise.resolve(),
      Promise.resolve(),
    ];
    const host = createHost(() => undefined, {
      onMouseAsync: async (event) => {
        events.push(event);
        const gate = callbackGates[Math.min(callbackIndex, callbackGates.length - 1)];
        callbackIndex += 1;
        await gate;
        return false;
      },
    });

    const batch = host.dispatchBatchAsync([
      mouse("move", 3, 1),
      mouse("move", 4, 1),
      mouse("move", 5, 1),
      mouse("move", 6, 1),
    ]);
    await expect(batch).resolves.toHaveLength(4);
    expect(events.map(({ column }) => column)).toEqual([3]);

    releaseFirst();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(events.map(({ column }) => column)).toEqual([3, 6]);
  });

  it("cancels coalesced hover work at lifecycle abort without starting pending motion", async () => {
    const lifecycle = hoverLifecycle();
    let releaseFirst: (() => void) | undefined;
    const first = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const events: InputMouseEvent[] = [];
    const signals: AbortSignal[] = [];
    const missingContextSignal = new AbortController().signal;
    const callbackGates = [first, Promise.resolve()];
    const host = createHost(() => undefined, {
      lifecycle: lifecycle.lifecycle,
      onMouseAsync: async (event, context = { signal: missingContextSignal }) => {
        events.push(event);
        signals.push(context.signal);
        await callbackGates[events.length - 1];
        return false;
      },
    });

    await expect(host.dispatchAsync(mouse("move", 3, 1))).resolves.toMatchObject({ ok: true });
    await expect(host.dispatchAsync(mouse("move", 4, 1))).resolves.toMatchObject({ ok: true });
    expect(events.map(({ column }) => column)).toEqual([3]);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
    expect(lifecycle.state.active).toBe(1);

    lifecycle.controller.abort();
    expect(signals[0]?.aborted).toBe(true);
    expect(lifecycle.state.active).toBe(1);

    releaseFirst?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(events.map(({ column }) => column)).toEqual([3]);
    await host.close();
    expect(lifecycle.state.active).toBe(0);
    await expect(host.dispatchAsync(mouse("move", 5, 1))).resolves.toMatchObject({ ok: true });
    expect(events.map(({ column }) => column)).toEqual([3]);
  });
  it("holds a bare-hover lease through host-only close without aborting its public signal", async () => {
    const source = hoverLifecycle(),
      release = Promise.withResolvers<void>();
    const events: number[] = [],
      signals: (AbortSignal | undefined)[] = [];
    const host = createHost(() => undefined, {
      lifecycle: source.lifecycle,
      onMouseAsync: (event, context) => {
        events.push(event.column);
        signals.push(context?.signal);
        return release.promise;
      },
    });
    await host.dispatchAsync(mouse("move", 3, 1));
    await host.dispatchAsync(mouse("move", 4, 1));
    let closed = false;
    const close = host.close().finally(() => (closed = true));
    await expect(host.dispatchAsync(mouse("move", 5, 1))).resolves.toMatchObject({
      ok: true,
      value: { handled: false },
    });
    expect({
      closed,
      active: source.state.active,
      publicAborted: source.controller.signal.aborted,
    }).toEqual({ closed: false, active: 1, publicAborted: false });
    expect(signals).toEqual([source.controller.signal]);
    expect(events).toEqual([3]);
    release.resolve();
    await close;
    expect(source.state.active).toBe(0);
    expect(events).toEqual([3]);
  });

  it.each([
    ["handler", null, [HOVER_FAILURE]],
    ["handler and release", HOVER_RELEASE_FAILURE, [HOVER_FAILURE, HOVER_RELEASE_FAILURE]],
  ] as const)(
    "retains late hover %s failures through close",
    async (_name, releaseFailure, expected) => {
      const source = hoverLifecycle(),
        release = Promise.withResolvers<void>();
      const events: number[] = [];
      const host = createHost(() => undefined, {
        lifecycle: failingReleaseLifecycle(source, releaseFailure),
        onMouseAsync: async (event) => {
          events.push(event.column);
          await release.promise;
          throw HOVER_FAILURE;
        },
      });
      await host.dispatchAsync(mouse("move", 3, 1));
      await host.dispatchAsync(mouse("move", 4, 1));
      const closing = host.close();
      const failures = closing.then(
        () => [],
        (cause: unknown) => reportedFailures(cause),
      );
      expect(source.state.active).toBe(1);
      release.resolve();
      await expect(failures).resolves.toEqual(expect.arrayContaining([...expected]));
      expect(source.state.active).toBe(0);
      expect(events).toEqual([3]);
    },
  );

  it("preserves immediate handled values and errors from synchronous async-hover callbacks", async () => {
    const source = hoverLifecycle();
    const handled = createHost(() => undefined, {
      lifecycle: source.lifecycle,
      onMouseAsync: () => true,
    });
    await expect(handled.dispatchAsync(mouse("move", 20, 1))).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    const failed = createHost(() => undefined, {
      lifecycle: source.lifecycle,
      onMouseAsync: () => {
        throw new Error("sync hover failed");
      },
    });
    await expect(failed.dispatchAsync(mouse("move", 20, 1))).resolves.toMatchObject({
      ok: false,
      error: { operation: "interaction.input.mouse" },
    });
    expect(source.state.active).toBe(0);
    await handled.close();
    await failed.close();
  });
  it.each([
    ["close", false],
    ["pointer cancellation", true],
  ] as const)("retains an open-signal hover failure through %s", async (_name, clearPointer) => {
    const source = hoverLifecycle(),
      raw = Promise.withResolvers<void>();
    const cause = new Error("unobserved hover failed"),
      calls: number[] = [];
    const host = createHost(() => undefined, {
      lifecycle: source.lifecycle,
      onMouseAsync: (event) => {
        calls.push(event.column);
        return raw.promise;
      },
    });
    await host.dispatchAsync(mouse("move", 3, 1));
    await host.dispatchAsync(mouse("move", 4, 1));
    raw.reject(cause);
    await expect(joinInteractionWork(getRenderPublicationControl(host).callbackOwner)).rejects.toBe(
      cause,
    );
    expect(source.controller.signal.aborted).toBe(false);
    expect(calls).toEqual([3]);
    discardHoverQueue(host, clearPointer);
    const failures = host.close().then(
      () => [],
      (error: unknown) => reportedFailures(error),
    );
    await expect(failures).resolves.toContain(cause);
    expect(source.state.active).toBe(0);
  });

  it("reports actual failure before a coalesced consumer can observe its delayed response", async () => {
    const source = hoverLifecycle(),
      owner = new AbortController();
    const lifecycle = { ...source.lifecycle };
    bindInteractionCallbackSignal(lifecycle, owner.signal);
    const raw = Promise.withResolvers<void>(),
      observation = Promise.withResolvers<void>();
    const cause = new Error("raw failure precedes observation");
    let observed = false;
    const queue: HoverMotionQueue = {
      failure: null,
      pending: null,
      running: true,
      aborted: false,
      currentRelease: undefined,
      removeAbortListener: undefined,
    };
    const response = Promise.resolve(
      runInputCallback(() => raw.promise, lifecycle, {
        receipt: queue,
        park: (error) => {
          queue.failure ??= handlerError("mouse", error);
          queue.pending = null;
        },
      }),
    )
      .then(
        (value) => observation.promise.then(() => value),
        (error: unknown) =>
          observation.promise.then(() => {
            throw error;
          }),
      )
      .finally(() => (observed = true));
    const joined = joinInteractionWork(owner.signal);
    raw.reject(cause);
    await expect(joined).rejects.toBe(cause);
    expect([observed, owner.signal.aborted, source.controller.signal.aborted]).toEqual([
      false,
      false,
      false,
    ]);
    observation.resolve();
    await expect(response).rejects.toBe(cause);
    acknowledgeInteractionWorkFailure(owner.signal, queue);
    await expect(joinInteractionWork(owner.signal)).resolves.toBeUndefined();
    expect(source.state.active).toBe(0);
  });

  it("acknowledges only delivered hover errors and permits a new episode using the same cause", async () => {
    const source = hoverLifecycle(),
      first = Promise.withResolvers<void>(),
      second = Promise.withResolvers<void>();
    const pending = [first.promise, second.promise],
      calls: number[] = [];
    const cause = new Error("reused hover cause");
    const host = createHost(() => undefined, {
      lifecycle: source.lifecycle,
      onMouseAsync: (event) => {
        calls.push(event.column);
        return nextHoverPromise(pending);
      },
    });
    const owner = getRenderPublicationControl(host).callbackOwner;
    await host.dispatchAsync(mouse("move", 3, 1));
    await host.dispatchAsync(mouse("move", 4, 1));
    first.reject(cause);
    await expect(joinInteractionWork(owner)).rejects.toBe(cause);
    expect(calls).toEqual([3]);
    expect(callbackFailure(await host.dispatchAsync(mouse("move", 5, 1)))).toBe(cause);
    await expect(joinInteractionWork(owner)).resolves.toBeUndefined();
    await host.dispatchAsync(mouse("move", 6, 1));
    second.reject(cause);
    await expect(joinInteractionWork(owner)).rejects.toBe(cause);
    expect(callbackFailure(await host.dispatchAsync(mouse("move", 7, 1)))).toBe(cause);
    await expect(host.close()).resolves.toBeUndefined();
    expect(calls).toEqual([3, 6]);
  });

  it("does not acknowledge a durable cleanup failure when the hover receipt has the same cause", async () => {
    const source = hoverLifecycle(),
      raw = Promise.withResolvers<void>();
    const cause = new Error("shared work and cleanup cause");
    let releaseFails = false;
    const host = createHost(() => undefined, {
      lifecycle: conditionalReleaseFailure(source, () => releaseFails, cause),
      onMouseAsync: () => raw.promise,
      onTextAsync: () => true,
    });
    const owner = getRenderPublicationControl(host).callbackOwner;
    await host.dispatchAsync(mouse("move", 3, 1));
    raw.reject(cause);
    await expect(joinInteractionWork(owner)).rejects.toBe(cause);
    releaseFails = true;
    const cleanup = await host.dispatchAsync({
      type: "text",
      text: "cleanup",
      composition: "start",
      routeGeneration: "hover",
    });
    expect(reportedFailures(callbackFailure(cleanup))).toContain(cause);
    releaseFails = false;
    expect(callbackFailure(await host.dispatchAsync(mouse("move", 4, 1)))).toBe(cause);
    await expect(joinInteractionWork(owner)).rejects.toBe(cause);
    await expect(
      host.close().then(
        () => [],
        (error: unknown) => reportedFailures(error),
      ),
    ).resolves.toContain(cause);
  });

  it("keeps already delivered hover release cleanup independently reportable", async () => {
    const source = hoverLifecycle(),
      raw = Promise.withResolvers<void>();
    const host = createHost(() => undefined, {
      lifecycle: failingReleaseLifecycle(source, HOVER_RELEASE_FAILURE),
      onMouseAsync: () => raw.promise,
    });
    const owner = getRenderPublicationControl(host).callbackOwner;
    await host.dispatchAsync(mouse("move", 3, 1));
    raw.reject(HOVER_FAILURE);
    await expect(joinInteractionWork(owner)).rejects.toBeInstanceOf(AggregateError);
    const observed = reportedFailures(
      callbackFailure(await host.dispatchAsync(mouse("move", 4, 1))),
    );
    expect(observed).toEqual(expect.arrayContaining([HOVER_FAILURE, HOVER_RELEASE_FAILURE]));
    await expect(
      host.close().then(
        () => [],
        (error: unknown) => reportedFailures(error),
      ),
    ).resolves.toEqual(expect.arrayContaining([HOVER_FAILURE, HOVER_RELEASE_FAILURE]));
  });

  it("delivers a synchronous pending failure instead of retiring its only error receipt", async () => {
    const source = hoverLifecycle(),
      first = Promise.withResolvers<void>(),
      pendingEntered = Promise.withResolvers<void>();
    const cause = new Error("pending hover failed"),
      calls: number[] = [];
    const host = createHost(() => undefined, {
      lifecycle: source.lifecycle,
      onMouseAsync: pendingSynchronousFailure(
        first.promise,
        () => pendingEntered.resolve(),
        cause,
        calls,
      ),
    });
    await host.dispatchAsync(mouse("move", 3, 1));
    await host.dispatchAsync(mouse("move", 4, 1));
    first.resolve();
    await pendingEntered.promise;
    await expect(joinInteractionWork(getRenderPublicationControl(host).callbackOwner)).rejects.toBe(
      cause,
    );
    expect(callbackFailure(await host.dispatchAsync(mouse("move", 5, 1)))).toBe(cause);
    await expect(host.dispatchAsync(mouse("move", 6, 1))).resolves.toMatchObject({ ok: true });
    await expect(host.close()).resolves.toBeUndefined();
    expect(calls).toEqual([3, 4, 6]);
  });
});
