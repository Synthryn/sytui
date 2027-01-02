import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { packagedClosureArchives } from "../../../../scripts/release/packaged-closure.mjs";
import { parseSync } from "oxc-parser";
import {
  cleanupNodePty,
  loadGuardedNodePty as loadIsolatedNodePty,
} from "./node-pty-test-helper.mjs";
import { createTerminalModel } from "../../../../showcase/test/terminal-model.mjs";
import {
  createPtyResizePipe,
  createPtyResizeWriter,
  expectAnsiVisibleText,
  ptyResizeCommand,
} from "./pty-resize-sync.mjs";
import { shellWord, stripTerminalBytes, tclWord } from "./pty-script-runner.mjs";
import { assertConfirmDialogPty } from "../confirm-dialog-pty-probe.mjs";

const execFileAsync = promisify(execFile);
const ptyDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryDirectory = resolve(ptyDirectory, "../../../..");
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const ALT_SCREEN_SETUP = "\u001b[?1049h";
const ALT_SCREEN_TEARDOWN = "\u001b[?1049l";
const FRAME_END = "\u001b[?2026l";
const CURSOR_HIDE = "\u001b[?25l";
const CURSOR_SHOW = "\u001b[?25h";
const MOUSE_SETUP = "\u001b[?1003h";
const MOUSE_EXTENDED_SETUP = "\u001b[?1006h";
const MOUSE_TEARDOWN = "\u001b[?1003l";
const MOUSE_EXTENDED_TEARDOWN = "\u001b[?1006l";
const BRACKETED_PASTE_SETUP = "\u001b[?2004h";
const BRACKETED_PASTE_TEARDOWN = "\u001b[?2004l";
const TIMEOUT_MS = 60_000;
const NODE_PTY_PROBE_OUTPUT = "sytui-pty-probe";
const POSIX_PLATFORMS = new Set(["aix", "darwin", "freebsd", "linux", "openbsd", "sunos"]);
const packageDirectories = Object.freeze(["packages/sytui"]);
const runtime = readRuntime();
const nodePty = await loadNodePty();
const ptyPrimitive = nodePty === null ? detectPtyPrimitive() : "node-pty";

async function pack(directory, destination) {
  const result = await execFileAsync(
    npmCommand,
    ["pack", "--ignore-scripts", "--pack-destination", destination, "--json"],
    {
      cwd: resolve(repositoryDirectory, directory),
      env: {
        ...process.env,
        COREPACK_ENABLE_STRICT: "0",
        npm_config_cache: join(destination, "npm-cache", directory.replaceAll("/", "-")),
      },
      maxBuffer: 1_000_000,
    },
  );
  // npm 10 reports an array, npm 12 an object keyed by package name.
  const records = Object.values(JSON.parse(result.stdout));
  const filename = records[0]?.filename;
  if (typeof filename !== "string") throw new Error(`npm pack did not archive ${directory}`);
  return join(destination, filename);
}

