// The support table must report each route's own finding for a row, and keep a route's reason
// for not probing a row apart from the other route's measurement.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { limitIds } from "./fixtures/tailwind-probe/inventory.ts";
import { renderSupport, supportRows } from "../../../scripts/build/generate-tailwind-support.mjs";

const row = (
  className: string,
  exclusion: string | null = null,
  kittyExclusion: string | null = null,
): {
  category: string;
  className: string;
  exclusion: string | null;
  kittyExclusion: string | null;
  limit?: string;
} => ({
  category: "Family",
  className,
  exclusion,
  kittyExclusion,
});

describe("Tailwind support table", () => {
  it("gives every route its own state and attributes a one-route note to that route", () => {
    const rows = supportRows(
      [
        row("a|b"),
        row("text-sm", "D-30 cell no-op: font-size is accepted without effect on the cell route."),
        row("rotate-45"),
        row("print:hidden", "No print context.", "No print context."),
      ],
      { "a|b": "works", "rotate-45": "deferred" },
      { "a|b": "partial", "text-sm": "works", "rotate-45": "rejected" },
    );
    expect(rows.map(({ cell, kitty, note }) => [cell, kitty, note])).toEqual([
      ["works", "partial", ""],
      ["no effect", "works", "Cell: font-size is accepted without effect on the cell route."],
      ["not probed", "rejected", "Cell: Transforms are not executed on this route yet."],
      ["n/a", "n/a", "No print context."],
    ]);
    const table = renderSupport(rows).split("\n");
    expect(table).toContain(
      "| `a\\|b` | works | partial | Kitty: UNKNOWN `SYTUI_LIMIT_UNKNOWN_STATE_PROBE` |  |",
    );
    expect(table).toContain(
      "| `rotate-45` | not probed | rejected | ENGINE `SYTUI_LIMIT_ENGINE_TRANSFORM` | Cell: Transforms are not executed on this route yet. |",
    );
  });

  it("marks a measured row `approximate` on the route the fidelity table says only approximates it", () => {
    const rows = supportRows(
      [row("border"), row("flex")],
      { border: "works", flex: "works" },
      { border: "works", flex: "works" },
      [
        { className: "border", cell: "approximate", kitty: "exact", note: "A line glyph." },
        { className: "flex", cell: "exact", kitty: "exact", note: "" },
      ],
    );
    expect(rows.map(({ cell, kitty, note }) => [cell, kitty, note])).toEqual([
      ["approximate", "works", "Cell: A line glyph."],
      ["works", "works", ""],
    ]);
  });

  it("refuses a probed row without a recorded verdict instead of guessing a state", () => {
    expect(() => supportRows([row("p-4")], {}, { "p-4": "works" })).toThrow(/p-4/u);
  });

  it("links only limitation ids that docs/limitations.md lists, and names them as the cause", () => {
    const page = readFileSync(new URL("../../../docs/limitations.md", import.meta.url), "utf8");
    for (const id of new Set(Object.values(limitIds))) expect(page).toContain(`\`${id}\``);
    const table = renderSupport(
      supportRows(
        [{ ...row("columns-2"), limit: "SYTUI_LIMIT_ENGINE_WEB_LAYOUT" }],
        { "columns-2": "rejected" },
        { "columns-2": "rejected" },
      ),
    );
    expect(table).toContain(
      "| `columns-2` | rejected | rejected | ENGINE `SYTUI_LIMIT_ENGINE_WEB_LAYOUT` |  |",
    );
  });
});
