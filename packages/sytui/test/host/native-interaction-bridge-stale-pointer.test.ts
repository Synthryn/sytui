import {
  artifacts,
  evidence,
  identity,
  nativeHitTest,
  nativeInputAdmission,
  nativeInputRecord,
  pointerEvent,
} from "./native-interaction-fixtures.ts";
import { createAccessibilitySnapshot } from "../../src/core/accessibility.ts";
import { describe, expect, it } from "vitest";
import type {
  InputEvent,
  NativeInputAdmission,
  NativeInteractionEvidence,
} from "../../src/host/index.ts";
import { bridgeFixture, commit, requireInputReceipt } from "./native-interaction-bridge-support.ts";

// A later frame: unrelated scene churn, and node 2 is re-created (new generation) where it was.
function laterFrame(transaction: string): NativeInteractionEvidence {
  const base = commit(transaction);
  const node2 = identity(2n, 2n);
  return {
    ...base,
    targets: [identity(1n), node2],
    hitRegions: (base.hitRegions ?? []).map((region) =>
      region.target.node === 2n ? { ...region, target: node2, owner: node2 } : region,
    ),
  };
}

// A later frame where node 1 now covers the pointer and node 2 has moved away.
function modalFrame(transaction: string): NativeInteractionEvidence {
  const base = commit(transaction);
  return {
    ...base,
    hitRegions: (base.hitRegions ?? []).map((region) => ({
      ...region,
      rect: { column: region.target.node === 1n ? 10 : 30, row: 1, width: 5, height: 3 },
    })),
  };
}

function wheel(): InputEvent {
  return {
    type: "mouse",
    action: "wheel",
    button: "none",
    column: 12,
    row: 2,
    delta: 1,
    modifiers: [],
    pointerId: 1,
    routeGeneration: "native-source",
  };
}

function admittedAt(sequence: number, transaction: string): NativeInputAdmission {
  return { ...nativeInputAdmission(sequence), transaction };
}

// The fixture receipts sit at 2/2; the pointer under test is at 12/2 over node 2.
function hitAt12(sequence: number) {
  return {
    ...nativeHitTest(2n, sequence),
    column: 12,
    visibleRect: { column: 12, row: 2, width: 1, height: 1 },
  };
}

function mouse(action: "press" | "release"): InputEvent {
  return {
    type: "mouse",
    action,
    button: "primary",
    column: 12,
    row: 2,
    delta: 0,
    modifiers: [],
    pointerId: 1,
    routeGeneration: "native-source",
  };
}

function regionsOfRoot(
  from: NativeInteractionEvidence,
): NonNullable<NativeInteractionEvidence["hitRegions"]> {
  return (from.hitRegions ?? []).filter((region) => region.target.node === 1n);
}

/** The accessibility tree of the remounted root, without node 2. */
function accessibilityOfRoot() {
  const snapshot = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [],
    revision: 2n,
    sessionGeneration: 1n,
  });
  if (!snapshot.ok) throw new Error(snapshot.error.code);
  return snapshot.value;
}

