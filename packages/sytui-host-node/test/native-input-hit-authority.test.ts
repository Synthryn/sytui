import { describe, expect, it } from "vitest";

import {
  CommandRegistry,
  createAccessibilitySnapshot,
  EventDispatcher,
  FocusManager,
  HitTester,
} from "@sytui/core";
import { HostIdentityReconciler, createElement } from "../../sytui-jsx/src/index.ts";
import {
  createInputInteractionArtifactSnapshot,
  createNativeSession,
  InputInteractionHost,
  NativeInteractionRouteBridge,
  type NativeCommitContext,
  type NativeInputAdmission,
  type NativeInputRecord,
} from "../src/index.ts";

const viewport = Object.freeze({ columns: 80, rows: 24 });

function pointerRoot(pointerEvents: "auto" | "none") {
  return createElement("view", {
    style: {
      interaction: { pointerEvents },
      layout: {
        width: { kind: "cells", value: 8 },
        height: { kind: "cells", value: 4 },
      },
    },
  });
}

function interactionArtifacts(sceneRevision: string) {
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [],
    revision: BigInt(sceneRevision),
    sessionGeneration: 1n,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  return createInputInteractionArtifactSnapshot({
    accessibility: accessibility.value,
    bindings: [
      {
        id: "activate",
        title: "Activate",
        source: "focused-component",
        targetId: 1n,
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      },
    ],
    focusOrder: [1n],
    focusScopes: [{ id: "root", nodeIds: [1n] }],
    hitRegions: [
      {
        targetId: 1n,
        ownerId: 1n,
        rect: { column: 1, row: 1, width: 5, height: 3 },
        layer: "content",
        paintOrder: 1,
        visible: true,
        pointerEvents: "auto",
      },
    ],
    parents: [{ childId: 1n, parentId: null }],
    sceneRevision,
    sessionGeneration: "1",
    targets: [
      {
        nodeId: 1n,
        parentId: null,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      },
    ],
  });
}

function evidence(sceneRevision: string, transaction: string, rootEpoch: string) {
  return {
    sessionGeneration: "1",
    sceneRevision,
    targets: [{ session: 1n, node: 1n, generation: 1n }],
    commit: {
      acknowledged: true as const,
      transaction,
      sessionGeneration: "1",
      sceneRevision,
      rootEpoch,
      viewport,
    },
  };
}

function commitContext(sceneRevision: string, rootEpoch: string): NativeCommitContext {
  return {
    sessionGeneration: "1",
    sceneRevision,
    rootEpoch,
    ...viewport,
  };
}

function waitForCommit(session: ReturnType<typeof createNativeSession>, transaction: string): void {
  if (session.waitForCommit?.(transaction) !== true)
    throw new Error(`native commit ${transaction} did not become ready`);
  session.drainEvents(1);
}

function commitNative(
  session: ReturnType<typeof createNativeSession>,
  encoded: Uint8Array,
  context: NativeCommitContext,
  label: string,
): string {
  const commit = session.commitWithContext?.(encoded, context);
  if (commit === undefined || !commit.accepted) throw new Error(`${label} commit rejected`);
  return commit.transaction;
}

function admitPointer(
  session: ReturnType<typeof createNativeSession>,
  bytes: string,
  label: string,
): void {
  const admission = session.feedInputWithAdmission?.(new TextEncoder().encode(bytes));
  if (admission === undefined || admission.count !== 1)
    throw new Error(`${label} was not admitted`);
}

async function waitForReadyInput(session: ReturnType<typeof createNativeSession>): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if ((session.pendingReadyInputEvents?.() ?? 0) > 0) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("native input event did not become ready");
}

function drainOne(
  session: ReturnType<typeof createNativeSession>,
): readonly [readonly NativeInputRecord[], readonly NativeInputAdmission[]] {
  const drain = session.drainInputEventsWithProvenance?.(1);
  if (drain === undefined) throw new Error("native provenance input drain is unavailable");
  if (drain.events === undefined) throw new Error("native input drain returned no records");
  return [drain.events, drain.admissions];
}

describe("native pointer hit authority", () => {
  it("routes a Rust miss through press/release ownership without TS fallback", async () => {
    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    const hitTester = new HitTester();
    const commandsSeen: string[] = [];
    const host = new InputInteractionHost({
      commands,
      dispatcher,
      focus,
      hitTester,
      onCommand: (invocation) => commandsSeen.push(invocation.commandId),
    });
    const firstArtifacts = interactionArtifacts("1");
    const secondArtifacts = interactionArtifacts("2");
    expect(host.replaceArtifacts(firstArtifacts)).toEqual({ ok: true, value: true });
    const bridge = new NativeInteractionRouteBridge({
      interaction: host,
      sessionGeneration: 1n,
      routeGeneration: "native",
    });
    expect(bridge.publish(evidence("1", "1", "1"))).toEqual({ ok: true, value: true });

    const session = createNativeSession({ headless: true });
    try {
      const reconciler = new HostIdentityReconciler();
      const first = reconciler.reconcile(pointerRoot("auto"));
      const firstTransaction = commitNative(
        session,
        first.encoded,
        commitContext("1", "1"),
        "first",
      );
      waitForCommit(session, firstTransaction);

      admitPointer(session, "\u001b[<0;2;3M", "press");
      await waitForReadyInput(session);
      const [pressRecords, pressAdmissions] = drainOne(session);
      const pressResults = await bridge.dispatchInputRecordsBatchAsync(
        pressRecords,
        pressAdmissions,
      );
      expect(pressResults[0]).toMatchObject({
        ok: true,
        value: { pointer: { targetId: 1n }, targetId: 1n },
      });

      const second = reconciler.reconcile(pointerRoot("none"));
      const secondTransaction = commitNative(
        session,
        second.encoded,
        commitContext("2", "2"),
        "second",
      );
      waitForCommit(session, secondTransaction);
      expect(host.replaceArtifacts(secondArtifacts)).toEqual({ ok: true, value: true });
      expect(bridge.publish(evidence("2", "2", "2"))).toEqual({ ok: true, value: true });

      admitPointer(session, "\u001b[<0;2;3m", "release");
      await waitForReadyInput(session);
      const [releaseRecords, releaseAdmissions] = drainOne(session);
      const releaseResults = await bridge.dispatchInputRecordsBatchAsync(
        releaseRecords,
        releaseAdmissions,
      );
      expect(releaseResults[0]).toMatchObject({
        ok: true,
        value: {
          command: null,
          handled: false,
          pointer: { cancelled: true, targetId: null },
          targetId: null,
        },
      });
      expect(commandsSeen).toEqual([]);
    } finally {
      await host.close();
      session.close();
    }
  });
});
