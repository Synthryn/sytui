import { describe, expect, it, vi } from "vitest";

import { NativeOrchestratorAdmission } from "../../src/host/native-orchestrator-admission.ts";
import { NativeRecoveryFence } from "../../src/host/native-recovery-fence.ts";

const stale = new Error(
  "SYTUI_NAPI_INVALID_STATE: native commit is stale after a newer commit was applied; submit a new commit",
);

describe("a burst of commits that newer commits overtook", () => {
  it("settles any number of them without filling the quarantine", async () => {
    const fatal = vi.fn<(error?: unknown) => void>();
    const admission = new NativeOrchestratorAdmission<string>({
      maxPending: 64,
      recoveryFence: new NativeRecoveryFence<string>({
        maxPending: 64,
        isClosed: () => false,
        admitSubmission: () => undefined,
        deliverBatch: () => undefined,
        deliverRecords: () => undefined,
        replayResize: () => Promise.resolve(),
        onReplayError: () => undefined,
        onReleased: () => undefined,
      }),
      onCommitAdmitted: undefined,
      onCommitFailure: () => undefined,
      onCommitAcknowledged: undefined,
      scheduleFatalDisposal: fatal,
      recordError: () => undefined,
    });
    for (let transaction = 1; transaction <= 600; transaction += 1) {
      const id = String(transaction);
      admission.recordCommitAdmission(
        { accepted: true, transaction: id, queued: 1, woke: false },
        "source",
      );
      admission.handleCommitFailure(id, false, stale);
      admission.assertCapacity();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    expect(fatal).not.toHaveBeenCalled();
  });

  it("does not collide when a second one arrives while a resize replay is still pending", () => {
    const fatal = vi.fn<(error?: unknown) => void>();
    const admission = new NativeOrchestratorAdmission<string>({
      maxPending: 64,
      recoveryFence: new NativeRecoveryFence<string>({
        maxPending: 64,
        isClosed: () => false,
        admitSubmission: () => undefined,
        deliverBatch: () => undefined,
        deliverRecords: () => undefined,
        replayResize: () => new Promise<void>(() => undefined),
        onReplayError: () => undefined,
        onReleased: () => undefined,
      }),
      onCommitAdmitted: undefined,
      onCommitFailure: () => undefined,
      onCommitAcknowledged: undefined,
      scheduleFatalDisposal: fatal,
      recordError: () => undefined,
    });
    for (const id of ["156", "157"]) {
      admission.recordCommitAdmission(
        { accepted: true, transaction: id, queued: 1, woke: false },
        "source",
      );
    }
    admission.handleCommitFailure("156", false, stale);
    admission.handleCommitFailure("157", false, stale);
    expect(fatal).not.toHaveBeenCalled();
  });
});
