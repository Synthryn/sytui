import { describe, expect, it } from "vitest";

import {
  AgentStreamController,
  MAX_AGENT_STREAM_TEXT_LENGTH,
  type AgentStreamEntry,
} from "../src/index.ts";
import { MAX_TEXT_DELTA_BYTES } from "../src/agent-stream-text.ts";

function running(id = "live", content = ""): AgentStreamEntry {
  return { id, kind: "assistant", status: "running", content };
}

describe("AgentStreamController text deltas", () => {
  it("appends and replaces through the indexed store without enumerating the stream", () => {
    const controller = new AgentStreamController({ maxEntries: 65_536 });
    const entries: AgentStreamEntry[] = Array.from({ length: 65_535 }, (_value, index) => ({
      id: `row-${String(index)}`,
      kind: "assistant",
      status: "completed",
      content: "x",
    }));
    entries.push(running());
    expect(controller.appendMany(entries)).toMatchObject({ ok: true });
    const checkpoint = controller.snapshot.entries;

    const started = performance.now();
    const appended = controller.appendText("live", " first");
    const replaced = controller.replaceText("live", "final");
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(appended).toMatchObject({
      ok: true,
      value: { id: "live", kind: "append", truncated: false },
    });
    expect(replaced).toMatchObject({
      ok: true,
      value: { id: "live", kind: "replace", truncated: false },
    });
    expect(checkpoint.at(-1)?.content).toBe("");
    expect(controller.materialize(1).entries[0]).toMatchObject({ id: "live", content: "final" });
  });

  it("keeps the newest append tail within the entry byte bound", () => {
    const controller = new AgentStreamController({ maxEntries: 2, maxBytes: 64 });
    expect(controller.append(running("live", "head"))).toMatchObject({ ok: true });

    const result = controller.appendText("live", "界".repeat(100));
    expect(result).toMatchObject({ ok: true, value: { truncated: true } });
    const entry = controller.snapshot.entries[0];
    expect(entry?.id).toBe("live");
    expect(entry?.content.endsWith("界")).toBe(true);
    expect(controller.snapshot.bytes).toBeLessThanOrEqual(64);
  });

  it("rejects malformed, oversized, completed, and cancelled deltas atomically", () => {
    const controller = new AgentStreamController();
    expect(controller.append(running())).toMatchObject({ ok: true });
    const before = controller.snapshot;
    expect(
      controller.appendText("live", "x".repeat(MAX_AGENT_STREAM_TEXT_LENGTH + 1)),
    ).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(controller.snapshot).toBe(before);
    expect(controller.cancel("live")).toMatchObject({ ok: true });
    const cancelled = controller.snapshot;
    expect(controller.appendText("live", "late")).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(controller.snapshot).toBe(cancelled);
  });

  it("rejects sources over the native UTF-8 delta bound before admission", () => {
    const controller = new AgentStreamController();
    expect(controller.append(running())).toMatchObject({ ok: true });
    const before = controller.snapshot;
    const sources = [
      "a".repeat(MAX_TEXT_DELTA_BYTES + 1),
      "😀".repeat(Math.floor(MAX_TEXT_DELTA_BYTES / 4) + 1),
    ];

    for (const source of sources) {
      expect(controller.appendText("live", source)).toMatchObject({
        ok: false,
        error: { code: "controller-invalid-input" },
      });
      expect(controller.snapshot).toBe(before);
    }
  });

  it("retains the active tail while older entries trim under a long stream", () => {
    const controller = new AgentStreamController({ maxEntries: 128, maxBytes: 16 * 1024 });
    for (let index = 0; index < 10_000; index += 1) {
      expect(
        controller.append({
          id: `row-${String(index)}`,
          kind: "tool",
          status: "completed",
          content: "result",
        }),
      ).toMatchObject({ ok: true });
    }
    expect(controller.append(running())).toMatchObject({ ok: true });
    expect(controller.appendText("live", ".")).toMatchObject({ ok: true });
    const window = controller.materialize(1);
    expect(window.hasEarlier).toBe(true);
    expect(window.entries[0]?.id).toBe("live");
    expect(controller.snapshot.trimmed).toBeGreaterThan(0);
  });
});
