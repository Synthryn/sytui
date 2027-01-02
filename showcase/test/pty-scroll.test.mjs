import assert from "node:assert/strict";
import { test } from "node:test";
import { createProbeResponder } from "../../packages/sytui/src/testing-kitty-responder.ts";
import { createHash } from "node:crypto";
import { createRgbaDecoder, replayGraphics } from "../../packages/sytui/src/testing-kitty-model.ts";
import { KITTY_ENV, kittyTerminal, launch, skip } from "./pty-app.mjs";

/** The `i=…,p=…` pairs of every image command of one action in `bytes`. */
function placements(bytes, action) {
  return bytes
    .split("\u001b_G")
    .slice(1)
    .map((command) => command.split(/[;\\]/u)[0].replace("\u001b", ""))
    .filter((fields) => fields.split(",").includes(`a=${action}`))
    .map((fields) => {
      const image = /(?:^|,)i=(\d+)/.exec(fields)?.[1];
      const placement = /(?:^|,)p=(\d+)/.exec(fields)?.[1];
      return placement === undefined ? null : `${String(image)}/${placement}`;
    })
    .filter((pair) => pair !== null);
}

void test(
  "a wheel step moves the images that stay on screen instead of deleting and placing them anew",
  { skip },
  async (t) => {
    const app = launch(t.signal, KITTY_ENV, kittyTerminal());
    try {
      // Quiet alone proves nothing here: a loaded machine pauses between the probe replies and the first page.
      await app.wrote((bytes) => new Set(placements(bytes, "p")).size >= 10);
      await app.settled();
      const shown = new Set(placements(app.output, "p"));
      assert.ok(shown.size >= 10, `only ${String(shown.size)} images on the first screen`);
      const before = app.output.length;
      app.terminal.write("\u001b[<65;50;20M");
      await app.settled(before);
      // A loaded machine can still draw a frame of the start after the wheel report is sent. The
      // step is the last full frame, and what it moves is on screen from any frame before it.
      await app.eventually(() => {
        const frames = app.output.split("\u001b[?2026l");
        const last = frames.findLastIndex((frame) => placements(frame, "p").length >= 10);
        const earlier = frames.slice(0, last).join("");
        const end = earlier.length + last * "\u001b[?2026l".length + frames[last].length;
        assert.ok(end > before, "the step placed fewer than 10 images");
        const placed = placements(frames[last], "p");
        const deleted = new Set(placements(frames[last], "d"));
        const known = new Set(placements(earlier, "p"));
        const moved = placed.filter((pair) => known.has(pair));
        assert.ok(
          moved.length * 2 >= placed.length,
          `${String(moved.length)} of ${String(placed.length)} placements kept their id`,
        );
        assert.deepEqual(
          moved.filter((pair) => deleted.has(pair)),
          [],
          "a placement was deleted and placed again under the same id",
        );
      });
      assert.equal((await app.quit()).exitCode, 0);
    } finally {
      app.terminal.kill();
    }
  },
);

/** 160 wheel reports of `button`, every `reverseEvery`th one in the opposite direction. */
const wheel = (button, reverseEvery) =>
  Array.from({ length: 160 }, (_, index) =>
    index % reverseEvery === reverseEvery - 1
      ? `\u001b[<${button === 65 ? 64 : 65};90;25M`
      : `\u001b[<${button};90;25M`,
  );

