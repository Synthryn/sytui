import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const exampleDirectory = dirname(dirname(fileURLToPath(import.meta.url)));
const repositoryDirectory = resolve(exampleDirectory, "../..");
const ANSI_CSI = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-?]*[ -/]*[@-~]`, "gu");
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

async function runWithEof(command, arguments_, options) {
  const child = spawn(command, arguments_, {
    ...options,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  child.stdin.end();
  const timeout = setTimeout(() => child.kill("SIGTERM"), 10_000);
  const result = await new Promise((resolvePromise, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => {
      clearTimeout(timeout);
      resolvePromise({ code, signal });
    });
  });
  if (result.code !== 0) {
    throw new Error(
      `${command} exited with ${result.code ?? result.signal}: ${stderr || "no stderr"}`,
    );
  }
  return { stderr, stdout };
}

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
    const started = await runWithEof(process.execPath, [installedProgram, "--eof"], {
      cwd: temporaryDirectory,
    });
    if (!stripTerminalBytes(started.stdout).includes("sytui pty smoke")) {
      throw new Error("packed PTY consumer did not render through its installed app");
    }
    if (process.versions.bun === undefined && commandAvailable("bun")) {
      const bunStarted = await runWithEof("bun", [installedProgram, "--eof"], {
        cwd: temporaryDirectory,
      });
      if (!stripTerminalBytes(bunStarted.stdout).includes("sytui pty smoke")) {
        throw new Error("packed PTY consumer did not render through its installed Bun app");
      }
    }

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
    await assertPackedNativeArtifactFailure(temporaryDirectory);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
  process.stdout.write("sytui: PTY packed public consumer passed\n");
}

async function assertPackedNativeArtifactFailure(temporaryDirectory) {
  const resolved = await execFileAsync(
    process.execPath,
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
    await expectPackedNativeLoaderFailure(
      temporaryDirectory,
      "SYTUI_NATIVE_ARTIFACT_MISSING",
      "rebuild or install a package containing this cell",
    );

    const corrupted = Buffer.from(original);
    corrupted[0] = (corrupted[0] ?? 0) ^ 0xff;
    await writeFile(artifactPath, corrupted);
    await expectPackedNativeLoaderFailure(
      temporaryDirectory,
      "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED",
      "reinstall the package",
    );
  } finally {
    await writeFile(artifactPath, original);
  }
}

async function expectPackedNativeLoaderFailure(temporaryDirectory, code, remedy) {
  let failure;
  try {
    await execFileAsync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'import { createNativeSession } from "@sytui/host-node"; createNativeSession();',
      ],
      { cwd: temporaryDirectory, maxBuffer: 1_000_000 },
    );
  } catch (error) {
    failure = error;
  }
  if (failure === undefined) {
    throw new Error(`packed native loader unexpectedly accepted ${code}`);
  }
  const details =
    failure instanceof Error
      ? `${failure.message}\n${failure.stdout ?? ""}\n${failure.stderr ?? ""}`
      : typeof failure === "string"
        ? failure
        : (JSON.stringify(failure) ?? "unknown native loader failure");
  if (!details.includes(code) || !details.includes(remedy)) {
    throw new Error(`packed native loader returned an unexpected ${code} failure: ${details}`);
  }
}

function commandAvailable(command) {
  const result = spawnSync(command, ["--version"], { stdio: "ignore" });
  return result.error === undefined && result.status === 0;
}

function stripTerminalBytes(value) {
  return value.replaceAll(ANSI_CSI, "").replaceAll("\r", "");
}

await main();
