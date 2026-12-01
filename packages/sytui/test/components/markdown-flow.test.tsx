import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "../../src/components/markdown/index.ts";
import { mount, unmountAll } from "./support.ts";

const CODE =
  "We’ll download Rust through `rustup`, a command line tool for managing Rust versions.";
const LINK = "See the [page](https://example.com/x) for more options and **bold words** too.";
const WIDTHS = [30, 40, 60, 90, 150];
const PATH = "/Users/someone/projects/very/long/path/to/some/deeply/nested/file-name.tsx";

/** The painted rows of `source` at `columns`, trailing blanks and empty rows dropped. */
async function rowsOf(source: string, columns: number): Promise<string[]> {
  const view = await mount(h(Markdown, { source }), { painted: true, columns, rows: 12 });
  return view
    .frame()
    .split("\n")
    .map((row) => row.trimEnd())
    .filter((row) => row !== "");
}

/** The words that follow `anchor` on the row `anchor` is on. */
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

  it("keeps the text after an inline code span on its line while it fits", async () => {
    for (const columns of WIDTHS) {
      const rows = await rowsOf(CODE, columns);
      expect(afterOnRow(rows, "rustup").trim(), `at ${columns}`).toMatch(/^, a\b/u);
    }
  });

  it("fills a line after a link and after emphasis as far as the width allows", async () => {
    for (const columns of WIDTHS) {
      const rows = await rowsOf(LINK, columns);
      const tail = rows.slice(rows.findIndex((row) => row.includes("page"))).join(" ");
      expect(tail.replace(/\s+/gu, " "), `at ${columns}`).toContain("page for more options");
      expect(earlyBreaks(rows, columns), `at ${columns}`).toEqual([]);
    }
  });

  it("keeps every word of the sentence, in order, at every width", async () => {
    for (const columns of WIDTHS) {
      const text = (await rowsOf(CODE, columns)).join(" ").replace(/\s+/gu, " ");
      expect(text.replace(" ,", ","), `at ${columns}`).toContain(
        "We’ll download Rust through rustup, a command line tool for managing Rust versions.",
      );
    }
  });
});

describe("Markdown code span longer than the line", () => {
  afterEach(unmountAll);

  const paragraph = `See \`${PATH}\` then \`ok\` and \`a_long_snake_case_name.method\` too.`;

  it("breaks inside the span at every width and keeps every character", async () => {
    for (let columns = 20; columns <= 60; columns += 1) {
      const view = await mount(h(Markdown, { source: paragraph }), {
        painted: true,
        columns,
        rows: 14,
      });
      const rows = view.frame().split("\n");
      expect(
        rows.every((row) => row.length <= columns),
        `at ${columns}`,
      ).toBe(true);
      const text = rows.join("").replace(/\s+/gu, "");
      expect(text, `at ${columns}`).toContain(PATH.replaceAll(" ", ""));
      expect(text, `at ${columns}`).toContain("a_long_snake_case_name.method");
      await view.unmount();
    }
  });

  it("prefers a break after a separator and cuts a grapheme only when none is in reach", async () => {
    for (const columns of [20, 30, 45]) {
      const rows = await rowsOf(`\`${PATH}\``, columns);
      for (const row of rows.slice(0, -1)) {
        // After its first character a row either ends at a separator or holds none.
        expect(row.trim(), `at ${columns}: ${row}`).toMatch(/^(?:.[^/\-_.]*|.*[/\-_.])$/u);
      }
    }
  });

  it("paints the chip background on every line of a wrapped span and keeps a short span whole", async () => {
    for (const columns of [20, 33, 45, 60]) {
      const view = await mount(h(Markdown, { source: `a \`${PATH}\` b \`short\`` }), {
        painted: true,
        columns,
        rows: 14,
      });
      const rows = view.frame().split("\n");
      const first = rows.findIndex((row) => row.includes("/Users"));
      const last = rows.findIndex((row) => row.includes("tsx"));
      expect(last, `at ${columns}`).toBeGreaterThan(first);
      const chip = view.cell("/Users").background;
      expect(chip, `at ${columns}`).not.toBeNull();
      const lines = rows.slice(first, last + 1);
      const backgrounds = lines.map(
        (line, at) => view.cellAt(first + at, line.search(/\S/u) + 1).background,
      );
      expect(backgrounds, `at ${columns}`).toEqual(lines.map(() => chip));
      expect(
        rows.filter((row) => row.includes("short")),
        `at ${columns}`,
      ).toHaveLength(1);
      expect(
        rows.some((row) => /sh\s*$/u.test(row)),
        `at ${columns}`,
      ).toBe(false);
      await view.unmount();
    }
  });
});
