import assert from "node:assert/strict";
import { test } from "node:test";
import { launch, skip } from "./pty-app.mjs";

/** Open `page` from the filter on the cell route and return the style of every screen cell. */
async function openPage(name, ready) {
  const cells = new Map();
  const app = launch({ COLORTERM: "truecolor" }, null, undefined, {
    onCell: (cell) => cells.set(`${cell.row}:${cell.column}`, cell),
  });
  await app.until("Actions");
  await app.keys([...name, "\r"]);
  await app.until(ready);
  // Give the page its settled frame before the cells are read.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const rows = app.screen().split("\n");
  const rowCells = (row) =>
    Array.from({ length: rows[row].length }, (_, column) => cells.get(`${row}:${column}`)).filter(
      (cell) => cell !== undefined,
    );
  return { app, rows, rowCells, cells };
}

const truecolorBackgrounds = (cells) => [
  ...new Set(cells.map((cell) => cell.style.background).filter((c) => c.startsWith("truecolor:"))),
];

void test(
  "the Text page replays through the terminal model with truecolor text",
  {
    timeout: 40_000,
    skip,
  },
  async () => {
    const { app, rows, rowCells } = await openPage("text", "Plain themed text");
    const row = rows.findIndex((line) => line.includes("Plain themed text"));
    const letter = rowCells(row).find((cell) => cell.character === "P");
    assert.ok(letter?.style.foreground.startsWith("truecolor:"), "the text has a 24-bit colour");
    assert.ok(!letter.style.attributes.includes("strikethrough"));
    assert.equal((await app.quit()).exitCode, 0);
  },
);

void test(
  "the ColorArea page replays through the terminal model with a gradient of cells",
  {
    timeout: 40_000,
    skip,
  },
  async () => {
    const { app, cells } = await openPage("colorarea", "Changes two channels");
    assert.ok(
      truecolorBackgrounds([...cells.values()]).length >= 20,
      "the plane paints many distinct 24-bit cells",
    );
    assert.equal((await app.quit()).exitCode, 0);
  },
);

void test(
  "the ColorSlider page replays through the terminal model with a gradient track",
  {
    timeout: 40_000,
    skip,
  },
  async () => {
    const { app, rows, rowCells } = await openPage("colorslider", "Hue");
    const row = rows.findIndex((line) => line.includes("\u25c6"));
    assert.ok(row >= 0, "the thumb is on screen");
    assert.ok(
      truecolorBackgrounds(rowCells(row)).length >= 8,
      "the track row paints a 24-bit gradient",
    );
    assert.equal((await app.quit()).exitCode, 0);
  },
);
