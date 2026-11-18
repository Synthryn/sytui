import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import process from "node:process";
import { createTerminalModel } from "../../../../showcase/test/terminal-model.mjs";
import {
  createPtyResizePipe,
  createPtyResizeWriter,
  expectAnsiVisibleText,
  ptyResizeCommand,
} from "./pty-resize-sync.mjs";
import { PTY_ROOT, DEMO, ANSI_CSI, FRAME_END, TIMEOUT_MS } from "./pty-constants.mjs";

export function countOccurrences(value, needle) {
  let count = 0;
  let offset = 0;
  while (true) {
    const index = value.indexOf(needle, offset);
    if (index < 0) return count;
    count += 1;
    offset = index + needle.length;
  }
}

export function runWithExpect(scenario, resizePipe) {
  const result = spawnSync("expect", ["-c", expectScript(scenario, resizePipe)], {
    cwd: PTY_ROOT,
    encoding: "utf8",
    env: { ...process.env, COLORTERM: "", NO_COLOR: "", TERM: "xterm-256color" },
    maxBuffer: 256 * 1024,
    timeout: TIMEOUT_MS,
    killSignal: "SIGKILL",
  });
  return {
    error: result.error,
    status: result.status,
    stderr: result.stderr ?? "",
    stdout: result.stdout ?? "",
  };
}

export function runWithScript(scenario, scriptExecutable = "script", timeoutMs = TIMEOUT_MS) {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-pty-smoke-"));
  let resizePipe;
  let resizeWriter;
  try {
    resizePipe = createPtyResizePipe(temporaryDirectory);
    resizeWriter = createPtyResizeWriter(resizePipe);
  } catch (error) {
    rmSync(temporaryDirectory, { force: true, recursive: true });
    return Promise.resolve({ error, signal: null, status: null, stderr: "", stdout: "" });
  }
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(scriptExecutable, scriptArguments(scenario, resizePipe), {
        cwd: PTY_ROOT,
        env: { ...process.env, COLORTERM: "", NO_COLOR: "", TERM: "xterm-256color" },
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      try {
        resizeWriter.destroy();
      } finally {
        rmSync(temporaryDirectory, { force: true, recursive: true });
      }
      resolve({ error, signal: null, status: null, stderr: "", stdout: "" });
      return;
    }
    let stdout = "";
    let stderr = "";
    let phase = "first-frame";
    let resizeError;
    const screen = createTerminalModel(80, 24);
    const settle = once((result) => {
      clearTimeout(timeout);
      resizeWriter.destroy();
      rmSync(temporaryDirectory, { force: true, recursive: true });
      completePtyPromise(resolve, { ...result, stderr, stdout });
    });
    const writeResize = (value, end = false) => {
      try {
        if (end) resizeWriter.end(value);
        else resizeWriter.write(value);
      } catch (cause) {
        resizeError = cause instanceof Error ? cause : new Error(String(cause));
        child.kill("SIGTERM");
      }
    };
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      settle({ error: new Error(`script PTY exceeded ${timeoutMs}ms`) });
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      screen.replay(chunk);
      const visible = screen.snapshot().join("\n");
      if (phase === "first-frame" && visible.includes("viewport 80x24")) {
        phase = "resize";
        writeResize("40 8\n");
        screen.resize(40, 8);
      } else if (phase === "resize" && visible.includes("viewport 40x8")) {
        phase = "enter";
        writeInput(child, "\r");
      } else if (phase === "enter" && visible.includes("keyboard enter")) {
        phase = "resize-again";
        writeResize("20 30\n", true);
        screen.resize(20, 30);
      } else if (phase === "resize-again" && visible.includes("viewport 20x30")) {
        phase = "exit";
        for (const input of scenarioChunks(scenario)) writeInput(child, input);
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", (error) => settle({ error }));
    child.once("close", (status, signal) => {
      if (resizeError !== undefined) {
        settle({ error: resizeError, status, signal });
        return;
      }
      if (phase !== "exit") {
        settle({ error: new Error(`script PTY stopped during ${phase}`), status, signal });
        return;
      }
      settle({ status, signal });
    });
  });
}

