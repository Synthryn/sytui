import { getEventListeners } from "node:events";
import { setImmediate as drainMicrotasks } from "node:timers/promises";
import { attachNativeDispatchGuard } from "../../src/host/interaction-native-dispatch.ts";
import type { InputInteractionLifecycle } from "../../src/host/interaction-handlers.ts";
import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { type InteractionResult } from "../../src/core/interaction-shared.ts";
import { getRenderPublicationControl } from "../../src/host/render-publication-control.ts";
import {
  InputInteractionHost,
  type InputInteractionAsyncTextHandler,
} from "../../src/host/interaction-host.ts";
import type { InputMouseEvent, InputEvent, InputTextEvent } from "../../src/host/input-types.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";

function text(
  composition: NonNullable<InputTextEvent["composition"]>,
  routeGeneration = "0",
): InputTextEvent {
  return {
    type: "text",
    text: composition === "start" ? "かな" : "完了",
    composition,
    routeGeneration,
  };
}

function pointerPress(routeGeneration = "0"): InputMouseEvent {
  return {
    type: "mouse",
    action: "press",
    button: "primary",
    column: 3,
    row: 1,
    delta: 0,
    modifiers: [],
    routeGeneration,
  };
}

function control(routeGeneration: string): InputEvent {
  return {
    type: "control",
    kind: "c0",
    command: "route-replaced",
    recognized: false,
    routeGeneration,
  };
}

