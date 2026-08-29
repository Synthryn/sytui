import { describe, expect, it } from "vitest";

import { NativeRecoveryFence } from "../src/native-recovery-fence.ts";
import type { SemanticEventBatch } from "../src/event-decoder.ts";

const batch: SemanticEventBatch = Object.freeze({
  revision: Object.freeze({ major: 0, minor: 1 }),
  events: Object.freeze([]),
});

type ReplayFailureKind = "submission" | "input" | "resize";

interface ReplayFixture {
  readonly fence: NativeRecoveryFence<string>;
  readonly token: NonNullable<ReturnType<NativeRecoveryFence<string>["begin"]>>;
  readonly attempts: {
    submissions: number;
    inputs: number;
    resizes: number;
    releases: number;
  };
  readonly errors: unknown[];
  readonly failure: Error;
}

function requireRecoveryToken(
  fence: NativeRecoveryFence<string>,
  failure: Error,
): NonNullable<ReturnType<NativeRecoveryFence<string>["begin"]>> {
  const token = fence.begin("failed", failure);
  if (token === null) throw new Error("expected a recovery token");
  if (!fence.setRecoveryTransaction("failed", "recovery")) {
    throw new Error("expected a recovery transaction");
  }
  return token;
}

function replayFixture(kind: ReplayFailureKind): ReplayFixture {
  const failure = new Error(`${kind} replay failed`);
  const attempts = { submissions: 0, inputs: 0, resizes: 0, releases: 0 };
  const errors: unknown[] = [];
  let closed = false;
  const fence = new NativeRecoveryFence<string>({
    maxPending: 8,
    isClosed: () => closed,
    admitSubmission: () => {
      attempts.submissions += 1;
      if (kind === "submission") throw failure;
    },
    deliverBatch: () => {
      attempts.inputs += 1;
      if (kind === "input") throw failure;
    },
    deliverRecords: () => {
      attempts.inputs += 1;
      if (kind === "input") throw failure;
    },
    replayResize: () => {
      attempts.resizes += 1;
      if (kind === "resize") throw failure;
      return Promise.resolve();
    },
    onReplayError: (error) => errors.push(error),
    onReleased: () => {
      attempts.releases += 1;
    },
  });
  const token = requireRecoveryToken(fence, failure);
  expect(fence.queueSubmission(Uint8Array.of(1), "first")).toBe(true);
  expect(fence.queueSubmission(Uint8Array.of(2), "second")).toBe(true);
  expect(fence.routeBatch(batch, undefined)).toBeUndefined();
  expect(fence.routeBatch(batch, undefined)).toBeUndefined();
  return { fence, token, attempts, errors, failure };
}

describe("native recovery fence", () => {
  it.each<ReplayFailureKind>(["submission", "input", "resize"])(
    "retains the barrier and stops after a %s replay failure",
    async (kind) => {
      const fixture = replayFixture(kind);

      await expect(fixture.fence.resume(fixture.token)).rejects.toBe(fixture.failure);

      expect(fixture.fence.paused).toBe(true);
      expect(fixture.errors).toEqual([fixture.failure]);
      expect(fixture.attempts.releases).toBe(0);
      expect(fixture.fence.queueSubmission(Uint8Array.of(3), "late")).toBe(false);
      expect(fixture.fence.routeBatch(batch, undefined)).toBe(false);
      expect(fixture.fence.routeRecords([], undefined)).toBe(false);

      const attempts = { ...fixture.attempts };
      await expect(fixture.fence.resume(fixture.token)).rejects.toBe(fixture.failure);
      expect(fixture.attempts).toEqual(attempts);
    },
  );

  it("retains the barrier when release notification throws", async () => {
    const failure = new Error("release notification failed");
    const errors: unknown[] = [];
    const fence = new NativeRecoveryFence<string>({
      maxPending: 4,
      isClosed: () => false,
      admitSubmission: () => undefined,
      deliverBatch: () => undefined,
      deliverRecords: () => undefined,
      replayResize: () => Promise.resolve(),
      onReplayError: (error) => errors.push(error),
      onReleased: () => {
        throw failure;
      },
    });
    const token = requireRecoveryToken(fence, failure);

    await expect(fence.resume(token)).rejects.toBe(failure);
    expect(fence.paused).toBe(true);
    expect(errors).toEqual([failure]);

    await expect(fence.resume(token)).rejects.toBe(failure);
    expect(errors).toEqual([failure]);
  });
});
