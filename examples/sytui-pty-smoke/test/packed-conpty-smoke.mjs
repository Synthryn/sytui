import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { packagedClosureArchives } from "../../../scripts/packaged-closure.mjs";

const execFileAsync = promisify(execFile);
const packageNames = Object.freeze([
  "@sytui/spec",
  "@sytui/core",
  "@sytui/controllers",
  "@sytui/extension-sdk",
  "@sytui/extension-host",
  "@sytui/host-node",
  "@sytui/jsx",
  "@sytui/primitives",
  "@sytui/testing",
  "@sytui/ui",
  "sytui",
  "@example/sytui-pty-smoke",
]);
const ANSI_CSI = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-?]*[ -/]*[@-~]`, "gu");
const ALT_SCREEN_SETUP = "\u001b[?1049h";
const ALT_SCREEN_TEARDOWN = "\u001b[?1049l";
const CURSOR_HIDE = "\u001b[?25l";
const CURSOR_SHOW = "\u001b[?25h";
const CONPTY_CLEANUP = "SYTUI_CONPTY_CLEANUP:yes";
const TIMEOUT_MS = 15_000;

function runtimeCommand() {
  const requested = process.argv[2] ?? "node";
  if (requested === "node") return process.execPath;
  if (requested === "bun")
    return typeof process.versions.bun === "string" ? process.execPath : "bun";
  throw new Error(`unsupported packed runtime: ${requested}`);
}

async function installClosure(temporaryDirectory) {
  const closureDirectory = process.env.SYTUI_PACKAGED_CLOSURE_DIR;
  if (closureDirectory === undefined) {
    throw new Error("SYTUI_PACKAGED_CLOSURE_DIR is required for packed ConPTY smoke");
  }
  const archives = packagedClosureArchives(closureDirectory, packageNames);
  const dependencies = Object.fromEntries(
    packageNames.map((name) => {
      const archive = archives.get(name);
      if (archive === undefined) throw new Error(`packed closure has no archive for ${name}`);
      return [name, `file:${archive}`];
    }),
  );
  await writeFile(
    join(temporaryDirectory, "package.json"),
    `${JSON.stringify({ name: "sytui-packed-conpty-consumer", private: true, type: "module", dependencies }, null, 2)}\n`,
  );
  await execFileAsync(
    process.env.ComSpec === undefined ? "npm.cmd" : "npm.cmd",
    ["install", "--ignore-scripts", "--offline", "--no-audit", "--no-fund", "--package-lock=false"],
    {
      cwd: temporaryDirectory,
      env: {
        ...process.env,
        npm_config_cache: join(temporaryDirectory, "npm-cache"),
        npm_config_loglevel: "error",
      },
      maxBuffer: 1_000_000,
    },
  );
  return join(temporaryDirectory, "node_modules/@example/sytui-pty-smoke/dist/program.js");
}

async function runConpty(installedProgram, temporaryDirectory) {
  const nodePty = await import("node-pty");
  const command = runtimeCommand();
  const commandLine = [
    "setlocal EnableDelayedExpansion",
    `call ${cmdWord(command)} ${cmdWord(installedProgram)}`,
    'set "sytuiStatus=!ERRORLEVEL!"',
    'if "!sytuiStatus!"=="0" (echo SYTUI_CONPTY_CLEANUP:yes) else (echo SYTUI_CONPTY_CLEANUP:no)',
    "exit /b !sytuiStatus!",
  ].join(" & ");
  return new Promise((resolvePromise, reject) => {
    const comSpec = process.env.ComSpec ?? process.env.COMSPEC ?? "cmd.exe";
    const terminal = nodePty.spawn(comSpec, ["/d", "/s", "/c", commandLine], {
      cols: 80,
      cwd: temporaryDirectory,
      env: { ...process.env, TERM: "xterm-256color" },
      name: "xterm-256color",
      rows: 24,
      useConpty: true,
    });
    let output = "";
    let phase = "first-frame";
    let settled = false;
    let disposed = false;
    let inputTimer;
    let exitTimer;
    const disposeTerminal = () => {
      if (disposed) return;
      disposed = true;
      terminal.dispose();
    };
    const settle = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (inputTimer !== undefined) clearTimeout(inputTimer);
      if (exitTimer !== undefined) clearTimeout(exitTimer);
      disposeTerminal();
      if (error === null) resolvePromise(value);
      else reject(error);
    };
    const timeout = setTimeout(() => {
      terminal.kill();
      settle(
        new Error(
          `packed ConPTY consumer exceeded ${TIMEOUT_MS}ms during ${phase}: ${stripTerminalBytes(output)}`,
        ),
      );
    }, TIMEOUT_MS);
    terminal.onData((chunk) => {
      output += chunk;
      const visible = stripTerminalBytes(output);
      if (phase === "first-frame" && visible.includes("viewport 80x24")) {
        phase = "resized";
        terminal.resize(40, 8);
      } else if (phase === "resized" && visible.includes("viewport 40x8")) {
        phase = "input";
        inputTimer = setTimeout(() => {
          inputTimer = undefined;
          if (!settled && phase === "input") terminal.write("\r");
        }, 50);
      } else if (phase === "input" && (visible.match(/enter/gu)?.length ?? 0) >= 2) {
        phase = "exit";
        exitTimer = setTimeout(() => {
          exitTimer = undefined;
          if (!settled && phase === "exit") terminal.write("q");
        }, 50);
      }
    });
    terminal.onExit(({ exitCode, signal }) => {
      setTimeout(() => {
        if (exitCode !== 0 || signal !== 0) {
          settle(
            new Error(
              `packed ${command} ConPTY exited with code ${String(exitCode)} signal ${String(signal)}: ${stripTerminalBytes(output)}`,
            ),
          );
          return;
        }
        if (phase !== "exit") {
          settle(
            new Error(`packed ${command} ConPTY did not complete first-frame, resize, and input`),
          );
          return;
        }
        settle(null, output);
      }, 25);
    });
  });
}

function cmdWord(value) {
  return `"${value.replaceAll('"', '""')}"`;
}

function stripTerminalBytes(value) {
  return value.replaceAll(ANSI_CSI, "").replaceAll("\r", "");
}

async function main() {
  if (process.platform !== "win32") {
    throw new Error("packed ConPTY smoke requires a Windows runner");
  }
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "sytui-packed-conpty-"));
  try {
    const installedProgram = await installClosure(temporaryDirectory);
    const output = await runConpty(installedProgram, temporaryDirectory);
    const visible = stripTerminalBytes(output);
    assert.match(visible, /sytui pty smoke/u, "ConPTY app did not render");
    assert.match(visible, /viewport 80x24/u, "ConPTY app missed its first frame");
    assert.match(visible, /viewport 40x8/u, "ConPTY app missed its resize");
    assert.ok((visible.match(/enter/gu)?.length ?? 0) >= 2, "ConPTY app did not receive input");
    assert.ok(output.includes(ALT_SCREEN_SETUP), "ConPTY app missed alternate-screen setup");
    assert.ok(output.includes(ALT_SCREEN_TEARDOWN), "ConPTY app missed alternate-screen teardown");
    assert.ok(output.includes(CURSOR_HIDE), "ConPTY app missed cursor setup");
    assert.ok(output.includes(CURSOR_SHOW), "ConPTY app missed cursor teardown");
    assert.match(visible, new RegExp(CONPTY_CLEANUP, "u"), "ConPTY child cleanup failed");
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
  process.stdout.write(`sytui: packed ConPTY consumer passed (${process.argv[2] ?? "node"})\n`);
}

await main();
