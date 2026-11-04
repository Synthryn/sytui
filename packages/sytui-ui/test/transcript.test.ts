import { describe, expect, it, vi } from "vitest";
import type { UIElement } from "@sytui/jsx";
import { collectSceneNodeIds } from "@sytui/jsx/_internal/semantic-projection";
import {
  MAX_TRANSCRIPT_ENTRIES,
  VirtualizationController,
  type VirtualizationMeasuredCommit,
} from "@sytui/controllers";

import { Transcript, type TranscriptRecord, type TranscriptSelection } from "../src/transcript.ts";
import { MAX_RICH_TEXT_LENGTH, MAX_RICH_TEXT_RUNS, type RichTextRun } from "../src/rich-text.ts";
import { semanticRole, textOf } from "./helpers.ts";

function rows(surface: UIElement): readonly UIElement[] {
  const result: UIElement[] = [];
  const visit = (element: UIElement): void => {
    if (semanticRole(element) === "listitem") result.push(element);
    else element.children.forEach(visit);
  };
  surface.children.forEach(visit);
  return result;
}

function scrollArea(surface: UIElement): UIElement {
  const viewport = surface.children.find((child) => semanticRole(child) === "region");
  if (viewport === undefined) throw new Error("missing transcript scroll area");
  return viewport;
}

function requireRow(surface: UIElement, index: number): UIElement {
  const row = rows(surface)[index];
  if (row === undefined) throw new Error(`missing transcript row ${String(index)}`);
  return row;
}

function requireMatchingRow(surface: UIElement, matches: (row: UIElement) => boolean): UIElement {
  const row = rows(surface).find(matches);
  if (row === undefined) throw new Error("missing matching transcript row");
  return row;
}

function publicNodeId(element: UIElement): string {
  const id = collectSceneNodeIds(element).values().next().value;
  if (id === undefined) throw new Error("missing public node identity");
  return id;
}

function measuredScroll(
  offset: number,
  anchorNode?: string,
  anchorHeight = 8,
  intraChildRow = 1,
  controller = new VirtualizationController({ itemCount: 20, viewportSize: 5, offset }),
  revision = "1",
) {
  const identity = {
    transaction: revision,
    sessionGeneration: "1",
    sceneRevision: revision,
    rootEpoch: "1",
    columns: 80,
    rows: 24,
  };
  const owner = {
    node: "42",
    generation: "1",
    nativeNode: "42",
    visible: true,
    isOverlay: false,
    contentRect: { row: 0, height: 5 },
    scrollExtent: { height: 20 },
    scrollOffset: { rows: offset },
    visibleChildAnchor:
      anchorNode === undefined
        ? null
        : {
            child: { node: anchorNode, generation: "1", nativeNode: anchorNode },
            intraChildRow,
            viewportRow: 2,
          },
  };
  const commit: VirtualizationMeasuredCommit = {
    ...identity,
    geometry: {
      witness: identity,
      placements: [
        owner,
        ...(anchorNode === undefined
          ? []
          : [
              {
                node: anchorNode,
                generation: "1",
                owner: "42",
                nativeNode: anchorNode,
                nativeOwner: "42",
                rect: { row: 2 - intraChildRow, height: anchorHeight },
                contentRect: { row: 2 - intraChildRow, height: anchorHeight },
                scrollExtent: { height: anchorHeight },
                scrollOffset: { rows: 0 },
                visible: true,
                isOverlay: false,
              },
            ]),
      ],
    },
  };
  return {
    controller,
    commit,
    target: { node: "42", generation: "1", nativeNode: "42" },
  };
}

function requireChild(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error(`missing child ${String(index)}`);
  return child;
}

