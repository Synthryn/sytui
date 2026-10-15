import { describe, expect, it } from "vitest";
import { loadedNativeCleanupJournalBinding } from "../src/native-binding.ts";

class CursorJournal {
  readonly outcome = "retained";
  readonly root = "/home/test/.sytui";
  static identities: readonly string[] = [];
  static forScavengeCursor(device: string, inode: string): CursorJournal {
    this.identities = [device, inode];
    return new CursorJournal();
  }
  reconcile(): unknown {
    return { outcome: "preserved", reserved: 0, live: 1 };
  }
  reserve(): unknown {
    return { outcome: "retained", reserved: 1, live: 1 };
  }
  commit(): unknown {
    return { outcome: "retained", reserved: 0, live: 1 };
  }
  finalize(): unknown {
    return { outcome: "preserved", reserved: 0, live: 1 };
  }
  preserve(): unknown {
    return { outcome: "preserved", reserved: 0, live: 1 };
  }
  attestPreserved(): unknown {
    return { outcome: "preserved", reserved: 0, live: 1 };
  }
  close(): void {}
}

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("fixture value missing");
  return value;
}

describe("private cursor journal factory", () => {
  it("forwards only identity strings to the fixed-root native factory", () => {
    const binding = loadedNativeCleanupJournalBinding(CursorJournal, "/native.node", true);
    const factory = required(binding.createScavengeCursorCleanupJournal);
    const journal = factory({ device: 10n, inode: 20n });
    expect(CursorJournal.identities).toEqual(["10", "20"]);
    expect(journal.root).toBe("/home/test/.sytui");
    expect(journal.reconcile()).toEqual({ outcome: "preserved", reserved: 0, live: 1 });
    journal.close();
    expect(() => journal.reconcile()).toThrow("closed");
    expect(() => factory({ device: -1n, inode: 20n })).toThrow("identity is invalid");
  });
  it("does not fall back to the runtime constructor when the factory or retirement is missing", () => {
    class RuntimeOnlyJournal {
      readonly outcome = "retained";
    }
    expect(
      loadedNativeCleanupJournalBinding(RuntimeOnlyJournal, "/old.node", true)
        .createScavengeCursorCleanupJournal,
    ).toBeUndefined();
    const withoutRetirement = loadedNativeCleanupJournalBinding(CursorJournal, "/native.node");
    expect(withoutRetirement.createScavengeCursorCleanupJournal).toBeUndefined();
    const runtime = required(withoutRetirement.createCleanupJournal);
    const journal = runtime();
    expect(journal.outcome).toBe("retained");
    journal.close();
  });
});
