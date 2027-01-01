import { execFileSync, spawnSync } from "node:child_process";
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

const CHILD = fileURLToPath(new URL("./tmux-menu-pty-child.mjs", import.meta.url));
const TMUX_COMMAND_MS = 30_000;
const hasTmux = spawnSync("tmux", ["-V"], { stdio: "ignore" }).status === 0;

test(
  "lines printed under an open menu leave the menu on screen, and closing it leaves no gap",
  { skip: toolSkip(hasTmux, "tmux") },
  async (t) => {
    const directory = createOwnedDirectory("sytui-tmux-menu-");
    const socket = join(directory, "s");
    const { TMUX: _tmux, TMUX_PANE: _pane, NO_COLOR: _noColor, ...env } = process.env;
    const tmux = (...args) =>
      execFileSync("tmux", ["-S", socket, "-f", "/dev/null", ...args], {
        env: { ...env, TERM: "xterm-256color" },
        encoding: "utf8",
        timeout: TMUX_COMMAND_MS,
      });
    t.after(() => {
      try {
        tmux("kill-server");
      } catch {
        // The server ends by itself when its last session does.
      }
      removeOwnedDirectory(directory);
    });
    const app = `seq -f 'shell line %g' 40; exec '${process.execPath}' '${CHILD}'`;
    tmux("new-session", "-d", "-x", "80", "-y", "24", "-s", "app", "sh", "-c", app);
    const shown = () => tmux("capture-pane", "-p", "-t", "app").trimEnd().split("\n");
    const pid = async () => {
      let found;
      await until(
        t.signal,
        () => (found = /footer of (\d+)/u.exec(shown().join("\n"))?.[1]) !== undefined,
        () => shown().join("\n"),
      );
      return Number(found);
    };
    const shows = (...rows) =>
      until(
        t.signal,
        () => rows.every((row) => shown().includes(row)),
        () => shown().join("\n"),
      );

    const child = await pid();
    process.kill(child, "SIGUSR2");
    await shows("menu row 0", "menu row 8", `footer of ${child}`);
    for (const line of ["first printed line", "second printed line"]) {
      process.kill(child, "SIGUSR2");
      await shows(line, "menu row 0", "menu row 8", `footer of ${child}`);
    }
    process.kill(child, "SIGUSR2");
    await until(
      t.signal,
      () => shown().slice(-2).join("\n") === `second printed line\nfooter of ${child}`,
      () => shown().join("\n"),
    );
  },
);
