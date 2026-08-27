import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const exampleDirectory = dirname(dirname(fileURLToPath(import.meta.url)));
const repositoryDirectory = resolve(exampleDirectory, "../..");
const ANSI_CSI = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-?]*[ -/]*[@-~]`, "gu");
const ALT_SCREEN_SETUP = "\u001b[?1049h";
const ALT_SCREEN_TEARDOWN = "\u001b[?1049l";
const CURSOR_HIDE = "\u001b[?25l";
const CURSOR_SHOW = "\u001b[?25h";
const MOUSE_SETUP = "\u001b[?1002h";
const MOUSE_EXTENDED_SETUP = "\u001b[?1006h";
const MOUSE_TEARDOWN = "\u001b[?1002l";
const MOUSE_EXTENDED_TEARDOWN = "\u001b[?1006l";
const BRACKETED_PASTE_SETUP = "\u001b[?2004h";
const BRACKETED_PASTE_TEARDOWN = "\u001b[?2004l";
const TIMEOUT_MS = 8_000;
const packageDirectories = Object.freeze([
  "packages/sytui-spec",
  "packages/sytui-core",
  "packages/sytui-controllers",
  "packages/sytui-extension-sdk",
  "packages/sytui-extension-host",
  "packages/sytui-host-node",
  "packages/sytui-jsx",
  "packages/sytui-ui",
  "packages/sytui",
  "examples/sytui-pty-smoke",
]);
const nodePty = await loadNodePty();

async function pack(directory, destination) {
  const result = await execFileAsync(
    "npm",
    ["pack", "--ignore-scripts", "--pack-destination", destination, "--json"],
    {
      cwd: join(repositoryDirectory, directory),
      env: {
        ...process.env,
        npm_config_cache: join(destination, "npm-cache", directory.replaceAll("/", "-")),
      },
      maxBuffer: 1_000_000,
    },
  );
  const records = JSON.parse(result.stdout);
  const filename = records[0]?.filename;
  if (typeof filename !== "string") throw new Error(`npm pack did not archive ${directory}`);
  return join(destination, filename);
}

async function main() {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "sytui-pty-pack-"));
  try {
    const archives = new Map();
    for (const directory of packageDirectories) {
      const packageFile = JSON.parse(
        await readFile(join(repositoryDirectory, directory, "package.json"), "utf8"),
      );
      archives.set(packageFile.name, await pack(directory, temporaryDirectory));
    }

    const dependencies = Object.fromEntries(
      [...archives].map(([name, archive]) => [name, `file:${archive}`]),
    );
    await writeFile(
      join(temporaryDirectory, "package.json"),
      `${JSON.stringify({ private: true, type: "module", dependencies }, null, 2)}\n`,
    );
    await execFileAsync(
      "npm",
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
        env: { ...process.env, npm_config_cache: join(temporaryDirectory, "npm-cache") },
        maxBuffer: 1_000_000,
      },
    );

    const installedProgram = join(
      temporaryDirectory,
      "node_modules/@example/sytui-pty-smoke/dist/program.js",
    );
    if (nodePty === null) throw new Error("packed PTY smoke requires node-pty");
    await assertPackedPtyConsumer(temporaryDirectory, installedProgram, process.execPath, "Node");

    const program = await readFile(
      join(temporaryDirectory, "node_modules/@example/sytui-pty-smoke/dist/program.js"),
      "utf8",
    );
    assert.match(program, /from "sytui"/u);
    assert.match(program, /from "sytui[/]ui"/u);
    assert.doesNotMatch(program, /from "@sytui[/]/u);

    const probe = `
      import { createApp, createAppSource } from "sytui";
      import { Text } from "sytui/ui";

      const source = createAppSource({
        initialState: "ready",
        render: (state) => Text({ text: "sytui pty smoke " + state }),
      });
      const element = source.render(source.getSnapshot());
      if (element.kind !== "text" || element.props.text !== "sytui pty smoke ready") {
        throw new Error("packed public source did not render through sytui/ui");
      }
      if (typeof createApp !== "function") throw new Error("packed createApp is not callable");
    `;
    const probePath = join(temporaryDirectory, "probe.mjs");
    await writeFile(probePath, probe);
    await execFileAsync(process.execPath, [probePath], {
      cwd: temporaryDirectory,
      maxBuffer: 1_000_000,
    });
    await assertPackedNativeArtifactFailure(temporaryDirectory, process.execPath, "Node");
    if (commandAvailable("bun")) {
      await assertPackedNativeArtifactFailure(temporaryDirectory, "bun", "Bun");
    }
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
  process.stdout.write("sytui: PTY packed public consumer passed\n");
}

async function assertPackedPtyConsumer(temporaryDirectory, installedProgram, runtime, runtimeName) {
  const output = await runPackedPty(temporaryDirectory, installedProgram, runtime);
  const visible = stripTerminalBytes(output);
  assert.match(visible, /sytui pty smoke/u, `${runtimeName} packed app did not render`);
  assert.match(visible, /viewport 80x24/u, `${runtimeName} packed app missed its first frame`);
  assert.match(visible, /viewport 40x8/u, `${runtimeName} packed app missed its resize`);
  assert.ok(
    (visible.match(/enter/gu)?.length ?? 0) >= 2,
    `${runtimeName} packed app did not receive input`,
  );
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

async function runPackedPty(temporaryDirectory, installedProgram, runtime) {
  const command = [
    `before=$(stty -g)`,
    `${shellWord(runtime)} ${shellWord(installedProgram)}`,
    `status=$?`,
    `after=$(stty -g)`,
    `if [ "$before" = "$after" ]; then printf 'SYTUI_PACKED_RAW_RESTORED:yes\\n'; else printf 'SYTUI_PACKED_RAW_RESTORED:no\\n'; fi`,
    `exit "$status"`,
  ].join("; ");
  return new Promise((resolvePromise, reject) => {
    const terminal = nodePty.spawn("sh", ["-c", command], {
      cols: 80,
      cwd: temporaryDirectory,
      env: { ...process.env, TERM: "xterm-256color" },
      name: "xterm-256color",
      rows: 24,
    });
    let output = "";
    let phase = "first-frame";
    let settled = false;
    let inputTimer;
    let exitTimer;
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
      if (inputTimer !== undefined) clearTimeout(inputTimer);
      if (exitTimer !== undefined) clearTimeout(exitTimer);
      if (error !== null) reject(error);
      else resolvePromise(value);
    };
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
        }, 25);
      } else if (phase === "input" && (visible.match(/enter/gu)?.length ?? 0) >= 2) {
        phase = "exit";
        exitTimer = setTimeout(() => {
          exitTimer = undefined;
          if (!settled && phase === "exit") terminal.write("q");
        }, 25);
      }
    });
    terminal.onExit(({ exitCode, signal }) => {
      setTimeout(() => {
        if (exitCode !== 0 || signal !== 0) {
          settle(
            new Error(
              `packed ${runtime} PTY exited with code ${String(exitCode)} signal ${String(signal)}: ${stripTerminalBytes(output)}`,
            ),
          );
          return;
        }
        if (phase !== "exit") {
          settle(
            new Error(`packed ${runtime} PTY did not complete first-frame, resize, and input`),
          );
          return;
        }
        settle(null, output);
      }, 10);
    });
  });
}

function assertRawModesRestored(output, runtimeName) {
  assert.match(
    output,
    /SYTUI_PACKED_RAW_RESTORED:yes(?:\r?\n|$)/u,
    `${runtimeName} packed app did not restore raw terminal modes`,
  );
}

async function assertPackedNativeArtifactFailure(temporaryDirectory, runtime, runtimeName) {
  const resolved = await execFileAsync(
    runtime,
    [
      "--input-type=module",
      "-e",
      'import { resolveNativeArtifactPath } from "@sytui/host-node"; process.stdout.write(resolveNativeArtifactPath());',
    ],
    { cwd: temporaryDirectory, maxBuffer: 1_000_000 },
  );
  const artifactPath = resolved.stdout.trim();
  if (artifactPath.length === 0) {
    throw new Error("packed native loader returned no artifact path");
  }
  const original = await readFile(artifactPath);
  try {
    await rm(artifactPath);
    await expectPackedNativeFacadeFailure(
      temporaryDirectory,
      runtime,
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
      runtime,
      runtimeName,
      "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED",
      "native artifact integrity verification failed",
      "discard the incomplete artifact and install or build a fresh package",
    );
  } finally {
    await writeFile(artifactPath, original);
  }
}

async function expectPackedNativeFacadeFailure(
  temporaryDirectory,
  runtime,
  runtimeName,
  code,
  message,
  remedy,
) {
  const probePath = join(temporaryDirectory, `native-failure-${runtimeName.toLowerCase()}.mjs`);
  await writeFile(probePath, packedNativeFailureProbe());
  const result = await execFileAsync(runtime, [probePath], {
    cwd: temporaryDirectory,
    maxBuffer: 1_000_000,
  });
  assert.equal(result.stderr, "", `${runtimeName} public failure probe wrote raw diagnostics`);
  const records = JSON.parse(result.stdout);
  assert.equal(Array.isArray(records), true, `${runtimeName} failure probe returned no records`);
  assert.equal(records.length, 2, `${runtimeName} failure probe did not exercise both facades`);
  for (const [index, record] of records.entries()) {
    assert.equal(record.facade, index === 0 ? "createApp" : "runApp");
    const failures = flattenPublicFailures(record.failure);
    assert.ok(failures.length > 0, `${runtimeName} ${record.facade} returned no public failures`);
    for (const failure of failures) {
      assert.deepEqual(failure, {
        code,
        message,
        remedy,
        redacted: true,
        cause: `expected ${message === "the selected native artifact is missing" ? "a manifest-declared native artifact" : "an authenticated native artifact"}; received ${message}`,
      });
    }
  }
  assert.doesNotMatch(
    JSON.stringify(records),
    /artifact(?:Path|_path)|(?:file:)?[\\/]((?:private|tmp|node_modules))[\\/]/iu,
    `${runtimeName} public failure probe exposed an artifact path`,
  );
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

function packedNativeFailureProbe() {
  return `import { createApp, createAppSource, runApp } from "sytui";