describe("pointer admitted under a superseded native commit", () => {
  it.each([
    { name: "with a Rust hit receipt", hit: hitAt12 },
    { name: "without one (phone tap)", hit: () => undefined },
  ])("records route press and release by the current layout $name", async ({ hit }) => {
    const { bridge, commandsSeen } = bridgeFixture();
    expect(bridge.publish(evidence()).ok).toBe(true);
    const press = nativeInputRecord(1, mouse("press"), hit(1));
    const release = nativeInputRecord(2, mouse("release"), hit(2));
    // The frame lands after the terminal read the bytes and before they route.
    expect(bridge.publish(laterFrame("2")).ok).toBe(true);
    const results = await bridge.dispatchInputRecordsBatchAsync(
      [press, release],
      [admittedAt(1, "1"), admittedAt(2, "1")],
    );
    expect(results.map((result) => requireInputReceipt(result).targetId)).toEqual([2n, 2n]);
    expect(requireInputReceipt(results[1]).command?.commandId).toBe("activate");
    expect(commandsSeen).toEqual(["activate"]);
  });

  it("records revalidate a press that queued before a newer frame published", async () => {
    const { bridge, host } = bridgeFixture();
    expect(bridge.publish(evidence()).ok).toBe(true);
    // Another route holds the host, so the press waits in the queue while the frame lands.
    const blocker = host.dispatchAsync({
      type: "key",
      key: "blocker",
      modifiers: [],
      routeGeneration: "other-interaction",
    });
    const queued = bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, mouse("press"), hitAt12(1))],
      [admittedAt(1, "1")],
    );
    expect(bridge.publish(laterFrame("2")).ok).toBe(true);
    await blocker;
    const [result] = await queued;
    expect(requireInputReceipt(result).targetId).toBe(2n);
  });

  it("semantic events route press and release by the current layout", async () => {
    const { bridge, commandsSeen } = bridgeFixture();
    expect(bridge.publish(evidence()).ok).toBe(true);
    const batch = {
      revision: { major: 0, minor: 1 },
      events: [pointerEvent(2n, "press", 12, 1n), pointerEvent(2n, "release", 12, 2n)],
    };
    expect(bridge.publish(laterFrame("2")).ok).toBe(true);
    const results = await bridge.dispatchBatchAsync(batch, [
      admittedAt(1, "1"),
      admittedAt(2, "1"),
    ]);
    expect(results.map((result) => requireInputReceipt(result).targetId)).toEqual([2n, 2n]);
    expect(commandsSeen).toEqual(["activate"]);
  });

  it("still rejects an admission newer than the evidence", async () => {
    const { bridge } = bridgeFixture();
    expect(bridge.publish(evidence()).ok).toBe(true);
    const [record] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, mouse("press"))],
      [admittedAt(1, "2")],
    );
    expect(record).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
    const [semantic] = await bridge.dispatchBatchAsync(
      { revision: { major: 0, minor: 1 }, events: [pointerEvent(2n, "press", 12, 2n)] },
      [admittedAt(2, "2")],
    );
    expect(semantic).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
  });

  it("a queued press superseded onto a different node still routes to that node", async () => {
    const { bridge, host } = bridgeFixture();
    expect(bridge.publish(evidence()).ok).toBe(true);
    const blocker = host.dispatchAsync({
      type: "key",
      key: "blocker",
      modifiers: [],
      routeGeneration: "other-interaction",
    });
    // Prepared while its admission is current, so it carries the Rust witness for node 2.
    const queued = bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, mouse("press"), hitAt12(1))],
      [admittedAt(1, "1")],
    );
    expect(bridge.publish(modalFrame("2")).ok).toBe(true);
    await blocker;
    const [result] = await queued;
    expect(requireInputReceipt(result).targetId).toBe(1n);
  });

  it("rejects a watermark that is older in transaction but newer in scene revision", async () => {
    const { bridge } = bridgeFixture();
    expect(bridge.publish(evidence()).ok).toBe(true);
    expect(bridge.publish(laterFrame("2")).ok).toBe(true);
    const [result] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, mouse("press"))],
      [{ ...admittedAt(1, "1"), sceneRevision: "2" }],
    );
    expect(result).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
  });

  it("still rejects a wheel admitted under an earlier commit", async () => {
    const { bridge } = bridgeFixture();
    expect(bridge.publish(evidence()).ok).toBe(true);
    expect(bridge.publish(laterFrame("2")).ok).toBe(true);
    const [result] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, wheel(), hitAt12(1))],
      [admittedAt(1, "1")],
    );
    expect(result).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
  });

  it("cancels, without a target or command, a release whose press was captured under a remounted root", async () => {
    const { bridge, commandsSeen, host } = bridgeFixture();
    expect(bridge.publish(evidence()).ok).toBe(true);
    const [press] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, mouse("press"), hitAt12(1))],
      [admittedAt(1, "1")],
    );
    expect(requireInputReceipt(press).targetId).toBe(2n);
    // The root remounts without node 2: its new artifacts and evidence no longer name it.
    const base = artifacts();
    const accessibility = accessibilityOfRoot();
    const replaced = host.replaceArtifacts({
      ...base,
      accessibility,
      sceneRevision: "2",
      targets: base.targets.filter((target) => target.nodeId !== 2n),
      hitRegions: base.hitRegions.filter((region) => region.targetId !== 2n),
      focusOrder: [1n],
      focusScopes: [{ id: "root", nodeIds: [1n] }],
      parents: [{ childId: 1n, parentId: null }],
    });
    expect(replaced.ok).toBe(true);
    const later = commit("2", "2");
    const remount = bridge.publish({
      ...later,
      commit: { ...later.commit, rootEpoch: "2" },
      targets: [identity(1n)],
      hitRegions: regionsOfRoot(later),
    });
    expect(remount.ok).toBe(true);
    const [release] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(2, mouse("release"), hitAt12(2))],
      [admittedAt(2, "1")],
    );
    const receipt = requireInputReceipt(release);
    expect(receipt.targetId).toBeNull();
    expect(receipt.pointer).toMatchObject({ cancelled: true, activated: false, targetId: null });
    expect(commandsSeen).toEqual([]);
  });

  it("fences a pointer record that has no admission to the evidence it queued under", async () => {
    const { bridge, host } = bridgeFixture();
    expect(bridge.publish(evidence()).ok).toBe(true);
    const blocker = host.dispatchAsync({
      type: "key",
      key: "blocker",
      modifiers: [],
      routeGeneration: "other-interaction",
    });
    const queued = bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, mouse("press"))],
      [],
    );
    expect(bridge.publish(laterFrame("2")).ok).toBe(true);
    await blocker;
    const [result] = await queued;
    expect(result).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
  });
});
