import { describe, expect, it } from "vitest";

import { fixtureNativeMessages } from "./native-messages-fixture.ts";
import { asNativeBinding } from "../../src/host/native-binding.ts";
import {
  NativeFrameInspectionUnavailableError,
  enableNativeFrameInspection,
  readNativeFrameInspection,
} from "../../src/host/native-frame-inspection-access.ts";
import {
  NativeFrameInspectionInputError,
  nativeFrameInspectionEnabled,
} from "../../src/host/native-frame-inspection.ts";
import type { NativeFrameInspectionQuery } from "../../src/host/native-frame-inspection-types.ts";
import type { NativeSessionHandle } from "../../src/host/native-public-types.ts";

const query: NativeFrameInspectionQuery = {
  transaction: "3",
  sessionGeneration: "9",
  sceneRevision: "4",
  rootEpoch: "2",
};
const witness = { ...query };
const frame = {
  engineRevision: "7",
  columns: 20,
  rows: 2,
  layout: {
    solves: 1,
    noOpSolves: 0,
    visitedNodes: 4,
    solvedNodes: 4,
    reusedNodes: 0,
    mappedNodes: 4,
    resultCopyNodes: 4,
    placements: 4,
  },
  compact: {
    cells: 40,
    defaultCells: 30,
    compactCells: 10,
    compactForegroundCells: 5,
    compactBackgroundCells: 10,
    tableCells: 0,
  },
  encoder: { diffOperations: 5, ansiBytes: 64, ansiSpans: 5, noop: false },
};

function available(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { status: "available", refusal: null, witness, frame, ...overrides };
}

function refused(
  refusal: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { status: "refused", refusal, witness: null, frame: null, ...overrides };
}

interface Calls {
  readonly enabled: unknown[];
  readonly read: unknown[];
}

let artifacts = 0;

function session(
  reader: (request: unknown) => unknown,
  calls: Calls = { enabled: [], read: [] },
  exportsInspection = true,
): NativeSessionHandle {
  const base: Record<string, unknown> = {
    dispose: () => undefined,
    isDisposed: () => false,
    commit: () => ({ accepted: true, queued: 0, transaction: "1", woke: false }),
    drainEvents: () => [],
    pendingEvents: () => 0,
    feedInput: () => 0,
    drainInputEvents: () => new Uint8Array(),
    pendingInputEvents: () => 0,
    resize: () => ({ columns: 1, rows: 1, sequence: "1", woke: false }),
    drainOutput: () => new Uint8Array(),
    pendingOutput: () => 0,
    lastFrameRevision: () => null,
    setWakeHandler: () => undefined,
    wakeCount: () => 0,
  };
  if (exportsInspection) {
    base.enableFrameInspection = (enabled: unknown) => void calls.enabled.push(enabled);
    base.readFrameInspection = (request: unknown) => {
      calls.read.push(request);
      return reader(request);
    };
  }
  return asNativeBinding(
    {
      NativeSession: class NativeSession {
        readonly #methods = base;

        constructor() {
          Object.assign(this, this.#methods);
        }
      },
      nativeMessages: fixtureNativeMessages,
      create: () => base,
    },
    `native-frame-inspection-${(artifacts += 1)}`,
  ).create();
}

describe("native frame inspection adapter", () => {
  it("round-trips an available read and freezes the result", () => {
    const calls: Calls = { enabled: [], read: [] };
    const handle = session(() => available(), calls);
    enableNativeFrameInspection(handle, true);
    const result = readNativeFrameInspection(handle, query);
    expect(result.status).toBe("available");
    expect(result.frame?.compact.compactBackgroundCells).toBe(10);
    expect(result.frame?.encoder).toEqual(frame.encoder);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.frame?.layout)).toBe(true);
    expect(calls.enabled).toEqual([true]);
    expect(calls.read).toEqual([query]);
    enableNativeFrameInspection(handle, false);
    expect(calls.enabled.at(-1)).toBe(false);
  });

  it("returns every refusal code without data", () => {
    for (const code of [
      "closed",
      "disabled",
      "output-unproven",
      "unpublished",
      "evicted",
      "stale-witness",
    ]) {
      const result = readNativeFrameInspection(
        session(() => refused(code)),
        query,
      );
      expect(result).toEqual({ status: "refused", refusal: code, witness: null, frame: null });
    }
  });

  it("rejects malformed caller input before the binding is reached", () => {
    const calls: Calls = { enabled: [], read: [] };
    const handle = session(() => available(), calls);
    for (const bad of [
      { ...query, transaction: "0" },
      { ...query, transaction: "01" },
      { ...query, rootEpoch: "18446744073709551616" },
    ]) {
      expect(() => readNativeFrameInspection(handle, bad)).toThrow(NativeFrameInspectionInputError);
    }
    expect(() => nativeFrameInspectionEnabled("yes")).toThrow(NativeFrameInspectionInputError);
    expect(calls).toEqual({ enabled: [], read: [] });
  });

  it("rejects artifact results that violate the contract", () => {
    const bad: Record<string, unknown>[] = [
      available({ witness: { ...witness, transaction: "4" } }),
      available({ frame: { ...frame, compact: { ...frame.compact, defaultCells: 29 } } }),
      available({
        frame: { ...frame, compact: { ...frame.compact, compactBackgroundCells: 11 } },
      }),
      available({
        frame: { ...frame, encoder: { ...frame.encoder, noop: true, diffOperations: 1 } },
      }),
      available({ frame: { ...frame, columns: -1 } }),
      available({ refusal: "disabled" }),
      available({ frame: null }),
      refused("disabled", { frame }),
      refused("not-a-refusal"),
      { status: "pending" },
    ];
    for (const result of bad) {
      expect(() =>
        readNativeFrameInspection(
          session(() => result),
          query,
        ),
      ).toThrow(/artifact/u);
    }
  });

  it("fails clearly when the loaded artifact lacks the exports", () => {
    const handle = session(() => available(), undefined, false);
    expect(() => enableNativeFrameInspection(handle, true)).toThrow(
      NativeFrameInspectionUnavailableError,
    );
    expect(() => readNativeFrameInspection(handle, query)).toThrow(
      NativeFrameInspectionUnavailableError,
    );
  });
});
