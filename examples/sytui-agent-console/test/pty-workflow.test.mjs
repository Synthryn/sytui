import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import { test } from "node:test";
import { runAgentConsole } from "../dist/index.js";

const VIEWPORT = Object.freeze({ columns: 80, rows: 32 });

// Terminal bytes: CSI-u keys need no ambiguity wait, unlike a bare ESC.
const KEY = Object.freeze({
  enter: "\r",
  tab: "\t",
  escape: "\u001b[27u",
  down: "\u001b[B",
  ctrlEnter: "\u001b[13;5u",
  ctrlS: "\u001b[115;5u",
  ctrlC: "\u0003",
  pasteStart: "\u001b[200~",
  pasteEnd: "\u001b[201~",
});

class FakeInput extends EventEmitter {
  columns = VIEWPORT.columns;
  rows = VIEWPORT.rows;
  isTTY = true;
  isRaw = false;
  paused = false;
  rawCalls = [];

  pause() {
    this.paused = true;
    return this;
  }

  resume() {
    this.paused = false;
    return this;
  }

  setRawMode(enabled) {
    this.rawCalls.push(enabled);
    this.isRaw = enabled;
    return this;
  }
}

class FakeOutput extends EventEmitter {
  columns = VIEWPORT.columns;
  rows = VIEWPORT.rows;
  isTTY = true;
  writes = [];

  write(bytes) {
    this.writes.push(Uint8Array.from(bytes));
    return true;
  }

  text() {
    return new TextDecoder().decode(concatBytes(this.writes));
  }
}

class FakeTerminal {
  constructor() {
    this.input = new FakeInput();
    this.output = new FakeOutput();
  }

  send(value) {
    this.input.emit("data", typeof value === "string" ? Buffer.from(value) : value);
  }

  resize(columns, rows) {
    this.input.columns = columns;
    this.input.rows = rows;
    this.output.columns = columns;
    this.output.rows = rows;
    this.output.emit("resize");
  }

  eof() {
    this.input.emit("end");
  }
}

/** Start the console with `run` behind fake streams and wait until it reads input. */
async function start(terminal, readEvents = []) {
  const app = runAgentConsole({
    advanced: {
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      input: terminal.input,
      output: terminal.output,
      onRead: (receipt) => readEvents.push(...receipt.events),
    },
  });
  await until(() => terminal.input.listenerCount("data") > 0, "the console to read input");
  await until(() => terminal.output.text().includes("agent console"), "the first frame");
  return app;
}

/** Send bytes the way a terminal delivers them, then let the application settle. */
async function press(terminal, bytes) {
  terminal.send(bytes);
  await settle(terminal);
}

void test("drives the palette, dialog and note by key bytes and restores the terminal", async () => {
  const terminal = new FakeTerminal();
  const readEvents = [];
  const app = await start(terminal, readEvents);
  const state = () => app.model.store.getState();
  assert.equal(terminal.output.text().includes("\u001b[?1049h"), true);
  assert.deepEqual(terminal.input.rawCalls, [true]);

  // Streamed output renders without input.
  const before = terminal.output.writes.length;
  app.model.appendStreamChunk("streamed ");
  app.model.appendStreamChunk("output\n");
  app.model.flushStream();
  await until(() => terminal.output.text().includes("streamed output"), "the streamed line");
  assert.equal(terminal.output.writes.length > before, true);
  assert.equal(app.model.transcript.snapshot.entries.at(-1)?.content, "streamed output");

  // The first focus is the palette button: Enter opens it, typing searches, Escape clears then closes.
  await press(terminal, KEY.enter);
  assert.equal(state().paletteOpen, true);
  await until(() => terminal.output.text().includes("run a console command"), "the palette");
  await press(terminal, "save");
  assert.equal(state().paletteQuery, "save");
  await press(terminal, KEY.escape);
  assert.equal(state().paletteOpen, true);
  assert.equal(state().paletteQuery, "");
  await press(terminal, KEY.escape);
  assert.equal(state().paletteOpen, false);

  // Down moves into the filtered menu and Enter runs the command.
  await press(terminal, KEY.enter);
  assert.equal(state().paletteOpen, true);
  await press(terminal, "save");
  await press(terminal, KEY.down);
  await press(terminal, KEY.enter);
  assert.equal(state().paletteOpen, false);
  assert.equal(state().status, "saved");

  // Tab moves to the confirmation button; Escape cancels the dialog, Enter on its save button confirms.
  await press(terminal, KEY.tab);
  await press(terminal, KEY.enter);
  assert.equal(state().dialogOpen, true);
  await until(() => terminal.output.text().includes("save this note?"), "the dialog");
  await press(terminal, KEY.escape);
  assert.equal(state().dialogOpen, false);
  assert.equal(state().status, "ready");
  await press(terminal, KEY.enter);
  assert.equal(state().dialogOpen, true);
  await press(terminal, KEY.enter);
  assert.equal(state().dialogOpen, false);
  assert.equal(state().status, "saved");

  // Ctrl+Enter focuses the note; typing and a bracketed paste edit it; Ctrl+S saves it.
  await press(terminal, KEY.ctrlEnter);
  await press(terminal, " note");
  await press(terminal, `${KEY.pasteStart}\nfrom paste${KEY.pasteEnd}`);
  assert.match(state().note, /note\nfrom paste/u);
  await press(terminal, KEY.ctrlS);
  assert.equal(state().savedNote, state().note);

  terminal.resize(40, 8);
  await until(() => readEvents.some((event) => event.type === "resize"), "the resize event");
  await press(terminal, KEY.ctrlC);
  const receipt = await app.handle.waitUntilExit();
  assert.equal(receipt.outcome, "closed");
  assertRestored(terminal);
  await app.close();
});

for (const scenario of [
  { name: "Ctrl-C", send: (terminal) => terminal.send(KEY.ctrlC), outcome: "closed" },
  { name: "EOF", send: (terminal) => terminal.eof(), outcome: "eof" },
  { name: "handle.exit()", send: (_terminal, app) => app.handle.exit(), outcome: "closed" },
]) {
  void test(`closes and restores after ${scenario.name}`, async () => {
    const terminal = new FakeTerminal();
    const app = await start(terminal);
    scenario.send(terminal, app);
    const receipt = await app.handle.waitUntilExit();

    assert.equal(receipt.outcome, scenario.outcome);
    assertRestored(terminal);
    await app.close();
  });
}

function assertRestored(terminal) {
  assert.deepEqual(terminal.input.rawCalls, [true, false]);
  assert.equal(terminal.input.listenerCount("data"), 0);
  assert.equal(terminal.output.listenerCount("resize"), 0);
  assert.equal(terminal.output.text().includes("\u001b[?1049l"), true);
}

/** Wait until no frame has been written for several short intervals. */
async function settle(terminal) {
  let written = -1;
  for (let quiet = 0; quiet < 6; ) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const now = terminal.output.writes.length;
    quiet = now === written ? quiet + 1 : 0;
    written = now;
  }
}

async function until(condition, what) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function concatBytes(chunks) {
  const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
