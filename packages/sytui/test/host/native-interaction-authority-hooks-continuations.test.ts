import { continuePointerDispatch } from "../../src/host/interaction-pointer-continuation.ts";
import { ASYNC_INTERACTION_ABORTED } from "../../src/host/interaction-lifecycle.ts";

import { describe, expect, it } from "vitest";

import {
  type InputInteractionHostOptions,
  type InputEvent,
  type SemanticEventBatch,
} from "../../src/host/index.ts";
import { attachNativeBatchRouteCancellation } from "../../src/host/native-input-private.ts";
import {
  artifacts,
  identity,
  nativeHitTest,
  nativeInputAdmission,
  nativeInputRecord,
} from "./native-interaction-fixtures.ts";
import {
  noPublication,
  hostRevocationCases,
  authorityFixture,
  cancellationListener,
  cancellationInput,
  blockedMouseHandler,
  hostDenied,
  dispatchPredicateInput,
} from "./native-interaction-authority-support.ts";
import { omitUndefinedFor } from "../../src/runtime/optional.ts";

describe("native interaction execution authority", () => {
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
        omitUndefinedFor<Partial<InputInteractionHostOptions>>({
          onCommandAsync: undefined,
          onCommand: (invocation) => {
            commands.push(invocation);
          },
        }),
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
        omitUndefinedFor<Partial<InputInteractionHostOptions>>({
          onCommandAsync: undefined,
          onCommand: (invocation) => {
            commands.push(invocation);
          },
        }),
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
    const event: InputEvent = {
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
