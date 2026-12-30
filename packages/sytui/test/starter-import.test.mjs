import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { externalPackageDirectories } from "../scripts/pack-registry.mjs";
import test, { after } from "node:test";
import {
  assertPreparedOutputs,
  PREPARED_OUTPUTS_ENV,
} from "../../../scripts/check/prepared-output.mjs";

const execFileAsync = promisify(execFile);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(packageRoot, "../..");
const localRuntimePackages = Object.freeze(["@synthryn/sytui"]);
const directoryName = (name) => name.replace("@synthryn/", "");
const toolPackages = Object.freeze([
  "typescript",
  "@types/node",
  "@types/react",
  "esbuild",
  "oxc-transform",
  "oxlint",
  "react-refresh",
]);
const bunAvailable = commandAvailable("bun");
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const packedTestOptions = Object.freeze({
  concurrency: true,
});
const bunTestOptions = bunAvailable
  ? packedTestOptions
  : Object.freeze({
      ...packedTestOptions,
      skip: "Bun is not installed in this runtime cell",
    });
const ANSI_CSI = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-?]*[ -/]*[@-~]`, "gu");
let packedArtifactsPromise;
let packedArtifactsRoot;
let localBuild;
const buildLocalRuntimePackagesOnce = (context) =>
  (localBuild ??= buildLocalRuntimePackages(context));

after(async () => {
  const root = packedArtifactsRoot;
  packedArtifactsRoot = undefined;
  if (root === undefined) return;
  await rm(root, { force: true, recursive: true });
});

const setupDiagnostics = Object.freeze({
  diagnostic(message) {
    process.stderr.write(`# ${message}\n`);
  },
});
await runPackedPhase(setupDiagnostics, "package build setup", () =>
  buildLocalRuntimePackagesOnce(setupDiagnostics),
);

// A `node --test` started from inside a test would report to this run and exit 0 whatever fails.
delete process.env.NODE_TEST_CONTEXT;

async function assertStarterRenderAtColumns(app, columns) {
  const { createElement } = await import("react");
  const { render } = await import("@synthryn/sytui/testing");
  const { frame, getByRole, unmount } = await render(createElement(app.StarterApp), {
    columns,
    rows: 24,
    tailwind: { theme: app.STARTER_THEME },
  });
  try {
    assert.ok(getByRole("textbox", { name: "task name input" }));
    assert.match(frame(), columns >= 80 ? /sytui \/ starter/u : /left\/right tabs/u);
  } finally {
    await unmount();
  }
}

async function assertStarterRuns(app) {
  const { createElement } = await import("react");
  const { run } = await import("@synthryn/sytui");
  const { PassThrough } = await import("node:stream");
  const input = new PassThrough();
  const output = new PassThrough();
  let painted = "";
  output.on("data", (chunk) => {
    painted += chunk;
  });
  const handle = run(createElement(app.StarterApp), {
    tailwind: { theme: app.STARTER_THEME },
    advanced: {
      input,
      inputOwnership: "owned",
      interrupts: { enabled: false },
      output,
      rawMode: false,
      environment: {
        dimensions: { columns: 80, rows: 24 },
        inputIsTTY: false,
        outputIsTTY: false,
      },
    },
  });
  // Without a terminal, the last frame is printed once, when the app exits.
  handle.exit();
  await handle.waitUntilExit();
  assert.match(painted, /sytui \/ starter/u, "the starter did not paint through run()");
  // A pipe is colorless by design: the brand color is a theme token a TTY applies, so assert the token.
  assert.match(app.STARTER_THEME, /--color-primary: #56d6c9/u);
}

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
  const result = await new Promise((_resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => {
      _resolve({ code, signal });
    });
  });
  assert.equal(result.code, 0, `${command} exited with ${result.code ?? result.signal}: ${stderr}`);
  return { stderr, stdout };
}

