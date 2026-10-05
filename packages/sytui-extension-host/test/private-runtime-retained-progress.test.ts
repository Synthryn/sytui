import { afterEach, describe, expect, it, vi } from "vitest";

import type { NativeCleanupJournalOutcome } from "../src/private-runtime-cleanup-journal.ts";

const supportedRuntime = process.platform === "darwin" || process.platform === "linux";

describe("private runtime retained cleanup progress", () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("../src/private-runtime-cleanup-journal.ts");
  });

  it.skipIf(!supportedRuntime)(
    "prescribes manual inspection instead of retry for persistent residue",
    async () => {
      const reconcile = vi.fn<() => NativeCleanupJournalOutcome>(() => "retained");
      vi.resetModules();
      vi.doMock("../src/private-runtime-cleanup-journal.ts", () => ({
        reconcilePrivateRuntimeCleanupJournal: reconcile,
      }));

      const { initializePrivateRuntime } = await import("../src/private-runtime.ts");
      let failure: unknown;
      try {
        initializePrivateRuntime(() => {});
      } catch (cause: unknown) {
        failure = cause;
      }

      expect(failure).toBeInstanceOf(Error);
      expect(failure).toHaveProperty(
        "message",
        "SYTUI_PRIVATE_RUNTIME_CLEANUP_RETAINED: cleanup remains incomplete; retry cannot clear persistent residue; stop SyTUI processes, inspect the exact attested root, and remove only confirmed residue",
      );
      expect(reconcile).toHaveBeenCalledTimes(3);
    },
  );
});
