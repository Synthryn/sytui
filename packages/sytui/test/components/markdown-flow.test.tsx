import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "../../src/components/markdown/index.ts";
import { mount, unmountAll, withoutCaps } from "./support.ts";

const CODE =
  "We’ll download Rust through `rustup`, a command line tool for managing Rust versions.";
const LINK = "See the [page](https://example.com/x) for more options and **bold words** too.";
const WIDTHS = [30, 40, 60, 90, 150];
const PATH = "/Users/someone/projects/very/long/path/to/some/deeply/nested/file-name.tsx";

async function rowsOf(source: string, columns: number): Promise<string[]> {
  const view = await mount(h(Markdown, { source }), { painted: true, columns, rows: 12 });
  return view
    .frame()
    .split("\n")
    .map((row) => withoutCaps(row).trimEnd())
    .filter((row) => row !== "");
}

const afterOnRow = (rows: readonly string[], anchor: string): string =>
  rows.find((row) => row.includes(anchor))?.split(anchor)[1] ?? "";

/** The rows after which the next row's first word would still have fitted: a premature break. */
function earlyBreaks(rows: readonly string[], columns: number): number[] {
  return rows
    .slice(0, -1)
    .map((row, at) => ({ at, room: columns - row.length - 1, next: rows[at + 1] ?? "" }))
    .filter(({ room, next }) => (next.trimStart().split(" ")[0]?.length ?? 0) <= room)
    .map(({ at }) => at);
}

describe("Markdown inline flow", () => {
  afterEach(unmountAll);

  it.each(WIDTHS)(
    "keeps the text after an inline code span on its line while it fits, at %i columns",
    async (columns) => {
      const rows = await rowsOf(CODE, columns);
      expect(afterOnRow(rows, "rustup").trim()).toMatch(/^, a\b/u);
    },
  );

  it.each(WIDTHS)(
    "fills a line after a link and after emphasis as far as %i columns allow",
    async (columns) => {
      const rows = await rowsOf(LINK, columns);
      const tail = rows.slice(rows.findIndex((row) => row.includes("page"))).join(" ");
      expect(tail.replace(/\s+/gu, " ")).toContain("page for more options");
      expect(earlyBreaks(rows, columns)).toEqual([]);
    },
  );

  it.each(WIDTHS)("keeps every word of the sentence, in order, at %i columns", async (columns) => {
    const text = (await rowsOf(CODE, columns)).join(" ").replace(/\s+/gu, " ");
    expect(text.replace(" ,", ",")).toContain(
      "We’ll download Rust through rustup, a command line tool for managing Rust versions.",
    );
  });
});

describe("a Markdown link on two lines", () => {
  afterEach(unmountAll);

  const source =
    "Read the [very long guide to it](https://example.com/g) now, or [this](https://example.com/t).";
  const SIZE = { painted: true, columns: 20, rows: 8 } as const;

  it("breaks between its words and stays one element with one tab stop", async () => {
    const view = await mount(h(Markdown, { source, copyable: false, onOpenLink: () => {} }), SIZE);
    // "Read the very long guide" is 24 columns; "guide to it now, or this" is 24.
    expect(
      view
        .frame()
        .split("\n")
        .slice(0, 3)
        .map((row) => row.trimEnd()),
    ).toEqual(["Read the very long", "guide to it now, or", "this."]);
    await view.user.keyboard("{Tab}");
    expect(view.focused()?.name).toBe("very long guide to it");
    await view.user.keyboard("{Tab}");
    expect(view.focused()?.name).toBe("this");
  });

  it("opens from either line, and not from the words beside it", async () => {
    const opened: string[] = [];
    const onOpenLink = (uri: string): void => void opened.push(uri);
    const view = await mount(h(Markdown, { source, copyable: false, onOpenLink }), SIZE);
    const press = async (column: number, row: number): Promise<void> => {
      await view.user.pointer({ column, row, action: "down" });
      await view.user.pointer({ column, row, action: "up" });
    };
    await press(2, 0); // "Read"
    await press(13, 1); // "now"
    expect(opened).toEqual([]);
    await press(10, 0); // "very"
    await press(1, 1); // "guide"
    expect(opened).toEqual(["https://example.com/g", "https://example.com/g"]);
  });
});

describe("Markdown code span longer than the line", () => {
  afterEach(unmountAll);

  const paragraph = `See \`${PATH}\` then \`ok\` and \`a_long_snake_case_name.method\` too.`;

  it.each(Array.from({ length: 41 }, (_, index) => 20 + index))(
    "breaks inside the span and keeps every character at %i columns",
    async (columns) => {
      const view = await mount(h(Markdown, { source: paragraph }), {
        painted: true,
        columns,
        rows: 14,
      });
      const rows = view.frame().split("\n");
      expect(rows.filter((row) => row.length > columns)).toEqual([]);
      const text = rows.join("").replace(/\s+/gu, "");
      expect(text).toContain(PATH);
      expect(text).toContain("a_long_snake_case_name.method");
    },
  );

  it.each([20, 30, 45])(
    "prefers a break after a separator and cuts a grapheme only when none is in reach, at %i columns",
    async (columns) => {
      const rows = await rowsOf(`\`${PATH}\``, columns);
      for (const row of rows.slice(0, -1)) {
        // After its first character a row either ends at a separator or holds none.
        expect(row.trim(), row).toMatch(/^(?:.[^/\-_.]*|.*[/\-_.])$/u);
      }
    },
  );

  it.each([20, 33, 45, 60])(
    "paints the chip background on every line of a wrapped span and keeps a short span whole, at %i columns",
    async (columns) => {
      const view = await mount(h(Markdown, { source: `a \`${PATH}\` b \`short\`` }), {
        painted: true,
        columns,
        rows: 14,
      });
      const rows = view.frame().split("\n");
      const first = rows.findIndex((row) => row.includes("/Users"));
      const last = rows.findIndex((row) => row.includes("tsx"));
      expect(last).toBeGreaterThan(first);
      const chip = view.cell("/Users").background;
      expect(chip).not.toBeNull();
      const lines = rows.slice(first, last + 1);
      // The path starts on the row of the "a" before it.
      const backgrounds = lines.map((line, at) => {
        const start = Math.max(line.search(/\S/u), line.indexOf("/Users"));
        return view.cellAt(first + at, start + 1).background;
      });
      expect(backgrounds).toEqual(lines.map(() => chip));
      expect(rows.filter((row) => row.includes("short"))).toHaveLength(1);
      expect(rows.some((row) => /sh\s*$/u.test(row))).toBe(false);
    },
  );
});
