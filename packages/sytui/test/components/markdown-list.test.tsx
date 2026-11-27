import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "../../src/components/markdown/index.ts";
import { mount, unmountAll } from "./support.ts";

const numbered = (from: number, count: number, tail = ""): string =>
  Array.from({ length: count }, (_, index) => `${from + index}. body ${from + index}${tail}`).join(
    "\n",
  );

/** The painted rows that hold `word`, trailing blanks dropped. */
async function rowsWith(source: string, word: string): Promise<string[]> {
  const view = await mount(h(Markdown, { source }), { columns: 40, rows: 20 });
  return view
    .frame()
    .split("\n")
    .map((row) => row.trimEnd())
    .filter((row) => row.includes(word));
}

const columnOf = (rows: readonly string[], word: string): number[] =>
  rows.map((row) => row.indexOf(word));

const columnAt = (rows: readonly string[], word: string, at: number): number =>
  columnOf(rows, word)[at] ?? Number.NaN;

describe("Markdown list marker column", () => {
  afterEach(unmountAll);

  it("starts every body in one column however many digits the markers have", async () => {
    const rows = await rowsWith(numbered(8, 6), "body");
    expect(rows).toHaveLength(6);
    expect(new Set(columnOf(rows, "body")).size).toBe(1);
  });

  it("right-aligns the numbers against their bodies", async () => {
    const rows = await rowsWith(numbered(8, 4), "body");
    expect(rows.map((row) => row.indexOf(".") + 1 === row.indexOf("body") - 1)).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  it("widens the column of a list that grows past nine items", async () => {
    const short = await rowsWith(numbered(1, 9), "body");
    const long = await rowsWith(numbered(1, 10), "body");
    expect(columnAt(long, "body", 0)).toBe(columnAt(short, "body", 0) + 1);
  });

  it("sizes a list by its own markers, not by another list's", async () => {
    const rows = await rowsWith(`${numbered(1, 2)}\n\ntext\n\n${numbered(99, 3)}`, "body");
    const columns = columnOf(rows, "body");
    expect(columns[0]).toBe(columns[1]);
    expect(columns[2]).toBe(columns[3]);
    expect(columnAt(rows, "body", 2)).toBeGreaterThan(columnAt(rows, "body", 0));
  });
});

describe("Markdown inline code chip", () => {
  afterEach(unmountAll);

  it("is its characters and one cell of padding each side, with the punctuation against it", async () => {
    const [row] = await rowsWith("Edit `greet.ts`: add it", "greet");
    expect(row).toBe("Edit  greet.ts : add it");
  });
});
