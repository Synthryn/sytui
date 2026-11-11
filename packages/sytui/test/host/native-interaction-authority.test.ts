import { continuePointerDispatch } from "../../src/host/interaction-pointer-continuation.ts";
import { ASYNC_INTERACTION_ABORTED } from "../../src/host/interaction-lifecycle.ts";
import { attachNativeDispatchGuard } from "../../src/host/interaction-native-dispatch.ts";
import { describe, expect, it, vi } from "vitest";
import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  type InteractionResult,
} from "../../src/core/index.ts";
import {
  InputInteractionHost,
  NativeInteractionRouteBridge,
  type InputInteractionHostOptions,
  type InputInteractionArtifactSnapshot,
  type InputParserEvent,
  type InputInteractionReceipt,
  type SemanticEventBatch,
} from "../../src/host/index.ts";
import {
  NativeInputRouteCancellation,
  attachNativeBatchRouteCancellation,
  attachNativeRecordRouteCancellation,
} from "../../src/host/native-input-private.ts";
import {
  artifacts,
  evidence,
  identity,
  keyEvent,
  nativeHitTest,
  nativeInputAdmission,
  nativeInputRecord,
  pointerEvent,
} from "./native-interaction-fixtures.ts";

function requiredReceipt(
  result: InteractionResult<InputInteractionReceipt | null> | undefined,
): InputInteractionReceipt {
  if (result === undefined || !result.ok || result.value === null)
    throw new Error("first focus receipt missing");
  return result.value;
}

function noPublication(): void {
  return undefined;
}

type Delivery = "semantic" | "records";
type Input = "key" | "pointer";
type Invalidation = "publish" | "cancel" | "route" | "close";
type InteractionTestHost = ReturnType<typeof authorityFixture>["host"];

const hostRevocationCases = [
  {
    invalidation: "generation",
    revoke: (host: InteractionTestHost) => host.cancelPendingDispatches(),
  },
  { invalidation: "lifecycle", revoke: (host: InteractionTestHost) => host.close() },
] as const;

function authorityFixture(
  options: Partial<InputInteractionHostOptions> = {},
  initialArtifacts: InputInteractionArtifactSnapshot = artifacts(),
) {
  const seen: string[] = [];
  const registrySeen: string[] = [];
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher,
    focus,
    hitTester,
    onKeyAsync: () => {
      seen.push("key");
      return true;
    },
    onMouseAsync: () => {
      seen.push("mouse");
      return true;
    },
    onCommandAsync: () => {
      seen.push("command");
    },
    ...options,
  });
  if (!host.replaceArtifacts(initialArtifacts).ok) throw new Error("artifact publication failed");
  const bridge = new NativeInteractionRouteBridge({
    interaction: host,
    sessionGeneration: 1n,
    routeGeneration: "native-1",
  });
  if (!bridge.publish(evidence()).ok) throw new Error("native publication failed");
  for (const target of [1n, 2n]) {
    if (
      !dispatcher.addListener(target, "target", () => {
        registrySeen.push("registry");
      }).ok
    )
      throw new Error("registry listener missing");
  }
  const cancellation = new NativeInputRouteCancellation();
  const publish = (): void => {
    const next = evidence();
    if (!bridge.publish({ ...next, commit: { ...next.commit, transaction: "2" } }).ok)
      throw new Error("superseding publication failed");
  };
  return {
    host,
    bridge,
    focus,
    hitTester,
    cancellation,
    seen,
    registrySeen,
    dispatcher,
    publish,
    invalidate: (change: Invalidation) => {
      switch (change) {
        case "publish":
          publish();
          break;
        case "cancel":
          cancellation.cancel();
          break;
        case "route":
          bridge.setRouteGeneration("native-2");
          break;
        case "close":
          bridge.close();
          break;
      }
    },
    enqueue: (delivery: Delivery, input: Input) => {
      if (delivery === "semantic") {
        const event =
          input === "key" ? { ...keyEvent(null, "a"), text: "a" } : pointerEvent(1n, "press", 3);
        const batch: SemanticEventBatch = { revision: { major: 0, minor: 1 }, events: [event] };
        attachNativeBatchRouteCancellation(batch, cancellation);
        return bridge.dispatchBatchAsync(batch, [nativeInputAdmission(1)]);
      }
      const record =
        input === "key"
          ? nativeInputRecord(1, {
              type: "key",
              key: "a",
              text: "a",
              modifiers: [],
              eventType: "press",
              routeGeneration: "native-1",
            })
          : nativeInputRecord(
              1,
              {
                type: "mouse",
                action: "press",
                button: "primary",
                column: 2,
                row: 2,
                delta: 0,
                modifiers: [],
                pointerId: 1,
                routeGeneration: "native-1",
              },
              nativeHitTest(2n, 1),
            );
      attachNativeRecordRouteCancellation(record, cancellation);
      return bridge.dispatchInputRecordsBatchAsync([record], [nativeInputAdmission(1)]);
    },
  };
}

