import { describe, expect, it } from "vitest";

import { AgentStreamController, type AgentStreamEntry } from "../../src/controllers/index.ts";

describe("agent workflow controller scale", () => {
  it("keeps high-volume stream appends bounded while retaining immutable checkpoints", () => {
    const controller = new AgentStreamController({ maxEntries: 16_384 });
    const checkpoints: Array<readonly AgentStreamEntry[]> = [];
    for (let index = 0; index < 1; index += 1) {
      expect(
        controller.append({
          id: `entry-${String(index)}`,
          kind: "assistant",
          status: "completed",
          content: "x",
        }),
      ).toMatchObject({ ok: true });
    }
    checkpoints.push(controller.snapshot.entries);
    for (let index = 1; index < 8_192; index += 1) {
      expect(
        controller.append({
          id: `entry-${String(index)}`,
          kind: "assistant",
          status: "completed",
          content: "x",
        }),
      ).toMatchObject({ ok: true });
    }
    checkpoints.push(controller.snapshot.entries);
    for (let index = 8_192; index < 16_384; index += 1) {
      expect(
        controller.append({
          id: `entry-${String(index)}`,
          kind: "assistant",
          status: "completed",
          content: "x",
        }),
      ).toMatchObject({ ok: true });
    }
    checkpoints.push(controller.snapshot.entries);
    for (let index = 16_384; index < 32_000; index += 1) {
      expect(
        controller.append({
          id: `entry-${String(index)}`,
          kind: "assistant",
          status: "completed",
          content: "x",
        }),
      ).toMatchObject({ ok: true });
    }
    checkpoints.push(controller.snapshot.entries);

    expect(controller.snapshot.entries).toHaveLength(16_384);
    expect(controller.snapshot.entries[0]?.id).toBe("entry-15616");
    expect(controller.snapshot.entries.at(-1)?.id).toBe("entry-31999");
    expect(controller.snapshot.trimmed).toBe(15_616);
    expect(checkpoints[0]).toHaveLength(1);
    expect(checkpoints[0]?.[0]?.id).toBe("entry-0");
    expect(checkpoints[1]).toHaveLength(8_192);
    expect(checkpoints[1]?.[0]?.id).toBe("entry-0");
    expect(checkpoints[2]).toHaveLength(16_384);
    expect(checkpoints[2]?.[0]?.id).toBe("entry-0");
    expect(checkpoints[3]).toHaveLength(16_384);
    expect(checkpoints[3]?.[0]?.id).toBe("entry-15616");
  });

  it("updates keyed rows without rebuilding the retained stream", () => {
    const controller = new AgentStreamController({ maxEntries: 12_000 });
    for (let index = 0; index < 12_000; index += 1) {
      expect(
        controller.append({
          id: `row-${String(index)}`,
          kind: "tool",
          status: "completed",
          content: "result",
        }),
      ).toMatchObject({ ok: true });
    }
    const checkpoint = controller.snapshot.entries;
    for (let index = 0; index < 1_000; index += 1) {
      expect(controller.update(`row-${String(index * 11)}`, { title: "indexed" })).toMatchObject({
        ok: true,
      });
    }

    expect(controller.snapshot.entries).toHaveLength(12_000);
    expect(controller.snapshot.entries[0]).toMatchObject({ id: "row-0", title: "indexed" });
    expect(checkpoint[0]).toMatchObject({ id: "row-0" });
    expect(checkpoint[0]?.title).toBeUndefined();
    expect(checkpoint[11]?.title).toBeUndefined();
  });
});
