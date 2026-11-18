import { ASYNC_INTERACTION_ABORTED } from "../../src/host/interaction-lifecycle.ts";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { type InteractionResult } from "../../src/core/interaction-shared.ts";
import {
  InputInteractionHost,
  NativeInteractionRouteBridge,
  type InputInteractionHostOptions,
  type InputInteractionArtifactSnapshot,
  type InputEvent,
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

export function requiredReceipt(
  result: InteractionResult<InputInteractionReceipt | null> | undefined,
): InputInteractionReceipt {
  if (result === undefined || !result.ok || result.value === null)
    throw new Error("first focus receipt missing");
  return result.value;
}

export function noPublication(): void {
  return undefined;
}

export type Delivery = "semantic" | "records";

export type Input = "key" | "pointer";

export type Invalidation = "publish" | "cancel" | "route" | "close";

export type InteractionTestHost = ReturnType<typeof authorityFixture>["host"];

export const hostRevocationCases = [
  {
    invalidation: "generation",
    revoke: (host: InteractionTestHost) => host.cancelPendingDispatches(),
  },
  { invalidation: "lifecycle", revoke: (host: InteractionTestHost) => host.close() },
] as const;

export function authorityFixture(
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

export function cancellationListener(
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

export function cancellationInput(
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

export function listenerInput(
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

export function completionInput(
  fixture: ReturnType<typeof authorityFixture>,
  type: "text" | "composition",
) {
  const event: InputEvent =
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

export function compositionFixture() {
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

export function pendingPointerFixture() {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const fixture = authorityFixture({
    onCommandAsync: (invocation) => {
      if (invocation.pointer?.phase === "cancel") {
        entered.resolve();
        return release.promise;
      }
      return undefined;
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

export function continuationFixture() {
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

export const cases = (["semantic", "records"] as const).flatMap((delivery) =>
  (["key", "pointer"] as const).flatMap((input) =>
    (["publish", "cancel", "route", "close"] as const).map((change) => ({
      delivery,
      input,
      change,
    })),
  ),
);

export function blockedMouseHandler(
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

export function hostDenied(): InteractionResult<boolean> {
  return { ok: false, error: ASYNC_INTERACTION_ABORTED };
}

export function dispatchPredicateInput(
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
