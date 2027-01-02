/**
 * Property, on the Kitty graphics route: applying only what the app writes leaves a terminal
 * showing the same cells, cursor and pictures as one full repaint of the current state.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { setImmediate } from "node:timers";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { createProbeResponder } from "../src/testing-kitty-responder.ts";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../scripts/release/owned-temporary-directory.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { Model, compare } from "./support/render-property/model.mjs";

const SEEDS = Number(process.env.SYTUI_RENDER_PROPERTY_SEEDS ?? 200);
const FIRST = Number(process.env.SYTUI_RENDER_PROPERTY_FIRST_SEED ?? 1);
const CELL = { cw: 8, ch: 16 };
const MARK = "\u001b]7777;";
// Picture data is left out: a report needs the text, the placements and their order.
const withoutPixels = (text) =>
  text
    .split("\u001b_G")
    .map((part, index) => {
      const data = part.indexOf(";");
      const end = part.indexOf("\u001b");
      return index > 0 && data >= 0 && data < end ? part.slice(0, data) + part.slice(end) : part;
    })
    .join("\u001b_G");
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

test(
  `incremental Kitty writes show what a full repaint shows, over ${SEEDS} seeds`,
  { skip },
  async (context) => {
    const directory = createOwnedDirectory("sytui-render-property-");
    const gate = join(directory, "graphics");
    let columns = 60;
    let rows = 20;
    // A multiplexer, SSH or a forced renderer would select the cell route.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !/^(?:NO_COLOR|TMUX|ZELLIJ|STY|REX_|SSH_|SYTUI_RENDERER)/u.test(name),
      ),
    );
    const terminal = nodePty.spawn(
      process.execPath,
      [fileURLToPath(new URL("./render-diff-kitty-child.mjs", import.meta.url))],
      {
        cols: columns,
        rows,
        name: "xterm-kitty",
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        env: {
          ...env,
          TERM: "xterm-kitty",
          COLORTERM: "truecolor",
          SYTUI_TEST_PHASE_GATE: gate,
          SYTUI_RENDER_PROPERTY_SEEDS: String(SEEDS),
          SYTUI_RENDER_PROPERTY_FIRST_SEED: String(FIRST),
        },
      },
    );
    const responder = createProbeResponder({
      cols: columns,
      rows,
      cellPixelWidth: CELL.cw,
      cellPixelHeight: CELL.ch,
    });
    let incremental = new Model(columns, rows, CELL);
    let repaint = null;
    let repaintBytes = "";
    const failures = [];
    // What the terminal was sent since the last comparison, to explain a difference.
    let sent = [];
    let compared = 0;
    let pictures = 0;
    let pending = "";
    let unanswered = 0;
    const feed = async (text) => {
      if (text === "") return;
      unanswered += text.length;
      if (repaint !== null) repaintBytes += text;
      sent.push(text);
      await (repaint ?? incremental).feed(Buffer.from(text, "latin1"));
    };
    const handle = async (message) => {
      if (message.type === "sync") {
        terminal.write(unanswered === 0 ? "\u001b[24~" : "\u001b[23~");
        unanswered = 0;
      } else if (message.type === "resize") {
        ({ columns, rows } = message);
        sent.push(`<resize ${columns}x${rows}>`);
        responder.resize(columns, rows);
        incremental.resize(columns, rows);
        terminal.resize(columns, rows);
      } else if (message.type === "repaint") {
        repaint = new Model(columns, rows, CELL);
        repaintBytes = "";
        sent.push("<repaint>");
        // A terminal keeps uploaded images across a repaint.
        for (const [id, image] of incremental.images) repaint.images.set(id, { ...image });
      } else if (message.type === "repainted") {
        assert.ok(repaintBytes.includes("\u001b[2J"), `seed ${message.seed}: no full repaint`);
        const differences = compare(incremental, repaint);
        compared += 1;
        pictures += repaint.placements.size;
        if (differences.length > 0) {
          failures.push(`${message.seed}: ${JSON.stringify(differences.slice(0, 3))}`);
          const stream = deflateSync(Buffer.from(withoutPixels(sent.join("")), "latin1"));
          context.diagnostic(
            `seed ${message.seed} stream (deflate, base64): ${stream.toString("base64")}`,
          );
        }
        sent = [];
        // Both are compared now; carry on from the terminal as the repaint left it.
        incremental = repaint;
        repaint = null;
      }
    };
    let queue = Promise.resolve();
    let finish;
    let fail;
    const finished = new Promise((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    let gated = false;
    const consume = async (text) => {
      const reply = responder.feed(text);
      if (reply) terminal.write(reply);
      // The upload of a frame, not the probe: the app now draws on the graphics route.
      if (!gated && (text.includes("\u001b_Ga=t") || text.includes("\u001b_Ga=T"))) {
        gated = true;
        setImmediate(() => writeFileSync(gate, ""));
      }
      pending += text;
      for (let start = pending.indexOf(MARK); start >= 0; start = pending.indexOf(MARK)) {
        const end = pending.indexOf("\u0007", start);
        if (end < 0) break;
        await feed(pending.slice(0, start));
        const message = JSON.parse(Buffer.from(pending.slice(start + MARK.length, end), "hex"));
        pending = pending.slice(end + 1);
        if (message.type === "done") finish();
        else await handle(message);
      }
      if (!pending.includes(MARK)) {
        // Keep a possibly unfinished escape for the next chunk.
        const escape = pending.lastIndexOf("\u001b");
        const cut = escape >= 0 && pending.length - escape < MARK.length ? escape : pending.length;
        await feed(pending.slice(0, cut));
        pending = pending.slice(cut);
      }
    };
    terminal.onData((data) => {
      const text = Buffer.from(data).toString("latin1");
      queue = queue.then(() => consume(text)).catch(fail);
    });
    // The child writes why it ended before it exits: read all of that first.
    const ended = async (exitCode) => {
      await queue;
      const output = withoutPixels(sent.join("") + pending).slice(-2_000);
      fail(new Error(`child exited ${exitCode} after ${compared} seeds: ${output}`));
    };
    terminal.onExit(({ exitCode }) => {
      queue = ended(exitCode);
    });
    try {
      await finished;
      assert.deepEqual(failures, []);
      assert.equal(compared, SEEDS);
      assert.ok(pictures > 0, "no picture was drawn: the run stayed on the cell route");
    } finally {
      terminal.kill("SIGKILL");
      removeOwnedDirectory(directory);
    }
  },
);
