import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { createTerminalModel } from "../../../../showcase/test/terminal-model.mjs";
import { until } from "../support/until.mjs";
import { loadGuardedNodePty } from "./node-pty-test-helper.mjs";
import { PTY_ROOT } from "./pty-constants.mjs";

const nodePty = await loadGuardedNodePty();
const skip =
  nodePty === null
    ? "node-pty unavailable"
    : process.platform === "win32"
      ? "no terminal to lend on Windows"
      : false;

function open(env = {}) {
  const terminal = nodePty.spawn(process.execPath, [join(PTY_ROOT, "terminal-loan-app.mjs")], {
    cols: 100,
    rows: 30,
    cwd: PTY_ROOT,
    env: { ...process.env, TERM: "xterm-256color", ...env },
    name: "xterm-256color",
  });
  const session = { terminal, model: createTerminalModel(100, 30), output: "", exit: null };
  session.screen = () => session.model.snapshot().join("\n");
  session.describe = () =>
    `screen:\n${session.screen()}\noutput: ${JSON.stringify(session.output)}`;
  terminal.onData((chunk) => {
    session.model.replay(chunk);
    session.output += chunk;
  });
  session.exited = new Promise((resolve) => {
    terminal.onExit((result) => {
      session.exit = result;
      resolve(result);
    });
  });
  return session;
}

async function lend(t, session) {
  await until(t.signal, () => session.screen().includes("status idle"), session.describe);
  session.output = "";
  session.terminal.write("\r");
  await until(t.signal, () => session.output.includes("program ready"), session.describe);
}

void test(
  "another program has the terminal to itself, then the app is drawn again",
  { skip },
  async (t) => {
    const session = open();
    const { terminal } = session;
    try {
      await lend(t, session);
      const before = session.output.slice(0, session.output.indexOf("program ready"));
      assert.ok(before.includes("\x1b[?1049l"), "the app leaves the alternate screen first");
      session.output = "";
      terminal.write("quit\r");
      await until(t.signal, () => session.output.includes("got <quit>"), session.describe);
      terminal.write("\x03");
      await until(t.signal, () => session.output.includes("program interrupted"), session.describe);
      terminal.resize(80, 24);
      session.model = createTerminalModel(80, 24);
      await until(t.signal, () => session.output.includes("program sees 80"), session.describe);
      assert.equal(session.exit, null, session.describe());
      assert.ok(!session.output.includes("\x1b"), `the app wrote meanwhile: ${session.describe()}`);

      terminal.write("done\r");
      await until(t.signal, () => session.screen().includes("status returned 0"), session.describe);
      assert.ok(session.screen().includes("typed <>"), session.describe());
      assert.ok(!session.screen().includes("program"), session.describe());
      terminal.write("q");
      assert.equal((await session.exited).exitCode, 0);
    } finally {
      if (session.exit === null) terminal.kill("SIGKILL");
    }
  },
);

void test(
  "Ctrl+C typed while the terminal is being given away ends the app",
  { skip },
  async (t) => {
    const session = open();
    try {
      await until(t.signal, () => session.screen().includes("status idle"), session.describe);
      session.output = "";
      session.terminal.write("\r");
      // The app reads what comes until the terminal has answered this, and this one never does.
      await until(
        t.signal,
        () => session.output.includes("\x1b[5n\x1b[c\x1b[5n"),
        session.describe,
      );
      session.terminal.write("\x03");
      assert.equal((await session.exited).exitCode, 0);
      assert.ok(!session.output.includes("program ready"), session.describe());
    } finally {
      if (session.exit === null) session.terminal.kill("SIGKILL");
    }
  },
);

void test(
  "keys typed while the terminal is being given away reach the app once it is back",
  { skip },
  async (t) => {
    const session = open();
    try {
      await until(t.signal, () => session.screen().includes("status idle"), session.describe);
      session.output = "";
      session.terminal.write("\r");
      await until(
        t.signal,
        () => session.output.includes("\x1b[5n\x1b[c\x1b[5n"),
        session.describe,
      );
      session.terminal.write("a\x1b[<35;4;4Mb\x1b[0n\x1b[?62;22c\x1b[0n");
      await until(t.signal, () => session.output.includes("program ready"), session.describe);
      session.terminal.write("done\r");
      await until(t.signal, () => session.screen().includes("typed <ab>"), session.describe);
      const lent = session.output.slice(0, session.output.lastIndexOf("\x1b[?1049h"));
      assert.ok(lent.includes("got <done>") && !lent.includes("^["), session.describe());
      session.terminal.write("q");
      assert.equal((await session.exited).exitCode, 0);
    } finally {
      if (session.exit === null) session.terminal.kill("SIGKILL");
    }
  },
);

void test("the terminal can be lent again", { skip }, async (t) => {
  const session = open();
  try {
    await lend(t, session);
    session.terminal.write("done\r");
    await until(t.signal, () => session.screen().includes("status returned 0"), session.describe);
    session.output = "";
    session.terminal.write("\r");
    await until(t.signal, () => session.output.includes("program ready"), session.describe);
    session.output = "";
    session.terminal.write("done\r");
    await until(t.signal, () => session.output.includes("\x1b[?1049h"), session.describe);
    session.terminal.write("q");
    assert.equal((await session.exited).exitCode, 0);
  } finally {
    if (session.exit === null) session.terminal.kill("SIGKILL");
  }
});

void test(
  "an app terminated while its terminal is lent exits and writes nothing",
  { skip },
  async (t) => {
    const session = open();
    try {
      await until(t.signal, () => session.screen().includes("status idle"), session.describe);
      const pid = Number(/pid (\d+)/.exec(session.screen())[1]);
      await lend(t, session);
      session.output = "";
      process.kill(pid, "SIGTERM");
      await session.exited;
      assert.ok(!session.output.includes("\x1b"), session.describe());
    } finally {
      if (session.exit === null) session.terminal.kill("SIGKILL");
    }
  },
);

void test("an app closed while its terminal is lent closes cleanly", { skip }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "sytui-loan-"));
  const report = join(directory, "close-outcome");
  const session = open({ SYTUI_LOAN_CLOSE_REPORT: report });
  try {
    await lend(t, session);
    await until(t.signal, () => existsSync(report) && readFileSync(report, "utf8") !== "");
    assert.equal(readFileSync(report, "utf8"), "closed", session.describe());
    session.terminal.write("done\r");
    assert.equal((await session.exited).exitCode, 0);
  } finally {
    if (session.exit === null) session.terminal.kill("SIGKILL");
    await rm(directory, { recursive: true });
  }
});
