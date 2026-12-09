import {
  evidence,
  identity,
  nativeHitTest,
  nativeInputAdmission,
  nativeInputRecord,
  pointerEvent,
} from "./native-interaction-fixtures.ts";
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

describe("pointer admitted under a superseded native commit", () => {
  it.each([
    { name: "with a Rust hit receipt", receipt: true },
    { name: "without one (phone tap)", receipt: false },
  ])("records route press and release by the current layout $name", async ({ receipt }) => {
    const { bridge, commandsSeen } = bridgeFixture();
    expect(bridge.publish(evidence()).ok).toBe(true);
    const hit = (sequence: number) => (receipt ? hitAt12(sequence) : undefined);
    const press = nativeInputRecord(1, mouse("press"), hit(1));
    const release = nativeInputRecord(2, mouse("release"), hit(2));
    // The frame lands after the terminal read the bytes and before they route.
    expect(bridge.publish(laterFrame("2")).ok).toBe(true);
    const results = await bridge.dispatchInputRecordsBatchAsync(
      [press, release],
      [admittedAt(1, "1"), admittedAt(2, "1")],
    );
    expect(results.map((result) => requireInputReceipt(result).targetId)).toEqual([2n, 2n]);
    expect(requireInputReceipt(results[1]!).command?.commandId).toBe("activate");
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
    expect(requireInputReceipt(result!).targetId).toBe(2n);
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
});
