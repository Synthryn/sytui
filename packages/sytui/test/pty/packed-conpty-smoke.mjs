import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { release as osRelease, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  packagedClosureArchives,
  resolveNpmInvocation,
  sourceRevision,
} from "../../../../scripts/release/packaged-closure.mjs";
import { packExternalDependencies } from "../../../../scripts/release/offline-consumer-packages.mjs";
import { createTerminalModel } from "../../../../showcase/test/terminal-model.mjs";
import { isSuccessfulConptyExit } from "./packed-conpty-exit.mjs";
import { loadGuardedNodePty } from "./node-pty-test-helper.mjs";

const execFileAsync = promisify(execFile);
const npmInvocation =
  process.platform !== "win32"
    ? { command: "npm", args: [], shell: false }
    : typeof process.versions.bun === "string"
      ? { command: "npm.cmd", args: [], shell: true }
      : { ...resolveNpmInvocation(), shell: false };
const packageNames = Object.freeze(["@synthryn/sytui"]);
const ANSI_CSI = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-?]*[ -/]*[@-~]`, "gu");
const ALT_SCREEN_SETUP = "\u001b[?1049h";
const ALT_SCREEN_TEARDOWN = "\u001b[?1049l";
const CURSOR_HIDE = "\u001b[?25l";
const CURSOR_SHOW = "\u001b[?25h";
const CONPTY_CLEANUP = "SYTUI_TEST_CONPTY_CLEANUP:observed";
const MINIMUM_CONPTY_BUILD = 17_763;
const CONPTY_BUILD_ENVIRONMENT_VARIABLE = "SYTUI_TEST_CONPTY_BUILD";
const KITTY_APC_PREFIX = "\u001b_G";
const CONPTY_MODE_PATTERN =
  /SYTUI_TEST_CONPTY_MODE:(BEFORE|AFTER):INPUT=([0-9A-F]{8}):OUTPUT=([0-9A-F]{8})/gu;
const CONPTY_MODE_PROBE_SCRIPT = String.raw`param(
  [Parameter(Mandatory = $true)]
  [ValidateSet("before", "after")]
  [string] $Label
)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class SytuiConptyModeProbe
{
    private const int StdInputHandle = -10;
    private const int StdOutputHandle = -11;
    private const uint InputRelevantMask = 0x0000028f;
    private const uint OutputRelevantMask = 0x00000004;

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GetStdHandle(int standardHandle);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetConsoleMode(IntPtr handle, out uint mode);

    private static uint ReadMode(int standardHandle)
    {
        var handle = GetStdHandle(standardHandle);
        if (handle == IntPtr.Zero || handle == new IntPtr(-1))
        {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "GetStdHandle failed");
        }
        uint mode;
        if (!GetConsoleMode(handle, out mode))
        {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "GetConsoleMode failed");
        }
        return mode;
    }

    public static void Write(string label)
    {
        var input = ReadMode(StdInputHandle) & InputRelevantMask;
        var output = ReadMode(StdOutputHandle) & OutputRelevantMask;
        Console.WriteLine("SYTUI_TEST_CONPTY_MODE:{0}:INPUT={1:X8}:OUTPUT={2:X8}", label.ToUpperInvariant(), input, output);
    }
}
'@
[SytuiConptyModeProbe]::Write($Label)
`;
const TIMEOUT_MS = 60_000;

function runtimeCommand() {
  const requested = process.argv[2] ?? "node";
  if (requested === "node") return process.execPath;
  if (requested === "bun")
    return typeof process.versions.bun === "string" ? process.execPath : "bun";
  throw new Error(`unsupported packed runtime: ${requested}`);
}

async function installClosure(temporaryDirectory) {
  const closureDirectory = process.env.SYTUI_TEST_PACKAGED_CLOSURE_DIR;
  if (closureDirectory === undefined) {
    throw new Error("SYTUI_TEST_PACKAGED_CLOSURE_DIR is required for packed ConPTY smoke");
  }
  const archives = packagedClosureArchives(closureDirectory, packageNames, {
    expectedSourceRevision:
      process.env.SYTUI_SOURCE_REVISION ??
      sourceRevision(fileURLToPath(new URL("../../../../", import.meta.url))),
  });
  const dependencies = {
    ...Object.fromEntries(
      packageNames.map((name) => {
        const archive = archives.get(name);
        if (archive === undefined) throw new Error(`packed closure has no archive for ${name}`);
        return [name, `file:${archive}`];
      }),
    ),
    ...packExternalDependencies(packageNames, join(temporaryDirectory, "externals")),
  };
  await writeFile(
    join(temporaryDirectory, "package.json"),
    `${JSON.stringify({ name: "sytui-packed-conpty-consumer", private: true, type: "module", dependencies }, null, 2)}\n`,
  );
  await execFileAsync(
    npmInvocation.command,
    [
      ...npmInvocation.args,
      "install",
      "--ignore-scripts",
      "--offline",
      "--no-audit",
      "--no-fund",
      "--package-lock=false",
    ],
    {
      cwd: temporaryDirectory,
      env: {
        ...process.env,
        COREPACK_ENABLE_STRICT: "0",
        npm_config_cache: join(temporaryDirectory, "npm-cache"),
        npm_config_loglevel: "error",
      },
      shell: npmInvocation.shell,
      maxBuffer: 1_000_000,
    },
  );
  // The PTY program is a consumer of the installed public package: it runs from the install root.
  const installedProgram = join(temporaryDirectory, "pty-program.mjs");
  await copyFile(fileURLToPath(new URL("./program.mjs", import.meta.url)), installedProgram);
  return installedProgram;
}

async function runConpty(installedProgram, temporaryDirectory, conptyBuild) {
  const nodePty = await loadGuardedNodePty();
  const command = runtimeCommand();
  const probePath = join(temporaryDirectory, "conpty-mode-probe.ps1");
  await writeFile(probePath, CONPTY_MODE_PROBE_SCRIPT);
  const probe = (label) =>
    `powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ${cmdWord(probePath)} ${label}`;
  const commandLine = [
    "setlocal EnableDelayedExpansion",
    probe("before"),
    'set "sytuiBeforeProbeStatus=!ERRORLEVEL!"',
    '(if not "!sytuiBeforeProbeStatus!"=="0" exit /b !sytuiBeforeProbeStatus!)',
    `call ${cmdWord(command)} ${cmdWord(installedProgram)}`,
    'set "sytuiStatus=!ERRORLEVEL!"',
    probe("after"),
    'set "sytuiAfterProbeStatus=!ERRORLEVEL!"',
    '(if not "!sytuiAfterProbeStatus!"=="0" exit /b !sytuiAfterProbeStatus!)',
    `echo ${CONPTY_CLEANUP}`,
    "exit /b !sytuiStatus!",
  ].join(" & ");
  return new Promise((resolvePromise, reject) => {
    const comSpec = process.env.ComSpec ?? process.env.COMSPEC ?? "cmd.exe";
    const terminal = nodePty.spawn(comSpec, `/d /v:on /s /c ${commandLine}`, {
      cols: 80,
      cwd: temporaryDirectory,
      env: {
        ...process.env,
        COLORTERM: "",
        NO_COLOR: "",
        TERM: "xterm-256color",
        [CONPTY_BUILD_ENVIRONMENT_VARIABLE]:
          conptyBuild === undefined ? "detect" : formatConptyBuild(conptyBuild),
      },
      name: "xterm-256color",
      rows: 24,
      useConpty: true,
    });
    let output = "";
    // The app sends only changed cells, so its text is read from the replayed screen.
    const screen = createTerminalModel(80, 24);
    const screens = [];
    let phase = "first-frame";
    let settled = false;
    let disposed = false;
    const disposeTerminal = () => {
      if (disposed) return;
      disposed = true;
      terminal.kill();
    };
    const settle = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      disposeTerminal();
      if (error === null) resolvePromise(value);
      else reject(error);
    };
    const timeout = setTimeout(() => {
      settle(
        new Error(
          `packed ConPTY consumer exceeded ${TIMEOUT_MS}ms during ${phase}: ${screen.snapshot().join("\n")}`,
        ),
      );
    }, TIMEOUT_MS);
    terminal.onData((chunk) => {
      output += chunk;
      screen.replay(chunk);
      const visible = screen.snapshot().join("\n");
      if (phase === "first-frame" && visible.includes("viewport 80x24")) {
        phase = "resized";
        screens.push(visible);
        terminal.resize(40, 8);
        screen.resize(40, 8);
      } else if (phase === "resized" && visible.includes("viewport 40x8")) {
        phase = "input";
        screens.push(visible);
        terminal.write("\r");
      } else if (phase === "input" && visible.includes("keyboard enter")) {
        phase = "exit";
        screens.push(visible);
        terminal.write("q");
      }
    });
    terminal.onExit(({ exitCode, signal }) => {
      setImmediate(() => {
        if (!isSuccessfulConptyExit(exitCode, signal)) {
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
        settle(null, { output, screens: screens.join("\n") });
      });
    });
  });
}

function cmdWord(value) {
  return `"${value.replaceAll('"', '""')}"`;
}

