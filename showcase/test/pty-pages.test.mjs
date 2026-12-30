import assert from "node:assert/strict";
import { test } from "node:test";
import { launch, skip, START_HEADING } from "./pty-app.mjs";

async function openPage(signal, query, title, ready) {
  const cells = new Map();
  const app = launch(signal, { COLORTERM: "truecolor" }, null, undefined, {
    onCell: (cell) => cells.set(`${cell.row}:${cell.column}`, cell),
  });
  await app.until(START_HEADING);
  await app.open(query, title);
  await app.until(ready);
  const rows = () => app.screen().split("\n");
  const rowCells = (row, columns) =>
    Array.from({ length: columns }, (_, column) => cells.get(`${row}:${column}`)).filter(
      (cell) => cell !== undefined,
    );
  return { app, rows, rowCells, cells };
}

const truecolorBackgrounds = (cells) => [
  ...new Set(cells.map((cell) => cell.style.background).filter((c) => c.startsWith("truecolor:"))),
];

void test(
  "the Text page replays through the terminal model with truecolor text",
  { skip },
  async (t) => {
    const { app, rows, rowCells } = await openPage(t.signal, "text", "Text", "Release notes");
    // The words can be on screen before their colours: retry until the frame is whole.
    await app.eventually(() => {
      const lines = rows();
      const row = lines.findIndex((line) => line.includes("Release notes"));
      const letter = rowCells(row, lines[row].length).find((cell) => cell.character === "t");
      assert.ok(letter?.style.foreground.startsWith("truecolor:"), "the text has a 24-bit colour");
      assert.ok(!letter.style.attributes.includes("strikethrough"));
    });
    assert.equal((await app.quit()).exitCode, 0);
  },
);

void test(
  "the ColorArea page replays through the terminal model with a gradient of cells",
  { skip },
  async (t) => {
    const { app, cells } = await openPage(
      t.signal,
      "colorarea",
      "ColorArea",
      "Changes two channels",
    );
    await app.eventually(() =>
      assert.ok(
        truecolorBackgrounds([...cells.values()]).length >= 20,
        "the plane paints many distinct 24-bit cells",
      ),
    );
    assert.equal((await app.quit()).exitCode, 0);
  },
);

void test(
  "the ColorSlider page replays through the terminal model with a gradient track",
  { skip },
  async (t) => {
    const { app, rows, rowCells } = await openPage(
      t.signal,
      "colorslider",
      "ColorSlider",
      "Changes one channel",
    );
    await app.eventually(() => {
      const lines = rows();
      const row = lines.findIndex((line) => line.includes("\u25c6"));
      assert.ok(row >= 0, "the thumb is on screen");
      assert.ok(
        truecolorBackgrounds(rowCells(row, lines[row].length)).length >= 8,
        "the track row paints a 24-bit gradient",
      );
    });
    assert.equal((await app.quit()).exitCode, 0);
  },
);
