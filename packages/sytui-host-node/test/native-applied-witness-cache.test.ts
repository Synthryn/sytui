import { describe, expect, it } from "vitest";
import {
  nativeOptionalSessionMethods,
  nativeRequiredSessionMethods,
} from "../src/native-session-adapter.ts";
import type { NativeSessionValue } from "../src/native-session-types.ts";

const witness = (transaction: string) => ({
  transaction,
  session_generation: "1",
  scene_revision: "1",
  root_epoch: "1",
  columns: 80,
  rows: 24,
});
const fail = (message: string): Error => new Error(message);

function fakeSession() {
  const counts = { marshal: 0 };
  let epoch = 1;
  let current = witness("1");
  const session = {
    lastAppliedCommit: () => {
      counts.marshal += 1;
      return { ...current };
    },
    lastAppliedCommitEpoch: () => epoch,
    lastAppliedCommitTransaction: () => current.transaction,
    drainEvents: () => [{ kind: "commit", transaction: "2", nodeCount: 1, applied: witness("2") }],
  } as unknown as NativeSessionValue;
  return {
    counts,
    session,
    apply(transaction: string) {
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
    const [event] = required.drainEvents.call(undefined, 1);
    apply("2");
    expect(optional.lastAppliedCommit?.()).toBe(event?.applied);
    expect(counts.marshal).toBe(0);
  });
});
