import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport, toolSkip } from "./pty/node-pty-test-helper.mjs";
import { until } from "./support/until.mjs";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../scripts/release/owned-temporary-directory.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const TMUX_COMMAND_MS = 30_000;
/** The app and its tmux server end by themselves after this. */
const LIMIT_MS = 240_000;
const STOPS = ["SIGINT", "SIGTERM", "SIGHUP"];
const COLUMNS = 80;
const ROWS = 30;
const REPLY_ROWS = 14;
const { skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const hasTmux = spawnSync("tmux", ["-V"], { stdio: "ignore" }).status === 0;

/** The pane gets another size at the worst moment, each time at another place in a frame. */
const RESIZES = {
  height: [
    [COLUMNS, 16],
    [COLUMNS, 8],
    [COLUMNS, 5],
    [COLUMNS, 12],
    [COLUMNS, 8],
  ],
  width: [
    [40, ROWS],
    [24, ROWS],
    [60, ROWS],
    [100, ROWS],
    [30, ROWS],
  ],
  "height and width": [
    [40, 8],
    [24, 16],
    [60, 5],
    [100, 12],
    [30, 8],
  ],
};
const TEARS = [0.1, 0.3, 0.5, 0.7, 0.9];
const numbered = (name, length) => Array.from({ length }, (_, item) => `${name} ${item}`);
const size = (columns, rows) => ["-x", String(columns), "-y", String(rows)];

/** A chat in tmux with a reply streaming in its footer; `extra` goes to its environment. */
async function streamingChat(t, extra) {
  const directory = createOwnedDirectory("sytui-tmux-torn-");
  const log = join(directory, "relay.log");
  const { TMUX: _tmux, TMUX_PANE: _pane, NO_COLOR: _noColor, ...environment } = process.env;
  const env = {
    ...environment,
    TERM: "xterm-256color",
    APP: here("./tmux-torn-write-pty-child.mjs"),
    LOG: log,
    LIMIT_MS: String(LIMIT_MS),
    REPLY_ROWS: String(REPLY_ROWS),
    ...extra,
  };
  const tmux = (...args) =>
    execFileSync("tmux", ["-S", join(directory, "s"), "-f", "/dev/null", ...args], {
      env,
      encoding: "utf8",
      timeout: TMUX_COMMAND_MS,
    });
  const end = () => {
    try {
      tmux("kill-server");
    } finally {
      removeOwnedDirectory(directory);
    }
  };
  // The runner stops a file that takes too long with SIGTERM, which runs no teardown.
  const stopped = () => {
    try {
      end();
    } finally {
      process.exit(1);
    }
  };
  for (const signal of STOPS) process.once(signal, stopped);
  t.after(() => {
    for (const signal of STOPS) process.off(signal, stopped);
    end();
  });
  tmux("new-session", "-d", ...size(COLUMNS, ROWS), "-s", "app", `sleep ${LIMIT_MS / 1000}`);
  tmux("set-option", "-g", "remain-on-exit", "on");
  const relay = here("./tmux-torn-write-relay.mjs");
  tmux("respawn-pane", "-k", "-t", "app", process.execPath, relay);
  const lines = () => tmux("capture-pane", "-p", "-J", "-S", "-", "-t", "app").split("\n");
  const said = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n") : []);
  const summary = () => `${said().join("\n")}\n${lines().join("\n")}`;
  const count = (word) => said().filter((line) => line.startsWith(word)).length;
  const names = () => lines().map((line) => line.trimEnd().split(" ", 2).join(" "));
  const grown = () => names().includes(`draft ${REPLY_ROWS - 1}`);
  const lastNote = () => names().findLast((name) => name.startsWith("note"));
  const goesOn = async () => {
    const last = lastNote();
    await until(t.signal, () => grown() && lastNote() !== last, summary);
  };
  await until(t.signal, () => count("pid") === 1 && grown(), summary);
  return { tmux, summary, count, names, goesOn, pid: Number(said()[0].split(" ")[1]) };
}

test(
  "a chat in tmux goes on when an answer about the size of the pane is lost",
  { skip: skip || toolSkip(hasTmux, "tmux") },
  async (t) => {
    const { count, goesOn, summary } = await streamingChat(t, { TEARS: "", LOSE_ANSWER: "40" });
    await until(t.signal, () => count("lost") === 1, summary);
    await goesOn();
    await goesOn();
  },
);

for (const [what, sizes] of Object.entries(RESIZES)) {
  test(
    `tmux loses no printed line when the ${what} of the pane changes while it has read half a frame`,
    { skip: skip || toolSkip(hasTmux, "tmux") },
    async (t) => {
      const chat = await streamingChat(t, { TEARS: TEARS.join(" ") });
      const { tmux, summary, count, names, goesOn, pid } = chat;

      for (const [columns, rows] of sizes) {
        const [held, told] = [count("held"), count("told")];
        process.kill(pid, "SIGUSR1");
        await until(t.signal, () => count("held") > held, summary);
        tmux("resize-window", "-t", "app", ...size(columns, rows));
        process.kill(pid, "SIGUSR2");
        await until(t.signal, () => count("told") > told, summary);
        tmux("resize-window", "-t", "app", ...size(COLUMNS, ROWS));
        await until(t.signal, () => count("told") > told + 1, summary);
        await goesOn();
      }
      process.kill(pid, "SIGUSR2");
      const ended = () => names().includes("end 0") && names().includes("input done");
      await until(t.signal, ended, summary);

      const shown = names();
      const printed = shown.filter((name) => /^(?:prompt|note|reply|end) \d+$/.test(name));
      const notes = printed.filter((name) => name.startsWith("note")).length;
      const all = [...numbered("note", notes), ...numbered("reply", REPLY_ROWS)];
      assert.deepEqual(printed, ["prompt 0", ...all, "end 0"], shown.join("\n"));
      // Rows of the footer that tmux had already put away can stay, at most one footer for each
      // resize.
      const left = shown.filter((name) => /^(?:draft|input)/.test(name)).length - 1;
      t.diagnostic(`${left} rows of the footer stayed`);
      assert.ok(left <= sizes.length * (REPLY_ROWS + 1), shown.join("\n"));
    },
  );
}
