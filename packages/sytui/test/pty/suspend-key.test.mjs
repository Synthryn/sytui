import assert from "node:assert/strict";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { createTerminalModel } from "../../../../showcase/test/terminal-model.mjs";
import { until } from "../support/until.mjs";
import { jobControlShell } from "./job-control-shell.mjs";
import { loadGuardedNodePty } from "./node-pty-test-helper.mjs";
import { stopped } from "./process-liveness.mjs";
import { PTY_ROOT } from "./pty-constants.mjs";

const nodePty = await loadGuardedNodePty();

for (const mode of ["full-screen", "split-footer"]) {
  void test(
    `${mode}: a key that suspends from its handler resumes after SIGCONT`,
    {
      skip:
        nodePty === null
          ? "node-pty unavailable"
          : process.platform === "win32"
            ? "no job control"
            : false,
    },
    async (t) => {
      const size = { columns: 100, rows: 30 };
      const args = [join(PTY_ROOT, "suspend-key-app.mjs")];
      if (mode === "split-footer") args.push("--split-footer");
      const terminal = nodePty.spawn("bash", jobControlShell([process.execPath, ...args]), {
        cols: size.columns,
        rows: size.rows,
        cwd: PTY_ROOT,
        env: { ...process.env, TERM: "xterm-256color" },
        name: "xterm-256color",
      });
      const model = createTerminalModel(size.columns, size.rows);
      terminal.onData((chunk) => model.replay(chunk));
      let exit = null;
      const exited = new Promise((resolve) => {
        terminal.onExit((result) => {
          exit = result;
          resolve(result);
        });
      });
      const screen = () => model.snapshot().join("\n");
      try {
        await until(t.signal, () => screen().includes("presses 0"), screen);
        const pid = Number(/pid (\d+)/.exec(screen())[1]);
        terminal.write("z");
        await until(
          t.signal,
          () => exit !== null || stopped(pid),
          () => `the app never stopped:\n${screen()}`,
        );
        assert.equal(exit, null, `the app exited instead of stopping:\n${screen()}`);
        terminal.write("\r");
        // The frame queued by the suspending key lands after the terminal is taken back.
        await until(
          t.signal,
          () => exit !== null || screen().includes("presses 1"),
          () => `the resumed app never repainted:\n${screen()}`,
        );
        assert.equal(exit, null, `the app exited on resume:\n${screen()}`);
        terminal.write("q");
        assert.equal((await exited).exitCode, 0);
      } finally {
        if (exit === null) terminal.kill();
      }
    },
  );
}

for (const mode of ["full-screen", "split-footer"]) {
  void test(
    `${mode}: an app stopped from outside hears keys again after fg`,
    {
      skip:
        nodePty === null
          ? "node-pty unavailable"
          : process.platform === "win32"
            ? "no job control"
            : false,
    },
    async (t) => {
      const args = [join(PTY_ROOT, "suspend-key-app.mjs")];
      if (mode === "split-footer") args.push("--split-footer");
      const shell = jobControlShell([process.execPath, ...args], { setsLineMode: true });
      const terminal = nodePty.spawn("bash", shell, {
        cols: 100,
        rows: 30,
        cwd: PTY_ROOT,
        env: { ...process.env, TERM: "xterm-256color" },
        name: "xterm-256color",
      });
      const model = createTerminalModel(100, 30);
      let output = "";
      terminal.onData((chunk) => {
        model.replay(chunk);
        output += chunk;
      });
      let exit = null;
      terminal.onExit((result) => {
        exit = result;
      });
      const screen = () => model.snapshot().join("\n");
      try {
        await until(t.signal, () => screen().includes("presses 0"), screen);
        const pid = Number(/pid (\d+)/.exec(screen())[1]);
        output = "";
        process.kill(pid, "SIGSTOP");
        await until(t.signal, () => stopped(pid) && output.includes("taken"), screen);
        output = "";
        terminal.write("\r");
        await until(
          t.signal,
          () => output.includes("presses 0"),
          () => `the app never repainted:\n${screen()}`,
        );
        terminal.write("q");
        await until(t.signal, () => exit !== null, screen);
        assert.equal(exit.exitCode, 0);
      } finally {
        if (exit === null) terminal.kill("SIGKILL");
      }
    },
  );
}