function fixture(
  onTextAsync: InputInteractionAsyncTextHandler,
  lifecycle?: InputInteractionLifecycle,
) {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  for (const nodeId of [1n, 2n]) {
    expect(
      dispatcher.registerTarget({
        nodeId,
        parentId: null,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      }),
    ).toMatchObject({ ok: true });
  }
  expect(focus.registerScope({ id: "main", nodeIds: [1n, 2n] })).toMatchObject({ ok: true });
  expect(focus.focus(1n)).toMatchObject({ ok: true });
  expect(
    hitTester.replace([
      {
        targetId: 2n,
        ownerId: 2n,
        rect: { column: 2, row: 0, width: 4, height: 3 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]),
  ).toMatchObject({ ok: true });
  return {
    focus,
    host: new InputInteractionHost(
      omitUndefined({
        commands,
        dispatcher,
        focus,
        hitTester,
        onTextAsync,
        lifecycle,
      }),
    ),
  };
}

function compositionHandler(
  started: PromiseWithResolvers<void>,
  release: PromiseWithResolvers<void>,
  phases: string[],
): InputInteractionAsyncTextHandler {
  return async (event) => {
    phases.push(event.composition ?? "text");
    if (event.composition === "start") {
      started.resolve(undefined);
      await release.promise;
    }
    return true;
  };
}

interface SerializedHandlerState {
  active: number;
  maximumActive: number;
}

function serializedHandler(
  started: PromiseWithResolvers<void>,
  release: PromiseWithResolvers<void>,
  phases: string[],
  state: SerializedHandlerState,
): InputInteractionAsyncTextHandler {
  return async (event) => {
    state.active += 1;
    state.maximumActive = Math.max(state.maximumActive, state.active);
    phases.push(event.composition ?? event.text);
    if (event.composition === "start") {
      started.resolve(undefined);
      await release.promise;
    }
    state.active -= 1;
    return true;
  };
}

function closePointerHandler(
  compositionStarted: PromiseWithResolvers<void>,
  compositionRelease: PromiseWithResolvers<void>,
  phases: string[],
): InputInteractionAsyncTextHandler {
  return async (event) => {
    phases.push(event.composition ?? event.text);
    if (event.composition === "start") return true;
    if (event.composition === "cancel") {
      compositionStarted.resolve(undefined);
      await compositionRelease.promise;
    }
    return true;
  };
}

function holdOldText(
  started: PromiseWithResolvers<void>,
  release: PromiseWithResolvers<void>,
  calls: string[],
): InputInteractionAsyncTextHandler {
  return async (event) => {
    calls.push(event.text);
    if (event.text === "old") {
      started.resolve(undefined);
      await release.promise;
    }
    return true;
  };
}

function nativeGuardFor(current: () => boolean): () => InteractionResult<boolean> {
  return () =>
    current()
      ? { ok: true, value: true }
      : {
          ok: false,
          error: {
            code: "interaction-event-failed",
            operation: "test.native",
            expected: ["current native authority"],
            received: ["stale native authority"],
            remedy: "discard stale input",
            severity: "error",
            redacted: true,
          },
        };
}

describe("SyTUI async interaction serialization", () => {
  it("rejects synchronous input while an async dispatch owns host state", async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const phases: string[] = [];
    const { focus, host } = fixture(compositionHandler(started, release, phases));

    const composition = host.dispatchAsync(text("start"));
    await started.promise;

    expect(host.dispatch({ type: "focus", focused: false, routeGeneration: "0" })).toMatchObject({
      ok: false,
      error: {
        code: "interaction-event-failed",
        operation: "interaction.dispatch",
        received: ["an asynchronous interaction dispatch is in progress"],
      },
    });
    expect(host.dispatchBatch([pointerPress(), control("next")])).toMatchObject([
      { ok: false, error: { code: "interaction-event-failed" } },
      { ok: false, error: { code: "interaction-event-failed" } },
    ]);
    expect(focus.state.focusedNodeId).toBe(1n);
    expect(phases).toEqual(["start"]);

    release.resolve(undefined);
    await expect(composition).resolves.toMatchObject({ ok: true });
    expect(host.dispatch(control("0"))).toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(1n);
  });

  it("holds the async lock across every event in a batch", async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const phases: string[] = [];
    const { focus, host } = fixture(compositionHandler(started, release, phases));

    const batch = host.dispatchBatchAsync([text("start"), text("end")]);
    await started.promise;
    const pointer = host.dispatchAsync(pointerPress());
    let pointerSettled = false;
    void pointer.then(() => (pointerSettled = true));
    await drainMicrotasks();
    expect(pointerSettled).toBe(false);
    expect(phases).toEqual(["start"]);

    release.resolve(undefined);
    await expect(batch).resolves.toHaveLength(2);
    expect(phases).toEqual(["start", "end"]);
    await expect(pointer).resolves.toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(2n);
  });

  it("cancels queued dispatch admission when the interaction host closes", async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const phases: string[] = [];
    const { host } = fixture(compositionHandler(started, release, phases));

    const first = host.dispatchAsync(text("start"));
    await started.promise;
    const second = host.dispatchAsync(text("update"));
    const close = host.close();
    expect(host.close()).toBe(close);

    let closed = false;
    void close.then(() => (closed = true));
    await expect(second).resolves.toMatchObject({
      ok: true,
      value: { route: "ignored", handled: false },
    });
    expect(phases).toEqual(["start"]);

    await expect(first).resolves.toMatchObject({ ok: false });
    await drainMicrotasks();
    expect(closed).toBe(false);
    release.resolve(undefined);
    await expect(close).resolves.toBeUndefined();
    expect(phases).toEqual(["start"]);
    expect(
      host.dispatch({
        type: "control",
        kind: "c0",
        command: "late",
        recognized: false,
        routeGeneration: "0",
      }),
    ).toMatchObject({
      ok: false,
      error: { code: "interaction-event-failed", redacted: true },
    });
  });

  it("keeps a dispatch submitted after cancellation behind the active callback", async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const phases: string[] = [];
    const state: SerializedHandlerState = { active: 0, maximumActive: 0 };
    const { host } = fixture(serializedHandler(started, release, phases, state));

    const first = host.dispatchAsync(text("start"));
    await started.promise;
    const cancelled = host.dispatchAsync(text("update"));
    await host.cancelPendingDispatches();
    const followup = host.dispatchAsync({
      type: "text",
      text: "followup",
      routeGeneration: "0",
    });
    let followupSettled = false;
    void followup.then(() => (followupSettled = true));
    await drainMicrotasks();
    expect(followupSettled).toBe(false);

    release.resolve(undefined);
    await expect(first).resolves.toMatchObject({ ok: true, value: { route: "text" } });
    await expect(cancelled).resolves.toMatchObject({
      ok: true,
      value: { route: "ignored", handled: false },
    });
    await expect(followup).resolves.toMatchObject({ ok: true, value: { route: "text" } });
    expect(phases).toEqual(["start", "followup"]);
    expect(state.maximumActive).toBe(1);
  });

  it("does not focus a pointer target after an awaited cancellation observes close", async () => {
    const compositionStarted = Promise.withResolvers<void>();
    const compositionRelease = Promise.withResolvers<void>();
    const phases: string[] = [];
    const { focus, host } = fixture(
      closePointerHandler(compositionStarted, compositionRelease, phases),
    );

    await expect(host.dispatchAsync(text("start"))).resolves.toMatchObject({ ok: true });
    const pointer = host.dispatchAsync(pointerPress());
    await compositionStarted.promise;
    expect(focus.state.focusedNodeId).toBe(1n);

    const beforeClose = host.snapshot;
    const closing = host.close();
    let closed = false;
    void closing.then(() => (closed = true));
    await expect(pointer).resolves.toMatchObject({
      ok: true,
      value: { route: "pointer", handled: false },
    });
    await drainMicrotasks();
    expect(closed).toBe(false);
    compositionRelease.resolve(undefined);
    await expect(closing).resolves.toBeUndefined();

    expect(host.snapshot).toEqual(beforeClose);
    expect(focus.state.focusedNodeId).toBe(1n);
    expect(phases).toEqual(["start", "cancel"]);
  });

  it("passes the inherited lifecycle signal identity to async callbacks", async () => {
    const controller = new AbortController();
    const lifecycle: InputInteractionLifecycle = {
      signal: controller.signal,
      beginCallback: () => () => undefined,
    };
    let callbackSignal: AbortSignal | undefined;
    const inheritedHost = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      lifecycle,
      onTextAsync: (_event, context) => {
        callbackSignal = context?.signal;
        return true;
      },
    });

    await expect(inheritedHost.dispatchAsync(text("update"))).resolves.toMatchObject({ ok: true });
    expect(callbackSignal).toBe(lifecycle.signal);
  });

  it("releases borrowed abort relays per host without retiring the shared signal", async () => {
    const controller = new AbortController();
    const lifecycle: InputInteractionLifecycle = {
      signal: controller.signal,
      beginCallback: () => () => undefined,
    };
    const callbacks: (AbortSignal | undefined)[] = [];
    const handler: InputInteractionAsyncTextHandler = (_event, context) => {
      callbacks.push(context?.signal);
      return true;
    };
    const baseline = getEventListeners(controller.signal, "abort").length;
    const closed = fixture(handler, lifecycle).host;
    const quarantined = fixture(handler, lifecycle).host;
    const live = fixture(handler, lifecycle).host;
    const event: InputTextEvent = { type: "text", text: "live", routeGeneration: "0" };
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(baseline + 3);

    await closed.close();
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(baseline + 2);
    expect(controller.signal.aborted).toBe(false);
    await getRenderPublicationControl(quarantined).quarantine();
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(baseline + 1);
    expect(controller.signal.aborted).toBe(false);
    await expect(quarantined.dispatchAsync(event)).resolves.toMatchObject({ ok: false });
    await expect(live.dispatchAsync(event)).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(callbacks).toEqual([controller.signal]);

    controller.abort();
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(baseline);
    await expect(live.dispatchAsync(event)).resolves.toMatchObject({
      ok: true,
      value: { handled: false },
    });
    const alreadyAborted = fixture(handler, lifecycle).host;
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(baseline);
    await expect(alreadyAborted.dispatchAsync(event)).resolves.toMatchObject({
      ok: true,
      value: { handled: false },
    });
    expect(callbacks).toEqual([controller.signal]);
    await Promise.all([quarantined.close(), live.close(), alreadyAborted.close()]);
  });

  it("serializes composition and pointer focus across an awaited handler", async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const phases: string[] = [];
    const { focus, host } = fixture(compositionHandler(started, release, phases));

    const composition = host.dispatchAsync(text("start"));
    await started.promise;
    const pointer = host.dispatchAsync(pointerPress());

    let pointerSettled = false;
    void pointer.then(() => (pointerSettled = true));
    await drainMicrotasks();
    expect(pointerSettled).toBe(false);
    expect(focus.state.focusedNodeId).toBe(1n);

    release.resolve(undefined);
    await expect(composition).resolves.toMatchObject({ ok: true });
    await expect(pointer).resolves.toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(2n);
    expect(phases).toEqual(["start", "cancel"]);
  });

  it("commits a route replacement only after an in-flight composition settles", async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const phases: string[] = [];
    const { host } = fixture(compositionHandler(started, release, phases));

    const composition = host.dispatchAsync(text("start"));
    await started.promise;
    const replacement = host.dispatchAsync(control("next"));
    await drainMicrotasks();
    expect(phases).toEqual(["start"]);

    release.resolve(undefined);
    await expect(composition).resolves.toMatchObject({ ok: true });
    await expect(replacement).resolves.toMatchObject({ ok: true });
    expect(phases).toEqual(["start", "cancel"]);

    await expect(host.dispatchAsync(text("update", "next"))).resolves.toMatchObject({
      ok: true,
      value: { handled: false },
    });
    expect(phases).toEqual(["start", "cancel"]);
  });

  it("cancels composition before a concurrently queued suspend", async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const phases: string[] = [];
    const { host } = fixture(compositionHandler(started, release, phases));

    const composition = host.dispatchAsync(text("start"));
    await started.promise;
    const suspend = host.dispatchAsync({
      type: "signal",
      signal: "suspend",
      routeGeneration: "0",
    });
    await drainMicrotasks();
    expect(phases).toEqual(["start"]);

    release.resolve(undefined);
    await expect(composition).resolves.toMatchObject({ ok: true });
    await expect(suspend).resolves.toMatchObject({ ok: true });
    expect(phases).toEqual(["start", "cancel"]);
    await expect(host.dispatchAsync(text("update"))).resolves.toMatchObject({
      ok: true,
      value: { handled: false },
    });
    expect(phases).toEqual(["start", "cancel"]);
  });
  it("rejects a callback's self-queue wait without blocking independent hosts", async () => {
    const independent = fixture(() => Promise.resolve(true));
    let host: InputInteractionHost;
    ({ host } = fixture(async () => {
      await expect(
        host.dispatchAsync({ type: "text", text: "nested", routeGeneration: "0" }),
      ).rejects.toMatchObject({ code: "SYTUI_REENTRANT_QUEUE_WAIT" });
      return (
        await independent.host.dispatchAsync({ type: "text", text: "other", routeGeneration: "0" })
      ).ok;
    }));
    await expect(
      host.dispatchAsync({ type: "text", text: "first", routeGeneration: "0" }),
    ).resolves.toMatchObject({ ok: true });
    await host.close();
    await independent.host.close();
  });
  it("keeps the actual callback lease and close join until an aborted handler really settles", async () => {
    const started = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const lateFailure = new Error("late handler failure");
    let leases = 0,
      releases = 0,
      closed = false;
    const lifecycle: InputInteractionLifecycle = {
      signal: new AbortController().signal,
      beginCallback: () => {
        leases += 1;
        return () => {
          releases += 1;
        };
      },
    };
    const { host } = fixture(async () => {
      started.resolve(undefined);
      await release.promise;
      throw lateFailure;
    }, lifecycle);
    const dispatch = host.dispatchAsync({ type: "text", text: "held", routeGeneration: "0" });
    await started.promise;
    const close = host.close();
    const observedClose = close.then(
      () => {
        closed = true;
        return undefined;
      },
      (cause: unknown) => {
        closed = true;
        throw cause;
      },
    );
    await expect(dispatch).resolves.toMatchObject({ ok: false });
    await drainMicrotasks();
    expect({ leases, releases, closed }).toEqual({ leases: 1, releases: 0, closed: false });
    release.resolve(undefined);
    await expect(observedClose).rejects.toMatchObject({ errors: [lateFailure] });
    expect({ leases, releases }).toEqual({ leases: 1, releases: 1 });
  });

  it("does not advance new ordinary input past actual work during reusable queue cancellation", async () => {
    const started = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const calls: string[] = [];
    const { host } = fixture(holdOldText(started, release, calls));
    const old = host.dispatchAsync({ type: "text", text: "old", routeGeneration: "0" });
    await started.promise;
    await host.cancelPendingDispatches();
    const current = host.dispatchAsync({ type: "text", text: "new", routeGeneration: "0" });
    await drainMicrotasks();
    expect(calls).toEqual(["old"]);
    release.resolve(undefined);
    await old;
    await current;
    expect(calls).toEqual(["old", "new"]);
    await host.close();
  });
  it("queues asynchronous input behind publication finalization without admitting synchronous input", async () => {
    const calls: string[] = [];
    const { host } = fixture((event) => {
      calls.push(event.text);
      return true;
    });
    const publication = getRenderPublicationControl(host);
    publication.setFinalizing(true);
    const event: InputTextEvent = { type: "text", text: "single", routeGeneration: "0" };
    const single = host.dispatchAsync(event);
    const batch = host.dispatchBatchAsync([{ ...event, text: "batch" }]);
    expect(host.dispatch(event)).toMatchObject({ ok: false });
    await drainMicrotasks();
    expect(calls).toEqual([]);
    publication.setFinalizing(false);
    await expect(single).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await expect(batch).resolves.toMatchObject([{ ok: true, value: { handled: true } }]);
    expect(calls).toEqual(["single", "batch"]);
    await host.close();
  });

  it("keeps native-wrapper ownership host-private when two hosts share one public lifecycle", async () => {
    const source = new AbortController(),
      entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    let active = 0,
      closed = false;
    const lifecycle: InputInteractionLifecycle = {
      signal: source.signal,
      beginCallback: () => {
        active += 1;
        return () => {
          active -= 1;
        };
      },
    };
    const other = fixture(() => true, lifecycle);
    let host: InputInteractionHost;
    ({ host } = fixture(async (_event, context) => {
      expect(context?.signal).toBe(source.signal);
      await expect(
        host.dispatchAsync({ type: "text", text: "nested", routeGeneration: "0" }),
      ).rejects.toMatchObject({ code: "SYTUI_REENTRANT_QUEUE_WAIT" });
      await expect(host.dispatchBatchAsync([])).rejects.toMatchObject({
        code: "SYTUI_REENTRANT_QUEUE_WAIT",
      });
      await expect(host.cancelPointerAsync()).rejects.toMatchObject({
        code: "SYTUI_REENTRANT_QUEUE_WAIT",
      });
      await expect(host.close()).rejects.toMatchObject({ code: "SYTUI_REENTRANT_QUEUE_WAIT" });
      await expect(
        other.host.dispatchAsync({ type: "text", text: "independent", routeGeneration: "0" }),
      ).resolves.toMatchObject({ ok: true });
      entered.resolve(undefined);
      await release.promise;
      return true;
    }, lifecycle));
    const event: InputTextEvent = { type: "text", text: "held", routeGeneration: "0" };
    attachNativeDispatchGuard(
      event,
      nativeGuardFor(() => true),
    );
    const response = host.dispatchAsync(event);
    await entered.promise;
    const close = host.close().finally(() => (closed = true));
    await expect(response).resolves.toMatchObject({ ok: false });
    await drainMicrotasks();
    expect({ active, closed, publicAborted: source.signal.aborted }).toEqual({
      active: 1,
      closed: false,
      publicAborted: false,
    });
    await expect(
      other.host.dispatchAsync({ type: "text", text: "still usable", routeGeneration: "0" }),
    ).resolves.toMatchObject({ ok: true });
    release.resolve(undefined);
    await close;
    expect(active).toBe(0);
    expect(source.signal.aborted).toBe(false);
    await other.host.close();
  });

  it("releases acquired native authority once when it becomes stale before callback entry", async () => {
    let current = true,
      acquired = 0,
      released = 0,
      called = 0;
    const lifecycle: InputInteractionLifecycle = {
      signal: new AbortController().signal,
      beginCallback: () => {
        acquired += 1;
        current = false;
        return () => {
          released += 1;
        };
      },
    };
    const { host } = fixture(() => {
      called += 1;
      return true;
    }, lifecycle);
    const event: InputTextEvent = { type: "text", text: "stale", routeGeneration: "0" };
    attachNativeDispatchGuard(
      event,
      nativeGuardFor(() => current),
    );
    await expect(host.dispatchAsync(event)).resolves.toMatchObject({
      ok: false,
      error: { operation: "test.native" },
    });
    expect({ acquired, released, called }).toEqual({ acquired: 1, released: 1, called: 0 });
    await host.close();
  });
});
