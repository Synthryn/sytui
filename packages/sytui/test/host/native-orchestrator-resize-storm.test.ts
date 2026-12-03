import { describe, expect, it } from "vitest";

import { createNativeOrchestrator } from "../../src/host/index.ts";
import { FakeSource, fakeSession } from "./native-orchestrator-fixtures.ts";

const MAX_PENDING = 64;
const RESIZES = 200;

function sleep(milliseconds: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

describe("a storm of resizes with commits in flight", () => {
  it("waits for drains instead of exhausting admission capacity", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true, delayCommits: true });
    const errors: unknown[] = [];
    let acknowledged = 0;
    let maxInFlight = 0;
    let size = 0;
    let frames = 0;
    let stormed!: () => void;
    const done = new Promise<void>((resolve) => {
      stormed = resolve;
    });
    // Every frame is followed by the next resize, so the orchestrator's loop is fed from
    // microtasks alone and the event loop that drains native events never gets a turn by itself.
    const nextResize = (): void => {
      size = (frames + 1) % 251;
      orchestrator.resize(size, 24);
      source.emit(BigInt(frames + 1));
    };
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      maxPending: MAX_PENDING,
      onError: (error) => {
        errors.push(error);
      },
      onCommitAcknowledged: () => {
        acknowledged += 1;
      },
      reconciler: {
        reconcile: async () => {
          await Promise.resolve();
          maxInFlight = Math.max(maxInFlight, fixture.commits.length - acknowledged);
          frames += 1;
          const remaining = [nextResize, stormed][Number(frames >= RESIZES)];
          remaining?.();
          return Uint8Array.of(size);
        },
        dispose: () => undefined,
      },
    });

    // The native worker lags: it finishes commits on its own clock, in batches.
    const worker = setInterval(() => fixture.releaseDelayedCommits(), 5);
    try {
      await done;
      await sleep(30);
      await orchestrator.flush();
    } finally {
      clearInterval(worker);
    }
    fixture.releaseDelayedCommits();
    await orchestrator.flush();

    expect(errors).toEqual([]);
    expect(orchestrator.closed).toBe(false);
    expect(maxInFlight).toBeLessThanOrEqual(MAX_PENDING);
    expect(fixture.resizes.at(-1)).toEqual([RESIZES % 251, 24]);
    expect(fixture.commits.at(-1)).toEqual(Uint8Array.of(RESIZES % 251));
    await orchestrator.disposeAsync();
  });
});