async function main() {
  if (ptyPrimitive === null && POSIX_PLATFORMS.has(process.platform)) {
    throw new Error(
      `sytui: PTY packed public consumer requires a real POSIX PTY primitive (${runtime.name}; install node-pty, expect, or script)`,
    );
  }
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "sytui-pty-pack-"));
  try {
    const archives = new Map();
    const manifests = new Map();
    const closureArchives =
      process.env.SYTUI_TEST_PACKAGED_CLOSURE_DIR === undefined
        ? undefined
        : packagedClosureArchives(process.env.SYTUI_TEST_PACKAGED_CLOSURE_DIR);
    for (const directory of packageDirectories) {
      const packageFile = JSON.parse(
        await readFile(join(repositoryDirectory, directory, "package.json"), "utf8"),
      );
      manifests.set(packageFile.name, packageFile);
      archives.set(
        packageFile.name,
        closureArchives?.get(packageFile.name) ?? (await pack(directory, temporaryDirectory)),
      );
    }
    // The offline consumer install has no registry: the third-party packages the
    // first-party closure depends on (react and its reconciler) are packed from
    // the producer's node_modules, like the first-party archives.
    for (const [name, directory] of await thirdPartyClosure(manifests)) {
      archives.set(name, await pack(directory, temporaryDirectory));
    }

    const dependencies = Object.fromEntries(
      [...archives].map(([name, archive]) => [name, `file:${archive}`]),
    );
    await writeFile(
      join(temporaryDirectory, "package.json"),
      `${JSON.stringify({ private: true, type: "module", dependencies }, null, 2)}\n`,
    );
    await execFileAsync(
      npmCommand,
      [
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
        },
        maxBuffer: 1_000_000,
      },
    );

    // The PTY program is a consumer of the installed public package: it runs from the install root.
    const installedProgram = join(temporaryDirectory, "pty-program.mjs");
    await copyFile(join(ptyDirectory, "program.mjs"), installedProgram);
    await assertPublicProgramImports(installedProgram);
    if (ptyPrimitive !== null) {
      await assertPackedPtyConsumer(
        temporaryDirectory,
        installedProgram,
        runtime.command,
        runtime.name,
      );
    }
    if (ptyPrimitive === "node-pty") {
      const dialogChild = join(temporaryDirectory, "confirm-dialog-pty-child.mjs");
      await copyFile(
        join(repositoryDirectory, "packages/sytui/test/confirm-dialog-pty-child.mjs"),
        dialogChild,
      );
      // This smoke is a script with no test timeout around it, so it keeps its own hang guard.
      await assertConfirmDialogPty(
        nodePty,
        dialogChild,
        runtime.command,
        AbortSignal.timeout(TIMEOUT_MS),
      );
    }

    const probe = `
      import { createRequire } from "node:module";
      import { run } from "@synthryn/sytui";

      if (typeof run !== "function") {
        throw new Error("packed run entry point is not callable");
      }
      if (createRequire(import.meta.url)("@synthryn/sytui").run !== run) {
        throw new Error("require() and import load different packed instances");
      }
    `;
    const probePath = join(temporaryDirectory, "probe.mjs");
    await writeFile(probePath, probe);
    await execFileAsync(runtime.command, [probePath], {
      cwd: temporaryDirectory,
      maxBuffer: 1_000_000,
    });
    await assertPackedNativeArtifactFailure(temporaryDirectory, runtime.command, runtime.name);
    await assertPackedNativeMetadataFailures(temporaryDirectory, runtime.command, runtime.name);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
  if (ptyPrimitive === null) {
    process.stdout.write(
      `sytui: packed public consumer passed (${runtime.name}; PTY unavailable, artifact probes ran)\n`,
    );
  } else {
    process.stdout.write("sytui: PTY packed public consumer passed\n");
  }
}

async function thirdPartyClosure(firstPartyManifests) {
  const found = new Map();
  // pnpm links a package's dependencies beside it, not into the workspace root.
  const host = join(repositoryDirectory, "packages", "sytui");
  const pending = [...firstPartyManifests.values()].flatMap((manifest) =>
    Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies }).map((name) => [
      name,
      host,
    ]),
  );
  while (pending.length > 0) {
    const [name, from] = pending.pop();
    if (found.has(name) || firstPartyManifests.has(name)) continue;
    const manifestPath = createRequire(join(from, "package.json"))
      .resolve.paths(name)
      .map((modules) => join(modules, name, "package.json"))
      .find((path) => existsSync(path));
    assert.ok(manifestPath, `third-party package ${name} is not installed for ${from}`);
    const directory = dirname(await realpath(manifestPath));
    found.set(name, directory);
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    pending.push(
      ...Object.keys(manifest.dependencies ?? {}).map((dependency) => [dependency, directory]),
    );
  }
  return [...found].toSorted(([left], [right]) => left.localeCompare(right));
}

