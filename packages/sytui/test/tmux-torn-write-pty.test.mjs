import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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
/** What the relay does with tmux's answers, and the rows of the reply in the footer. */
const ANSWERS = {
  "at once": ["0", 0],
  "after 20 ms": ["20", 0],
  "after 60 ms": ["60", 0],
  "after 10 ms and the footer is tall": ["10", REPLY_ROWS],
  "after 60 ms and the footer is tall": ["60", REPLY_ROWS],
  "after the next input": ["after input", 0],
  never: ["never", 0],
};
/** How long an app may print nothing, and how long nearly every key may take to show. */
const PAUSE_MS = 250;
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
  return { tmux, summary, count, said, lines, names, pid: Number(said()[0].split(" ")[1]) };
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

/**
 * How many rows of the footer may stay. A frame asks tmux for its size on every second row of this footer, and
 * those the cursor was between can stay: less than one for each resize on average. A line printed on the
 * shorter pane also keeps what tmux has moved out of that into its scrollback, where no program can erase it:
 * at most the rows the footer is taller. What a narrower pane wraps besides has no such limit.
 */
function mostLeft(what, prints, sizes) {
  if (prints === "after") return sizes.length;
  if (what !== "height") return Number.POSITIVE_INFINITY;
  return sizes.reduce((sum, [, rows]) => sum + Math.max(1, REPLY_ROWS + 1 - rows), 0);
}

/** When the next line is printed: tmux tells an app of a resize up to a quarter of a second late. */
const PRINTS = {
  before: "one is printed before the app hears of it",
  after: "none is printed until the pane has its size back",
};
for (const [what, prints] of Object.keys(RESIZES).flatMap((change) =>
  Object.keys(PRINTS).map((time) => [change, time]),
)) {
  const sizes = RESIZES[what];
  test(
    `tmux loses no printed line when the ${what} of the pane changes while it has read half a frame and ${PRINTS[prints]}`,
    { skip: skip || toolSkip(hasTmux, "tmux") },
    async (t) => {
      const chat = await streamingChat(t, { TEARS: TEARS.join(" "), PRINTS: prints });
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
      const left = shown.filter((name) => /^(?:draft|input)/.test(name)).length - 1;
      t.diagnostic(`${left} rows of the footer stayed`);
      const most = mostLeft(what, prints, sizes);
      assert.ok(left <= most, `${left} rows of ${most}:\n${shown.join("\n")}`);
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

/** Numbers from 0 to 1 that are the same for the same `seed`. */
function numbers(seed) {
  let state = seed;
  return () => {
    state = (state * 16_807) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

/** The number after `name` in `text`. */
function number(text, name) {
  return Number(new RegExp(`${name} (\\d+)`).exec(text)[1]);
}

for (const [what, [answers, replyRows]] of Object.entries(ANSWERS)) {
  test(
    `an app that prints while keys, the mouse, pastes and resizes come in never stops where tmux answers ${what}`,
    { skip: skip || toolSkip(hasTmux, "tmux") },
    async (t) => {
      const seed = Number(process.env.SEED ?? 7);
      const next = numbers(seed);
      const upTo = (limit) => 1 + Math.floor(next() * limit);
      const chat = await relayed(t, "./tmux-input-pty-child.mjs", {
        ANSWERS: answers,
        REPLY_ROWS: String(replyRows),
      });
      const { tmux, summary, count, said, lines } = chat;
      const text = () => lines().join("\n");
      await until(t.signal, () => text().includes("note 5."), summary);
      tmux("set-buffer", "words ".repeat(20));
      let sent = 0;
      for (let turn = 0, turns = 100 + upTo(200); turn < turns; turn += 1) {
        const [columns, rows] = [40 + upTo(60), 15 + upTo(15)];
        if (turn % 40 === 39) tmux("resize-window", "-t", "app", ...size(columns, rows));
        else if (turn % 40 === 19) tmux("paste-buffer", "-p", "-t", "app");
        else if (next() < 0.5) {
          tmux("send-keys", "-l", "-t", "app", "k");
          sent += 1;
        } else tmux("send-keys", "-l", "-t", "app", `\u001b[<35;${upTo(40)};${ROWS}M`);
      }
      tmux("send-keys", "-l", "-t", "app", "q");
      await until(t.signal, () => count("ended") === 1, summary);

      const report = said().join("\n");
      const late = number(text(), "late");
      const pause = number(report, "pause") - late;
      const [, middle, most] = /keys (\d+) (\d+)/.exec(report).map(Number);
      t.diagnostic(
        `seed ${seed}: pause ${pause} ms and the app's own ${late} ms, keys ${middle} and ${most} ms`,
      );
      const printed = new Set(
        Array.from(text().matchAll(/note (\d+)\./g), ([, note]) => Number(note)),
      );
      const all = Array.from({ length: number(text(), "lines") }, (_, note) => note);
      assert.deepEqual(
        all.filter((note) => !printed.has(note)),
        [],
        summary(),
      );
      assert.ok(pause < PAUSE_MS, `nothing printed for ${pause} ms`);
      assert.ok(most < PAUSE_MS, `keys took ${most} ms to show`);
      assert.equal(number(text(), "pressed"), sent, "keys the app has not got");
    },
  );
}

test(
  "tmux goes back from the first column only into a row that goes on here, and ends that where a row is inserted and deleted",
  { skip: skip || toolSkip(hasTmux, "tmux") },
  async (t) => {
    // The footer's writes find its first row so, and part its rows from printed lines (`climb` and
    // `cut_apart` in the engine). A tmux that does otherwise would lose lines.
    const { tmux, summary } = await relayed(t, "./tmux-input-pty-child.mjs", {});
    tmux("respawn-pane", "-k", "-t", "app", "stty raw -echo; sleep 60");
    tmux("resize-window", "-t", "app", ...size(40, ROWS));
    const show = (format) => tmux("display-message", "-p", "-t", "app", format).trim();
    await until(t.signal, () => show("#{pane_current_command}") === "sleep", summary);
    const write = async (bytes, row) => {
      writeFileSync(show("#{pane_tty}"), bytes);
      await until(
        t.signal,
        () => show("#{cursor_y}") === String(row),
        () => `${show("#{cursor_y}")}, not ${row}\n${summary()}`,
      );
    };
    const top = "line\r\n".repeat(8);
    const rows = ["a", "b", "c"].map((letter) => letter.repeat(40)).join("\r\n");
    await write(`\u001b[2J\u001b[H${top}${rows}`, 10);
    // Each of the three rows is two now; the cursor stays on the last, and lines leave at the top.
    tmux("resize-window", "-t", "app", ...size(25, ROWS));
    await until(t.signal, () => show("#{pane_width}") === "25", summary);
    const start = `\r${"\b\r".repeat(3)}`;
    const climb = `${start}\u001b[A${start}\u001b[A${start}`;
    await write(climb, 5);
    await write("\u001b[5B", 10);
    await write(`${"\u001b[L\u001b[M\u001b[A".repeat(2)}\u001b[L\u001b[M`, 8);
    await write("\u001b[2B", 10);
    await write(climb, 8);
  },
);