void test(
  "a trackpad fling on a 169x54 terminal with 17x37 px cells never jumps back to the top, across a page switch",
  { skip },
  async (t) => {
    const size = { columns: 169, rows: 54 };
    const app = launch(
      t.signal,
      KITTY_ENV,
      createProbeResponder({
        cols: size.columns,
        rows: size.rows,
        cellPixelWidth: 17,
        cellPixelHeight: 37,
      }),
      size,
    );
    // A crashed app leaves a page that never moves: fail with what it printed instead.
    const ESC = String.fromCharCode(0x1b);
    const graphicsCommand = new RegExp(`${ESC}_G[^${ESC}]*${ESC}\\\\`, "gu");
    let exit = null;
    void app.exited.then((result) => {
      exit = result;
      return result;
    });
    const alive = () => {
      if (exit === null) return;
      const printed = app.output.replace(graphicsCommand, "");
      assert.fail(`the app exited ${JSON.stringify(exit)} mid-test: ${printed.slice(-1500)}`);
    };
    const fling = async (reports, onTick) => {
      for (const report of reports) {
        alive();
        app.terminal.write(report);
        await app.pace(8);
        onTick();
      }
    };
    try {
      // Sans text is pixels, so the page is read from its images right of the sidebar: where
      // each sits and what it shows. A scroll can keep an image in place and edit its pixels
      // (a=f), so the placement alone does not show it.
      //
      // The terminal here is this process, and the app gives up on a terminal that stops draining
      // its output for a quarter of a second. Reading the page must therefore cost what is new
      // since the last read, not the whole run: a rescan of everything per report starves the
      // output reader under load and the app dies mid-fling.
      const frameEnd = "\u001b[?2026l";
      const pixelPayload = new RegExp(`(${ESC}_G[^;${ESC}]*);[^${ESC}]*${ESC}\\\\`, "gu");
      const decoder = createRgbaDecoder();
      const hashes = new Map();
      let read = 0;
      let skeleton = "";
      let current = "";
      const shows = (id) => {
        const known = hashes.get(id);
        if (known !== undefined) return known;
        const rgba = decoder.uploads.get(id)?.rgba;
        const hash = rgba === undefined ? "-" : createHash("sha1").update(rgba).digest("hex");
        hashes.set(id, hash);
        return hash;
      };
      const page = () => {
        // Whole frames only: the stream can be mid-command at any instant.
        const cut = app.output.lastIndexOf(frameEnd);
        const end = cut < 0 ? 0 : cut + frameEnd.length;
        if (end === read) return current;
        const fresh = app.output.slice(read, end);
        read = end;
        for (const id of decoder.feed(fresh)) hashes.delete(id);
        // The placements need no pixels: cut them from the copy that is replayed.
        skeleton += fresh.replace(pixelPayload, "$1\u001b\\");
        current = replayGraphics(skeleton)
          .livePlacements.filter(({ content, col }) => content && col >= 42)
          // A glyph placed at its own size is a spinner as often as a letter: its turning
          // frames say nothing about where the page is, so only its place counts.
          .map(({ id, row, col, c, r }) => `${row},${col},${c}x${r},${c === 0 ? "" : shows(id)}`)
          .toSorted()
          .join("\n");
        return current;
      };
      // The Button page is long and not the start page: open it from the filter. The start page
      // stays up until the pictures of the next one are there, and must not be taken for its top.
      const shown = async (unlike) => {
        await app.eventually(() => {
          alive();
          assert.ok(!["", ...unlike].includes(page()), "the page never came");
        });
        // The spinner on the Button page keeps the output from ever going quiet.
        await app.stable(page);
        return page();
      };
      const start = await shown([]);
      for (const key of ["b", "u", "t", "t", "o", "n"]) {
        app.terminal.write(key);
        await app.pace(100);
      }
      await app.stable(page);
      const found = page();
      app.terminal.write("\r");
      const top = await shown([start, found]);
      let left = false;
      let returned = 0;
      const watch = () => {
        const now = page() === top;
        if (!now) left = true;
        else if (left) returned += 1;
      };
      await fling(wheel(65, 40), watch);
      // A loaded machine can still be reading the fling long after the last report is sent, and
      // its frames then arrive late: wait for the page to leave the top, then for it to settle.
      await app.eventually(() => {
        alive();
        watch();
        assert.ok(left, "the page never scrolled");
      });
      await app.stable(page);
      watch();
      assert.ok(left, "the page never scrolled");
      assert.equal(returned, 0, "the page showed its top again during a downward fling");
      // A page switch in flight, then a long fling up with stray reverse reports.
      app.terminal.write("\u001b[<0;8;12M\u001b[<0;8;12m");
      await fling(wheel(65, 1000), () => {});
      await fling(wheel(64, 17), () => {});
      // The page switched to may animate forever, so a stable placement layout is the observable, not quiet output.
      await app.stable(page);
      assert.equal((await app.quit()).exitCode, 0);
    } finally {
      app.terminal.kill();
    }
  },
);
