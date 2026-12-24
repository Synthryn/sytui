#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertPreparedOutputs, PREPARED_OUTPUTS_ENV } from "./prepared-output.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Reports, once per run, that the tests are about to load a development native module. */
function announceDevelopmentModule(packageDirectory) {
  const natives = resolve(packageDirectory, "dist/native");
  const marked =
    existsSync(natives) &&
    readdirSync(natives).some(
      (name) =>
        name.endsWith(".json") &&
        JSON.parse(readFileSync(resolve(natives, name), "utf8")).development === true,
    );
  if (marked) {
    process.stdout.write(
      "prepared package tests: using the development native module as built; rebuild it after Rust changes\n",
    );
  }
  return marked;
}

function runPnpm(args, cwd, env = process.env) {
  const result = spawnSync(process.platform === "win32" ? "pnpm.cmd" : "pnpm", args, {
    cwd,
    env,
    shell: process.platform === "win32",
    stdio: "inherit",
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/**
 * The `pnpm` commands a root script chains with `&&`. Running them from here, rather than through
 * `pnpm run <script>`, drops one pnpm process tree (about 25 tasks) that would otherwise stay alive
 * above the test runner inside a container with a tight process limit.
 */
function rootScriptCommands(root, script) {
  const { scripts } = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  const body = scripts?.[script];
  if (typeof body !== "string") throw new Error(`root script ${script} is missing`);
  return body.split(" && ").map((command) => {
    const [program, ...args] = command.split(" ");
    if (program !== "pnpm") throw new Error(`root script ${script} may only chain pnpm commands`);
    return args;
  });
}

/** Verifies prepared outputs before and after the root test script runs. */
export function runRootTests(script = "test", { root = ROOT, run = runPnpm } = {}) {
  assertPreparedOutputs(root);
  announceDevelopmentModule(resolve(root, "packages/sytui"));
  const env = { ...process.env, [PREPARED_OUTPUTS_ENV]: "1" };
  for (const args of rootScriptCommands(root, script)) run(args, root, env);
  assertPreparedOutputs(root);
}

function preparePackageTest() {
  if (process.env[PREPARED_OUTPUTS_ENV] === "1") {
    assertPreparedOutputs(ROOT);
    return;
  }
  const packageDirectory = resolve(process.cwd());
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(resolve(packageDirectory, "package.json"), "utf8"));
  } catch (error) {
    throw new Error("package test build cannot read its package manifest", { cause: error });
  }
  if (typeof manifest.scripts?.build !== "string") {
    throw new Error(`package test build is missing for ${String(manifest.name)}`);
  }
  // A full build would replace a development module, or refuse the uncommitted edits behind it.
  const script = announceDevelopmentModule(packageDirectory) ? "build:typescript" : "build";
  runPnpm(["run", script], packageDirectory);
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    const rootScript = /^--root(?:=(test:ci-unit:packages|test:ci-pty))?$/u.exec(
      process.argv[2] ?? "",
    );
    if (process.argv.length === 3 && rootScript !== null) {
      runRootTests(rootScript[1]);
    } else if (process.argv.length === 2) {
      preparePackageTest();
    } else {
      throw new Error("prepared package test runner received unsupported options");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`prepared package tests: ${message}\n`);
    process.exitCode = 1;
  }
}
