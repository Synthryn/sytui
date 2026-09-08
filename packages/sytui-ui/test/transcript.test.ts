import { describe, expect, it, vi } from "vitest";
import type { UIElement } from "@sytui/jsx";

import { Transcript, type TranscriptRecord, type TranscriptSelection } from "../src/transcript.ts";
import { MAX_TRANSCRIPT_ENTRIES } from "@sytui/controllers";
import { MAX_RICH_TEXT_LENGTH, MAX_RICH_TEXT_RUNS, type RichTextRun } from "../src/rich-text.ts";
import { semanticRole } from "./helpers.ts";

function textOf(element: UIElement): string {
  const own = element.props.text;
  return (typeof own === "string" ? own : "") + element.children.map(textOf).join("");
}

function rows(surface: UIElement): readonly UIElement[] {
  return surface.children.filter((child) => semanticRole(child) === "listitem");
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

    const row = requireChild(surface, 0);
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

    expect(surface.children.length).toBeLessThanOrEqual(512);
    expect(textOf(surface)).toContain("row 9999");
    expect(textOf(surface)).not.toContain("row 0");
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
