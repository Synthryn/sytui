import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { toolSkip } from "./pty/node-pty-test-helper.mjs";
import { until } from "./support/until.mjs";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../scripts/release/owned-temporary-directory.mjs";

const CHILD = fileURLToPath(new URL("./native-split-footer-pty-child.mjs", import.meta.url));
const TMUX_COMMAND_MS = 30_000;
const FOOTER_ROWS = 36;
const FRAME_END = "\u001b[?7h";
const hasTmux = spawnSync("tmux", ["-V"], { stdio: "ignore" }).status === 0;

/** tmux tells the app of a resize a quarter of a second late, and the app draws on until then. */
test(
  "a tall footer that changes all the time leaves no copy in tmux's scrollback when the height changes",
  { skip: toolSkip(hasTmux, "tmux") },
  async (t) => {
    const directory = createOwnedDirectory("sytui-tmux-footer-");
    const { TMUX: _tmux, TMUX_PANE: _pane, NO_COLOR: _noColor, ...environment } = process.env;
    const env = {
      ...environment,
      TERM: "xterm-256color",
      FOOTER_ROWS: String(FOOTER_ROWS),
      EXIT_FOOTER: "keep",
      ENDING: "exit",
      REPAINT: "1",
    };
    const tmux = (...args) =>
      execFileSync("tmux", ["-S", join(directory, "s"), "-f", "/dev/null", ...args], {
        env,
        encoding: "utf8",
        timeout: TMUX_COMMAND_MS,
      });
    t.after(() => {
      tmux("kill-server");
      removeOwnedDirectory(directory);
    });
    tmux("new-session", "-d", "-x", "80", "-y", "40", "-s", "app", "cat");
    const log = join(directory, "pane.log");
    tmux("pipe-pane", "-t", "app", "-O", `cat >> '${log}'`);
    tmux("set-option", "-g", "remain-on-exit", "on");
    tmux("respawn-pane", "-k", "-t", "app", process.execPath, CHILD);
    const lines = () => tmux("capture-pane", "-p", "-S", "-", "-t", "app").split("\n");
    const summary = () => lines().join("\n");
    const frames = () => (existsSync(log) ? readFileSync(log, "utf8").split(FRAME_END).length : 0);
    // A line printed while the footer is taller than the pane goes below the rows tmux put away, so
    // both lines have to be there before the first resize.
    const shows = (name) => lines().some((line) => line.startsWith(name));
    await until(t.signal, () => shows("item two") && shows("footer 35"), summary);

    for (const rows of ["24", "40", "20", "40", "28", "40"]) {
      const seen = frames();
      tmux("resize-window", "-t", "app", "-x", "80", "-y", rows);
      await until(t.signal, () => frames() > seen + 12, summary);
    }
    const settled = frames();
    await until(t.signal, () => frames() > settled + 60, summary);

    // A frame draws the footer from the top, so a picture without the last row was taken in the
    // middle of one.
    const last = `footer ${FOOTER_ROWS - 1}`;
    const shown = await until(
      t.signal,
      () => {
        const picture = lines().filter((line) => line !== "");
        return picture.at(-1)?.startsWith(last) ? picture : undefined;
      },
      summary,
    );
    const names = shown.map((line) => line.split(" ", 2).join(" "));
    assert.deepEqual(
      names,
      ["item one", "item two", ...Array.from({ length: FOOTER_ROWS }, (_, row) => `footer ${row}`)],
      shown.join("\n"),
    );
  },
);
