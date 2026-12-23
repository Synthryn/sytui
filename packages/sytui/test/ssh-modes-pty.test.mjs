import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./ssh-modes-pty-child.mjs", import.meta.url));
const WAIT_MS = 30_000;
const MOUSE = "\u001b[?1003h";
const SGR = "\u001b[?1006h";
const PASTE = "\u001b[?2004h";
const DEVICE_ATTRIBUTES = "\u001b[?62;4c";

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const testOptions = Object.freeze({ timeout: WAIT_MS + 15_000, skip });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// `answers` replies to DA1 like a capable terminal; otherwise the terminal stays silent.
function start({ ssh, answers, extraEnv = {} }) {
  const {
    NO_COLOR: _noColor,
    TMUX: _tmux,
    ZELLIJ: _zellij,
    STY: _sty,
    SSH_TTY: _tty,
    SSH_CONNECTION: _connection,
    SSH_CLIENT: _client,
    ...inherited
  } = process.env;
  const terminal = nodePty.spawn(process.execPath, [CHILD], {
    cols: 40,
    rows: 4,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: {
      ...inherited,
      COLORTERM: "truecolor",
      TERM: "xterm-256color",
      SYTUI_RENDERER: "cell",
      ...(ssh ? { SSH_TTY: "/dev/pts/9", SSH_CONNECTION: "10.0.0.2 5000 10.0.0.1 22" } : {}),
      ...extraEnv,
    },
    name: "xterm-256color",
  });
  const session = { output: "", exited: null, terminal };
  let replied = 0;
  terminal.onData((chunk) => {
    session.output += chunk;
    if (!answers) return;
    const queries = session.output.split("\u001b[c").length - 1;
    for (; replied < queries; replied += 1) terminal.write(DEVICE_ATTRIBUTES);
  });
  terminal.onExit((event) => {
    session.exited = event;
  });
  return session;
}

async function waitFor(t, session, predicate, describe) {
  await until(
    t.signal,
    () => {
      assert.equal(session.exited, null, `the app exited: ${session.output.slice(-300)}`);
      return predicate();
    },
    describe,
  );
}

const tail = (session) => JSON.stringify(session.output.slice(-300));

/** Click the view and paste into it; both reach the app only when the modes are on. */
async function clickAndPaste(t, session) {
  await waitFor(
    t,
    session,
    () => session.output.includes("modes-ready"),
    () => tail(session),
  );
  await waitFor(
    t,
    session,
    () => session.output.includes(SGR),
    () => `no mouse mode: ${tail(session)}`,
  );
  const clicked = session.output.length;
  session.terminal.write("\u001b[<0;2;1M");
  await sleep(50);
  session.terminal.write("\u001b[<0;2;1m");
  await waitFor(
    t,
    session,
    () => session.output.slice(clicked).includes("clicked"),
    () => `no click: ${tail(session)}`,
  );
  const pasted = session.output.length;
  session.terminal.write("\u001b[200~dropped.png\u001b[201~");
  await waitFor(
    t,
    session,
    () => session.output.slice(pasted).includes("pasted:dropped.png"),
    () => `no paste: ${tail(session)}`,
  );
}

test("SSH with an answering terminal enables mouse and bracketed paste", testOptions, async (t) => {
  assert.ok(nodePty, "node-pty is required");
  const session = start({ ssh: true, answers: true });
  try {
    await clickAndPaste(t, session);
    for (const mode of [MOUSE, SGR, PASTE]) assert.ok(session.output.includes(mode), mode);
  } finally {
    session.terminal.kill();
  }
});

test("SSH with a silent terminal still draws and keeps the modes inert", testOptions, async (t) => {
  assert.ok(nodePty, "node-pty is required");
  const session = start({ ssh: true, answers: false });
  try {
    await clickAndPaste(t, session);
  } finally {
    session.terminal.kill();
  }
});

test(
  "SSH with mouseCapture passthrough leaves mouse and paste reporting off",
  testOptions,
  async (t) => {
    assert.ok(nodePty, "node-pty is required");
    const session = start({
      ssh: true,
      answers: true,
      extraEnv: { SYTUI_TEST_MOUSE_CAPTURE: "passthrough" },
    });
    try {
      await waitFor(
        t,
        session,
        () => session.output.includes("modes-ready"),
        () => tail(session),
      );
      // The view handles Enter after the DA1 replies, so a mode they enabled is written by now.
      session.terminal.write("\r");
      await waitFor(
        t,
        session,
        () => session.output.includes("clicked"),
        () => tail(session),
      );
      for (const mode of [MOUSE, SGR, PASTE]) assert.ok(!session.output.includes(mode), mode);
    } finally {
      session.terminal.kill();
    }
  },
);

test("a local terminal keeps mouse and bracketed paste on", testOptions, async (t) => {
  assert.ok(nodePty, "node-pty is required");
  const session = start({ ssh: false, answers: true });
  try {
    await clickAndPaste(t, session);
    for (const mode of [MOUSE, SGR, PASTE]) assert.ok(session.output.includes(mode), mode);
  } finally {
    session.terminal.kill();
  }
});
