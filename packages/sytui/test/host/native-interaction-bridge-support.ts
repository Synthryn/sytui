import {
  artifacts,
  evidence,
  keyEvent,
  nativeInputAdmission,
  nativeInputRecord,
} from "./native-interaction-fixtures.ts";
import { expect } from "vitest";
import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { createAccessibilitySnapshot } from "../../src/core/accessibility.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { type InteractionResult } from "../../src/core/interaction-shared.ts";
import {
  InputInteractionHost,
  NativeInteractionRouteBridge,
  type InputInteractionArtifactSnapshot,
  type InputInteractionReceipt,
  type InputEvent,
  type NativeInputAdmission,
  type NativeInputRecord,
  type SemanticEventBatch,
} from "../../src/host/index.ts";
import {
  NativeInputRouteCancellation,
  attachNativeBatchRouteCancellation,
  attachNativeRecordRouteCancellation,
} from "../../src/host/native-input-private.ts";
import { nativeInputDrain } from "../../src/host/native-input.ts";

export interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

export function deferred(): Deferred {
  let resolve: (() => void) | undefined;
  const promise = new Promise<void>((_resolve) => {
    resolve = _resolve;
  });
  return {
    promise,
    resolve: () => resolve?.(),
  };
}

export function requireInputReceipt(
  result: InteractionResult<InputInteractionReceipt | null> | undefined,
): InputInteractionReceipt {
  if (result === undefined) throw new Error("native input route returned no result");
  if (!result.ok) throw new Error(result.error.remedy);
  if (result.value === null) throw new Error("native input route returned no receipt");
  return result.value;
}

export function requireNativeRecords(
  records: readonly NativeInputRecord[] | undefined,
): readonly NativeInputRecord[] {
  if (records === undefined) throw new Error("native input drain returned no records");
  return records;
}

export function bridgeFixture() {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  const commandsSeen: string[] = [];
  const resizesSeen: Array<readonly [number, number]> = [];
  const host = new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    onCommand: (invocation) => {
      commandsSeen.push(invocation.commandId);
    },
    onResize: (event) => {
      resizesSeen.push([event.columns, event.rows]);
    },
  });
  expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
  const bridge = new NativeInteractionRouteBridge({
    interaction: host,
    sessionGeneration: 1n,
    routeGeneration: "native-1",
  });
  return { bridge, commandsSeen, focus, host, resizesSeen };
}

export function expectStaleResult(
  result: ReturnType<NativeInteractionRouteBridge["dispatch"]> | undefined,
): void {
  if (result === undefined || result.ok) throw new Error("stale admission unexpectedly routed");
  expect(result.error.code).toBe("interaction-target-invalid");
}

export function parseRecord(event: Readonly<Record<string, unknown>>) {
  return nativeInputDrain(
    {
      bytes: new Uint8Array(),
      admissions: [nativeInputAdmission(1)],
      events: [{ sequence: "1", routeGeneration: "native-source", kind: "key", ...event }],
    },
    "native-input-offsets",
    (message) => new Error(message),
  );
}

export function expectErrorMessage(cause: unknown, pattern: RegExp): void {
  expect(cause).toBeInstanceOf(Error);
  expect(String(cause)).toMatch(pattern);
}

export function queuedNativeRouteFixture(
  kind: "records" | "semantic",
  change: "supersede" | "cancel",
) {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const seen: string[] = [];
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
    onKeyAsync: async (event) => {
      if (event.key === "blocker") {
        entered.resolve();
        await release.promise;
      } else seen.push(event.key);
      return true;
    },
  });
  if (!host.replaceArtifacts(artifacts()).ok) throw new Error("artifact publication failed");
  const bridge = new NativeInteractionRouteBridge({ interaction: host, sessionGeneration: 1n });
  if (!bridge.publish(evidence()).ok) throw new Error("native publication failed");
  const cancellation = new NativeInputRouteCancellation();
  const record = nativeInputRecord(1, {
    type: "key",
    key: "queued",
    modifiers: [],
    routeGeneration: "native-source",
  });
  attachNativeRecordRouteCancellation(record, cancellation);
  const event = keyEvent(null, "queued");
  const batch: SemanticEventBatch = { revision: { major: 0, minor: 1 }, events: [event] };
  attachNativeBatchRouteCancellation(batch, cancellation);
  return {
    host,
    entered,
    release,
    seen,
    enqueue: () =>
      kind === "records"
        ? bridge.dispatchInputRecordsBatchAsync([record], [nativeInputAdmission(1)])
        : bridge.dispatchBatchAsync(batch, [nativeInputAdmission(1)]),
    changeAuthority: () => {
      if (change === "cancel") cancellation.cancel();
      else {
        const previous = evidence();
        if (!bridge.publish({ ...previous, commit: { ...previous.commit, transaction: "2" } }).ok)
          throw new Error("native superseding publication failed");
      }
    },
  };
}

export function text(value: string): InputEvent {
  return { type: "text", text: value, routeGeneration: "native-source" };
}

export function commit(transaction: string, sceneRevision = "1") {
  const base = evidence();
  return { ...base, sceneRevision, commit: { ...base.commit, transaction, sceneRevision } };
}

// Fixture artifacts whose two targets are accessible editors, so committed frames can name
// the focused one.
export function focusedArtifacts(
  sceneRevision = "1",
  actionId = 1n,
  focused: bigint | null = 1n,
  role: "button" | "textbox" = "textbox",
): InputInteractionArtifactSnapshot {
  const accessibility = createAccessibilitySnapshot({
    sessionGeneration: 1n,
    revision: BigInt(sceneRevision),
    focusedNodeId: focused,
    fullResync: true,
    nodes: [1n, 2n].map((id) => ({
      id,
      parentId: null,
      role,
      name: `editor ${id.toString(10)}`,
      state: { checked: null, disabled: false, expanded: null, selected: false },
    })),
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  return {
    ...artifacts(),
    sceneRevision,
    accessibility: accessibility.value,
    commandTargets: [
      { commandId: "activate", semanticCommandId: "activate", actionId, nodeId: 1n },
    ],
  };
}

export function enter(): InputEvent {
  return { type: "key", key: "Enter", modifiers: [], routeGeneration: "native-source" };
}

export function arrow(): InputEvent {
  return { type: "key", key: "ArrowRight", modifiers: [], routeGeneration: "native-source" };
}

export function admitted(
  sequence: number,
  transaction: string,
  sceneRevision = "1",
): NativeInputAdmission {
  return { ...nativeInputAdmission(sequence), transaction, sceneRevision };
}

export const withPredicate = (
  contextPredicate: () => boolean,
  sceneRevision = "1",
): InputInteractionArtifactSnapshot => {
  const base = focusedArtifacts(sceneRevision);
  return {
    ...base,
    bindings: base.bindings.map((binding) => ({ ...binding, contextPredicate })),
  };
};
