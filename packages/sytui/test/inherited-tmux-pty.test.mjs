import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport, toolSkip } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../scripts/release/owned-temporary-directory.mjs";

const CHILD = fileURLToPath(new URL("./selection-pty-child.mjs", import.meta.url));
const VERSION_QUESTION = "\u001b[>q";
const VERSION_ANSWER = "\u001bP>|kitty(0.51.1)\u001b\\";
const MOUSE_ON = "\u001b[?1006h";
const CLIPBOARD_WRITE = "\u001b]52;c;";
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const hasTmux = spawnSync("tmux", ["-V"], { stdio: "ignore" }).status === 0;

/** A window opened from a shell in tmux has its variables; the terminal's own name says it is Kitty. */
for (const declared of [{}, { SYTUI_GRAPHICS: "kitty" }]) {
  test(
    `an app in a window opened from tmux with ${JSON.stringify(declared)} copies a selection and leaves the tmux server alone`,
    { skip: skip || toolSkip(hasTmux, "tmux") },
    async (t) => {
      const directory = createOwnedDirectory("sytui-inherited-tmux-");
      const socket = join(directory, "s");
      const tmux = (...args) =>
        execFileSync("tmux", ["-S", socket, "-f", "/dev/null", ...args], { encoding: "utf8" });
      tmux("new-session", "-d", "-s", "keep", "cat");
      const hooks = () => tmux("show-hooks", "-g", "client-attached");
      const before = hooks();
      const terminal = nodePty.spawn(process.execPath, [CHILD], {
        cols: 40,
        rows: 4,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          COLORTERM: "truecolor",
          TERM: "xterm-256color",
          TMUX: `${socket},1,0`,
          ...declared,
          COPY_HOSTS: "tmux",
        },
        name: "xterm-256color",
      });
      t.after(() => {
        terminal.kill();
        tmux("kill-server");
        removeOwnedDirectory(directory);
      });
      let output = "";
      let answered = false;
      terminal.onData((chunk) => {
        output += chunk;
        if (answered || !output.includes(VERSION_QUESTION)) return;
        answered = true;
        terminal.write(VERSION_ANSWER);
      });
      const shows = (text) =>
        until(
          t.signal,
          () => output.includes(text),
          () => `no ${JSON.stringify(text)}: ${JSON.stringify(output.slice(-600))}`,
        );
      await shows(MOUSE_ON);
      terminal.write("\u001b[<0;1;1M");
      terminal.write("\u001b[<32;16;1M");
      terminal.write("\u001b[<0;16;1m");
      await shows(CLIPBOARD_WRITE);
      assert.equal(hooks(), before);
    },
  );
}