async function assertPublicProgramImports(installedProgram) {
  const source = await readFile(installedProgram, "utf8");
  const parsed = parseSync(installedProgram, source, {
    lang: "js",
    sourceType: "module",
  });
  assert.deepEqual(
    parsed.errors,
    [],
    `installed PTY program is not valid JavaScript: ${parsed.errors
      .map(({ message }) => message)
      .join("; ")}`,
  );
  const specifiers = parsed.module.staticImports.map(({ moduleRequest }) => moduleRequest.value);
  for (const declaration of parsed.module.staticExports) {
    for (const entry of declaration.entries) {
      if (entry.moduleRequest !== null) specifiers.push(entry.moduleRequest.value);
    }
  }
  assert.ok(specifiers.length > 0, "installed PTY program has no static imports");
  const publicSpecifiers = new Set(["react", "@synthryn/sytui"]);
  for (const specifier of specifiers) {
    assert.ok(
      publicSpecifiers.has(specifier),
      `installed PTY program imports non-public package ${specifier}`,
    );
  }
}

function readRuntime() {
  const requestedRuntime = process.argv[2] ?? "node";
  if (requestedRuntime === "node") {
    return { command: process.execPath, name: "Node" };
  }
  if (requestedRuntime === "bun") {
    const command = typeof process.versions.bun === "string" ? process.execPath : "bun";
    return { command, name: "Bun" };
  }
  throw new Error(`unsupported packed runtime: ${requestedRuntime}`);
}

async function assertPackedPtyConsumer(
  temporaryDirectory,
  installedProgram,
  runtimeCommand,
  runtimeName,
) {
  const output = await runPackedPty(temporaryDirectory, installedProgram, runtimeCommand);
  const frames = packedTerminalFrames(output);
  const initial = frames.initial.join("\n");
  const resized = frames.resized.join("\n");
  const visible = frames.final.join("\n");
  assert.match(visible, /sytui pty smoke/u, `${runtimeName} packed app did not render`);
  assert.match(initial, /viewport 80x24/u, `${runtimeName} packed app missed its first frame`);
  assert.match(resized, /viewport 40x8/u, `${runtimeName} packed app missed its resize`);
  assert.match(visible, /viewport 40x8/u, `${runtimeName} packed app missed its final viewport`);
  assert.match(visible, /keyboard enter/u, `${runtimeName} packed app missed keyboard input`);
  assert.match(visible, /input keyboard/u, `${runtimeName} packed app missed pty.ack activation`);
  assert.ok(output.includes(ALT_SCREEN_SETUP), `${runtimeName} packed app missed alternate setup`);
  assert.ok(
    output.includes(ALT_SCREEN_TEARDOWN),
    `${runtimeName} packed app missed alternate teardown`,
  );
  assert.ok(output.includes(CURSOR_HIDE), `${runtimeName} packed app missed cursor setup`);
  assert.ok(output.includes(CURSOR_SHOW), `${runtimeName} packed app missed cursor teardown`);
  assertRawModesRestored(output, runtimeName);
  if (ambientRoute() === null) {
    for (const sequence of [
      MOUSE_SETUP,
      MOUSE_EXTENDED_SETUP,
      BRACKETED_PASTE_SETUP,
      BRACKETED_PASTE_TEARDOWN,
      MOUSE_EXTENDED_TEARDOWN,
      MOUSE_TEARDOWN,
    ]) {
      assert.ok(output.includes(sequence), `${runtimeName} packed app missed ${sequence}`);
    }
  }
}

async function runPackedPty(temporaryDirectory, installedProgram, runtimeCommand) {
  if (ptyPrimitive === "node-pty") {
    return runPackedNodePty(temporaryDirectory, installedProgram, runtimeCommand);
  }
  if (ptyPrimitive === "expect") {
    return runPackedExpect(temporaryDirectory, installedProgram, runtimeCommand);
  }
  return runPackedScript(temporaryDirectory, installedProgram, runtimeCommand);
}

