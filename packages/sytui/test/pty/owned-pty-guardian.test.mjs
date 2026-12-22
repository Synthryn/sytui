import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createConnection } from "node:net";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../../scripts/release/owned-temporary-directory.mjs";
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

async function until(predicate, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${label}`);
}

const alive = isAlive;

function pids(output) {
  const match = /APP:(\d+) CHILD:(\d+)/u.exec(output);
  return match === null ? null : { app: Number(match[1]), child: Number(match[2]) };
}

const REPORT = "sleep 600 & echo APP:$$ CHILD:$!";

void test("proxies bytes, size and the original exit status", { skip }, async () => {
  const session = launch('stty size; read line; echo "got:$line"; exit 7', { cols: 100, rows: 30 });
  await until(() => session.output.includes("30 100"), "initial window size");
  session.terminal.resize(60, 20);
  session.terminal.write("hello\r");
  await until(() => session.output.includes("got:hello"), "echoed input");
  const exit = await session.exited;
  assert.equal(exit.exitCode, 7);
});

void test("mirrors a signal death of the app", { skip }, async () => {
  const session = launch("kill -TERM $$");
  const exit = await session.exited;
  assert.equal(exit.signal, 15);
});

void test("terminate reaps the app group, including an ignored TERM", { skip }, async () => {
  const session = launch(`trap '' TERM; ${REPORT}; while :; do sleep 1; done`);
  const found = await until(() => pids(session.output), "app pids");
  assert.equal(await session.terminal.cleanup(), "ok");
  await session.exited;
  assert.equal(alive(found.app), false);
  assert.equal(alive(found.child), false);
});

void test("an exited leader does not leave a live same-group child", { skip }, async () => {
  const session = launch(REPORT);
  const found = await until(() => pids(session.output), "app pids");
  await session.exited;
  await until(() => !alive(found.child), "straggler cleanup");
});

void test("stop and continue go through the control socket", { skip }, async () => {
  // A session leader's group is orphaned, so the kernel drops a real SIGTSTP stop;
  // the app traps the delivered signals instead.
  const session = launch(
    `${REPORT}; trap 'echo GOT-TSTP' TSTP; trap 'echo GOT-CONT' CONT; while :; do wait; done`,
  );
  try {
    await until(() => pids(session.output), "app pids");
    assert.equal(await session.terminal.stopApp(), "ok");
    await until(() => session.output.includes("GOT-TSTP"), "stop delivery");
    assert.equal(await session.terminal.continueApp(), "ok");
    await until(() => session.output.includes("GOT-CONT"), "continue delivery");
  } finally {
    await session.terminal.cleanup();
    await session.exited;
  }
});

void test("rejects malformed control commands and reports a gone guardian", { skip }, async () => {
  const session = launch(`${REPORT}; wait`);
  await until(() => pids(session.output), "app pids");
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

void test("killing the test process leaves no orphan app or guardian", { skip }, async () => {
  const victimSource = `
    import { loadGuardedNodePty } from ${JSON.stringify(HELPER_URL.href)};
    const nodePty = await loadGuardedNodePty();
    const terminal = nodePty.spawn("sh", ["-c", ${JSON.stringify(`${REPORT}; wait`)}], { cols: 80, rows: 24 });
    terminal.onData((chunk) => {
      if (/APP:\\d+ CHILD:\\d+/u.test(chunk)) process.stdout.write(chunk.replace(/\\r?\\n/gu, " ") + " GUARDIAN:" + terminal.pid + "\\n");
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
      () => /APP:(\d+) CHILD:(\d+).*GUARDIAN:(\d+)/u.exec(report),
      "victim report",
    );
    const [app, child, guardian] = [found[1], found[2], found[3]].map(Number);
    victim.kill("SIGKILL");
    await until(() => !alive(app) && !alive(child) && !alive(guardian), "orphan cleanup");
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