function cancellationListener(
  called: string[],
  label: string,
  onCancellation: () => void = noPublication,
): Parameters<EventDispatcher["addListener"]>[2] {
  return (event) => {
    if (event.input.kind === "pointer" && event.input.phase === "cancel") {
      called.push(label);
      onCancellation();
    }
  };
}

function cancellationInput(
  fixture: ReturnType<typeof authorityFixture>,
  delivery: "native-focus" | "native-signal",
) {
  return delivery === "native-focus"
    ? fixture.bridge.dispatchBatchAsync(
        {
          revision: { major: 0, minor: 1 },
          events: [{ kind: "focus", sequence: 1n, target: identity(2n), focused: true }],
        },
        [nativeInputAdmission(1)],
      )
    : fixture.bridge.dispatchInputRecordsBatchAsync(
        [nativeInputRecord(1, { type: "signal", signal: "suspend", routeGeneration: "native-1" })],
        [nativeInputAdmission(1)],
      );
}

function listenerInput(
  fixture: ReturnType<typeof authorityFixture>,
  delivery: Delivery,
  input: Input,
) {
  if (delivery === "semantic")
    return fixture.bridge.dispatchBatchAsync(
      {
        revision: { major: 0, minor: 1 },
        events: [input === "key" ? keyEvent(1n, "Enter") : pointerEvent(1n, "press", 3)],
      },
      [nativeInputAdmission(1)],
    );
  const record =
    input === "key"
      ? nativeInputRecord(1, {
          type: "key",
          key: "Enter",
          modifiers: [],
          routeGeneration: "native-1",
        })
      : nativeInputRecord(
          1,
          {
            type: "mouse",
            action: "press",
            button: "primary",
            column: 3,
            row: 2,
            delta: 0,
            modifiers: [],
            pointerId: 1,
            routeGeneration: "native-1",
          },
          {
            ...nativeHitTest(1n, 1),
            column: 3,
            visibleRect: { column: 1, row: 1, width: 5, height: 3 },
          },
        );
  return fixture.bridge.dispatchInputRecordsBatchAsync([record], [nativeInputAdmission(1)]);
}

function completionInput(
  fixture: ReturnType<typeof authorityFixture>,
  type: "text" | "composition",
) {
  const event: InputParserEvent =
    type === "text"
      ? { type: "text", text: "ab", routeGeneration: "native-1" }
      : {
          type: "text",
          text: "ab",
          composition: "start",
          preedit: "ab",
          routeGeneration: "native-1",
        };
  return fixture.bridge.dispatchInputRecordsBatchAsync(
    [nativeInputRecord(1, event)],
    [nativeInputAdmission(1)],
  );
}

function compositionFixture() {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const fixture = authorityFixture({
    onCompositionAsync: (event) => {
      if (event.composition === "cancel") {
        entered.resolve();
        return release.promise;
      }
      return true;
    },
  });
  return { ...fixture, entered, release };
}

function pendingPointerFixture() {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const fixture = authorityFixture({
    onCommandAsync: (invocation) => {
      if (invocation.pointer?.phase === "cancel") {
        entered.resolve();
        return release.promise;
      }
    },
  });
  const current = artifacts();
  const next = {
    ...current,
    bindings: [
      ...current.bindings,
      {
        id: "drag",
        title: "drag",
        source: "focused-component" as const,
        targetId: 1n,
        pointerRoutes: [{ gesture: "drag" as const, button: "primary" as const }],
      },
    ],
  };
  if (!fixture.host.replaceArtifacts(next).ok) throw new Error("drag artifacts missing");
  return { ...fixture, entered, release };
}

function continuationFixture() {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const continued: string[] = [];
  const fixture = authorityFixture(
    {
      onMouseAsync: (event) => {
        if (event.action === "release") {
          entered.resolve();
          return release.promise;
        }
        return true;
      },
      onPointerContinuation: () => {
        continued.push("continuation");
        return true;
      },
    },
    { ...artifacts(), bindings: [] },
  );
  return { ...fixture, entered, release, continued };
}

const cases = (["semantic", "records"] as const).flatMap((delivery) =>
  (["key", "pointer"] as const).flatMap((input) =>
    (["publish", "cancel", "route", "close"] as const).map((change) => ({
      delivery,
      input,
      change,
    })),
  ),
);