export function once(handler) {
  let called = false;
  return (value) => {
    if (called) return;
    called = true;
    handler(value);
  };
}

export function completePtyPromise(resolve, result) {
  resolve(result);
}

export function clearPtyTimers(timers) {
  for (const timer of timers) clearTimeout(timer);
}

export function scriptArguments(scenario, resizePipe) {
  const command = ptyShellCommand(scenario.mode, resizePipe);
  if (process.platform === "linux") return ["-qefc", command, "/dev/null"];
  return ["-q", "/dev/null", "sh", "-c", command];
}

export function writeInput(child, input) {
  if (!child.stdin.destroyed) child.stdin.write(input);
}

export function expectScript(scenario, resizePipe) {
  const inputCommands = scenarioChunks(scenario).map((chunk) => `send -- "${expectInput(chunk)}"`);
  const appCommand =
    resizePipe === undefined
      ? ptyAppCommand(scenario.mode)
      : ptyShellCommand(scenario.mode, resizePipe);
  const resizeCommand = (columns, rows) =>
    resizePipe === undefined
      ? [`exec stty rows ${rows} columns ${columns} < $spawn_tty`, "exec kill -WINCH $app_pid"]
      : [`exec sh -c ${tclWord(`printf '%s\\n' '${columns} ${rows}' > ${shellWord(resizePipe)}`)}`];
  return [
    "set timeout 7",
    "log_user 1",
    `spawn sh -c ${tclWord(appCommand)}`,
    "set spawn_tty $spawn_out(slave,name)",
    "set app_pid [exp_pid -i $spawn_id]",
    `expect -re {${expectAnsiVisibleText("viewport 80x24")}}`,
    `expect -exact ${tclWord(FRAME_END)}`,
    ...resizeCommand(40, 8),
    `expect -re {${expectAnsiVisibleText("viewport 40x8")}}`,
    `expect -exact ${tclWord(FRAME_END)}`,
    'send -- "\\r"',
    `expect -exact ${tclWord(FRAME_END)}`,
    ...resizeCommand(20, 30),
    `expect -re {${expectAnsiVisibleText("viewport 20x30")}}`,
    `expect -exact ${tclWord(FRAME_END)}`,
    ...inputCommands,
    "expect eof",
    "set status [wait]",
    "exit [lindex $status 3]",
  ].join("\n");
}

export function expectInput(input) {
  return [...input]
    .map((character) => {
      if (character === "\u0003") return "\\003";
      if (character === "\u0004") return "\\004";
      if (character === "\u0007") return "\\007";
      if (character === "\u001a") return "\\032";
      if (character === "\u001b") return "\\033";
      if (character === "\\") return "\\\\";
      if (character === '"') return '\\"';
      if (character === "$") return "\\$";
      if (character === "[") return "\\[";
      if (character === "]") return "\\]";
      return character;
    })
    .join("");
}

export function ptyShellCommand(mode, resizePipe) {
  return `${ptyResizeCommand(resizePipe, 2)} ${ptyAppCommand(mode)}`;
}

export function ptyAppCommand(mode) {
  const commandArguments = [process.execPath, DEMO];
  if (mode !== "q") commandArguments.push(`--${mode}`);
  const command = commandArguments.map(shellWord).join(" ");
  return `exec ${command}`;
}

export function stripTerminalBytes(value) {
  return value.replaceAll(ANSI_CSI, "").replaceAll("\r", "");
}

export function scenarioChunks(scenario) {
  return scenario.inputChunks ?? [scenario.input];
}

export function writeScenarioInput(terminal, scenario) {
  for (const chunk of scenarioChunks(scenario)) terminal.write(chunk);
}

export function tclWord(value) {
  return `"${value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("$", "\\$")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]")}"`;
}

export function shellWord(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