function runPackedNodePty(temporaryDirectory, installedProgram, runtimeCommand) {
  const command = packedNodePtyCommand(runtimeCommand, installedProgram);
  return new Promise((resolvePromise, reject) => {
    const terminal = nodePty.spawn("sh", ["-c", command], {
      cols: 80,
      cwd: temporaryDirectory,
      env: { ...process.env, COLORTERM: "", NO_COLOR: "", TERM: "xterm-256color" },
      name: "xterm-256color",
      rows: 24,
    });
    let output = "";
    let phase = "first-frame";
    let settled = false;
    let screenCursor = 0;
    const screen = createTerminalModel(80, 24);
    const timeout = setTimeout(() => {
      terminal.kill();
      settle(
        new Error(
          `packed PTY consumer exceeded ${TIMEOUT_MS}ms during ${phase}: ${stripTerminalBytes(output)}`,
        ),
      );
    }, TIMEOUT_MS);
    const settle = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error !== null) reject(error);
      else resolvePromise(value);
    };
    terminal.onData((chunk) => {
      output += chunk;
      while (true) {
        const frameEnd = output.indexOf(FRAME_END, screenCursor);
        if (frameEnd < 0) break;
        const nextCursor = frameEnd + FRAME_END.length;
        screen.replay(output.slice(screenCursor, nextCursor));
        screenCursor = nextCursor;
        const visible = screen.snapshot().join("\n");
        if (phase === "first-frame" && visible.includes("viewport 80x24")) {
          phase = "resized";
          terminal.resize(40, 8);
          screen.resize(40, 8);
        } else if (phase === "resized" && visible.includes("viewport 40x8")) {
          phase = "input";
          terminal.write("\r");
        } else if (
          phase === "input" &&
          visible.includes("keyboard enter") &&
          visible.includes("input keyboard")
        ) {
          phase = "exit";
          terminal.write("q");
        }
      }
    });
    terminal.onExit(({ exitCode, signal }) => {
      setImmediate(() => {
        if (exitCode !== 0 || signal !== 0) {
          settle(
            new Error(
              `packed ${runtimeCommand} PTY exited with code ${String(exitCode)} signal ${String(signal)}: ${stripTerminalBytes(output)}`,
            ),
          );
          return;
        }
        if (phase !== "exit") {
          settle(
            new Error(
              `packed ${runtimeCommand} PTY did not complete first-frame, resize, and input`,
            ),
          );
          return;
        }
        settle(null, output);
      });
    });
  });
}

