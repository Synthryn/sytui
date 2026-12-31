/** An overlay over a full page keeps the pixel route, and a real loss of it is told and undone. */
import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createProbeResponder } from "../src/testing-kitty-responder.ts";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { replayGraphics } from "../src/testing-kitty-model.ts";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./overlay-route-pty-child.mjs", import.meta.url));
const CELL = { cellPixelWidth: 10, cellPixelHeight: 20 };
/** Longer than the 5 s after which a terminal that owes an answer gets no new picture. */
const PAST_THE_ANSWER_DEADLINE_MS = 6_000;
const FRAME_END = "\u001b[?2026l";
const OVERLAYS = ["modal", "popover", "toast", "sheet", "tooltip", "palette", "markdown"];
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

/** Starts the page on a Kitty of this size; `reply` may change what the terminal answers. */
function start(t, { cols, rows }, { statusAnswers = true, reply = (text) => text, env = {} } = {}) {
  // A multiplexer, SSH or a forced renderer would select the cell route.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:NO_COLOR|TMUX|ZELLIJ|STY|REX_|SSH_|SYTUI_)/u.test(name),
    ),
  );
  const terminal = nodePty.spawn(process.execPath, [CHILD], {
    cols,
    rows,
    name: "xterm-kitty",
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...inherited, TERM: "xterm-kitty", COLORTERM: "truecolor", ...env },
  });
  t.after(() => terminal.kill());
  const responder = createProbeResponder({ cols, rows, ...CELL, statusAnswers });
  let output = "";
  let changedAt = performance.now();
  terminal.onData((chunk) => {
    output += chunk;
    changedAt = performance.now();
    const answer = reply(responder.feed(chunk));
    if (answer !== "") terminal.write(answer);
  });
  const exited = new Promise((resolve) => terminal.onExit(resolve));
  const describe = () => `the terminal was last sent ${JSON.stringify(output.slice(-600))}`;
  return {
    exited,
    terminal,
    output: () => output,
    /** Every value of the marker `name` so far, in order. */
    markers: (name) =>
      Array.from(
        output.matchAll(new RegExp(`sytui-overlay:${name}:([\\w-]+)`, "gu")),
        ([, v]) => v,
      ),
    /** The pictures on the screen after the last complete frame. */
    pictures: () =>
      replayGraphics(
        output.slice(0, Math.max(0, output.lastIndexOf(FRAME_END))),
      ).livePlacements.filter((placement) => placement.content).length,
    until: (condition) => until(t.signal, condition, describe),
    quiet: (ms) => until(t.signal, () => performance.now() - changedAt >= ms, describe),
    resize(size) {
      responder.resize(size.cols, size.rows);
      terminal.resize(size.cols, size.rows);
    },
    async show(scene) {
      const from = output.length;
      process.kill(Number(this.markers("pid")[0]), "SIGUSR2");
      await this.until(() => output.includes(`sytui-overlay:scene:${scene}`));
      // The marker comes before the frame, and a slow machine pauses in between.
      await this.until(() => uploads(output.slice(from)) > 0);
      await this.quiet(500);
    },
  };
}

const uploads = (output) => output.split("\u001b_Ga=t,").length - 1;

for (const size of [
  { cols: 80, rows: 24 },
  { cols: 120, rows: 40 },
  { cols: 200, rows: 60 },
]) {
  test(
    `overlays over a page stay pixels at ${size.cols}x${size.rows} where CSI 5 n is never answered`,
    { skip },
    async (t) => {
      const app = start(t, size, { statusAnswers: false });
      await app.until(() => app.markers("route").at(-1) === "kitty" && app.pictures() > 0);
      const settled = app.markers("route").length;
      await app.quiet(PAST_THE_ANSWER_DEADLINE_MS);
      for (const overlay of OVERLAYS) {
        await app.show(overlay);
        assert.ok(app.pictures() > 0, `${overlay}: pictures are on the screen`);
      }
      assert.deepEqual(app.markers("route").slice(settled), [], "the route never left pixels");

      // This terminal's size report has no pixels, so SyTUI asks for the cell size again first.
      const resized = app.output().length;
      app.resize({ cols: size.cols - 10, rows: size.rows - 4 });
      await app.until(() => uploads(app.output().slice(resized)) > 0);
      await app.quiet(500);
      assert.equal(app.markers("route").at(-1), "kitty");
      assert.ok(app.pictures() > 0, "a resize under the dialog brings the pictures back");
    },
  );
}

test(
  "a refused picture moves the app to cells with the reason, and pixels return by themselves",
  { skip },
  async (t) => {
    let refuse = false;
    const app = start(
      t,
      { cols: 80, rows: 24 },
      {
        env: { SYTUI_DEV: "1" },
        reply: (text) => {
          if (!refuse || !text.includes(";OK")) return text;
          refuse = false;
          return text.replace(";OK", ";ENOSPC:storage full");
        },
      },
    );
    await app.until(() => app.markers("route").at(-1) === "kitty" && app.pictures() > 0);
    await app.quiet(500);
    refuse = true;
    const before = app.output().length;
    await app.show("modal");
    await app.until(() => app.markers("route").at(-1) === "cell");
    await app.until(() => app.output().slice(before).includes("CELL-CLASS"));
    // The end of that frame may still be on its way.
    await app.until(() => app.pictures() === 0 || app.markers("route").at(-1) !== "cell");
    assert.equal(app.markers("route").at(-1), "cell", "no picture stays under the cells");

    const onCells = app.output().length;
    await app.until(() => app.markers("route").at(-1) === "kitty" && app.pictures() > 0);
    assert.ok(app.output().slice(onCells).includes("PIXEL-CLASS"), "the classes follow the route");

    app.terminal.write("\u0003");
    await app.exited;
    assert.match(app.output(), /sytui dev: pixels stopped, drawing cells: .*ENOSPC/u);
  },
);
