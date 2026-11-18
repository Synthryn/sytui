import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { createAccessibilitySnapshot } from "../../src/core/accessibility.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { createElement } from "react";
import { createDirectScene, withSpareBindings } from "./direct-scene.ts";
import {
  createInputInteractionArtifactSnapshot,
  createNativeSession,
  InputInteractionHost,
  NativeInteractionRouteBridge,
  type NativeCommitContext,
  type NativeInputAdmission,
  type NativeInputRecord,
} from "../../src/host/index.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";

const viewport = Object.freeze({ columns: 80, rows: 24 });

function pointerRoot(
  scene: Awaited<ReturnType<typeof createDirectScene>>,
  pointerEvents: "auto" | "none",
): Readonly<{
  readonly encoded: Uint8Array;
  readonly targetBindings: readonly {
    readonly publicNode: string;
    readonly nativeNode: string;
    readonly generation: string;
  }[];
}> {
  const reconciled = scene.render(
    createElement(
      "view",
      { id: "root", className: `flex flex-col pointer-events-${pointerEvents}` },
      createElement("view", {
        id: "button",
        className: `w-8 h-4 pointer-events-${pointerEvents}`,
        tabIndex: 0,
        onClick: () => undefined,
      }),
    ),
  );
  const targetBindings = (
    [
      ["1", "button"],
      ["2", "root"],
    ] as const
  ).map(([publicNode, hostIdentity]) => {
    const handle = reconciled.handles.get(hostIdentity);
    if (handle === undefined) throw new Error(`native handle is missing for ${publicNode}`);
    return {
      publicNode,
      nativeNode: handle.node.toString(),
      generation: handle.generation.toString(),
    };
  });
  return Object.freeze({
    encoded: reconciled.encoded,
    targetBindings: withSpareBindings(targetBindings),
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
    focusScopes: [{ id: "root", nodeIds: [2n, 1n] }],
    hitRegions: [
      {
        targetId: 1n,
        ownerId: 2n,
        rect: { column: 1, row: 0, width: 5, height: 3 },
        layer: "content",
        paintOrder: 1,
        visible: true,
        pointerEvents: "auto",
      },
    ],
    parents: [
      { childId: 1n, parentId: 2n },
      { childId: 2n, parentId: 1001n },
      { childId: 1001n, parentId: null },
    ],
    sceneRevision,
    sessionGeneration: "1",
    targets: [
      {
        nodeId: 1n,
        parentId: 2n,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      },
      {
        nodeId: 2n,
        parentId: 1001n,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      },
      {
        nodeId: 1001n,
        parentId: null,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: false,
        disabled: false,
      },
    ],
  });
}

function evidence(
  sceneRevision: string,
  transaction: string,
  rootEpoch: string,
  targetBindings: readonly { readonly publicNode: string; readonly generation: string }[],
) {
  return {
    sessionGeneration: "1",
    sceneRevision,
    targets: targetBindings.map((binding) => ({
      session: 1n,
      node: BigInt(binding.publicNode),
      generation: BigInt(binding.generation),
    })),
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

function commitContext(
  sceneRevision: string,
  rootEpoch: string,
  targetBindings: NativeCommitContext["targetBindings"],
): NativeCommitContext {
  return omitUndefined({
    sessionGeneration: "1",
    sceneRevision,
    rootEpoch,
    ...viewport,
    targetBindings,
  });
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
      onCommand: (invocation) => {
        commandsSeen.push(invocation.commandId);
      },
    });
    const firstArtifacts = interactionArtifacts("1");
    const secondArtifacts = interactionArtifacts("2");
    expect(host.replaceArtifacts(firstArtifacts)).toEqual({ ok: true, value: true });
    const bridge = new NativeInteractionRouteBridge({
      interaction: host,
      sessionGeneration: 1n,
      routeGeneration: "native",
    });

    const session = createNativeSession({ headless: true });
    try {
      const scene = await createDirectScene();
      const first = pointerRoot(scene, "auto");
      expect(bridge.publish(evidence("1", "1", "1", first.targetBindings))).toEqual({
        ok: true,
        value: true,
      });
      const firstTransaction = commitNative(
        session,
        first.encoded,
        commitContext("1", "1", first.targetBindings),
        "first",
      );
      waitForCommit(session, firstTransaction);

      admitPointer(session, "\u001b[<0;2;1M", "press");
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

      const second = pointerRoot(scene, "none");
      const secondTransaction = commitNative(
        session,
        second.encoded,
        commitContext("2", "2", second.targetBindings),
        "second",
      );
      waitForCommit(session, secondTransaction);
      expect(host.replaceArtifacts(secondArtifacts)).toEqual({ ok: true, value: true });
      expect(bridge.publish(evidence("2", "2", "2", second.targetBindings))).toEqual({
        ok: true,
        value: true,
      });

      admitPointer(session, "\u001b[<0;2;1m", "release");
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
          pointer: { cancelled: true, targetId: 1001n },
          targetId: 1001n,
        },
      });
      expect(commandsSeen).toEqual([]);
    } finally {
      await host.close();
      session.close();
    }
  });
});
