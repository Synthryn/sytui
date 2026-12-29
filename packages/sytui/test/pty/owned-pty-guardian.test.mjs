import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../../scripts/release/owned-temporary-directory.mjs";
import { until } from "../support/until.mjs";
import { loadGuardedNodePty } from "./node-pty-test-helper.mjs";
import { isAlive, procStatState } from "./process-liveness.mjs";
import { POSIX_PLATFORMS } from "./python-owner.mjs";

const HELPER_URL = pathToFileURL(
  fileURLToPath(new URL("./node-pty-test-helper.mjs", import.meta.url)),
);
const skip = POSIX_PLATFORMS.has(process.platform) ? undefined : "guardian requires POSIX";
const nodePty = skip === undefined ? await loadGuardedNodePty() : null;
assert.ok(
  skip !== undefined || nodePty !== null,
  "node-pty must be loadable for guardian coverage",
);

function launch(script, options = {}) {
  const terminal = nodePty.spawn("sh", ["-c", script], {
    cols: 80,
    rows: 24,
    name: "xterm-256color",
    ...options,
  });
  const session = { terminal, output: "", exit: undefined };
  session.exited = new Promise((resolve) => {
    terminal.onExit((exit) => {
      session.exit = exit;
      resolve(exit);
    });
  });
  terminal.onData((chunk) => {
    session.output += chunk;
  });
  return session;
}

const alive = isAlive;

function pids(output) {
  // The line end proves the last number arrived whole.
  const match = /APP:(\d+) CHILD:(\d+)\r?\n/u.exec(output);
  return match === null ? null : { app: Number(match[1]), child: Number(match[2]) };
}

const REPORT = "sleep 600 & echo APP:$$ CHILD:$!";

void test("proxies bytes, size and the original exit status", { skip }, async (t) => {
  const session = launch('stty size; read line; echo "got:$line"; exit 7', { cols: 100, rows: 30 });
  await until(
    t.signal,
    () => session.output.includes("30 100"),
    () => "timed out waiting for initial window size",
  );
  session.terminal.resize(60, 20);
  session.terminal.write("hello\r");
  await until(
    t.signal,
    () => session.output.includes("got:hello"),
    () => "timed out waiting for echoed input",
  );
  const exit = await session.exited;
  assert.equal(exit.exitCode, 7);
});

void test("passes a key on while its reader has stopped draining", { skip }, async (t) => {
  const directory = createOwnedDirectory("sytui-guardian-stall-");
  const [full, key] = [join(directory, "full"), join(directory, "key")];
  // Nothing fits for 300 ms in a row: both terminals are full and the guardian holds the rest.
  const app = `
    const fs = require("node:fs");
    const { O_WRONLY, O_NONBLOCK, O_NOCTTY } = fs.constants;
    const terminal = fs.openSync("/dev/tty", O_WRONLY | O_NONBLOCK | O_NOCTTY);
    for (let taken = Date.now(); Date.now() - taken < 300; ) {
      try {
        fs.writeSync(terminal, "x".repeat(4096));
        taken = Date.now();
      } catch (error) {
        if (error.code !== "EAGAIN") throw error;
      }
    }
    fs.writeFileSync(${JSON.stringify(full)}, "");
    process.stdin.once("data", (data) => {
      fs.writeFileSync(${JSON.stringify(key)}, data);
      process.exit(0);
    });
  `;
  const session = launch('stty raw -echo; exec "$NODE" -e "$APP"', {
    env: { ...process.env, NODE: process.execPath, APP: app },
  });
  try {
    session.terminal.pause();
    await until(
      t.signal,
      () => existsSync(full),
      () => "the terminal never filled",
    );
    session.terminal.write("k");
    await until(
      t.signal,
      () => existsSync(key) && readFileSync(key, "utf8") === "k",
      () => "the key never reached the app",
    );
  } finally {
    session.terminal.resume();
    await session.terminal.cleanup();
    await session.exited;
    removeOwnedDirectory(directory);
  }
});

void test("mirrors a signal death of the app", { skip }, async () => {
  const session = launch("kill -TERM $$");
  const exit = await session.exited;
  assert.equal(exit.signal, 15);
});

void test("terminate reaps the app group, including an ignored TERM", { skip }, async (t) => {
  const session = launch(`trap '' TERM; ${REPORT}; while :; do sleep 1; done`);
  const found = await until(
    t.signal,
    () => pids(session.output),
    () => "timed out waiting for app pids",
  );
  assert.equal(await session.terminal.cleanup(), "ok");
  await session.exited;
  assert.equal(alive(found.app), false);
  assert.equal(alive(found.child), false);
});

void test(
  "an app that writes more than its terminal holds and exits ends the guardian",
  { skip },
  async () => {
    const session = launch("head -c 262144 /dev/zero; exit 3");
    const exit = await session.exited;
    assert.equal(exit.exitCode, 3);
  },
);