describe("Transcript", () => {
  it("groups adjacent authors while retaining timestamps and status", () => {
    const surface = Transcript({
      records: [
        { id: "one", author: "Ada", timestamp: "10:00", status: "running", text: "first" },
        { id: "two", author: "Ada", timestamp: "10:01", text: "second" },
        { id: "three", author: "Bob", timestamp: "10:02", status: "complete", text: "third" },
      ],
    });

    expect(textOf(surface)).toContain("Ada · 10:00 · running");
    expect(textOf(surface)).toContain("10:01");
    expect(textOf(surface)).toContain("Bob · 10:02 · complete");
    expect(textOf(surface)).not.toContain("Ada · 10:01");
  });

  it("uses native text for generic records and keeps row keys across updates", () => {
    const records: readonly TranscriptRecord[] = [
      { id: "one", author: { id: "a", label: "Ada" }, text: "before" },
      { id: "two", text: "second" },
    ];
    const first = Transcript({ records });
    const updated = Transcript({
      records: [
        { id: "one", author: { id: "a", label: "Ada" }, text: "before" },
        { id: "two", text: "after" },
      ],
    });

    expect(rows(first).map((row) => row.key)).toEqual(rows(updated).map((row) => row.key));
    expect(rows(updated).some((row) => row.children.some((child) => child.kind === "text"))).toBe(
      true,
    );
    expect(rows(updated)[1]?.children[0]?.props.selectable).toBe(true);
    expect(textOf(updated)).toContain("after");
  });

  it("keeps normalized record node keys collision-free for typed and idless keys", () => {
    const records: readonly TranscriptRecord[] = [
      { id: 1, text: "number key" },
      { id: "1", text: "string key" },
      { text: "positional key" },
      { id: "transcript-position:2", text: "literal key" },
    ];
    const first = rows(Transcript({ id: "typed", records }));
    const updated = rows(
      Transcript({
        id: "typed",
        records: [...records, { id: "later", text: "appended" }],
      }),
    );

    expect(new Set(first.map(publicNodeId)).size).toBe(first.length);
    expect(first.map((row) => row.props.id)).toEqual(
      updated.slice(0, first.length).map((row) => row.props.id),
    );
  });

  it("filters records by text and metadata before virtualizing the tail", () => {
    const surface = Transcript({
      records: [
        ...Array.from({ length: 599 }, (_, index) => ({
          id: `record-${String(index)}`,
          author: "Bob",
          text: `row ${String(index)}`,
        })),
        {
          id: "record-599",
          author: "Ada",
          text: "needle",
        },
      ],
      search: "NEEDLE",
      maxMaterialized: 10_000,
    });

    expect(rows(surface)).toHaveLength(1);
    expect(textOf(surface)).toContain("needle");
    expect(surface.props.semantics).toMatchObject({
      value: "1 matching entry",
      description: "searching for NEEDLE; following tail",
    });
  });

  it("projects selection state and stable selection actions without callbacks in native props", () => {
    const onRender = vi.fn<(_record: TranscriptRecord) => string>(() => "rendered");
    const selection: TranscriptSelection = { selectedId: "two", focusedId: "two" };
    const surface = Transcript({
      id: "transcript",
      records: [
        { id: "one", text: "one" },
        { id: "two", text: "two" },
      ],
      selection,
      selectable: true,
      renderRecord: onRender,
    });
    const selected = rows(surface)[1];

    expect(selected?.props.semantics).toMatchObject({ state: { selected: true } });
    expect(selected?.props.bindings).toMatchObject([
      { commandId: "transcript.select", keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }] },
    ]);
    expect(surface.props.renderRecord).toBeUndefined();
    expect(onRender).toHaveBeenCalledTimes(2);
  });

  it("renders attachment intent through the semantic media fallback", () => {
    const surface = Transcript({
      records: [
        {
          id: "with-media",
          text: "diagram",
          attachments: [
            { id: "diagram", alt: "architecture diagram", bounds: { columns: 8, rows: 4 } },
          ],
        },
      ],
    });

    const row = requireRow(surface, 0);
    const attachment = requireChild(row, row.children.length - 1);
    expect(attachment.props.semantics).toMatchObject({
      role: "group",
      name: "architecture diagram",
    });
    expect(requireChild(attachment, 0).kind).toBe("view");
    expect(textOf(requireChild(attachment, 0))).toContain("architecture diagram");
  });

  it("keeps a large source bounded and useful at one column", () => {
    const surface = Transcript({
      columns: 1,
      records: Array.from({ length: 10_000 }, (_, index) => ({
        id: index,
        text: `row ${String(index)}`,
      })),
      maxMaterialized: 10_000,
    });

    expect(rows(surface).length).toBeLessThanOrEqual(512);
    expect(textOf(surface)).toContain("row 9999");
    expect(textOf(surface)).not.toContain("row 0");
  });

  it.each([20, 80, 120])(
    "binds measured scroll and follows only the previously measured end at %i columns",
    (columns) => {
      const records: readonly TranscriptRecord[] = [
        { id: "old-1", text: "old 1" },
        { id: "old-2", text: "old 2" },
        { id: "new-1", text: "new 1" },
      ];
      const streamedRecords: readonly TranscriptRecord[] = [
        { id: "old-1", text: "old 1" },
        { id: "old-2", text: "old 2" },
        { id: "new-1", text: "streamed ".repeat(50) },
      ];
      const previous = Transcript({ id: "42", records, columns, maxMaterialized: 2 });
      const previousAnchor = publicNodeId(requireRow(previous, 0));
      const historyScroll = measuredScroll(10, previousAnchor, columns, Math.max(1, columns / 10));
      const history = Transcript({
        id: "42",
        records,
        columns,
        maxMaterialized: 2,
        measuredScroll: historyScroll,
      });
      const historyViewport = scrollArea(history);

      expect(history.props.semantics).toMatchObject({
        role: "log",
        description: "scroll position retained",
      });
      expect(rows(history).map(textOf)).toEqual(["old 2", "new 1"]);
      expect(historyViewport.props.offsetRow).toBe(10);
      expect(historyViewport.props.bindings).toMatchObject([
        {
          commandId: "virtualization.scroll",
          keyboardRoutes: [
            { keys: ["ArrowUp"] },
            { keys: ["ArrowDown"] },
            { keys: ["PageUp"] },
            { keys: ["PageDown"] },
            { keys: ["Home"] },
            { keys: ["End"] },
          ],
          pointerRoutes: [{ gesture: "scroll", button: null }],
        },
      ]);

      const streamed = Transcript({
        id: "42",
        records: streamedRecords,
        columns,
        maxMaterialized: 2,
        measuredScroll: historyScroll,
      });
      expect(rows(streamed).map((row) => row.props.id)).toEqual(
        rows(history).map((row) => row.props.id),
      );
      expect(scrollArea(streamed).props.offsetRow).toBe(10);
      expect(streamed.props.semantics).toMatchObject({ description: "scroll position retained" });
      expect(textOf(streamed)).toContain("streamed");

      const tail = Transcript({
        id: "42",
        records,
        columns,
        maxMaterialized: 2,
        measuredScroll: measuredScroll(15),
      });
      expect(rows(tail).map(textOf)).toEqual(["old 2", "new 1"]);
      expect(tail.props.semantics).toMatchObject({ description: "following tail" });

      const previousTail = Transcript({ id: "42", records, columns, maxMaterialized: 2 });
      const appliedAtEnd = measuredScroll(15, publicNodeId(requireRow(previousTail, 1)));
      Transcript({ id: "42", records, columns, maxMaterialized: 2, measuredScroll: appliedAtEnd });
      const appendedRecords = [...records, { id: "newest", text: "newest" }];
      const appendedTail = Transcript({
        id: "42",
        records: appendedRecords,
        columns,
        maxMaterialized: 2,
      });
      const freshAtEnd = measuredScroll(
        15,
        publicNodeId(requireRow(appendedTail, 1)),
        8,
        1,
        appliedAtEnd.controller,
        "2",
      );
      const following = Transcript({
        id: "42",
        records: appendedRecords,
        columns,
        maxMaterialized: 2,
        measuredScroll: freshAtEnd,
      });
      expect(rows(following).map(textOf)).toEqual(["new 1", "newest"]);
      expect(following.props.semantics).toMatchObject({ description: "following tail" });
    },
  );

  it("does not jump to the tail without a measured end and fails closed after disposal", () => {
    const records: readonly TranscriptRecord[] = [
      { id: "old-1", text: "old 1" },
      { id: "old-2", text: "old 2" },
      { id: "new-1", text: "new 1" },
    ];
    const initial = Transcript({ id: "42", records, maxMaterialized: 2 });
    expect(scrollArea(initial).props.offsetRow).toBe(0);

    const fixedWindow = Transcript({ records, followTail: false, offset: 1, maxMaterialized: 1 });
    expect(rows(fixedWindow).map(textOf)).toEqual(["old 2"]);

    const topScroll = measuredScroll(0);
    const top = Transcript({
      id: "42",
      records,
      maxMaterialized: 2,
      measuredScroll: topScroll,
    });
    expect(rows(top).map(textOf)).toEqual(["old 1", "old 2"]);
    expect(scrollArea(top).props.offsetRow).toBe(0);

    const disposedScroll = measuredScroll(15);
    disposedScroll.controller.dispose();
    const disposed = Transcript({
      id: "42",
      records,
      maxMaterialized: 2,
      measuredScroll: disposedScroll,
    });
    expect(rows(disposed).map(textOf)).toEqual(["old 1", "old 2"]);
    expect(scrollArea(disposed).props.semantics).toMatchObject({
      value: "scroll geometry rejected",
      state: { disabled: true },
    });
  });

  it.each([20, 80, 120])(
    "retains a visible variable-height record around the history window at %i columns",
    (columns) => {
      const source: readonly TranscriptRecord[] = [
        ...Array.from({ length: 350 }, (_, index) => ({
          id: `row-${String(index)}`,
          text: `row ${String(index)}`,
        })),
        { id: "row-350", text: "x".repeat(2_000) },
        ...Array.from({ length: 349 }, (_, index) => ({
          id: `row-${String(index + 351)}`,
          text: `row ${String(index + 351)}`,
        })),
      ];
      const previous = Transcript({
        id: "42",
        records: source,
        columns,
        followTail: false,
        offset: 188,
        maxMaterialized: 512,
      });
      const anchorRow = requireMatchingRow(previous, (row) => textOf(row).includes("x".repeat(20)));
      const anchorNode = publicNodeId(anchorRow);
      const anchorHeight = Math.max(16, Math.ceil(2_000 / columns));
      const intraChildRow = Math.min(anchorHeight - 1, Math.max(1, Math.floor(columns / 10)));
      const measured = measuredScroll(10, anchorNode, anchorHeight, intraChildRow);
      const appended = [
        ...source,
        ...Array.from({ length: 300 }, (_, index) => ({
          id: `row-${String(700 + index)}`,
          text: `row ${String(700 + index)}`,
        })),
      ];
      const visible = Transcript({
        id: "42",
        records: appended,
        columns,
        followTail: false,
        offset: 188,
        maxMaterialized: 512,
        measuredScroll: measured,
      });
      const visibleRows = rows(visible);

      expect(visibleRows).toHaveLength(512);
      expect(visibleRows.map(textOf)).toContain("x".repeat(2_000));
      expect(textOf(requireRow(visible, 0))).toContain("row 95");
      expect(textOf(requireRow(visible, 511))).toContain("row 606");
    },
  );

  it("clamps to the explicit logical offset when its measured record was removed", () => {
    const source: readonly TranscriptRecord[] = Array.from({ length: 700 }, (_, index) => ({
      id: `row-${String(index)}`,
      text: `row ${String(index)}`,
    }));
    const previous = Transcript({
      id: "42",
      records: source,
      followTail: false,
      offset: 188,
      maxMaterialized: 512,
    });
    const removed = requireRow(previous, 350 - 188);
    const measured = measuredScroll(10, publicNodeId(removed));
    const remaining = source.filter((record) => record.id !== "row-350");
    const visible = Transcript({
      id: "42",
      records: remaining,
      followTail: false,
      offset: Number.MAX_SAFE_INTEGER,
      maxMaterialized: 512,
      measuredScroll: measured,
    });

    expect(rows(visible)).toHaveLength(512);
    expect(textOf(requireRow(visible, 0))).toContain("row 187");
    expect(textOf(requireRow(visible, 511))).toContain("row 699");
  });

  it("admits the newest record when the logical source exceeds the tail bound", () => {
    const source = [
      ...Array.from({ length: MAX_TRANSCRIPT_ENTRIES }, (_, index) => ({
        id: `old-${String(index)}`,
        text: `old ${String(index)}`,
      })),
      { id: "newest", text: "newest visible needle" },
    ];
    const visible = Transcript({ records: source, maxMaterialized: 2 });
    const searchable = Transcript({ records: source, search: "needle", maxMaterialized: 2 });

    expect(textOf(visible)).toContain("newest visible needle");
    expect(textOf(searchable)).toContain("newest visible needle");
    expect(searchable.props.semantics).toMatchObject({ value: "1 matching entry" });
  });

  it("keeps duplicate identities independently selectable and exposes both navigation routes", () => {
    const surface = Transcript({
      id: "duplicate-transcript",
      records: [
        { id: "same", text: "first" },
        { id: "same", text: "second" },
      ],
      activeId: "same:1",
      selectedId: "same:1",
      selectable: true,
      navigation: true,
    });
    const duplicateRows = rows(surface);
    const first = duplicateRows[0];
    const second = duplicateRows[1];

    expect(first?.props.id).not.toBe(second?.props.id);
    expect(first?.props.semantics).toMatchObject({ state: { selected: false } });
    expect(second?.props.semantics).toMatchObject({
      state: { selected: true },
      description: "active transcript record",
    });
    expect(second?.props.bindings).toMatchObject([
      { commandId: "transcript.select" },
      { commandId: "selection.previous", keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["k"] }] },
      { commandId: "selection.next", keyboardRoutes: [{ keys: ["ArrowDown"] }, { keys: ["j"] }] },
    ]);
  });

  it.each(["richText", "spans"] as const)(
    "rejects oversized %s before reading proxied runs",
    (field) => {
      let runReads = 0;
      const runs = new Proxy<RichTextRun[]>(
        Array.from({ length: MAX_RICH_TEXT_RUNS + 1 }, () => ({ text: "x" })),
        {
          get(target, property, receiver) {
            runReads += Number(Number.isSafeInteger(Number(String(property))));
            return Reflect.get(target, property, receiver) as unknown;
          },
        },
      );

      const record: TranscriptRecord = { [field]: runs };
      expect(() => Transcript({ records: [record] })).toThrow(/RichText accepts at most 512 runs/u);
      expect(runReads).toBe(0);
    },
  );

  it.each(["richText", "spans"] as const)("rejects malformed %s runs", (field) => {
    const malformedRun: RichTextRun = { text: "valid" };
    Object.defineProperty(malformedRun, "text", { value: 42 });
    const record: TranscriptRecord = { [field]: [malformedRun] };
    expect(() => Transcript({ records: [record] })).toThrow(/RichText run 0 must be an object/u);
  });

  it.each(["richText", "spans"] as const)("admits exactly %s runs", (field) => {
    const runs = Array.from({ length: MAX_RICH_TEXT_RUNS }, () => ({ text: "x" }));
    const surface = Transcript({ records: [{ [field]: runs }] });

    expect(rows(surface)).toHaveLength(1);
    expect(textOf(surface)).toContain("x".repeat(MAX_RICH_TEXT_RUNS));
  });

  it("rejects aggregate rich text length before rereading proxied text", () => {
    let textReads = 0;
    const tracked = (text: string): RichTextRun =>
      new Proxy(
        { text },
        {
          get(target, property, receiver) {
            textReads += Number(property === "text");
            return Reflect.get(target, property, receiver) as unknown;
          },
        },
      );
    const runs = [
      tracked("x".repeat(MAX_RICH_TEXT_LENGTH)),
      ...Array.from({ length: MAX_RICH_TEXT_RUNS - 1 }, () => tracked("x")),
    ];

    expect(() => Transcript({ records: [{ richText: runs }] })).toThrow(
      /RichText accepts at most 1000000 UTF-16 code units/u,
    );
    expect(textReads).toBe(2);
  });

  it("admits aggregate rich text length exactly at the limit", () => {
    const runs = [{ text: "x".repeat(MAX_RICH_TEXT_LENGTH - 1) }, { text: "x" }];
    const surface = Transcript({ records: [{ richText: runs }] });

    expect(rows(surface)).toHaveLength(1);
  });
});