void test(
  "an app stopped from outside while it starts hears keys after fg",
  {
    skip:
      nodePty === null
        ? "node-pty unavailable"
        : process.platform === "win32"
          ? "no job control"
          : false,
  },
  async (t) => {
    const args = [join(PTY_ROOT, "suspend-key-app.mjs"), "--stop-at-start"];
    const shell = jobControlShell([process.execPath, ...args], { setsLineMode: true });
    const terminal = nodePty.spawn("bash", shell, {
      cols: 100,
      rows: 30,
      cwd: PTY_ROOT,
      env: { ...process.env, TERM: "xterm-256color" },
      name: "xterm-256color",
    });
    const model = createTerminalModel(100, 30);
    let output = "";
    terminal.onData((chunk) => {
      output += chunk;
      model.replay(chunk);
    });
    let exit = null;
    terminal.onExit((result) => {
      exit = result;
    });
    const screen = () => model.snapshot().join("\n");
    try {
      await until(t.signal, () => /pid \d+ /.test(output), screen);
      const pid = Number(/pid (\d+) /.exec(output)[1]);
      // The shell takes the terminal's line mode for itself, and drops a key that comes before.
      await until(t.signal, () => stopped(pid) && output.includes("taken"), screen);
      terminal.write("\r");
      await until(t.signal, () => screen().includes("presses 0"), screen);
      terminal.write("q");
      await until(t.signal, () => exit !== null, screen);
      assert.equal(exit.exitCode, 0);
    } finally {
      if (exit === null) terminal.kill("SIGKILL");
    }
  },
);