// A killed process stays in its exit while its terminal holds output that nobody reads.
void test("terminate reaps an app that is still writing", { skip }, async (t) => {
  const session = launch(`trap '' TERM; echo APP:$$ CHILD:$$; exec yes`);
  const found = await until(
    t.signal,
    () => pids(session.output),
    () => "timed out waiting for the app pid",
  );
  assert.equal(await session.terminal.cleanup(), "ok");
  await session.exited;
  assert.equal(alive(found.app), false);
});

void test("an exited leader does not leave a live same-group child", { skip }, async (t) => {
  const session = launch(REPORT);
  const found = await until(
    t.signal,
    () => pids(session.output),
    () => "timed out waiting for app pids",
  );
  await session.exited;
  await until(
    t.signal,
    () => !alive(found.child),
    () => "timed out waiting for straggler cleanup",
  );
});

void test("stop and continue go through the control socket", { skip }, async (t) => {
  // A session leader's group is orphaned, so the kernel drops a real SIGTSTP stop;
  // the app traps the delivered signals instead.
  // The traps go first: the report tells the test it may send the signals.
  const session = launch(
    `trap 'echo GOT-TSTP' TSTP; trap 'echo GOT-CONT' CONT; ${REPORT}; while :; do wait; done`,
  );
  try {
    await until(
      t.signal,
      () => pids(session.output),
      () => "timed out waiting for app pids",
    );
    assert.equal(await session.terminal.stopApp(), "ok");
    await until(
      t.signal,
      () => session.output.includes("GOT-TSTP"),
      () => "timed out waiting for stop delivery",
    );
    assert.equal(await session.terminal.continueApp(), "ok");
    await until(
      t.signal,
      () => session.output.includes("GOT-CONT"),
      () => "timed out waiting for continue delivery",
    );
  } finally {
    await session.terminal.cleanup();
    await session.exited;
  }
});

void test("rejects malformed control commands and reports a gone guardian", { skip }, async (t) => {
  const session = launch(`${REPORT}; wait`);
  await until(
    t.signal,
    () => pids(session.output),
    () => "timed out waiting for app pids",
  );
  const reply = await new Promise((resolve, reject) => {
    const socket = createConnection(session.terminal.controlPath);
    let data = "";
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write("rm -rf /\n"));
    socket.on("data", (chunk) => (data += String(chunk)));
    socket.on("close", () => resolve(data.trim()));
    socket.on("error", reject);
  });
  assert.equal(reply, "error");
  await session.terminal.cleanup();
  await session.exited;
  assert.equal(await session.terminal.stopApp(), "gone");
});

void test("killing the test process leaves no orphan app or guardian", { skip }, async (t) => {
  const victimSource = `
    import { loadGuardedNodePty } from ${JSON.stringify(HELPER_URL.href)};
    const nodePty = await loadGuardedNodePty();
    const terminal = nodePty.spawn("sh", ["-c", ${JSON.stringify(`${REPORT}; wait`)}], { cols: 80, rows: 24 });
    let seen = "";
    terminal.onData((chunk) => {
      seen += chunk;
      const report = /APP:\\d+ CHILD:\\d+(?=\\r?\\n)/u.exec(seen);
      if (report === null) return;
      seen = "";
      process.stdout.write(report[0] + " GUARDIAN:" + terminal.pid + "\\n");
    });
    setInterval(() => {}, 1000);
  `;
  // A SIGKILLed victim cannot remove its temporary directories; they live under this one. It is
  // under /tmp because a socket path below a long TMPDIR exceeds the macOS sun_path limit.
  const victimTemporary = createOwnedDirectory("sytui-guardian-victim-", "/tmp");
  let victim;
  try {
    victim = spawn(process.execPath, ["--input-type=module", "-e", victimSource], {
      env: { ...process.env, TMPDIR: victimTemporary },
      stdio: ["ignore", "pipe", "inherit"],
    });
    let report = "";
    victim.stdout.on("data", (chunk) => (report += chunk));
    const found = await until(
      t.signal,
      () => /APP:(\d+) CHILD:(\d+) GUARDIAN:(\d+)\n/u.exec(report),
      () => "timed out waiting for victim report",
    );
    const [app, child, guardian] = [found[1], found[2], found[3]].map(Number);
    victim.kill("SIGKILL");
    await until(
      t.signal,
      () => !alive(app) && !alive(child) && !alive(guardian),
      () => "timed out waiting for orphan cleanup",
    );
  } finally {
    // A victim left alive keeps the test process from ever exiting.
    victim?.kill("SIGKILL");
    removeOwnedDirectory(victimTemporary);
  }
});

void test("a zombie is dead, a running process alive, a vanished /proc entry dead", () => {
  assert.equal(procStatState("12 (a) Z (b) S 1 12"), "S");
  assert.equal(
    isAlive(process.pid, () => `${process.pid} (node) Z 1 1 1 0 -1`),
    false,
  );
  assert.equal(
    isAlive(process.pid, () => `${process.pid} (node) S 1 1 1 0 -1`),
    true,
  );
  assert.equal(
    isAlive(process.pid, () => {
      throw Object.assign(new Error("gone"), { code: "ENOENT" });
    }),
    false,
  );
});
