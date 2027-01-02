import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import xterm from "@xterm/headless";

import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./footer-hand-over-pty-child.mjs", import.meta.url));
const COLUMNS = 60;
const ROWS = 20;
/** How long the terminal takes to answer, as over a network. */
const ANSWER_MS = 40;
const TERMINALS = {
  tmux: "tmux 3.8a",
  WezTerm: "WezTerm 20240203-110809-5046fc22",
  Ghostty: "ghostty 1.3.1",
  Kitty: "kitty(0.45.0)",
};
const PLACES = [
  { anchor: "bottom", shellLines: 40 },
  { anchor: "cursor", shellLines: 3 },
];

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

/** Runs the app in a terminal that answers as `version`, and keeps every screen a reader sees. */
function start(t, version, { anchor, shellLines }, environment = {}) {
  assert.ok(nodePty, "node-pty is required");
  const screen = new xterm.Terminal({
    cols: COLUMNS,
    rows: ROWS,
    scrollback: 500,
    allowProposedApi: true,
    windowOptions: { getWinSizeChars: true },
  });
  const terminal = nodePty.spawn(
    "bash",
    [
      "--norc",
      "-c",
      `for i in $(seq 1 ${shellLines}); do echo "shell $i"; done; exec "$0" "$1"`,
      process.execPath,
      CHILD,
    ],
    {
      cols: COLUMNS,
      rows: ROWS,
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
        ANCHOR: anchor,
        ...environment,
      },
      name: "xterm-256color",
    },
  );
  t.after(() => terminal.kill("SIGKILL"));
  const answer = (text) => setTimeout(() => terminal.write(text), ANSWER_MS);
  screen.onData(answer);
  screen.parser.registerCsiHandler({ prefix: ">", final: "q" }, () => {
    answer(`\u001bP>|${version}\u001b\\`);
    return true;
  });
  const lines = () => {
    const buffer = screen.buffer.active;
    return Array.from({ length: buffer.length }, (_, row) =>
      buffer.getLine(row).translateToString(true),
    );
  };
  const seen = [];
  let drawing = false;
  let written = Promise.resolve();
  const show = async (chunk) => {
    for (const part of chunk.split(/(?<=\[\?2026[hl])/u)) {
      await new Promise((resolve) => screen.write(part, resolve));
      // A terminal shows a synchronized update as a whole.
      if (part.endsWith("[?2026h")) drawing = true;
      else if (part.endsWith("[?2026l")) drawing = false;
      if (!drawing) seen.push(lines());
    }
  };
  terminal.onData((chunk) => {
    written = written.then(() => show(chunk));
  });
  /** Waits for `text`, and until the terminal has answered everything and nothing more is drawn. */
  const settled = async (text, count = 1) => {
    const shown = () => times(lines(), text) === count;
    await until(t.signal, shown, () => `no "${text}":\n${lines().join("\n")}`);
    let drawn = -1;
    while (drawn !== seen.length) {
      drawn = seen.length;
      // lint-tests-allow no-real-sleep: what comes after the last answer can only be waited for
      await sleep(10 * ANSWER_MS);
    }
  };
  return { lines, seen, settled };
}

const times = (lines, text) => lines.filter((line) => line.startsWith(text)).length;

for (const [name, version] of Object.entries(TERMINALS)) {
  for (const place of PLACES) {
    test(
      `a reply that moves from the footer to the scrollback in ${name} is always on the screen, footer at the ${place.anchor}`,
      { skip },
      async (t) => {
        const { lines, seen, settled } = start(t, version, place);
        await settled("first item");
        await settled("status running");
        const pid = Number(/status running (\d+)/u.exec(lines().join("\n"))?.[1]);
        seen.length = 0;
        process.kill(pid, "SIGUSR2");
        await settled("status idle");
        assert.ok(seen.length > 0);
        for (const shown of seen) {
          for (const text of ["reply 0", "reply 1", "reply 2", "status", "input"]) {
            assert.equal(times(shown, text), 1, `${text}:\n${shown.join("\n")}`);
          }
        }
        const end = lines();
        assert.ok(end.indexOf("first item") < end.indexOf("reply 0"));
        assert.ok(end.indexOf("reply 2") < end.indexOf("status idle"));
      },
    );
  }
}

/**
 * What the app does right after the reply has moved, and how many footers the terminal shows in the end: a
 * lent one keeps the footer from before above what the editor wrote.
 */
const NEXT = { loan: 2, close: 1 };
for (const [then, footers] of Object.entries(NEXT)) {
  for (const name of ["tmux", "Kitty"]) {
    for (const after of [0, 5, 20, 40]) {
      test(
        `a reply is in the scrollback once in ${name} with a ${then} ${after} ms after it left the footer`,
        { skip },
        async (t) => {
          const { lines, settled } = start(t, TERMINALS[name], PLACES[0], {
            THEN: then,
            AFTER_MS: String(after),
          });
          await settled("first item");
          await settled("status running");
          process.kill(Number(/status running (\d+)/u.exec(lines().join("\n"))?.[1]), "SIGUSR2");
          await settled("status idle", footers);
          for (const text of ["first item", "reply 0", "reply 1", "reply 2"]) {
            assert.equal(times(lines(), text), 1, `${text}:\n${lines().join("\n")}`);
          }
        },
      );
    }
  }
}