function formatConptyBuild(build) {
  return `${build.major}.${build.minor}.${build.build}`;
}

function readObservedConptyBuild() {
  const value = osRelease();
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(value);
  if (match === null) throw new Error(`Windows build evidence is malformed: ${value}`);
  const build = Object.freeze({
    major: Number(match[1]),
    minor: Number(match[2]),
    build: Number(match[3]),
  });
  if (
    !Object.values(build).every((part) => Number.isSafeInteger(part) && part >= 0 && part <= 65_535)
  ) {
    throw new Error(`Windows build evidence is malformed: ${value}`);
  }
  if (
    !(
      build.major > 10 ||
      (build.major === 10 &&
        (build.minor > 0 || (build.minor === 0 && build.build >= MINIMUM_CONPTY_BUILD)))
    )
  ) {
    throw new Error(`Windows build evidence is unsupported: ${value}`);
  }
  return build;
}

function stripTerminalBytes(value) {
  return value.replaceAll(ANSI_CSI, "").replaceAll("\r", "");
}

function parseConptyModeEvidence(output) {
  const evidence = new Map();
  for (const match of output.matchAll(CONPTY_MODE_PATTERN)) {
    const label = match[1];
    const input = match[2];
    const outputMode = match[3];
    // ConPTY may repaint identical pre-alternate-screen evidence on teardown.
    const previous = evidence.get(label);
    if (previous !== undefined) {
      if (previous.input !== input || previous.output !== outputMode) {
        throw new Error(`ConPTY emitted conflicting ${label} mode evidence`);
      }
      continue;
    }
    evidence.set(label, Object.freeze({ input, output: outputMode }));
  }
  const before = evidence.get("BEFORE");
  const after = evidence.get("AFTER");
  if (before === undefined || after === undefined) {
    throw new Error("ConPTY did not emit before-and-after console mode evidence");
  }
  return Object.freeze({ before, after });
}