import { Text } from "sytui/ui";

function options() {
  const source = createAppSource({
    initialState: "ready",
    render: (state) => Text({ text: "sytui public failure " + state }),
  });
  return { source };
}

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
const app = createApp(options());
let appStarted = false;
try {
  await app.start();
  appStarted = true;
} catch (error) {
  failures.push({ facade: "createApp", failure: publicFailure(error) });
}
if (appStarted) {
  await app.close();
  throw new Error("createApp unexpectedly accepted the native artifact");
}

try {
  await runApp(options());
  throw new Error("runApp unexpectedly accepted the native artifact");
} catch (error) {
  failures.push({ facade: "runApp", failure: publicFailure(error) });
}
process.stdout.write(JSON.stringify(failures));
`;
}

function commandAvailable(command) {
  const result = spawnSync(command, ["--version"], { stdio: "ignore" });
  return result.error === undefined && result.status === 0;
}

function stripTerminalBytes(value) {
  return value.replaceAll(ANSI_CSI, "").replaceAll("\r", "");
}

function ambientRoute() {
  if (typeof process.env.TMUX === "string" && process.env.TMUX.length > 0) return "tmux";
  if (typeof process.env.ZELLIJ === "string" && process.env.ZELLIJ.length > 0) return "zellij";
  if (typeof process.env.STY === "string" && process.env.STY.length > 0) return "screen";
  if (typeof process.env.SSH_TTY === "string" && process.env.SSH_TTY.length > 0) return "ssh";
  return null;
}

async function loadNodePty() {
  if (process.platform === "win32") return null;
  try {
    return await import("node-pty");
  } catch {
    return null;
  }
}

function shellWord(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

await main();
