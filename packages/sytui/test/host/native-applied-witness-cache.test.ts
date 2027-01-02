import { describe, expect, it } from "vitest";
import {
  appliedCommitOf,
  lastAppliedWitness,
} from "../../src/host/native-applied-witness-reader.ts";
import { nativeOptionalSessionMethods } from "../../src/host/native-session-adapter.ts";
import { nativeRequiredSessionMethods } from "../../src/host/native-required-session-methods.ts";
import type { NativeSessionValue } from "../../src/host/native-session-types.ts";

const witness = (transaction: string) => ({
  transaction,
  sessionGeneration: "1",
  sceneRevision: "1",
  rootEpoch: "1",
  columns: 80,
  rows: 24,
});
const fail = (message: string): Error => new Error(message);

function fakeSession() {
  const counts = { marshal: 0 };
  let epoch = 1;
  let current = witness("1");
  const session: NativeSessionValue = {
    dispose: () => undefined,
    isDisposed: () => false,
    commit: () => ({ accepted: true, transaction: "1", queued: 1, woke: true }),
    pendingEvents: () => 0,
    feedInput: () => 0,
    drainInputEvents: () => new Uint8Array(),
    pendingInputEvents: () => 0,
    resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
    drainOutput: () => new Uint8Array(),
    pendingOutput: () => 0,
    lastFrameRevision: () => null,
    setWakeHandler: () => undefined,
    wakeCount: () => 0,
    lastAppliedCommit: () => {
      counts.marshal += 1;
      return { ...current };
    },
    lastAppliedCommitEpoch: () => epoch,
    lastAppliedCommitWitness: () => current,
    drainEvents: () => [{ kind: "commit", transaction: "2", nodeCount: 1, applied: witness("2") }],
  };
  return {
    counts,
    session,
    apply: (transaction: string): void => {
      current = witness(transaction);
      epoch += 1;
    },
  };
}

describe("applied witness cache", () => {
  it("marshals the native witness once per epoch, however often it is read", () => {
    const { counts, session, apply } = fakeSession();
    const handle = nativeOptionalSessionMethods(session, "x", () => {}, fail);
    const first = handle.lastAppliedCommit?.();
    for (let read = 0; read < 8; read += 1) expect(handle.lastAppliedCommit?.()).toBe(first);
    expect(counts.marshal).toBe(1);
    apply("2");
    expect(handle.lastAppliedCommit?.()).not.toBe(first);
    expect(counts.marshal).toBe(2);
  });

  it("reuses the drained event witness instead of marshalling the same frame again", () => {
    const { counts, session, apply } = fakeSession();
    const optional = nativeOptionalSessionMethods(session, "x", () => {}, fail);
    const required = nativeRequiredSessionMethods(
      session,
      "x",
      () => {},
      { disposed: false, disposing: false, wakeHandler: null },
      fail,
    );
    const [event] = required.drainEvents(1);
    apply("2");
    expect(optional.lastAppliedCommit?.()).toBe(event?.applied);
    expect(counts.marshal).toBe(0);
  });
  it("reads a commit only when it is the one asked for", () => {
    const { counts, session, apply } = fakeSession();
    const handle = nativeOptionalSessionMethods(session, "x", () => {}, fail);
    apply("2");
    expect(appliedCommitOf(handle, "1")).toBeNull();
    expect(counts.marshal).toBe(0);
    expect(appliedCommitOf(handle, "2")).toBe(handle.lastAppliedCommit?.());
    expect(counts.marshal).toBe(1);
  });

  it("tells which commit was applied without reading it", () => {
    const { counts, session, apply } = fakeSession();
    const handle = nativeOptionalSessionMethods(session, "x", () => {}, fail);
    apply("2");
    expect(lastAppliedWitness(handle)).toEqual({
      transaction: "2",
      sceneRevision: "1",
      rootEpoch: "1",
    });
    expect(counts.marshal).toBe(0);
  });
});
