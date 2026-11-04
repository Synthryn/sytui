import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadGuardedNodePty as loadNodePty } from "../../../examples/sytui-pty-smoke/test/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release-package-contract.mjs";

const ROWS = 14;
const TIMEOUT_MS = 20_000;
const CHILD = fileURLToPath(new URL("./native-mouse-restore-pty-child.mjs", import.meta.url));
const ENABLE = ["\u001b[?1002h", "\u001b[?1006h"];
const RESTORE = ["\u001b[?1002l", "\u001b[?1006l"];
const POINTER = "\u001b[<0;5;5M\u001b[<0;5;5m";

const supported =
  supportsCanonicalNodeVersion(process.versions.node) &&
  process.platform === "darwin" &&
  process.arch === "arm64";
const nodePty = supported ? await loadNodePty() : null;
const testOptions = Object.freeze({
  timeout: TIMEOUT_MS + 5_000,
  skip: supported ? false : "requires supported Node 22 darwin-arm64 PTY",
});

for (const columns of [20, 80, 120]) {
  test(
    `native-owned mouse is enabled once before pointer ingress and restored once at ${columns} columns`,
    testOptions,
    async (t) => {
      const run = await startChild(t, "close", columns);
      await run.until(() => run.has("ready"), "the app never became ready");
      run.write(POINTER);
      await run.until(() => run.has("closed"), "the app never closed");
      await run.until(
        () => run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:"),
        "no termios receipt",
      );

      for (const sequence of [...ENABLE, ...RESTORE]) {
        assert.equal(
          run.count(sequence),
          1,
          `${JSON.stringify(sequence)} must appear once: ${run.summary()}`,
        );
      }
      const pointerAt = run.markerOffset("pointer");
      for (const sequence of ENABLE) {
        assert.ok(
          run.output().indexOf(sequence) < pointerAt,
          "mouse reporting is enabled before the first pointer report",
        );
      }
      for (const sequence of RESTORE) {
        assert.ok(
          run.output().indexOf(sequence) > pointerAt,
          "mouse reporting is restored after the pointer report",
        );
      }
      assert.ok(
        run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:yes"),
        "termios was not restored",
      );
    },
  );
}

