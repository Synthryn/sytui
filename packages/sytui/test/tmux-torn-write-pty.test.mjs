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
/** The sizes the pane gets one after the other before the app hears of the last one. */
const LATE = [[50], [COLUMNS], [30], [COLUMNS], [24], [COLUMNS], [50, 60], [COLUMNS]];
/** The columns of the lines of each print: a short one after some that a narrower pane wraps. */
const NOTES = [24, 41, 58, 75, 2];
const FOOTERS = {
  "a footer of three rows": { rows: 3, footerHeight: 3 },
  "a footer of one row that follows its content": {
    rows: 1,
    footerHeight: "auto",
    exitFooter: "clear",
    mouseCapture: "passthrough",
  },
};
const numbered = (name, length) => Array.from({ length }, (_, item) => `${name} ${item}`);
const size = (columns, rows) => ["-x", String(columns), "-y", String(rows)];

/** An app in tmux behind the relay; `extra` goes to its environment. */
async function relayed(t, app, extra) {
  const directory = createOwnedDirectory("sytui-tmux-torn-");
  const log = join(directory, "relay.log");
  const { TMUX: _tmux, TMUX_PANE: _pane, NO_COLOR: _noColor, ...environment } = process.env;
  const env = {
    ...environment,
    TERM: "xterm-256color",
    APP: here(app),
    LOG: log,
    LIMIT_MS: String(LIMIT_MS),
    ...extra,
  };
  const tmux = (...args) =>
    execFileSync("tmux", ["-S", join(directory, "s"), "-f", "/dev/null", ...args], {
      env,
      encoding: "utf8",
      timeout: TMUX_COMMAND_MS,
    });
  const window = ["-P", "-F", "#{pid}", ...size(COLUMNS, ROWS), "-s", "app"];
  const server = Number(tmux("new-session", "-d", ...window, `sleep ${LIMIT_MS / 1000}`));
  // By its number: when the runner stops this file, the directory with the socket can be gone first.
  const end = () => process.kill(server);
  process.once("exit", end);
  t.after(() => {
    process.off("exit", end);
    end();
    removeOwnedDirectory(directory);
  });
  tmux("set-option", "-g", "remain-on-exit", "on");
  const relay = here("./tmux-torn-write-relay.mjs");
  tmux("respawn-pane", "-k", "-t", "app", process.execPath, relay);
  const lines = () => tmux("capture-pane", "-p", "-J", "-S", "-", "-t", "app").split("\n");
  const said = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n") : []);
  const summary = () => `${said().join("\n")}\n${lines().join("\n")}`;
  const count = (word) => said().filter((line) => line.startsWith(word)).length;
  const names = () => lines().map((line) => line.trimEnd().split(" ", 2).join(" "));
  await until(t.signal, () => count("pid") === 1, summary);
  return { tmux, summary, count, lines, names, pid: Number(said()[0].split(" ")[1]) };
}

/** A chat with a reply streaming in its footer. */
async function streamingChat(t, extra) {
  const chat = await relayed(t, "./tmux-torn-write-pty-child.mjs", {
    REPLY_ROWS: String(REPLY_ROWS),
    ...extra,
  });
  const { names, summary } = chat;
  const grown = () => names().includes(`draft ${REPLY_ROWS - 1}`);
  const lastNote = () => names().findLast((name) => name.startsWith("note"));
  const goesOn = async () => {
    const last = lastNote();
    await until(t.signal, () => grown() && lastNote() !== last, summary);
  };
  await until(t.signal, grown, summary);
  return { ...chat, goesOn };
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

for (const [what, footer] of Object.entries(FOOTERS)) {
  test(
    `tmux loses no line printed above ${what} before the app hears that the pane got narrower`,
    { skip: skip || toolSkip(hasTmux, "tmux") },
    async (t) => {
      const chat = await relayed(t, "./tmux-late-size-pty-child.mjs", {
        FOOTER: JSON.stringify(footer),
        NOTES: JSON.stringify(NOTES),
        LATE_SIZES: "1",
      });
      const { tmux, summary, count, lines, pid } = chat;
      let printed = 20;
      // Rows of an old footer can stay, and a printed line can go on after one.
      const text = () =>
        lines()
          .join("")
          .replaceAll(/input \d|[~\s]/g, "");
      const shown = () => text().includes(`note${printed - 1}-`);
      const print = async () => {
        process.kill(pid, "SIGUSR1");
        printed += NOTES.length;
        await until(t.signal, shown, summary);
      };
      await until(
        t.signal,
        () =>
          shown() &&
          lines()
            .join("")
            .includes(`input ${footer.rows - 1}`),
        summary,
      );

      for (const widths of LATE) {
        const heard = `late ${widths.at(-1)}x`;
        const [late, told] = [count(heard), count("told")];
        for (const columns of widths) {
          tmux("resize-window", "-t", "app", ...size(columns, ROWS));
          await print();
        }
        await until(t.signal, () => count(heard) > late, summary);
        assert.equal(count("told"), told);
        process.kill(pid, "SIGUSR2");
        await until(t.signal, () => count("told") > told, summary);
        await print();
      }
      process.kill(pid, "SIGUSR2");
      await until(t.signal, () => count("ended") === 1, summary);
      assert.equal(count("ended 0"), 1, summary());

      const all = Array.from(
        { length: printed },
        (_, note) => `note${note}-${"x".repeat(NOTES[note % NOTES.length])}.`,
      );
      assert.deepEqual(text().match(/note\d+-x*\./g), all, summary());
    },
  );
}
