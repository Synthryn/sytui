// The cell route's structured result for the twenty most used classes (fixtures/tailwind-probe/
// fidelity.ts): glyphs, rows and cell attributes, never an image. An `approximate` row also shows
// the approximation: the class draws what a cheaper class draws.
import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { fidelity } from "./fixtures/tailwind-probe/fidelity.ts";
import { mount, unmountAll } from "./components/support.ts";

const text = (className: string, content = "ab"): ReactElement => h("text", { className }, content);
const box = (className: string): ReactElement => h("view", { className }, text(""));
const backdrop = (inner: ReactElement): ReactElement =>
  h("view", { className: "w-[320px] h-[128px] bg-zinc-800" }, inner);

/** The frame's lines. */
async function lines(element: ReactElement): Promise<string[]> {
  const view = await mount(element, { columns: 20, rows: 8, painted: true });
  return view.frame().split("\n");
}

/** The background colour of every cell of the first rows and rows of ten columns. */
async function backgrounds(element: ReactElement) {
  const view = await mount(element, { columns: 20, rows: 8, painted: true });
  return Array.from({ length: 6 }, (_, row) =>
    Array.from({ length: 10 }, (_unused, column) => view.cellAt(row, column).background),
  );
}

/** The emphasis attributes of the painted "ab". */
async function emphasis(className: string) {
  const view = await mount(h("view", {}, text(className)), { columns: 20, rows: 8, painted: true });
  const { bold, italic, underline } = view.cell("ab");
  return { bold, italic, underline };
}

const bordered = (extra: string): ReactElement =>
  box(`border border-white w-[48px] h-[48px] ${extra}`);
const card = (extra: string): ReactElement =>
  backdrop(h("view", { className: `m-2 bg-blue-600 w-[48px] h-[48px] ${extra}` }, text("")));
const ROUNDED = ["╭────╮", "│ab  │", "╰────╯"];

describe("cell route fidelity of the twenty most used classes", () => {
  afterEach(unmountAll);

  it("grades exactly the classes the fidelity table lists", () => {
    expect(fidelity.map((row) => row.className).toSorted()).toEqual(
      [
        "flex",
        "items-center",
        "justify-between",
        "w-full",
        "p-4",
        "gap-2",
        "text-center",
        "font-bold",
        "italic",
        "underline",
        "uppercase",
        "truncate",
        "bg-blue-600",
        "border",
        "border-2",
        "rounded",
        "rounded-full",
        "shadow-lg",
        "opacity-50",
        "ring-2",
      ].toSorted(),
    );
    // A row without a note is exact on both routes; every other row says why.
    expect(
      new Set(fidelity.filter((row) => row.note === "").map((row) => row.cell + row.kitty)),
    ).toEqual(new Set(["exactexact"]));
  });

  it("lays out flex, alignment and width exactly", async () => {
    expect(await lines(h("view", { className: "flex" }, text("", "a"), text("", "b")))).toEqual([
      "ab",
    ]);
    expect(
      await lines(h("view", { className: "flex h-[64px] items-center" }, text("", "a"))),
    ).toEqual(["", "", "a"]);
    expect(
      await lines(
        h("view", { className: "flex w-[160px] justify-between" }, text("", "a"), text("", "b")),
      ),
    ).toEqual([`a${" ".repeat(18)}b`]);
    expect(await lines(h("view", { className: "w-[160px]" }, text("w-full text-right")))).toEqual([
      `${" ".repeat(18)}ab`,
    ]);
    expect(await lines(h("view", {}, text("w-[80px] text-center")))).toEqual(["    ab"]);
  });

  it("snaps spacing to whole cells: p-4 is 2 columns and 1 row, gap-2 and gap-4 both one row", async () => {
    expect(await lines(h("view", { className: "p-4" }, text("")))).toEqual(["", "  ab"]);
    const gapped = (gap: string): ReactElement =>
      h("view", { className: `flex flex-col ${gap}` }, text("", "a"), text("", "b"));
    expect(await lines(gapped("gap-2"))).toEqual(["a", "", "b"]);
    expect(await lines(gapped("gap-2"))).toEqual(await lines(gapped("gap-4")));
  });

  it("draws emphasis, case, truncation and colour as cell attributes and glyphs", async () => {
    expect(await emphasis("font-bold")).toEqual({
      bold: true,
      italic: false,
      underline: false,
    });
    expect(await emphasis("italic")).toEqual({
      bold: false,
      italic: true,
      underline: false,
    });
    expect(await emphasis("underline")).toEqual({
      bold: false,
      italic: false,
      underline: true,
    });
    expect(await lines(h("view", {}, text("uppercase")))).toEqual(["AB"]);
    expect(await lines(h("view", {}, text("w-[48px] truncate", "abcdefgh")))).toEqual(["abcde…"]);
    // The test terminal has 256 colours: blue-600 is its nearest index.
    expect((await backgrounds(h("view", {}, text("bg-blue-600"))))[0]?.[0]).toBe(27);
  });

  it("draws a border as one-cell line glyphs, whatever its width, and a radius as corner glyphs", async () => {
    const square = ["┌────┐", "│ab  │", "└────┘"];
    expect(await lines(bordered(""))).toEqual(square);
    expect(await lines(box("border-2 border-white w-[48px] h-[48px]"))).toEqual(square);
    expect(await lines(bordered("rounded"))).toEqual(ROUNDED);
    expect(await lines(bordered("rounded-full"))).toEqual(ROUNDED);
  });

  it("draws a ring as one cell on the edges of a box three rows tall", async () => {
    expect(await lines(box("m-2 ring-2 ring-blue-500 w-[48px] h-[48px]"))).toEqual([
      "",
      " ab───┐",
      " │    │",
      " └────┘",
    ]);
  });

  it("blends opacity against a known backdrop exactly, and shifts a shadow by one cell row", async () => {
    const opaque = await backgrounds(backdrop(box("bg-blue-600 w-[48px] h-[48px]")));
    const half = await backgrounds(backdrop(box("bg-blue-600 opacity-50 w-[48px] h-[48px]")));
    expect([opaque[0]?.[0], half[0]?.[0], half[3]?.[0]]).toEqual([27, 24, 235]);
    const flat = await backgrounds(card(""));
    const shadowed = await backgrounds(card("shadow-lg"));
    // The row under the box is darker than the backdrop; nothing else changes.
    expect(flat[4]?.slice(1, 7)).toEqual(Array<number | string | null>(6).fill(235));
    expect(shadowed[4]?.slice(1, 7)).toEqual(Array<number | string | null>(6).fill(233));
    expect(shadowed.filter((_row, index) => index !== 4)).toEqual(
      flat.filter((_row, index) => index !== 4),
    );
  });
});