test(
  "a route handoff fails the run closed with one native mouse enable and one restore",
  testOptions,
  async (t) => {
    const run = await startChild(t, "handoff", 80);
    await run.until(() => run.has("closed"), "the app never closed");
    await run.until(
      () => run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:"),
      "no termios receipt",
    );

    assert.equal(run.event("handoff-bound").bound, true, "the ledger did not advance its route");
    assert.equal(run.event("run-error")?.code, "SYTUI_APP_WRITE_FAILURE", run.summary());
    for (const sequence of [...ENABLE, ...RESTORE]) {
      assert.equal(run.count(sequence), 1, `${JSON.stringify(sequence)} once: ${run.summary()}`);
    }
    const handoffAt = run.markerOffset("handoff");
    for (const sequence of ENABLE) {
      assert.ok(run.output().indexOf(sequence) < handoffAt, "enabled before the handoff");
    }
    for (const sequence of RESTORE) {
      assert.ok(run.output().indexOf(sequence) > handoffAt, "restored only after the handoff");
    }
    assert.ok(run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:yes"), "termios was not restored");
  },
);

test(
  "a startup failure leaves no mouse mode enabled and restores termios",
  testOptions,
  async (t) => {
    const run = await startChild(t, "startup-failure", 80);
    await run.until(() => run.has("closed"), "the app never closed");
    await run.until(
      () => run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:"),
      "no termios receipt",
    );
    assert.equal(run.event("run-error")?.code, "SYTUI_APP_RENDER_FAILURE", run.summary());
    for (const index of [0, 1]) {
      assert.equal(
        run.count(ENABLE[index]),
        run.count(RESTORE[index]),
        `${JSON.stringify(ENABLE[index])} enable/restore must pair: ${run.summary()}`,
      );
    }
    assert.ok(run.output().includes("\u001b[?1049l"), "the alternate screen was not left");
    assert.ok(run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:yes"), "termios was not restored");
  },
);

test(
  "a bounded physical-output error ends the run and restores termios",
  testOptions,
  async (t) => {
    const run = await startChild(t, "stalled", 80);
    await run.until(() => run.progress() >= 5, "the live view never made progress");
    assert.equal(run.count(ENABLE[0]), 1, run.summary());
    run.pause();
    const stalledAt = Date.now();
    await run.until(() => !run.alive(), "the stalled run never ended", 15_000);
    t.diagnostic(`stalled-run-ended-after-ms=${Date.now() - stalledAt}`);
    run.resume();
    await run.until(
      () => run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:"),
      "no termios receipt",
    );
    assert.ok(run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:yes"), "termios was not restored");
    // The restore bytes cannot reach a terminal that stopped reading; what must
    // hold is that nothing is enabled or restored twice.
    for (const sequence of [...ENABLE, ...RESTORE]) {
      assert.ok(run.count(sequence) <= 1, `${JSON.stringify(sequence)} repeated: ${run.summary()}`);
    }
    t.diagnostic(
      `mouse restores delivered after drain: ${RESTORE.map((sequence) => run.count(sequence)).join(",")}`,
    );
  },
);

async function startChild(t, mode, columns) {
  assert.ok(nodePty, "node-pty is required");
  const directory = await mkdtemp(join(tmpdir(), "sytui-mouse-restore-"));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const sidecar = join(directory, "sidecar.jsonl");
  const { NO_COLOR: _noColor, TMUX: _tmux, SSH_CONNECTION: _ssh, ...inherited } = process.env;
  const command = [
    "stty sane",
    // PENDIN is a kernel retype-pending-input flag that a bounded restoration on
    // a stalled terminal can leave set until the next read; it is not a mode.
    "snapshot() { stty -a | sed -e 's/-pendin//' -e 's/pendin//'; }",
    "before=$(snapshot)",
    '"$SYTUI_MOUSE_NODE" "$SYTUI_MOUSE_CHILD"',
    "status=$?",
    "after=$(snapshot)",
    "if [ \"$before\" = \"$after\" ]; then printf 'SYTUI_PTY_TERMIOS_RESTORED:yes\\n'; else printf 'SYTUI_PTY_TERMIOS_RESTORED:no\\n'; fi",
    'exit "$status"',
  ].join("; ");
  const terminal = nodePty.spawn("sh", ["-c", command], {
    cols: columns,
    rows: ROWS,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: {
      ...inherited,
      COLORTERM: "truecolor",
      TERM: "xterm-256color",
      SYTUI_MOUSE_SIDECAR: sidecar,
      SYTUI_MOUSE_MODE: mode,
      SYTUI_MOUSE_NODE: process.execPath,
      SYTUI_MOUSE_CHILD: CHILD,
    },
    name: "xterm-256color",
  });
  let output = "";
  let exited = false;
  terminal.onData((chunk) => {
    output += chunk;
  });
  terminal.onExit(() => {
    exited = true;
  });
  const events = () => {
    try {
      return readFileSync(sidecar, "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  const pid = () => events().find((event) => event.event === "pid")?.pid ?? null;
  const alive = () => {
    const childPid = pid();
    if (childPid === null) return !exited;
    try {
      process.kill(childPid, 0);
      return true;
    } catch {
      return false;
    }
  };
  t.after(() => {
    terminal.resume();
    const childPid = pid();
    if (childPid !== null && alive()) process.kill(childPid, "SIGKILL");
    if (!exited) terminal.kill("SIGKILL");
  });
  const run = {
    output: () => output,
    alive,
    has: (name) => events().some((event) => event.event === name),
    event: (name) => events().findLast((event) => event.event === name) ?? null,
    progress: () => events().filter((event) => event.event === "progress").length,
    count: (sequence) => output.split(sequence).length - 1,
    markerOffset(name) {
      const offset = output.indexOf(`\u001b]9;sytui-mouse-restore:${name}\u0007`);
      assert.ok(offset >= 0, `marker ${name} missing: ${run.summary()}`);
      return offset;
    },
    summary: () => JSON.stringify({ events: events().slice(-6), tail: output.slice(-300) }),
    pause: () => terminal.pause(),
    resume: () => terminal.resume(),
    write: (text) => terminal.write(text),
    async until(condition, message, timeoutMs = TIMEOUT_MS) {
      const deadline = Date.now() + timeoutMs;
      while (!condition()) {
        if (Date.now() > deadline) throw new Error(`${message}: ${run.summary()}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
  };
  return run;
}
