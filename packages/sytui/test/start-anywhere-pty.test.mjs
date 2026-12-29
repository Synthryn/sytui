import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport, toolSkip } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./run-exit-pty-child.mjs", import.meta.url));
const ENTER_ALT = "\u001b[?1049h";
const CHILD_COMMAND = '"$SYTUI_TEST_RUN_NODE" "$SYTUI_TEST_RUN_CHILD"';

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

/** Run a shell command in a pseudo-terminal and collect what reaches the screen. */
const ESC = String.fromCharCode(27);

function start(t, command, env = {}) {
  assert.ok(nodePty, "node-pty is required");
  // A multiplexer route never proves an unknown terminal, so none may come from the invoking shell.
  const {
    NO_COLOR: _noColor,
    TMUX: _tmux,
    SSH_CONNECTION: _ssh,
    REX_BLOCK: _rexBlock,
    REX_SERVER: _rexServer,
    REX_SESSION: _rexSession,
    ...inherited
  } = process.env;
  const terminal = nodePty.spawn("sh", ["-c", command], {
    cols: 60,
    rows: 10,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: {
      ...inherited,
      TERM: "xterm-256color",
      SYTUI_TEST_RUN_NODE: process.execPath,
      SYTUI_TEST_RUN_CHILD: CHILD,
      ...env,
    },
    name: env.TERM ?? "xterm-256color",
  });
  const screen = { terminal, output: "" };
  // Answer the cursor and device questions, as a terminal would.
  let answered = 0;
  terminal.onData((chunk) => {
    screen.output += chunk;
    // Splitting on a capture keeps the queries themselves at the odd positions.
    const queries = screen.output
      .split(new RegExp(`(${ESC}\\[(?:6n|c))`, "u"))
      .filter((_, index) => index % 2 === 1);
    for (const query of queries.slice(answered)) {
      terminal.write(query.endsWith("6n") ? "\u001b[3;4R" : "\u001b[?62;22c");
    }
    answered = queries.length;
  });
  t.after(() => terminal.kill("SIGKILL"));
  screen.until = (condition) =>
    until(
      t.signal,
      () => condition(screen.output),
      () => `timed out: ${JSON.stringify(screen.output.slice(-600))}`,
    );
  return screen;
}

test("a terminal that reports size 0,0 draws, and draws again when sized", { skip }, async (t) => {
  const screen = start(t, `stty rows 0 cols 0; exec ${CHILD_COMMAND}`, {
    SYTUI_TEST_RUN_STAY: "1",
  });
  await screen.until((output) => output.includes("run-exit-ready"));
  const mark = screen.output.length;
  screen.terminal.resize(50, 8);
  await screen.until((output) => output.slice(mark).includes("run-exit-ready"));
});

for (const renderer of [undefined, "cell"]) {
  test(`an unrecognised TERM draws (renderer ${renderer ?? "default"})`, { skip }, async (t) => {
    const screen = start(t, `exec ${CHILD_COMMAND}`, {
      TERM: "nosuchterm",
      ...(renderer === undefined ? {} : { SYTUI_RENDERER: renderer }),
    });
    await screen.until((output) => output.includes("SYTUI_RUN_EXIT:closed"));
    assert.ok(screen.output.includes("run-exit-ready"), JSON.stringify(screen.output));
  });
}

test(
  "redirected input and output print the last frame after the work ends",
  { skip },
  async (t) => {
    const screen = start(t, `${CHILD_COMMAND} </dev/null | cat; echo SYTUI_DONE`, {
      SYTUI_TEST_RUN_DELAY: "500",
    });
    await screen.until((output) => output.includes("SYTUI_DONE"));
    const output = screen.output.replaceAll("\r", "");
    assert.ok(output.startsWith("run-exit-ready\n"), JSON.stringify(output));
    assert.ok(output.includes("SYTUI_RUN_EXIT:closed"), JSON.stringify(output));
    assert.ok(!output.includes(ENTER_ALT), "no terminal modes without a terminal");
  },
);

for (const work of ["socket", "pbkdf2"]) {
  test(`a redirected run waits for its ${work} work and prints the result`, { skip }, async (t) => {
    const screen = start(t, `${CHILD_COMMAND} </dev/null | cat; echo SYTUI_DONE`, {
      SYTUI_TEST_RUN_WORK: work,
    });
    await screen.until((output) => output.includes("SYTUI_DONE"));
    assert.ok(screen.output.includes("work-done"), JSON.stringify(screen.output));
    assert.ok(screen.output.includes("SYTUI_RUN_EXIT:eof"), JSON.stringify(screen.output));
  });
}

const hasBun = spawnSync("bun", ["--version"], { stdio: "ignore" }).status === 0;
test(
  "a redirected run ends under Bun while a top-level await is pending",
  { skip: skip || toolSkip(hasBun, "Bun") },
  async (t) => {
    const screen = start(t, `${CHILD_COMMAND} </dev/null | cat; echo SYTUI_DONE`, {
      SYTUI_TEST_RUN_NODE: "bun",
      // The app neither exits nor holds the process: only the closed input can end it.
      SYTUI_TEST_RUN_STAY: "1",
    });
    await screen.until((output) => output.includes("SYTUI_DONE"));
    assert.ok(screen.output.includes("run-exit-ready"), JSON.stringify(screen.output));
    assert.ok(screen.output.includes("SYTUI_RUN_EXIT:eof"), JSON.stringify(screen.output));
  },
);

test("a frame that cannot be written rejects the run", { skip }, async (t) => {
  const screen = start(t, `{ ${CHILD_COMMAND} </dev/null; echo SYTUI_STATUS:$?: >&2; } | true`);
  await screen.until((output) => /SYTUI_STATUS:\d+:/u.test(output));
  assert.ok(screen.output.includes("SYTUI_STATUS:1:"), JSON.stringify(screen.output));
});