test("compiled starter subpath exports the deterministic generator", async () => {
  const starter = await import("@synthryn/sytui/starter");
  assert.equal(typeof starter.generateSytuiStarter, "function");
  assert.equal(starter.createSytuiStarter, starter.generateSytuiStarter);

  const root = await mkdtemp(join(tmpdir(), "sytui-starter-import-"));
  try {
    const destination = join(root, "generated");
    const result = starter.generateSytuiStarter({
      directory: destination,
      name: "generated-app",
    });
    assert.equal(result.packageName, "generated-app");
    assert.equal(
      (await readFile(join(destination, "src", "main.tsx"), "utf8")).includes("run(<StarterApp />"),
      true,
    );
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("compiled sytui starter command creates an app without installing anything", async () => {
  const root = await mkdtemp(join(tmpdir(), "sytui-starter-cli-"));
  try {
    const destination = join(root, "cli-app");
    const { stdout } = await execFileAsync(process.execPath, [
      join(packageRoot, "dist", "cli.js"),
      "starter",
      destination,
      "--name",
      "cli-app",
    ]);
    assert.match(stdout, /sytui starter: created cli-app/u);
    const manifest = JSON.parse(await readFile(join(destination, "package.json"), "utf8"));
    assert.equal(manifest.name, "cli-app");
    assert.equal(manifest.private, true);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("compiled sytui starter command exposes successful help and version", async () => {
  const help = await execFileAsync(process.execPath, [
    join(packageRoot, "dist", "cli.js"),
    "--help",
  ]);
  assert.match(help.stdout, /usage: sytui starter/u);
  const version = await execFileAsync(process.execPath, [
    join(packageRoot, "dist", "cli.js"),
    "--version",
  ]);
  const manifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
  assert.equal(version.stdout.trim(), manifest.version);
});

test("generated app builds and imports in a clean temporary directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "sytui-starter-build-"));
  try {
    const destination = join(root, "generated-app");
    const starter = await import("@synthryn/sytui/starter");
    starter.generateSytuiStarter({
      directory: destination,
      name: "generated-app",
    });
    await linkLocalRuntimePackages(destination);

    await execFileAsync(
      process.execPath,
      [resolve(repositoryRoot, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json"],
      {
        cwd: destination,
        maxBuffer: 1_000_000,
      },
    );
    await execFileAsync(process.execPath, ["--test", "dist/app.test.js"], {
      cwd: destination,
      maxBuffer: 1_000_000,
    });
    const components = await import(pathToFileURL(join(destination, "dist", "app.js")).href);
    // `sytui dev` keeps state over a save only of a file that exports nothing but components.
    assert.deepEqual(Object.keys(components), ["StarterApp"]);
    const app = {
      ...components,
      ...(await import(pathToFileURL(join(destination, "dist", "theme.js")).href)),
    };
    await assertStarterRenderAtColumns(app, 20);
    await assertStarterRenderAtColumns(app, 120);
    await assertStarterRuns(app);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test(
  "generated app follows the documented offline packed-package runbook",
  packedTestOptions,
  async (context) => {
    const root = await mkdtemp(join(tmpdir(), "sytui-starter-packed-"));
    const cacheDirectory = join(root, "npm-cache");
    await mkdir(cacheDirectory);
    try {
      const destination = join(root, "packed-app");
      const starter = await import("@synthryn/sytui/starter");
      starter.generateSytuiStarter({
        directory: destination,
        name: "packed-app",
      });

      const { archives } = await runPackedPhase(context, "archive creation", () =>
        getPackedArtifacts(context),
      );
      await runPackedPhase(context, "offline install", () =>
        execFileAsync(
          npmCommand,
          [
            "install",
            "--offline",
            "--cache",
            cacheDirectory,
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--package-lock=false",
            "--no-save",
            ...archives,
          ],
          {
            cwd: destination,
            maxBuffer: 1_000_000,
          },
        ),
      );
      await runPackedPhase(context, "app check", () =>
        execFileAsync(
          npmCommand,
          ["--offline", "--cache", cacheDirectory, "run", "check", "--silent"],
          {
            cwd: destination,
            maxBuffer: 1_000_000,
          },
        ),
      );
      const started = await runPackedPhase(context, "start", () =>
        runWithEof(
          npmCommand,
          ["--offline", "--cache", cacheDirectory, "run", "start", "--silent"],
          { cwd: destination, signal: context.signal },
        ),
      );
      assert.match(stripTerminalBytes(started.stdout), /sytui \/ starter/u);
      await assertPackedNativeArtifactFailure(destination, process.execPath, "Node");
      await assertPackedCounter(destination, context.signal);
      assert.equal(existsSync(join(destination, "dist", "app.js")), true);
      assert.equal(existsSync(join(destination, "dist", "main.js")), true);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  },
);

async function assertPackedCounter(destination, signal) {
  const script = join(destination, "counter.mjs");
  await writeFile(
    script,
    String.raw`import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { createElement, useEffect, useState } from "react";
import { run } from "@synthryn/sytui";

let committed = -1;
function Counter() {
  const [count, setCount] = useState(0);
  useEffect(() => { committed = count; }, [count]);
  return createElement("view", { onPress: () => setCount((value) => value + 1) },
    createElement("text", null, "count " + count));
}

const input = new PassThrough();
const output = new PassThrough();
let painted = "";
output.on("data", (chunk) => { painted += chunk.toString(); });
const handle = run(createElement(Counter), {
  advanced: {
    input, output, inputOwnership: "owned", rawMode: false,
    interrupts: { enabled: false },
    environment: {
      dimensions: { columns: 40, rows: 8 },
      inputIsTTY: false, outputIsTTY: false,
    },
  },
});
async function waitForCount(count) {
  while (committed !== count) await setImmediate();
}
try {
  await waitForCount(0);
  input.write("\r");
  await waitForCount(1);
  input.write("\r");
  await waitForCount(2);
} finally {
  handle.exit();
  const receipt = await handle.waitUntilExit();
  assert.equal(receipt.outcome, "closed");
  assert.ok(receipt.framesWritten > 0);
  // Without a terminal, only the last frame is printed, when the app exits.
  assert.equal(painted.trim(), "count 2");
}
`,
  );
  await execFileAsync(process.execPath, [script], {
    cwd: destination,
    signal,
    maxBuffer: 1_000_000,
  });
}

async function runPackedPhase(context, name, operation) {
  context?.diagnostic(`packed starter ${name}: started`);
  const started = performance.now();
  try {
    return await operation();
  } finally {
    context?.diagnostic(`packed starter ${name}: ${Math.round(performance.now() - started)}ms`);
  }
}

test("generated app runs under Bun from packed archives", bunTestOptions, async () => {
  const root = await mkdtemp(join(tmpdir(), "sytui-starter-bun-"));
  const cacheDirectory = join(root, "npm-cache");
  await mkdir(cacheDirectory);
  try {
    const destination = join(root, "packed-bun-app");
    const starter = await import("@synthryn/sytui/starter");
    starter.generateSytuiStarter({
      directory: destination,
      name: "packed-bun-app",
    });
    const { archives } = await getPackedArtifacts();
    await execFileAsync(
      npmCommand,
      [
        "install",
        "--offline",
        "--cache",
        cacheDirectory,
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--package-lock=false",
        "--no-save",
        ...archives,
      ],
      { cwd: destination, maxBuffer: 1_000_000 },
    );
    await execFileAsync("bun", ["run", "test:bun", "--silent"], {
      cwd: destination,
      maxBuffer: 1_000_000,
    });
    const started = await runWithEof("bun", ["run", "start:bun", "--silent"], {
      cwd: destination,
    });
    assert.match(stripTerminalBytes(started.stdout), /sytui \/ starter/u);
    await assertPackedNativeArtifactFailure(destination, "bun", "Bun");
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

/** The packed package ships no loader module, so the current cell is read from its native manifest. */
function installedNativeArtifactPath(destination) {
  const installed = join(destination, "node_modules", "@synthryn/sytui");
  const manifest = JSON.parse(
    readFileSync(join(installed, "dist", "native", "manifest.json"), "utf8"),
  );
  const cell = manifest.cells
    .filter((candidate) => candidate.os === process.platform && candidate.arch === process.arch)
    .find((candidate) => existsSync(join(installed, candidate.artifact)));
  assert.ok(cell, "packed package declares no native artifact for this platform");
  return join(installed, cell.artifact);
}

async function assertPackedNativeArtifactFailure(destination, runtime, runtimeName) {
  const artifactPath = installedNativeArtifactPath(destination);
  const original = await readFile(artifactPath);
  try {
    await rm(artifactPath);
    await expectPackedNativeFacadeFailure(
      destination,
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
      destination,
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
  destination,
  runtime,
  runtimeName,
  code,
  message,
  remedy,
) {
  const probePath = join(destination, `native-failure-${runtimeName.toLowerCase()}.mjs`);
  await writeFile(probePath, packedNativeFailureProbe());
  const result = await execFileAsync(runtime, [probePath], {
    cwd: destination,
    maxBuffer: 1_000_000,
  });
  assert.equal(result.stderr, "", `${runtimeName} public failure probe wrote raw diagnostics`);
  const records = JSON.parse(result.stdout);
  assert.equal(Array.isArray(records), true, `${runtimeName} failure probe returned no records`);
  assert.equal(records.length, 1, `${runtimeName} failure probe did not exercise the run facade`);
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
        cause: `expected ${message === "the selected native artifact is missing" ? "a manifest-declared native artifact" : "an authenticated native artifact"}; received ${failure.message}`,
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
  return `import { createElement } from "react";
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
  await run(createElement("text", null, "sytui public failure")).waitUntilExit();
  throw new Error("run unexpectedly accepted the native artifact");
} catch (error) {
  failures.push({ facade: "run", failure: publicFailure(error) });
}
process.stdout.write(JSON.stringify(failures));
`;
}

function commandAvailable(command) {
  const result = spawnSync(command, ["--version"], { stdio: "ignore" });
  return result.error === undefined && result.status === 0;
}

async function buildLocalRuntimePackages(context) {
  if (process.env[PREPARED_OUTPUTS_ENV] === "1") {
    assertPreparedOutputs(repositoryRoot);
    context.diagnostic("using verified root package outputs");
    return;
  }
  for (const packageDirectory of localRuntimePackages) {
    await runPackedPhase(context, `package build ${packageDirectory}`, () =>
      execFileAsync(
        pnpmCommand,
        [
          "--silent",
          "--dir",
          join(repositoryRoot, "packages", directoryName(packageDirectory)),
          "run",
          "build",
        ],
        {
          cwd: repositoryRoot,
          maxBuffer: 1_000_000,
        },
      ),
    );
  }
}

async function getPackedArtifacts(context) {
  packedArtifactsPromise ??= (async () => {
    const root = await mkdtemp(join(tmpdir(), "sytui-starter-packed-shared-"));
    packedArtifactsRoot = root;
    const packDirectory = join(root, "packs");
    const cacheDirectory = join(root, "npm-cache");
    await mkdir(packDirectory);
    await mkdir(cacheDirectory);
    try {
      await buildLocalRuntimePackagesOnce(context);
      const archives = await packLocalPackages(packDirectory, cacheDirectory, context);
      return { archives };
    } catch (error) {
      await rm(root, { force: true, recursive: true });
      packedArtifactsRoot = undefined;
      throw error;
    }
  })();
  return packedArtifactsPromise;
}

async function packLocalPackages(destination, cacheDirectory, context) {
  const directories = [
    ...localRuntimePackages.map((name) => join(repositoryRoot, "packages", directoryName(name))),
    ...externalPackageDirectories([...localRuntimePackages, ...toolPackages]).values(),
  ];
  const archives = [];
  for (const directory of directories) {
    const packageDirectory = resolve(repositoryRoot, directory);
    if (!existsSync(join(packageDirectory, "package.json"))) {
      throw new Error(`missing local package for starter smoke: ${directory}`);
    }
    const result = await runPackedPhase(context, `package archive ${directory}`, () =>
      execFileAsync(
        npmCommand,
        [
          "pack",
          "--offline",
          "--ignore-scripts",
          "--pack-destination",
          destination,
          "--cache",
          cacheDirectory,
          "--json",
          "--loglevel=error",
        ],
        {
          cwd: packageDirectory,
          env: { ...process.env, COREPACK_ENABLE_STRICT: "0" },
          maxBuffer: 1_000_000,
        },
      ),
    );
    const records = JSON.parse(result.stdout);
    // npm 10 reports an array, npm 12 an object keyed by package name.
    const filename = Object.values(records)[0]?.filename;
    if (typeof filename !== "string") {
      throw new Error(`npm pack did not return an archive for ${directory}`);
    }
    archives.push(join(destination, filename));
  }
  return archives;
}

async function linkLocalRuntimePackages(destination) {
  const nodeModules = join(destination, "node_modules");
  await mkdir(nodeModules, { recursive: true });
  await mkdir(join(nodeModules, "@synthryn"), { recursive: true });
  for (const packageDirectory of localRuntimePackages) {
    await symlink(
      resolve(repositoryRoot, "packages", directoryName(packageDirectory)),
      join(nodeModules, packageDirectory),
      "dir",
    );
  }
  const installed = externalPackageDirectories(["@synthryn/sytui", "@types/node", "@types/react"]);
  for (const name of [
    "@types/node",
    "@types/react",
    "react",
    "react-reconciler",
    "scheduler",
    "csstype",
  ]) {
    const link = join(nodeModules, name);
    await mkdir(dirname(link), { recursive: true });
    await symlink(installed.get(name), link, "dir");
  }
}

function stripTerminalBytes(value) {
  return value.replaceAll(ANSI_CSI, "").replaceAll("\r", "");
}
