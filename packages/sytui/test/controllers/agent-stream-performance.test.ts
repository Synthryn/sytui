import { describe, expect, it } from "vitest";

import { AgentStreamController, type AgentStreamEntry } from "../../src/controllers/index.ts";

describe("AgentStreamController bounded storage", () => {
  it("rejects an oversized batch before reading entry values", () => {
    const controller = new AgentStreamController({ maxEntries: 2 });
    let valueReads = 0;
    const entries = new Proxy<AgentStreamEntry[]>([], {
      get(): unknown {
        valueReads += 1;
        return 3;
      },
    });

    expect(controller.appendMany(entries)).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(valueReads).toBe(1);
    expect(controller.snapshot.revision).toBe(0n);
    expect(controller.snapshot.entries).toEqual([]);
  });

  it("bounds batch work to the admitted array length", () => {
    const controller = new AgentStreamController({ maxEntries: 2 });
    const entries: AgentStreamEntry[] = [
      { id: "one", kind: "assistant", status: "completed", content: "one" },
      { id: "two", kind: "assistant", status: "completed", content: "two" },
    ];
    Object.defineProperty(entries, Symbol.iterator, {
      value: (): never => {
        throw new Error("appendMany must not trust a custom iterator");
      },
    });

    expect(controller.appendMany(entries)).toMatchObject({ ok: true });
    expect(controller.snapshot.entries.map((entry) => entry.id)).toEqual(["one", "two"]);
  });
});
