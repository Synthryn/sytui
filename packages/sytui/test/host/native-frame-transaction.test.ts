import { describe, expect, it } from "vitest";
import {
  validateContractValue,
  type CellFrame,
  type ResourceProfile,
  type RouteEvidence,
} from "../../src/spec/index.ts";

import {
  createNativeFrameTransaction,
  createNativeOutputTransaction,
} from "../../src/host/native-frame-transaction.ts";

const HASH = "a".repeat(64);

const RESOURCE: ResourceProfile = {
  profileId: "native-frame-test",
  revision: "0.1",
  memoryBytes: 1,
  stackBytes: 1,
  executionMicros: 1,
  hostCallMicros: 1,
  messageBytes: 1_048_576,
  sceneNodes: 1,
  sceneDepth: 1,
  pendingTasks: 0,
  eventsPerSecond: 1,
  outputBytes: 1,
  terminalOperations: 0,
  writeBoundaries: 0,
  persistentStateBytes: 0,
  restartsPerMinute: 0,
};

const ROUTE: RouteEvidence = {
  routeId: "native-frame-test",
  routeGeneration: "1",
  observedAt: "0",
  topology: [{ kind: "terminal", name: "test", version: "0.1", configurationHash: HASH }],
};

const CAPABILITY_SNAPSHOT = { routeGeneration: "1", evidence: [] } as const;

const FRAME: CellFrame = {
  spec: { contractId: "CellFrame", revision: "0.6" },
  frameId: "1",
  sceneRevision: "1",
  columns: 1,
  rows: 1,
  unicodeProfileHash: HASH,
  themeProfileHash: HASH,
  cursor: null,
  styles: [{ id: "0", foreground: "default", background: "default", attributes: [] }],
  links: [],
  spans: [
    {
      id: "0",
      row: 0,
      startColumn: 0,
      width: 1,
      text: "x",
      styleId: "0",
      linkId: null,
      semanticOwner: "0",
      hitOwner: null,
      sourceStart: null,
      sourceEnd: null,
    },
  ],
  cells: [{ kind: "head", spanId: "0" }],
  frameHash: HASH,
};

describe("native frame transaction", () => {
  it("creates a validated zero-byte correlation transaction", () => {
    const transaction = createNativeFrameTransaction({
      transactionId: "1",
      frame: FRAME,
      routeEvidence: ROUTE,
      capabilitySnapshot: CAPABILITY_SNAPSHOT,
      resourceProfile: RESOURCE,
      modeEpoch: "0",
    });

    expect(validateContractValue("TerminalTransaction", transaction).ok).toBe(true);
    expect(transaction.spec.revision).toBe("0.6");
    expect(transaction.encodedBase64).toBe("");
    expect(transaction.operations).toEqual([]);
    expect(transaction.writeBoundaries).toEqual([]);
    expect(transaction.targetFrameId).toBe(FRAME.frameId);
    expect(transaction.routeEvidence).toBe(ROUTE);
    expect(transaction.capabilitySnapshot).toBe(CAPABILITY_SNAPSHOT);
    expect(transaction.resourceProfile).toBe(RESOURCE);
    expect(transaction.acceptedByteOffset).toBe(0);
    expect(transaction.writerState).toBe("idle");
    expect(transaction.outcome).toBe("pending");
    expect(Object.isFrozen(transaction)).toBe(true);
  });

  it("validates a zero-byte output transaction against the complete contract", () => {
    const transaction = createNativeOutputTransaction({
      transactionId: "1",
      targetFrameId: "2",
      routeEvidence: ROUTE,
      capabilitySnapshot: CAPABILITY_SNAPSHOT,
      resourceProfile: RESOURCE,
      modeEpoch: "0",
    });

    expect(validateContractValue("TerminalTransaction", transaction).ok).toBe(true);
    expect(transaction.spec.revision).toBe("0.6");
    expect(transaction.encodedBase64).toBe("");
    expect(transaction.operations).toEqual([]);
    expect(transaction.writeBoundaries).toEqual([]);
    expect(transaction.targetFrameId).toBe("2");
    expect(transaction.routeEvidence).toBe(ROUTE);
    expect(transaction.capabilitySnapshot).toBe(CAPABILITY_SNAPSHOT);
    expect(transaction.resourceProfile).toBe(RESOURCE);
    expect(transaction.acceptedByteOffset).toBe(0);
    expect(transaction.writerState).toBe("idle");
    expect(transaction.outcome).toBe("pending");
  });

  it("rejects a malformed frame before correlating it", () => {
    expect(() =>
      createNativeFrameTransaction({
        transactionId: "1",
        frame: { ...FRAME, cells: [] },
        routeEvidence: ROUTE,
        capabilitySnapshot: CAPABILITY_SNAPSHOT,
        resourceProfile: RESOURCE,
        modeEpoch: "0",
      }),
    ).toThrow(/native frame contract is invalid/u);
  });

  it("rejects an invalid output transaction", () => {
    expect(() =>
      createNativeOutputTransaction({
        transactionId: "-1",
        targetFrameId: "2",
        routeEvidence: ROUTE,
        capabilitySnapshot: CAPABILITY_SNAPSHOT,
        resourceProfile: RESOURCE,
        modeEpoch: "0",
      }),
    ).toThrow(/native frame transaction is invalid/u);
  });
});
