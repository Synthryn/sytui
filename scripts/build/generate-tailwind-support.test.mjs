import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { causeOf, supportRows } from "./generate-tailwind-support.mjs";
import { inventory } from "../../packages/sytui/test/fixtures/tailwind-probe/inventory.ts";

const verdicts = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`../../packages/sytui/test/fixtures/tailwind-probe/${name}`, import.meta.url),
      "utf8",
    ),
  );

void test("every row that is not works names a cause and a limit id on each route", () => {
  const rows = supportRows(inventory, verdicts("baseline.json"), verdicts("baseline-kitty.json"));
  assert.ok(rows.length > 100);
  for (const row of rows) {
    const notWorks = row.cell !== "works" || row.kitty !== "works";
    assert.equal(row.cause !== "", notWorks, row.className);
    if (notWorks) assert.match(row.cause, /(?:HARD|DESIGN|ENGINE|UNKNOWN) `SYTUI_LIMIT_[A-Z_]+`/u);
  }
});

void test("a row no rule explains fails instead of shipping without a cause", () => {
  assert.throws(() => causeOf("p-4", "cell", "no effect", ""), /no cause for p-4/u);
  assert.equal(causeOf("p-4", "cell", "works", ""), "");
});

const droppedCause = (className, route, limit) => causeOf(className, route, "no effect", "", limit);

void test("a cell-only limit is not given as the cause on the Kitty route", () => {
  assert.equal(
    droppedCause("tracking-wide", "cell", "SYTUI_LIMIT_CELL_TEXT_STYLE"),
    "HARD `SYTUI_LIMIT_CELL_TEXT_STYLE`",
  );
  assert.equal(
    droppedCause("tracking-wide", "kitty", "SYTUI_LIMIT_CELL_TEXT_STYLE"),
    "ENGINE `SYTUI_LIMIT_ENGINE_TEXT_STYLE`",
  );
  assert.equal(
    droppedCause("blur-sm", "kitty", "SYTUI_LIMIT_CELL_FILTER"),
    "ENGINE `SYTUI_LIMIT_ENGINE_EFFECTS`",
  );
});