describe("native interaction execution authority", () => {
  it.each(cases)(
    "rechecks $delivery $input after route synchronization on $change",
    async ({ delivery, input, change }) => {
      const fixture = authorityFixture();
      const hitTest = vi.spyOn(fixture.hitTester, "hitTest");
      const pending = fixture.enqueue(delivery, input);
      fixture.invalidate(change);
      try {
        const results = await pending;
        expect(fixture.seen).toEqual([]);
        expect(fixture.registrySeen).toEqual([]);
        expect(results[0]).toMatchObject({
          ok: false,
          error: { code: "interaction-target-invalid" },
        });
        expect(hitTest).not.toHaveBeenCalled();
      } finally {
        fixture.bridge.close();
        await fixture.host.close();
      }
    },
  );

  it.each([
    { delivery: "records", input: "key" },
    { delivery: "semantic", input: "key" },
    { delivery: "records", input: "pointer" },
    { delivery: "semantic", input: "pointer" },
  ] as const)(
    "fences each $delivery $input listener after an authorized listener publishes",
    async ({ delivery, input }) => {
      const fixture = authorityFixture();
      const called: string[] = [];
      expect(
        fixture.dispatcher.addListener(1n, "target", () => {
          called.push("first");
          fixture.publish();
        }).ok,
      ).toBe(true);
      expect(
        fixture.dispatcher.addListener(1n, "target", () => {
          called.push("stale-second");
        }).ok,
      ).toBe(true);
      const results = await listenerInput(fixture, delivery, input);
      expect(called).toEqual(["first"]);
      expect(results[0]).toMatchObject({
        ok: false,
        error: { code: "interaction-target-invalid" },
      });
      fixture.bridge.close();
      await fixture.host.close();
    },
  );

  it("emits native focus blur/focus transitions exactly once", async () => {
    const hooks: string[] = [];
    const fixture = authorityFixture(
      {},
      {
        ...artifacts(),
        lifecycleTargets: [
          {
            nodeId: 1n,
            metadata: {
              onBlur: () => {
                hooks.push("blur1");
              },
            },
          },
          {
            nodeId: 2n,
            metadata: {
              onFocus: () => {
                hooks.push("focus2");
              },
            },
          },
        ],
      },
    );
    expect(
      await fixture.bridge.dispatchBatchAsync(
        {
          revision: { major: 0, minor: 1 },
          events: [{ kind: "focus", sequence: 1n, target: identity(2n), focused: true }],
        },
        [nativeInputAdmission(1)],
      ),
    ).toMatchObject([{ ok: true, value: { targetId: 2n } }]);
    expect(hooks).toEqual(["blur1", "focus2"]);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it.each(["text", "composition"] as const)(
    "retains authorized $type completion after successor publication",
    async (type) => {
      const called: string[] = [];
      let publish = noPublication;
      const fixture = authorityFixture({
        onTextAsync: (event) => {
          called.push(event.text);
          publish();
          return true;
        },
      });
      publish = fixture.publish;
      const result = await completionInput(fixture, type);
      expect(called).toEqual(["ab"]);
      expect(result).toMatchObject([{ ok: true, value: { route: "text", handled: true } }]);
      fixture.bridge.close();
      await fixture.host.close();
    },
  );

  it("fences each cancellation listener without constraining publication cleanup", async () => {
    const fixture = pendingPointerFixture();
    expect(
      (
        await fixture.host.dispatchAsync({
          type: "mouse",
          action: "press",
          button: "primary",
          column: 1,
          row: 1,
          delta: 0,
          modifiers: [],
          pointerId: 1,
          routeGeneration: "native-1",
        })
      ).ok,
    ).toBe(true);
    const called: string[] = [];
    expect(
      fixture.dispatcher.addListener(1n, "target", () => {
        called.push("first");
        fixture.publish();
      }).ok,
    ).toBe(true);
    expect(
      fixture.dispatcher.addListener(1n, "target", () => {
        called.push("stale-second");
      }).ok,
    ).toBe(true);
    const record = nativeInputRecord(1, {
      type: "signal",
      signal: "suspend",
      routeGeneration: "native-1",
    });
    expect(
      await fixture.bridge.dispatchInputRecordsBatchAsync([record], [nativeInputAdmission(1)]),
    ).toMatchObject([{ ok: false, error: { code: "interaction-target-invalid" } }]);
    expect(called).toEqual(["first"]);
    fixture.release.resolve();
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("reauthorizes resize before its synchronous callback after pointer cancellation", async () => {
    const resized: string[] = [];
    const fixture = authorityFixture({
      onResize: () => {
        resized.push("resize");
      },
    });
    expect(
      (
        await fixture.host.dispatchAsync({
          type: "mouse",
          action: "press",
          button: "primary",
          column: 3,
          row: 2,
          delta: 0,
          modifiers: [],
          pointerId: 1,
          routeGeneration: "native-1",
        })
      ).ok,
    ).toBe(true);
    expect(fixture.dispatcher.addListener(1n, "target", fixture.publish).ok).toBe(true);
    const record = nativeInputRecord(1, {
      type: "resize",
      columns: 80,
      rows: 24,
      routeGeneration: "native-1",
    });
    expect(
      await fixture.bridge.dispatchInputRecordsBatchAsync([record], [nativeInputAdmission(1)]),
    ).toMatchObject([{ ok: false, error: { code: "interaction-target-invalid" } }]);
    expect(resized).toEqual([]);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("captures preparation ownership separately for queued admissions sharing an event", async () => {
    const fixture = authorityFixture();
    const event: InputParserEvent = { type: "focus", focused: true, routeGeneration: "native-1" };
    attachNativeDispatchGuard(
      event,
      () => ({ ok: true, value: true }),
      (context) => context.focusNode(1n),
    );
    const first = fixture.host.dispatchAsync(event);
    attachNativeDispatchGuard(
      event,
      () => ({ ok: true, value: true }),
      (context) => context.focusNode(2n),
    );
    const second = fixture.host.dispatchAsync(event);
    expect(await first).toMatchObject({ ok: true, value: { targetId: 1n } });
    expect(await second).toMatchObject({ ok: true, value: { targetId: 2n } });
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("does not reuse a semantic focus preparation for a later parser-record admission", async () => {
    const fixture = authorityFixture();
    const [first] = await fixture.bridge.dispatchBatchAsync(
      {
        revision: { major: 0, minor: 1 },
        events: [{ kind: "focus", sequence: 1n, target: identity(2n), focused: true }],
      },
      [nativeInputAdmission(1)],
    );
    const receipt = requiredReceipt(first);
    expect(fixture.host.focusNode(1n).ok).toBe(true);
    const reused = nativeInputRecord(2, receipt.event);
    expect(
      await fixture.bridge.dispatchInputRecordsBatchAsync([reused], [nativeInputAdmission(2)]),
    ).toMatchObject([{ ok: true, value: { targetId: 1n } }]);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("retains an authorized callback receipt when that callback publishes its successor", async () => {
    let publish = noPublication;
    const fixture = authorityFixture({
      onKeyAsync: () => {
        publish();
        return true;
      },
    });
    publish = fixture.publish;
    expect(await fixture.enqueue("records", "key")).toMatchObject([
      { ok: true, value: { handled: true, route: "keyboard" } },
    ]);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("keeps generation-only cancellation distinct from native authority failure", async () => {
    const fixture = authorityFixture();
    const pending = fixture.enqueue("records", "key");
    const closing = fixture.host.close();
    expect(await pending).toMatchObject([
      { ok: true, value: { route: "ignored", handled: false } },
    ]);
    expect(fixture.seen).toEqual([]);
    await closing;
    fixture.bridge.close();
  });

  it("prepares the captured native focus once, only after synchronization", async () => {
    const fixture = authorityFixture();
    const focus = vi.spyOn(fixture.focus, "focus");
    const pending = fixture.bridge.dispatchBatchAsync(
      {
        revision: { major: 0, minor: 1 },
        events: [{ kind: "focus", sequence: 1n, target: identity(2n), focused: true }],
      },
      [nativeInputAdmission(1)],
    );
    expect(fixture.host.snapshot.focusedNodeId).toBe(1n);
    expect(await pending).toMatchObject([{ ok: true, value: { targetId: 2n } }]);
    expect(focus).toHaveBeenCalledTimes(1);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("rechecks pointer permission after composition cancellation before focus or callbacks", async () => {
    const fixture = compositionFixture();
    expect(
      (
        await fixture.host.dispatchAsync({
          type: "text",
          text: "",
          composition: "start",
          preedit: "x",
          routeGeneration: "native-1",
        })
      ).ok,
    ).toBe(true);
    const pending = fixture.enqueue("records", "pointer");
    await fixture.entered.promise;
    fixture.publish();
    fixture.release.resolve();
    expect(await pending).toMatchObject([
      { ok: false, error: { code: "interaction-target-invalid" } },
    ]);
    expect(fixture.seen).toEqual([]);
    expect(fixture.host.snapshot.focusedNodeId).toBe(1n);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("rechecks native pointer permission after a pending cancellation settles", async () => {
    const fixture = pendingPointerFixture();
    expect(
      (
        await fixture.host.dispatchAsync({
          type: "mouse",
          action: "press",
          button: "primary",
          column: 1,
          row: 1,
          delta: 0,
          modifiers: [],
          pointerId: 1,
          routeGeneration: "native-1",
        })
      ).ok,
    ).toBe(true);
    const cancellation = fixture.host.cancelPointerAsync();
    await fixture.entered.promise;
    fixture.seen.length = 0;
    fixture.registrySeen.length = 0;
    const pending = fixture.enqueue("records", "pointer");
    fixture.invalidate("cancel");
    fixture.release.resolve();
    expect((await cancellation).ok).toBe(true);
    expect(await pending).toMatchObject([
      { ok: false, error: { code: "interaction-target-invalid" } },
    ]);
    expect(fixture.seen).toEqual([]);
    expect(fixture.registrySeen).toEqual([]);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("fences a pointer continuation that has not started after the primary callback awaits", async () => {
    const fixture = continuationFixture();
    expect(
      (
        await fixture.host.dispatchAsync({
          type: "mouse",
          action: "press",
          button: "primary",
          column: 12,
          row: 2,
          delta: 0,
          modifiers: [],
          pointerId: 1,
          routeGeneration: "native-1",
        })
      ).ok,
    ).toBe(true);
    const record = nativeInputRecord(
      1,
      {
        type: "mouse",
        action: "release",
        button: "primary",
        column: 12,
        row: 2,
        delta: 0,
        modifiers: [],
        pointerId: 1,
        routeGeneration: "native-1",
      },
      {
        ...nativeHitTest(2n, 1),
        column: 12,
        visibleRect: { column: 10, row: 1, width: 5, height: 3 },
      },
    );
    const pending = fixture.bridge.dispatchInputRecordsBatchAsync(
      [record],
      [nativeInputAdmission(1)],
    );
    await fixture.entered.promise;
    fixture.publish();
    fixture.release.resolve();
    expect(await pending).toMatchObject([
      { ok: false, error: { code: "interaction-target-invalid" } },
    ]);
    expect(fixture.continued).toEqual([]);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("fences dispatch-triggered element hooks after an awaited pointer callback", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const focused: string[] = [];
    const fixture = authorityFixture(
      {
        onMouseAsync: () => {
          entered.resolve();
          return release.promise;
        },
      },
      {
        ...artifacts(),
        lifecycleTargets: [
          {
            nodeId: 2n,
            metadata: {
              onFocus: () => {
                focused.push("focus");
              },
            },
          },
        ],
      },
    );
    const pending = fixture.enqueue("records", "pointer");
    await entered.promise;
    fixture.publish();
    release.resolve();
    expect(await pending).toMatchObject([
      { ok: false, error: { code: "interaction-target-invalid" } },
    ]);
    expect(focused).toEqual([]);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("fences remaining native-focus hooks when an authorized blur publishes its successor", async () => {
    let publish = noPublication;
    const seen: string[] = [];
    const fixture = authorityFixture(
      {},
      {
        ...artifacts(),
        lifecycleTargets: [
          {
            nodeId: 1n,
            metadata: {
              onBlur: () => {
                seen.push("blur");
                publish();
              },
            },
          },
          {
            nodeId: 2n,
            metadata: {
              onFocus: () => {
                seen.push("focus");
              },
            },
          },
        ],
      },
    );
    publish = fixture.publish;
    expect(
      await fixture.bridge.dispatchBatchAsync(
        {
          revision: { major: 0, minor: 1 },
          events: [{ kind: "focus", sequence: 1n, target: identity(2n), focused: true }],
        },
        [nativeInputAdmission(1)],
      ),
    ).toMatchObject([{ ok: false, error: { code: "interaction-target-invalid" } }]);
    expect(seen).toEqual(["blur"]);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("rechecks permission after the callback lifecycle hook and releases its ownership", async () => {
    let beforeCallback = noPublication;
    let released = 0;
    const controller = new AbortController();
    const fixture = authorityFixture({
      lifecycle: {
        signal: controller.signal,
        beginCallback: () => {
          beforeCallback();
          return () => {
            released += 1;
          };
        },
      },
    });
    beforeCallback = fixture.publish;
    expect(await fixture.enqueue("records", "key")).toMatchObject([
      { ok: false, error: { code: "interaction-target-invalid" } },
    ]);
    expect(fixture.seen).toEqual([]);
    expect(released).toBe(1);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it.each(["publish", "cancel", "route", "close"] as const)(
    "fences dispatch-owned native-focus cancellation after %s revokes admission",
    async (change) => {
      const fixture = authorityFixture();
      expect(
        (
          await fixture.host.dispatchAsync({
            type: "mouse",
            action: "press",
            button: "primary",
            column: 3,
            row: 2,
            delta: 0,
            modifiers: [],
            pointerId: 1,
            routeGeneration: "native-1",
          })
        ).ok,
      ).toBe(true);
      const called: string[] = [];
      expect(
        fixture.dispatcher.addListener(
          1n,
          "target",
          cancellationListener(called, "first-cancel", () => fixture.invalidate(change)),
        ).ok,
      ).toBe(true);
      expect(
        fixture.dispatcher.addListener(
          1n,
          "target",
          cancellationListener(called, "stale-second-cancel"),
        ).ok,
      ).toBe(true);
      const batch: SemanticEventBatch = {
        revision: { major: 0, minor: 1 },
        events: [{ kind: "focus", sequence: 1n, target: identity(2n), focused: true }],
      };
      attachNativeBatchRouteCancellation(batch, fixture.cancellation);
      const result = await fixture.bridge.dispatchBatchAsync(batch, [nativeInputAdmission(1)]);
      expect(called).toEqual(["first-cancel"]);
      expect(result).toMatchObject([{ ok: false, error: { code: "interaction-target-invalid" } }]);
      expect(fixture.host.snapshot.focusedNodeId).toBe(1n);
      fixture.bridge.close();
      await fixture.host.close();
    },
  );

  it.each(hostRevocationCases)(
    "fences dispatch-owned native-focus cancellation after host $invalidation is revoked",
    async ({ revoke }) => {
      const commands: Parameters<NonNullable<InputInteractionHostOptions["onCommand"]>>[0][] = [];
      const current = artifacts();
      const fixture = authorityFixture(
        {
          onCommandAsync: undefined,
          onCommand: (invocation) => {
            commands.push(invocation);
          },
        },
        {
          ...current,
          bindings: [
            ...current.bindings,
            {
              id: "drag",
              title: "drag",
              source: "focused-component",
              targetId: 1n,
              pointerRoutes: [{ gesture: "drag", button: "primary" }],
            },
          ],
        },
      );
      expect(
        (
          await fixture.host.dispatchAsync({
            type: "mouse",
            action: "press",
            button: "primary",
            column: 3,
            row: 2,
            delta: 0,
            modifiers: [],
            pointerId: 1,
            routeGeneration: "native-1",
          })
        ).ok,
      ).toBe(true);
      let hostRevocation: Promise<void> | undefined;
      const called: string[] = [];
      expect(
        fixture.dispatcher.addListener(
          1n,
          "target",
          cancellationListener(called, "first-cancel", () => {
            hostRevocation = revoke(fixture.host);
          }),
        ).ok,
      ).toBe(true);
      expect(
        fixture.dispatcher.addListener(
          1n,
          "target",
          cancellationListener(called, "stale-second-cancel"),
        ).ok,
      ).toBe(true);
      const result = await cancellationInput(fixture, "native-focus");
      await hostRevocation;
      expect({
        called,
        commands,
        focusedNodeId: fixture.host.snapshot.focusedNodeId,
        result,
      }).toMatchObject({
        called: ["first-cancel"],
        commands: [],
        focusedNodeId: 1n,
        result: [{ ok: false }],
      });
      fixture.bridge.close();
      await fixture.host.close();
    },
  );

  it.each(["native-focus", "native-signal"] as const)(
    "fences a not-yet-started %s cancellation command after its last listener publishes",
    async (delivery) => {
      const commands: Parameters<NonNullable<InputInteractionHostOptions["onCommand"]>>[0][] = [];
      const current = artifacts();
      const fixture = authorityFixture(
        {
          onCommandAsync: undefined,
          onCommand: (invocation) => {
            commands.push(invocation);
          },
        },
        {
          ...current,
          bindings: [
            ...current.bindings,
            {
              id: "drag",
              title: "drag",
              source: "focused-component",
              targetId: 1n,
              pointerRoutes: [{ gesture: "drag", button: "primary" }],
            },
          ],
        },
      );
      expect(
        (
          await fixture.host.dispatchAsync({
            type: "mouse",
            action: "press",
            button: "primary",
            column: 3,
            row: 2,
            delta: 0,
            modifiers: [],
            pointerId: 1,
            routeGeneration: "native-1",
          })
        ).ok,
      ).toBe(true);
      const called: string[] = [];
      expect(
        fixture.dispatcher.addListener(
          1n,
          "target",
          cancellationListener(called, "last-cancel", fixture.publish),
        ).ok,
      ).toBe(true);
      const result = await cancellationInput(fixture, delivery);
      expect(called).toEqual(["last-cancel"]);
      expect(commands).toEqual([]);
      expect(result).toMatchObject([{ ok: false, error: { code: "interaction-target-invalid" } }]);
      expect(fixture.host.snapshot.focusedNodeId).toBe(1n);
      fixture.bridge.close();
      await fixture.host.close();
    },
  );

  it("keeps standalone focus cancellation independent of native publication admission", async () => {
    const fixture = authorityFixture();
    expect(
      (
        await fixture.host.dispatchAsync({
          type: "mouse",
          action: "press",
          button: "primary",
          column: 3,
          row: 2,
          delta: 0,
          modifiers: [],
          pointerId: 1,
          routeGeneration: "native-1",
        })
      ).ok,
    ).toBe(true);
    const called: string[] = [];
    expect(
      fixture.dispatcher.addListener(
        1n,
        "target",
        cancellationListener(called, "first-cancel", fixture.publish),
      ).ok,
    ).toBe(true);
    expect(
      fixture.dispatcher.addListener(1n, "target", cancellationListener(called, "second-cancel"))
        .ok,
    ).toBe(true);
    expect(fixture.host.focusNode(2n)).toEqual({ ok: true, value: 2n });
    expect(called).toEqual(["first-cancel", "second-cancel"]);
    fixture.bridge.close();
    await fixture.host.close();
  });
});

function blockedMouseHandler(
  action: "move" | "release",
  entered: () => void,
  waiting: Promise<void>,
  completed: () => void,
): NonNullable<InputInteractionHostOptions["onMouseAsync"]> {
  return (event) => {
    if (event.action !== action) return true;
    entered();
    return waiting.then(() => {
      completed();
      return true;
    });
  };
}

function hostDenied(): InteractionResult<boolean> {
  return { ok: false, error: ASYNC_INTERACTION_ABORTED };
}

function dispatchPredicateInput(
  fixture: ReturnType<typeof authorityFixture>,
  delivery: "move" | "signal" | "native-focus",
) {
  if (delivery === "native-focus")
    return fixture.bridge.dispatchBatchAsync(
      {
        revision: { major: 0, minor: 1 },
        events: [{ kind: "focus", sequence: 1n, target: identity(1n), focused: true }],
      },
      [nativeInputAdmission(1)],
    );
  const record =
    delivery === "signal"
      ? nativeInputRecord(1, { type: "signal", signal: "suspend", routeGeneration: "native-1" })
      : nativeInputRecord(
          1,
          {
            type: "mouse",
            action: "move",
            button: "primary",
            column: 12,
            row: 2,
            delta: 0,
            modifiers: [],
            pointerId: 1,
            routeGeneration: "native-1",
          },
          {
            ...nativeHitTest(2n, 1),
            column: 12,
            visibleRect: { column: 10, row: 1, width: 5, height: 3 },
          },
        );
  return fixture.bridge.dispatchInputRecordsBatchAsync([record], [nativeInputAdmission(1)]);
}

describe("captured continuation effect authority", () => {
  it.each(
    hostRevocationCases.flatMap((entry) =>
      (["move", "release"] as const).map((action) => ({ ...entry, action })),
    ),
  )(
    "skips $action continuation after host $invalidation during its primary callback",
    async ({ action, revoke }) => {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const continued: string[] = [];
      let completed = 0;
      const fixture = authorityFixture(
        {
          onMouseAsync: blockedMouseHandler(action, entered.resolve, release.promise, () => {
            completed += 1;
          }),
          onPointerContinuation: () => {
            continued.push("continuation");
            return true;
          },
        },
        { ...artifacts(), bindings: [] },
      );
      expect(
        (
          await fixture.host.dispatchAsync({
            type: "mouse",
            action: "press",
            button: "primary",
            column: 12,
            row: 2,
            delta: 0,
            modifiers: [],
            pointerId: 1,
            routeGeneration: "native-1",
          })
        ).ok,
      ).toBe(true);
      const record = nativeInputRecord(
        1,
        {
          type: "mouse",
          action,
          button: "primary",
          column: 12,
          row: 2,
          delta: 0,
          modifiers: [],
          pointerId: 1,
          routeGeneration: "native-1",
        },
        {
          ...nativeHitTest(2n, 1),
          column: 12,
          visibleRect: { column: 10, row: 1, width: 5, height: 3 },
        },
      );
      const pending = fixture.bridge.dispatchInputRecordsBatchAsync(
        [record],
        [nativeInputAdmission(1)],
      );
      await entered.promise;
      const revoked = revoke(fixture.host);
      release.resolve();
      const result = await pending;
      await revoked;
      expect(continued).toEqual([]);
      expect(completed).toBe(1);
      expect(result).toMatchObject([{ ok: true }]);
      fixture.bridge.close();
      await fixture.host.close();
    },
  );
});

describe("callback-producing resolution scope", () => {
  it("retains the supplied continuation result on host cancellation, including lifecycle failure", async () => {
    const fixture = authorityFixture({}, { ...artifacts(), bindings: [] });
    const event: InputParserEvent = {
      type: "mouse",
      action: "move",
      button: "primary",
      column: 3,
      row: 1,
      delta: 0,
      modifiers: [],
      pointerId: 1,
      routeGeneration: "native-1",
    };
    const primary = await fixture.host.dispatchAsync(event);
    expect(primary.ok).toBe(true);
    let called = 0;
    const handler = () => {
      called += 1;
      return true;
    };
    expect(continuePointerDispatch(event, primary, handler, hostDenied)).toBe(primary);
    const lifecycleFailure = {
      ok: false as const,
      error: {
        ...ASYNC_INTERACTION_ABORTED,
        operation: "interaction.lifecycle.focus",
      },
    };
    expect(continuePointerDispatch(event, lifecycleFailure, handler, hostDenied)).toBe(
      lifecycleFailure,
    );
    const nativeError = {
      ...ASYNC_INTERACTION_ABORTED,
      code: "interaction-target-invalid" as const,
      operation: "interaction.native.route",
    };
    const nativeDenied = () => ({ ok: false as const, error: nativeError });
    expect(continuePointerDispatch(event, primary, handler, nativeDenied)).toEqual({
      ok: false,
      error: nativeError,
    });
    expect(continuePointerDispatch(event, lifecycleFailure, handler, nativeDenied)).toBe(
      lifecycleFailure,
    );
    expect(called).toBe(0);
    expect(continuePointerDispatch(event, primary, handler)).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(called).toBe(1);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it.each([false, true])(
    "fences printable burst predicates and replay after revocation returning %s",
    async (matches) => {
      const called: string[] = [];
      let publish = noPublication;
      const fixture = authorityFixture(
        {
          compositeKeyRouterOptions: { now: () => 0 },
          onTextAsync: () => {
            called.push("text");
            return true;
          },
        },
        {
          ...artifacts(),
          bindings: [
            {
              id: "a.first",
              title: "first",
              source: "application",
              keyboardRoutes: [{ keys: [{ key: "a" }, { key: "b" }] }],
              contextPredicate: () => {
                called.push("first");
                publish();
                return matches;
              },
            },
            {
              id: "b.second",
              title: "second",
              source: "library",
              keyboardRoutes: [{ keys: [{ key: "a" }, { key: "b" }, { key: "c" }] }],
              contextPredicate: () => {
                called.push("second");
                return true;
              },
            },
          ],
        },
      );
      publish = fixture.publish;
      const result = await fixture.bridge.dispatchInputRecordsBatchAsync(
        [nativeInputRecord(1, { type: "text", text: "ab", routeGeneration: "native-1" })],
        [nativeInputAdmission(1)],
      );
      expect(called).toEqual(["first"]);
      expect(fixture.seen).toEqual([]);
      expect(fixture.registrySeen).toEqual([]);
      expect(result).toMatchObject([{ ok: false, error: { code: "interaction-target-invalid" } }]);
      fixture.bridge.close();
      await fixture.host.close();
    },
  );

  it.each(["move", "signal", "native-focus"] as const)(
    "fences %s pointer command predicates after revocation",
    async (delivery) => {
      const called: string[] = [];
      let revoke = noPublication;
      const fixture = authorityFixture(
        {},
        {
          ...artifacts(),
          bindings: [
            {
              id: "first.drag",
              title: "first",
              source: "focused-component",
              targetId: 2n,
              pointerRoutes: [{ gesture: "drag", button: "primary" }],
              contextPredicate: () => {
                called.push("first");
                revoke();
                return revoke === noPublication;
              },
            },
            {
              id: "second.drag",
              title: "second",
              source: "library",
              targetId: 2n,
              pointerRoutes: [{ gesture: "drag", button: "primary" }],
              contextPredicate: () => {
                called.push("second");
                return true;
              },
            },
          ],
        },
      );
      expect(
        (
          await fixture.host.dispatchAsync({
            type: "mouse",
            action: "press",
            button: "primary",
            column: 12,
            row: 2,
            delta: 0,
            modifiers: [],
            pointerId: 1,
            routeGeneration: "native-1",
          })
        ).ok,
      ).toBe(true);
      called.length = 0;
      fixture.seen.length = 0;
      revoke = fixture.publish;
      const result = await dispatchPredicateInput(fixture, delivery);
      expect(called).toEqual(["first"]);
      expect(fixture.seen).toEqual([]);
      expect(result).toMatchObject([{ ok: false, error: { code: "interaction-target-invalid" } }]);
      fixture.bridge.close();
      await fixture.host.close();
    },
  );
});
