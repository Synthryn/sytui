import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "../../src/components/markdown/index.ts";
import { mount, unmountAll } from "./support.ts";

const CODE =
  "We’ll download Rust through `rustup`, a command line tool for managing Rust versions.";
const LINK = "See the [page](https://example.com/x) for more options and **bold words** too.";
const WIDTHS = [30, 40, 60, 90, 150];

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
