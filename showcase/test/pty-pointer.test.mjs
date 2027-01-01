// The showcase's main controls, reached in a real pseudo-terminal by mouse reports alone: no key
// is sent until the app is closed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { launch, skip, START_HEADING } from "./pty-app.mjs";

// Wide enough for the whole top bar and the component list beside the page.
const SIZE = { columns: 130, rows: 40 };
const SIDEBAR = 27;

const report = (code, column, row, final = "M") =>
  `\u001b[<${code};${column + 1};${row + 1}${final}`;

void test("the main controls are reached by the pointer alone", { skip }, async (t) => {
  const app = launch(t.signal, {}, null, SIZE);
  const lines = () => app.screen().split("\n");
  /** The first place `label` shows with blank or edge on both sides, within the columns given. */
  const find = (label, from = 0, to = SIZE.columns) => {
    for (const [row, line] of lines().entries()) {
      const match = new RegExp(`(?<=^|[^\\p{L}@<])${label}(?![\\p{L}>])`, "u").exec(
        line.slice(from, to),
      );
      if (match !== null) return { row, column: from + match.index + 1 };
    }
    return null;
  };
  const press = async (label, from, to) => {
    await app.eventually(() => assert.ok(find(label, from, to), `no ${label}: ${app.screen()}`));
    await app.settled(0, 200);
    const at = find(label, from, to);
    app.terminal.write(report(0, at.column, at.row) + report(0, at.column, at.row, "m"));
  };
  /** Wheels over `column` until `label` shows there, then presses it. */
  const wheelTo = async (label, column, from, to) => {
    await app.eventually(() => {
      if (find(label, from, to) === null) {
        app.terminal.write(report(65, column, 20));
        assert.fail(`the wheel never brought ${label}: ${app.screen()}`);
      }
    });
    await press(label, from, to);
  };

  await app.until(START_HEADING);
  // The place with the component list, then a component low in that list.
  await press("Components");
  await app.eventually(() => assert.ok(find("Actions", 0, SIDEBAR), app.screen()));
  await wheelTo("Slider", 10, 0, SIDEBAR);
  await app.until("Picks a number or a range");
  // Its source, and the source on the clipboard.
  await press("Code", SIDEBAR);
  // The preview has a "Copy" too, and its frame stays until the source is drawn.
  await app.until("import { Label, Slider");
  await wheelTo("Copy", 80, SIDEBAR);
  // "Sent" where the terminal is not known to take it, as an unnamed one is not.
  await app.eventually(() => assert.match(app.screen(), /\b(?:Copied|Sent)\b/u));
  assert.ok(app.output.includes("\u001b]52;c;"), "the source went to the clipboard");
  // The theme, from its list.
  await press("Dark", SIDEBAR, SIZE.columns);
  await press("Nord", SIDEBAR);
  await app.eventually(() => assert.ok(find("Nord", 100), `Nord not chosen: ${app.screen()}`));
  // The places of the top bar.
  await press("Overview");
  await app.until(START_HEADING);
  await press("Tools");
  await app.until("Pick a token and change its colour");
  // Another page of the place, by its tab.
  await press("Terminal environment");
  await app.until("What useEnvironment() detects");
  await press("Blocks");
  await app.until("four figures");
  await press("Components");
  // A component page, with the list beside it again.
  await app.eventually(() => assert.ok(find("Actions", 0, SIDEBAR), app.screen()));
  assert.equal((await app.quit()).exitCode, 0);
});
