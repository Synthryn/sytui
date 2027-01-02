import { setImmediate as nextTurn } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";

import { createNativeOrchestrator } from "../../src/host/index.ts";
import { encodedKey, FakeSource, fakeSession } from "./native-orchestrator-fixtures.ts";

/** The worker answers once per turn of the event loop, for as many turns as any wait may take. */
async function turns(
  fixture: ReturnType<typeof fakeSession>,
  isReached: () => boolean,
): Promise<void> {
  for (let turn = 0; turn < 200 && !isReached(); turn += 1) {
    fixture.releaseDelayedCommits();
    await nextTurn();
  }
}

describe("flush while there is always a next frame", () => {
  it("settles once the change asked for is applied", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true, delayCommits: true });
    let applied = 0;
    let frames = 0;
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      maxPending: 4,
      onCommitAcknowledged: (acknowledgement) => {
        applied = Number(acknowledgement.transaction);
      },
      reconciler: {
        reconcile: async () => {
          await Promise.resolve();
          frames += 1;
          // The next frame is due before this one is on its way.
          source.emit(BigInt(frames));
          return Uint8Array.of(1);
        },
        dispose: () => undefined,
      },
    });
    const worker = setInterval(() => fixture.releaseDelayedCommits(), 1);
    try {
      await vi.waitFor(() => expect(applied).toBeGreaterThan(2));
      const askedAfter = frames;
      source.emit(1_000n);
      const flushed = orchestrator.flush().then(() => "settled");
      const waiting = vi.waitFor(() => expect(frames).toBeGreaterThan(askedAfter + 200), 30_000);
      const outcome = await Promise.race([flushed, waiting.then(() => "still waiting")]);
      expect(outcome).toBe("settled");
      expect(applied).toBeGreaterThan(askedAfter);
      await waiting;
    } finally {
      clearInterval(worker);
      await orchestrator.disposeAsync();
    }
  });

  it("joins the input and the frames known by then when it waits until idle", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true, delayCommits: true });
    const handled: number[] = [];
    let applied = 0;
    let frames = 0;
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      maxPending: 4,
      onInput: () => void handled.push(frames),
      onCommitAcknowledged: (acknowledgement) => {
        applied = Number(acknowledgement.transaction);
      },
      reconciler: {
        reconcile: async () => {
          await Promise.resolve();
          frames += 1;
          source.emit(BigInt(frames));
          return Uint8Array.of(1);
        },
        dispose: () => undefined,
      },
    });
    await turns(fixture, () => applied > 2);
    const askedAfter = frames;
    fixture.enqueueInput(encodedKey(1n));
    let isIdle = false;
    const idle = orchestrator.whenIdle().then(() => (isIdle = true));
    await turns(fixture, () => isIdle);

    expect(isIdle).toBe(true);
    expect(handled).toHaveLength(1);
    expect(applied).toBeGreaterThanOrEqual(askedAfter);
    await orchestrator.disposeAsync();
    await idle;
  });
});
