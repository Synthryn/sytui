import { describe, expect, it } from "vitest";

import { loadedNativeCleanupJournal } from "../src/native-cleanup-journal.ts";

class FakeCleanupJournal {
  readonly outcome = "retained";
  readonly root = "/tmp/sytui-private-runtime-1";
  closed = false;

  reconcile(): unknown {
    return { outcome: "disposed", reserved: 0, live: 0 };
  }

  reserve(kind: unknown): unknown {
    return { outcome: kind === "remove" ? "retained" : "unknown", reserved: 1, live: 0 };
  }

  commit(kind: unknown, device: unknown, inode: unknown): unknown {
    return {
      outcome: kind === "remove" && device === "10" && inode === "20" ? "retained" : "conflict",
      reserved: 0,
      live: 1,
    };
  }

  finalize(device: unknown, inode: unknown): unknown {
    return {
      outcome: device === "10" && inode === "20" ? "disposed" : "conflict",
      reserved: 0,
      live: 0,
    };
  }

  preserve(device: unknown, inode: unknown): unknown {
    return {
      outcome: device === "10" && inode === "20" ? "preserved" : "conflict",
      reserved: 0,
      live: 1,
    };
  }

  attestPreserved(device: unknown, inode: unknown): unknown {
    return {
      outcome: device === "10" && inode === "20" ? "preserved" : "conflict",
      reserved: 0,
      live: 1,
    };
  }

  close(): void {
    this.closed = true;
  }
}

describe("native cleanup journal adapter", () => {
  it("validates stable outcomes and decimal identities", () => {
    const open = loadedNativeCleanupJournal(FakeCleanupJournal, "/native.node");
    const journal = open();
    expect(journal.outcome).toBe("retained");
    expect(journal.root).toBe("/tmp/sytui-private-runtime-1");
    expect(journal.reserve("remove")).toEqual({ outcome: "retained", reserved: 1, live: 0 });
    expect(journal.commit("remove", 10n, 20n)).toEqual({
      outcome: "retained",
      reserved: 0,
      live: 1,
    });
    expect(journal.finalize(10n, 20n)).toEqual({ outcome: "disposed", reserved: 0, live: 0 });
    expect(journal.preserve(10n, 20n)).toEqual({
      outcome: "preserved",
      reserved: 0,
      live: 1,
    });
    expect(journal.attestPreserved(10n, 20n)).toEqual({
      outcome: "preserved",
      reserved: 0,
      live: 1,
    });
    journal.close();
    expect(() => journal.reconcile()).toThrow("closed");
  });

  it("rejects an invalid native result shape", () => {
    class InvalidCleanupJournal extends FakeCleanupJournal {
      override reconcile(): unknown {
        return { outcome: "guessed", reserved: 0, live: 0 };
      }
    }
    const journal = loadedNativeCleanupJournal(InvalidCleanupJournal, "/native.node")();
    expect(() => journal.reconcile()).toThrow("invalid cleanup journal result");
    journal.close();
  });
});
