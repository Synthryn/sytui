import { describe, expect, it } from "vitest";
import type { UIElement } from "@sytui/jsx";

import { LogViewer, LogViewerController, MAX_LOG_VIEWER_ENTRIES } from "../src/log-viewer.ts";

function textOf(element: UIElement): string {
  const text = element.props.text;
  return (typeof text === "string" ? text : "") + element.children.map(textOf).join("");
}

describe("LogViewer", () => {
  it("retains a bounded append stream and replaces records by stable ID", () => {
    const controller = new LogViewerController({
      entries: [
        { id: "one", message: "one" },
        { id: "two", message: "two" },
      ],
      maxEntries: 2,
    });

    controller.append({ id: "three", message: "three" });
    expect(controller.snapshot.entries.map((entry) => entry.id)).toEqual(["two", "three"]);
    expect(controller.snapshot.trimmed).toBe(1);

    controller.replace("three", { message: "updated" });
    expect(controller.snapshot.entries[1]).toMatchObject({ id: "three", message: "updated" });
  });

  it("keeps a paused window anchored while new records arrive, then follows on resume", () => {
    const controller = new LogViewerController({
      entries: ["a", "b", "c"].map((message) => ({ id: message, message })),
    });
    controller.pause();

    expect(controller.materialize(2, 1).map((entry) => entry.id)).toEqual(["b", "c"]);
    controller.append({ id: "d", message: "d" });
    expect(controller.materialize(2).map((entry) => entry.id)).toEqual(["b", "c"]);

    controller.resume();
    expect(controller.materialize(2).map((entry) => entry.id)).toEqual(["c", "d"]);
  });

  it("applies caller filtering before search and keeps selection on stable records", () => {
    const surface = LogViewer({
      entries: [
        { id: "info", level: "info", message: "ready" },
        { id: "error", level: "error", message: "worker failed" },
      ],
      filter: (entry) => entry.level === "error",
      search: "FAILED",
      selectedId: "error",
      maxMaterialized: 4,
      columns: 20,
    });

    expect(surface.children).toHaveLength(1);
    expect(textOf(surface)).toContain("worker failed");
    expect(surface.children[0]?.props.semantics).toMatchObject({
      state: { selected: true },
    });
    expect(surface.children[0]?.children[0]?.props).toMatchObject({ selectable: true });
  });

  it("bounds a forced large materialization and preserves row identity on replacement", () => {
    const entries = Array.from({ length: MAX_LOG_VIEWER_ENTRIES + 4 }, (_, index) => ({
      id: `entry-${String(index)}`,
      message: `line ${String(index)}`,
    }));
    const first = LogViewer({ entries, maxMaterialized: 513, columns: 1 });
    const replacement = LogViewer({
      entries: entries
        .slice(0, -1)
        .concat([{ id: `entry-${String(MAX_LOG_VIEWER_ENTRIES + 3)}`, message: "updated" }]),
      maxMaterialized: 513,
      columns: 1,
    });

    expect(first.children.length).toBeLessThanOrEqual(512);
    expect(replacement.children.at(-1)?.key).toBe(first.children.at(-1)?.key);
    expect(textOf(replacement)).toContain("updated");
  });

  it("keeps long IDs distinct after bounded identity hashing", () => {
    const prefix = "x".repeat(96);
    const first = LogViewer({
      entries: [
        { id: `${prefix}-a`, message: "first" },
        { id: `${prefix}-b`, message: "second" },
      ],
      maxMaterialized: 2,
      columns: 1,
    });
    const second = LogViewer({
      entries: [
        { id: `${prefix}-a`, message: "updated first" },
        { id: `${prefix}-b`, message: "updated second" },
      ],
      maxMaterialized: 2,
      columns: 1,
    });

    expect(first.children[0]?.key).not.toBe(first.children[1]?.key);
    expect(second.children[0]?.key).toBe(first.children[0]?.key);
    expect(second.children[1]?.key).toBe(first.children[1]?.key);
  });

  it("skips generated IDs already used by retained and mixed batch records", () => {
    const controller = new LogViewerController({
      entries: [{ id: "log-0", message: "retained" }],
      maxEntries: 10,
    });

    controller.appendMany([{ message: "generated" }, { id: "log-1", message: "explicit" }]);
    expect(controller.snapshot.entries.map((entry) => entry.id)).toEqual([
      "log-0",
      "log-2",
      "log-1",
    ]);
  });
});
