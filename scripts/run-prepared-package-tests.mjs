#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertPreparedOutputs } from "./prepared-output.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const USE_PREPARED_OUTPUTS = "SYTUI_USE_PREPARED_OUTPUTS";

function runNpm(args, cwd, env = process.env) {
  const result = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", args, {
    cwd,
    env,
    shell: process.platform === "win32",
    stdio: "inherit",
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function runRootTests() {
  assertPreparedOutputs(ROOT);
  runNpm(["run", "test"], ROOT, { ...process.env, [USE_PREPARED_OUTPUTS]: "1" });
}

function preparePackageTest() {
  if (process.env[USE_PREPARED_OUTPUTS] === "1") {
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
  runNpm(["run", "build"], packageDirectory);
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    if (process.argv.length === 3 && process.argv[2] === "--root") {
      runRootTests();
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