async function main() {
  if (process.platform !== "win32") {
    throw new Error("packed ConPTY smoke requires a Windows runner");
  }
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "sytui-packed-conpty-"));
  try {
    const conptyBuild = readObservedConptyBuild();
    const installedProgram = await installClosure(temporaryDirectory);
    // Once with the build number passed in, once leaving the package to detect it.
    for (const passedBuild of [conptyBuild, undefined]) {
      const { output, screens } = await runConpty(
        installedProgram,
        temporaryDirectory,
        passedBuild,
      );
      const visible = stripTerminalBytes(output);
      const modeEvidence = parseConptyModeEvidence(output);
      assert.match(screens, /sytui pty smoke/u, "ConPTY app did not render");
      assert.match(screens, /viewport 80x24/u, "ConPTY app missed its first frame");
      assert.match(screens, /viewport 40x8/u, "ConPTY app missed its resize");
      assert.match(screens, /keyboard enter/u, "ConPTY app did not receive input");
      assert.ok(output.includes(ALT_SCREEN_SETUP), "ConPTY app missed alternate-screen setup");
      assert.ok(
        output.includes(ALT_SCREEN_TEARDOWN),
        "ConPTY app missed alternate-screen teardown",
      );
      assert.ok(output.includes(CURSOR_HIDE), "ConPTY app missed cursor setup");
      assert.ok(output.includes(CURSOR_SHOW), "ConPTY app missed cursor teardown");
      assert.ok(!output.includes(KITTY_APC_PREFIX), "ConPTY app emitted Kitty APC output");
      assert.match(visible, new RegExp(CONPTY_CLEANUP, "u"), "ConPTY child cleanup failed");
      assert.deepEqual(
        modeEvidence.before,
        modeEvidence.after,
        "ConPTY console mode bits were not restored after the app exited",
      );
    }
  } finally {
    await rm(temporaryDirectory, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
  process.stdout.write(`sytui: packed ConPTY consumer passed (${process.argv[2] ?? "node"})\n`);
}

await main();
