import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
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

const CHILD = fileURLToPath(new URL("./kitty-graphics-direct-child.mjs", import.meta.url));
const PLACEHOLDER = "\u{10EEEE}";
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const hasTmux = spawnSync("tmux", ["-V"], { stdio: "ignore" }).status === 0;

/** What Kitty answers to the questions tmux asks a client that attaches. */
const KITTY_ANSWERS = [
  ["\u001b[>q", "\u001bP>|kitty(0.47.0)\u001b\\"],
  ["\u001b[>c", "\u001b[>1;4000;29c"],
  ["\u001b[c", "\u001b[?62;52c"],
];

test(
  "pictures reach the terminal around tmux once passthrough and the renderer are set",
  { skip: skip || toolSkip(hasTmux, "tmux") },
  async (t) => {
    const directory = createOwnedDirectory("sytui-tmux-pictures-");
    const socket = join(directory, "s");
    const config = join(directory, "tmux.conf");
    writeFileSync(
      config,
      'set -g allow-passthrough all\nset -as terminal-features ",xterm-256color:RGB:usstyle"\n',
    );
    const {
      TMUX: _tmux,
      TMUX_PANE: _pane,
      NO_COLOR: _noColor,
      SYTUI_RENDERER: _renderer,
      SYTUI_GRAPHICS: _graphics,
      ...environment
    } = process.env;
    const env = { ...environment, TERM: "xterm-256color" };
    const tmux = (...args) =>
      execFileSync("tmux", ["-S", socket, "-f", config, ...args], {
        env,
        encoding: "utf8",
        timeout: 30_000,
      });
    t.after(() => {
      try {
        tmux("kill-server");
      } catch {
        // The server ends by itself when its last session does.
      }
      removeOwnedDirectory(directory);
    });

    tmux("new-session", "-d", "-x", "80", "-y", "24", "-s", "app", "cat");
    const client = nodePty.spawn("tmux", ["-S", socket, "attach", "-t", "app"], {
      cols: 80,
      rows: 24,
      env,
      name: "xterm-256color",
    });
    t.after(() => client.kill());
    let received = "";
    const answered = new Map();
    client.onData((data) => {
      received += data;
      for (const [question, answer] of KITTY_ANSWERS) {
        for (
          let count = answered.get(question) ?? 0;
          count < received.split(question).length - 1;
        ) {
          client.write(answer);
          answered.set(question, (count += 1));
        }
      }
    });
    await until(
      t.signal,
      () => tmux("list-clients", "-F", "#{client_termtype}").includes("kitty"),
      () => tmux("list-clients", "-F", "#{client_termtype}"),
    );

    tmux("respawn-pane", "-k", "-t", "app", "env", "SYTUI_GRAPHICS=kitty", process.execPath, CHILD);
    // The image data arrives unwrapped from the passthrough, and its cells through tmux itself.
    await until(
      t.signal,
      () => received.includes("\u001b_G") && received.includes(PLACEHOLDER),
      () => JSON.stringify(received.slice(-600)),
    );
    tmux("send-keys", "-t", "app", "C-c");
  },
);

test(
  "sytui dev says how to get pictures inside tmux in Kitty",
  { skip: skip || toolSkip(hasTmux, "tmux") },
  async (t) => {
    const directory = createOwnedDirectory("sytui-tmux-hint-");
    const socket = join(directory, "s");
    const {
      TMUX: _tmux,
      TMUX_PANE: _pane,
      SYTUI_RENDERER: _renderer,
      SYTUI_GRAPHICS: _graphics,
      ...environment
    } = process.env;
    const env = { ...environment, TERM: "xterm-256color" };
    const tmux = (...args) =>
      execFileSync("tmux", ["-S", socket, "-f", "/dev/null", ...args], {
        env,
        encoding: "utf8",
        timeout: 30_000,
      });
    t.after(() => {
      try {
        tmux("kill-server");
      } catch {
        // The server ends by itself when its last session does.
      }
      removeOwnedDirectory(directory);
    });

    tmux("new-session", "-d", "-x", "200", "-y", "50", "-s", "app", "cat");
    tmux("set-option", "-g", "remain-on-exit", "on");
    const child = ["env", "KITTY_WINDOW_ID=1", "SYTUI_DEV=1", process.execPath, CHILD];
    tmux("respawn-pane", "-k", "-t", "app", ...child);
    const shown = () => tmux("capture-pane", "-p", "-J", "-S", "-", "-t", "app");
    await until(t.signal, () => shown().includes("direct-media-qualification"), shown);
    tmux("send-keys", "-t", "app", "C-c");
    await until(t.signal, () => shown().includes("sytui dev: tmux can show pictures here"), shown);
    assert.ok(shown().includes("allow-passthrough"));
  },
);