for (const { route, delay, environment } of [
  { route: "a network hop", delay: 60, environment: {} },
  {
    route: "a slow SSH link",
    delay: 500,
    environment: { SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22" },
  },
]) {
  void test(
    `a suspend waits for the last answer over ${route}, so the shell never receives it`,
    {
      skip:
        nodePty === null
          ? "node-pty unavailable"
          : process.platform === "win32"
            ? "no job control"
            : false,
    },
    async (t) => {
      const terminal = nodePty.spawn(
        "bash",
        jobControlShell([process.execPath, join(PTY_ROOT, "suspend-key-app.mjs")]),
        {
          cols: 100,
          rows: 30,
          cwd: PTY_ROOT,
          env: { ...process.env, ...environment, TERM: "xterm-256color" },
          name: "xterm-256color",
        },
      );
      const model = createTerminalModel(100, 30);
      const screen = () => model.snapshot().join("\n");
      let output = "";
      let suspending = false;
      let answered = false;
      let exit = null;
      terminal.onExit((result) => {
        exit = result;
      });
      terminal.onData((chunk) => {
        model.replay(chunk);
        if (!suspending) return;
        output += chunk;
        if (answered || !output.includes("\x1b[5n")) return;
        answered = true;
        setTimeout(() => terminal.write("\x1b[0n\x1b[?62;22c\x1b[0n"), delay);
      });
      try {
        await until(t.signal, () => screen().includes("presses 0"), screen);
        const pid = Number(/pid (\d+)/.exec(screen())[1]);
        suspending = true;
        terminal.write("z");
        await until(t.signal, () => exit !== null || stopped(pid), screen);
        assert.equal(exit, null, "the app exited instead of stopping");
        assert.ok(answered, "the suspend ends with a status question");
        // Whatever the terminal line echoes comes back before this does.
        terminal.write("prompt");
        await until(
          t.signal,
          () => output.includes("prompt"),
          () => JSON.stringify(output),
        );
        assert.ok(
          !output.includes("^[[0n"),
          `the answer reached the shell: ${JSON.stringify(output)}`,
        );
      } finally {
        if (exit === null) terminal.kill("SIGKILL");
      }
    },
  );
}

for (const mode of ["full-screen", "split-footer"]) {
  void test(
    `${mode}: a suspended app that is continued in the background goes on after fg`,
    {
      skip:
        nodePty === null
          ? "node-pty unavailable"
          : process.platform === "win32"
            ? "no job control"
            : false,
    },
    async (t) => {
      const args = [join(PTY_ROOT, "suspend-key-app.mjs")];
      if (mode === "split-footer") args.push("--split-footer");
      const shell = jobControlShell([process.execPath, ...args], { setsLineMode: true });
      const terminal = nodePty.spawn("bash", shell, {
        cols: 100,
        rows: 30,
        cwd: PTY_ROOT,
        env: { ...process.env, TERM: "xterm-256color" },
        name: "xterm-256color",
      });
      const model = createTerminalModel(100, 30);
      let output = "";
      terminal.onData((chunk) => {
        model.replay(chunk);
        output += chunk;
      });
      let exit = null;
      terminal.onExit((result) => {
        exit = result;
      });
      const screen = () => model.snapshot().join("\n");
      try {
        await until(t.signal, () => screen().includes("presses 0"), screen);
        const pid = Number(/pid (\d+)/.exec(screen())[1]);
        terminal.write("z");
        // Until the shell has the terminal, the app is not in the background and would just run on.
        await until(t.signal, () => stopped(pid) && output.includes("taken"), screen);
        // It runs once this returns. Taking the terminal back, which is the shell's, stops it again.
        process.kill(pid, "SIGCONT");
        await until(t.signal, () => stopped(pid), screen);
        output = "";
        terminal.write("\r");
        await until(
          t.signal,
          () => output.includes("presses 1"),
          () => `the app never repainted:\n${screen()}`,
        );
        terminal.write("q");
        await until(t.signal, () => exit !== null, screen);
        assert.equal(exit.exitCode, 0);
      } finally {
        if (exit === null) terminal.kill("SIGKILL");
      }
    },
  );
}

for (const { route, delay, environment } of [
  { route: "a network hop", delay: 60, environment: {} },
  {
    route: "a slow SSH link",
    delay: 500,
    environment: { SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22" },
  },
]) {
  void test(
    `a suspend waits for the last answer over ${route}, so the shell never receives it`,
    {
      skip:
        nodePty === null
          ? "node-pty unavailable"
          : process.platform === "win32"
            ? "no job control"
            : false,
    },
    async (t) => {
      const terminal = nodePty.spawn(
        "bash",
        jobControlShell([process.execPath, join(PTY_ROOT, "suspend-key-app.mjs")]),
        {
          cols: 100,
          rows: 30,
          cwd: PTY_ROOT,
          env: { ...process.env, ...environment, TERM: "xterm-256color" },
          name: "xterm-256color",
        },
      );
      const model = createTerminalModel(100, 30);
      const screen = () => model.snapshot().join("\n");
      let output = "";
      let suspending = false;
      let answered = false;
      let exit = null;
      terminal.onExit((result) => {
        exit = result;
      });
      terminal.onData((chunk) => {
        model.replay(chunk);
        if (!suspending) return;
        output += chunk;
        if (answered || !output.includes("\x1b[5n")) return;
        answered = true;
        setTimeout(() => terminal.write("\x1b[0n\x1b[?62;22c\x1b[0n"), delay);
      });
      try {
        await until(t.signal, () => screen().includes("presses 0"), screen);
        const pid = Number(/pid (\d+)/.exec(screen())[1]);
        suspending = true;
        terminal.write("z");
        await until(t.signal, () => exit !== null || stopped(pid), screen);
        assert.equal(exit, null, "the app exited instead of stopping");
        assert.ok(answered, "the suspend ends with a status question");
        // Whatever the terminal line echoes comes back before this does.
        terminal.write("prompt");
        await until(
          t.signal,
          () => output.includes("prompt"),
          () => JSON.stringify(output),
        );
        assert.ok(
          !output.includes("^[[0n"),
          `the answer reached the shell: ${JSON.stringify(output)}`,
        );
      } finally {
        if (exit === null) terminal.kill("SIGKILL");
      }
    },
  );
}