function runPackedExpect(temporaryDirectory, installedProgram, runtimeCommand) {
  const result = spawnSync("expect", ["-c", packedExpectScript(installedProgram, runtimeCommand)], {
    cwd: temporaryDirectory,
    encoding: "utf8",
    env: { ...process.env, COLORTERM: "", NO_COLOR: "", TERM: "xterm-256color" },
    maxBuffer: 256 * 1024,
    timeout: TIMEOUT_MS,
    killSignal: "SIGKILL",
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0 || result.signal !== null) {
    throw new Error(
      `packed ${runtimeCommand} expect PTY exited with code ${String(result.status)} signal ${String(result.signal)}: ${result.stderr ?? ""}`,
    );
  }
  return `${result.stdout ?? ""}${result.stderr ?? ""}`;
}

function runPackedScript(temporaryDirectory, installedProgram, runtimeCommand) {
  const resizePipe = createPtyResizePipe(temporaryDirectory);
  const resizeWriter = createPtyResizeWriter(resizePipe);
  const command = packedScriptCommand(runtimeCommand, installedProgram, resizePipe);
  const argumentsForScript =
    process.platform === "linux"
      ? ["-qefc", command, "/dev/null"]
      : ["-q", "/dev/null", "sh", "-c", command];
  return new Promise((resolvePromise, reject) => {
    let child;
    try {
      child = spawn("script", argumentsForScript, {
        cwd: temporaryDirectory,
        env: { ...process.env, COLORTERM: "", NO_COLOR: "", TERM: "xterm-256color" },
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      resizeWriter.destroy();
      reject(error);
      return;
    }
    let output = "";
    let phase = "first-frame";
    let settled = false;
    let resizeError;
    let screenCursor = 0;
    const screen = createTerminalModel(80, 24);
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      settle(
        new Error(
          `packed PTY consumer exceeded ${TIMEOUT_MS}ms during ${phase}: ${stripTerminalBytes(output)}`,
        ),
      );
    }, TIMEOUT_MS);
    const settle = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resizeWriter.destroy();
      if (error !== null) reject(error);
      else resolvePromise(value);
    };
    const writeResize = (value, end = false) => {
      try {
        if (end) resizeWriter.end(value);
        else resizeWriter.write(value);
      } catch (cause) {
        resizeError = cause instanceof Error ? cause : new Error(String(cause));
        child.kill("SIGTERM");
      }
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
      while (true) {
        const frameEnd = output.indexOf(FRAME_END, screenCursor);
        if (frameEnd < 0) break;
        const nextCursor = frameEnd + FRAME_END.length;
        screen.replay(output.slice(screenCursor, nextCursor));
        screenCursor = nextCursor;
        const visible = screen.snapshot().join("\n");
        if (phase === "first-frame" && visible.includes("viewport 80x24")) {
          phase = "resized";
          writeResize("40 8\n", true);
          screen.resize(40, 8);
        } else if (phase === "resized" && visible.includes("viewport 40x8")) {
          phase = "input";
          if (!child.stdin.destroyed) child.stdin.write("\r");
        } else if (
          phase === "input" &&
          visible.includes("keyboard enter") &&
          visible.includes("input keyboard")
        ) {
          phase = "exit";
          if (!child.stdin.destroyed) child.stdin.write("q");
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.once("error", (error) => settle(error));
    child.once("close", (status, signal) => {
      if (resizeError !== undefined) {
        settle(resizeError);
        return;
      }
      if (status !== 0 || signal !== null) {
        settle(
          new Error(
            `packed ${runtimeCommand} script PTY exited with code ${String(status)} signal ${String(signal)}: ${stripTerminalBytes(output)}`,
          ),
        );
        return;
      }
      if (phase !== "exit") {
        settle(
          new Error(
            `packed ${runtimeCommand} script PTY did not complete first-frame, resize, and input`,
          ),
        );
        return;
      }
      settle(null, output);
    });
  });
}

function packedNodePtyCommand(runtimeCommand, installedProgram) {
  return [
    `before=$(stty -g)`,
    `${shellWord(runtimeCommand)} ${shellWord(installedProgram)}`,
    `status=$?`,
    `after=$(stty -g)`,
    `if [ "$before" = "$after" ]; then printf 'SYTUI_PACKED_RAW_RESTORED:yes\\n'; else printf 'SYTUI_PACKED_RAW_RESTORED:no\\n'; fi`,
    `exit "$status"`,
  ].join("; ");
}

function packedScriptCommand(runtimeCommand, installedProgram, resizePipe) {
  const program = `${shellWord(runtimeCommand)} ${shellWord(installedProgram)}`;
  const resize = resizePipe === undefined ? "" : `${ptyResizeCommand(resizePipe, 1)} `;
  return [
    `before=$(stty -g)`,
    `${resize}${program}`,
    `status=$?`,
    `after=$(stty -g)`,
    `if [ "$before" = "$after" ]; then printf 'SYTUI_PACKED_RAW_RESTORED:yes\\n'; else printf 'SYTUI_PACKED_RAW_RESTORED:no\\n'; fi`,
    `exit "$status"`,
  ].join("; ");
}

function packedExpectScript(installedProgram, runtimeCommand) {
  const command = packedScriptCommand(runtimeCommand, installedProgram);
  return [
    "set timeout -1",
    "log_user 1",
    `spawn sh -c ${tclWord(command)}`,
    "set spawn_tty $spawn_out(slave,name)",
    `expect -re {${expectAnsiVisibleText("viewport 80x24")}}`,
    `expect -exact ${tclWord(FRAME_END)}`,
    "exec stty rows 8 columns 40 < $spawn_tty",
    `expect -re {${expectAnsiVisibleText("viewport 40x8")}}`,
    `expect -exact ${tclWord(FRAME_END)}`,
    'send -- "\\r"',
    // Delta frames may omit unchanged spaces; assert their replayed screen below.
    `expect -exact ${tclWord(FRAME_END)}`,
    'send -- "q"',
    "expect eof",
    "set status [wait]",
    "exit [lindex $status 3]",
  ].join("\n");
}

function packedTerminalFrames(output) {
  const screen = createTerminalModel(80, 24);
  let initial = [];
  let resized = [];
  let cursor = 0;
  while (true) {
    const frameEnd = output.indexOf(FRAME_END, cursor);
    if (frameEnd < 0) break;
    const nextCursor = frameEnd + FRAME_END.length;
    screen.replay(output.slice(cursor, nextCursor));
    cursor = nextCursor;
    const visible = screen.snapshot();
    const text = visible.join("\n");
    if (initial.length === 0 && text.includes("viewport 80x24")) initial = visible;
    if (resized.length === 0 && text.includes("viewport 40x8")) {
      resized = visible;
      screen.resize(40, 8);
    }
  }
  screen.replay(output.slice(cursor));
  return { final: screen.finalSnapshot(), initial, resized };
}

function assertRawModesRestored(output, runtimeName) {
  assert.match(
    output,
    /SYTUI_PACKED_RAW_RESTORED:yes(?:\r?\n|$)/u,
    `${runtimeName} packed app did not restore raw terminal modes`,
  );
}

async function packedNativeArtifactPath(temporaryDirectory) {
  const packageRoot = join(temporaryDirectory, "node_modules/@synthryn/sytui");
  const config = JSON.parse(await readFile(join(packageRoot, "native-artifacts.json"), "utf8"));
  return join(packageRoot, config.compatibilityArtifact);
}

async function assertPackedNativeArtifactFailure(temporaryDirectory, runtimeCommand, runtimeName) {
  const artifactPath = await packedNativeArtifactPath(temporaryDirectory);
  const original = await readFile(artifactPath);
  try {
    await rm(artifactPath);
    await expectPackedNativeFacadeFailure(
      temporaryDirectory,
      runtimeCommand,
      runtimeName,
      "SYTUI_NATIVE_ARTIFACT_MISSING",
      "the selected native artifact is missing",
      "install or rebuild a package containing the selected artifact cell",
    );

    const corrupted = Buffer.from(original);
    corrupted[0] = (corrupted[0] ?? 0) ^ 0xff;
    await writeFile(artifactPath, corrupted);
    await expectPackedNativeFacadeFailure(
      temporaryDirectory,
      runtimeCommand,
      runtimeName,
      "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED",
      "native artifact integrity verification failed",
      "discard the incomplete artifact and install or build a fresh package",
    );

    await writeFile(artifactPath, original);
    await expectPackedNativeFacadeFailure(
      temporaryDirectory,
      runtimeCommand,
      runtimeName,
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the native runtime API is unsupported",
      "use a supported Node or Bun version and rebuild the package",
      "runtime",
    );
    await expectPackedNativeFacadeFailure(
      temporaryDirectory,
      runtimeCommand,
      runtimeName,
      "SYTUI_NATIVE_PLATFORM_UNSUPPORTED",
      "the native platform cell is unsupported",
      "use a declared artifact cell or build and package that cell",
      "platform",
    );
  } finally {
    await writeFile(artifactPath, original);
  }
}

// Stale provenance is an integrity failure; an unknown schema is an invalid artifact.
async function assertPackedNativeMetadataFailures(temporaryDirectory, runtimeCommand, runtimeName) {
  const artifactPath = await packedNativeArtifactPath(temporaryDirectory);
  const packageRoot = dirname(dirname(dirname(artifactPath)));
  const attestationPath = join(packageRoot, "dist/native/provenance-attestation.json");
  const schemaPath = join(packageRoot, "native-artifacts.json");
  const originalAttestation = await readFile(attestationPath);
  const originalSchema = await readFile(schemaPath, "utf8");
  try {
    await writeFile(attestationPath, Buffer.concat([originalAttestation, Buffer.from(" ")]));
    await expectPackedNativeFacadeFailure(
      temporaryDirectory,
      runtimeCommand,
      runtimeName,
      "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED",
      "native artifact integrity verification failed",
      "discard the incomplete artifact and install or build a fresh package",
      "provenance",
    );
    await writeFile(attestationPath, originalAttestation);

    const declared = JSON.parse(originalSchema);
    assert.equal(
      declared.schemaVersion,
      "0.2",
      "the packed schema is not the one the loader reads",
    );
    await writeFile(
      schemaPath,
      `${JSON.stringify({ ...declared, schemaVersion: "0.1" }, null, 2)}\n`,
    );
    await expectPackedNativeFacadeFailure(
      temporaryDirectory,
      runtimeCommand,
      runtimeName,
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact metadata or result was invalid",
      "rebuild or install the complete native package and run it again",
      "schema",
      "a manifest-conforming native artifact",
    );
  } finally {
    await writeFile(attestationPath, originalAttestation);
    await writeFile(schemaPath, originalSchema);
  }
}

async function expectPackedNativeFacadeFailure(
  temporaryDirectory,
  runtimeCommand,
  runtimeName,
  code,
  message,
  remedy,
  failureMode = "artifact",
  expected = expectedFailureDescription(message),
) {
  const probePath = join(
    temporaryDirectory,
    `native-failure-${runtimeName.toLowerCase()}-${failureMode}.mjs`,
  );
  await writeFile(probePath, packedNativeFailureProbe(failureMode));
  const result = await execFileAsync(runtimeCommand, [probePath], {
    cwd: temporaryDirectory,
    maxBuffer: 1_000_000,
  });
  assert.equal(result.stderr, "", `${runtimeName} public failure probe wrote raw diagnostics`);
  const records = JSON.parse(result.stdout);
  assert.equal(Array.isArray(records), true, `${runtimeName} failure probe returned no records`);
  assert.equal(records.length, 1, `${runtimeName} failure probe did not exercise run`);
  for (const record of records) {
    assert.equal(record.facade, "run");
    const failures = flattenPublicFailures(record.failure);
    assert.ok(failures.length > 0, `${runtimeName} ${record.facade} returned no public failures`);
    for (const failure of failures) {
      // Loader diagnostics append their own detail after the stable code prefix.
      assert.ok(failure.message.startsWith(`${code}: `), failure.message);
      assert.deepEqual(failure, {
        code,
        message: failure.message,
        remedy,
        redacted: true,
        cause: `expected ${expected}; received ${failure.message}`,
      });
    }
  }
  assert.doesNotMatch(
    JSON.stringify(records),
    /artifact(?:Path|_path)|(?:file:)?[\\/]((?:private|tmp|node_modules))[\\/]/iu,
    `${runtimeName} public failure probe exposed an artifact path`,
  );
}

function expectedFailureDescription(message) {
  if (message === "the selected native artifact is missing") {
    return "a manifest-declared native artifact";
  }
  if (message === "the native runtime API is unsupported") return "a supported Node-API runtime";
  if (message === "the native platform cell is unsupported") {
    return "a declared native platform cell";
  }
  return "an authenticated native artifact";
}

function flattenPublicFailures(failure) {
  if (
    typeof failure === "object" &&
    failure !== null &&
    failure.aggregate === true &&
    Array.isArray(failure.errors)
  ) {
    return failure.errors.flatMap((member) => flattenPublicFailures(member));
  }
  return [failure];
}

function packedNativeFailureProbe(failureMode) {
  const mutation =
    failureMode === "runtime"
      ? `const runtimeKey = typeof process.versions.bun === "string" ? "bun" : "node";
Object.defineProperty(process.versions, runtimeKey, {
  configurable: true,
  value: runtimeKey === "bun" ? "1.2.0" : "21.0.0",
});`
      : failureMode === "platform"
        ? `Object.defineProperty(process, "platform", {
  configurable: true,
  value: "solaris",
});`
        : "";
  return `${mutation}
import { createElement } from "react";
import { run } from "@synthryn/sytui";

function publicFailure(error) {
  if (error instanceof AggregateError) {
    return { aggregate: true, errors: error.errors.map(publicFailure) };
  }
  if (typeof error !== "object" || error === null) throw new Error("facade returned a non-object failure");
  return {
    code: error.code,
    message: error.message,
    remedy: error.remedy,
    redacted: error.redacted,
    ...(Object.hasOwn(error, "cause") ? { cause: error.cause } : {}),
  };
}

const failures = [];
try {
  await run(createElement("text", { text: "sytui public failure" })).waitUntilExit();
  throw new Error("run unexpectedly accepted the native artifact");
} catch (error) {
  failures.push({ facade: "run", failure: publicFailure(error) });
}
process.stdout.write(JSON.stringify(failures));
`;
}

function ambientRoute() {
  if (typeof process.env.TMUX === "string" && process.env.TMUX.length > 0) return "tmux";
  if (typeof process.env.ZELLIJ === "string" && process.env.ZELLIJ.length > 0) return "zellij";
  if (typeof process.env.STY === "string" && process.env.STY.length > 0) return "screen";
  if (typeof process.env.SSH_TTY === "string" && process.env.SSH_TTY.length > 0) return "ssh";
  return null;
}

async function loadNodePty() {
  // Under Bun node-pty reports neither output nor exit, and its stuck child keeps Bun alive.
  if (!POSIX_PLATFORMS.has(process.platform) || process.versions.bun !== undefined) return null;
  const module = await loadIsolatedNodePty();
  if (module === null) return null;
  try {
    const probe = module.spawn(
      process.execPath,
      ["-e", `process.stdout.write(${JSON.stringify(NODE_PTY_PROBE_OUTPUT)})`],
      {
        cols: 1,
        env: { ...process.env, COLORTERM: "", NO_COLOR: "", TERM: "xterm-256color" },
        name: "xterm-256color",
        rows: 1,
      },
    );
    const usable = await new Promise((resolveProbe) => {
      let output = "";
      let exited = false;
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (!value && !exited) probe.kill();
        resolveProbe(value);
      };
      const timeout = setTimeout(() => finish(false), TIMEOUT_MS);
      probe.onData((chunk) => {
        output += chunk;
        if (exited && output.includes(NODE_PTY_PROBE_OUTPUT)) finish(true);
      });
      probe.onExit(() => {
        exited = true;
        if (output.includes(NODE_PTY_PROBE_OUTPUT)) finish(true);
      });
    });
    return usable ? module : null;
  } catch {
    return null;
  }
}

function detectPtyPrimitive() {
  if (!POSIX_PLATFORMS.has(process.platform)) return null;
  const expect = spawnSync("expect", ["-v"], { encoding: "utf8" });
  if (expect.error === undefined && expect.status === 0) return "expect";
  const probeArguments =
    process.platform === "linux" ? ["-q", "-c", "true", "/dev/null"] : ["-q", "/dev/null", "true"];
  const script = spawnSync("script", probeArguments, { encoding: "utf8" });
  if (script.error === undefined && script.status === 0) return "script";
  return null;
}

try {
  await main();
} finally {
  cleanupNodePty();
}
