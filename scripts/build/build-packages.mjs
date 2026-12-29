#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertBuildRequirements } from "./build-requirements.mjs";
import { stageNativePackages, syncPackageNotices } from "./native-packages.mjs";
import { capturePreparedInputs, recordPreparedOutputs } from "../check/prepared-output.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function readPackages(root) {
  const packagesRoot = join(root, "packages");
  const packages = new Map();
  if (!existsSync(packagesRoot)) return packages;
  for (const entry of readdirSync(packagesRoot, { withFileTypes: true }).toSorted((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    if (!entry.isDirectory()) continue;
    const directory = join(packagesRoot, entry.name);
    const packageJsonPath = join(directory, "package.json");
    if (!existsSync(packageJsonPath)) {
      throw new Error(`package directory is missing a manifest: ${packageJsonPath}`);
    }
    const manifest = JSON.parse(readFileSync(packageJsonPath, "utf8"));
    if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
      throw new Error(`package manifest is invalid: ${packageJsonPath}`);
    }
    const name = manifest.name;
    if (typeof name !== "string" || name.length === 0) {
      throw new Error(`package manifest has an invalid name: ${packageJsonPath}`);
    }
    if (packages.has(name)) {
      throw new Error(`package manifest name is duplicated: ${name}`);
    }
    packages.set(name, {
      name,
      directory,
      scripts: manifest.scripts ?? {},
    });
  }
  return packages;
}

function runPackageBuild({ pnpm, root, directory, script }) {
  const result = spawnSync(pnpm, ["--dir", directory, "run", script], {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function realPathInPackage(packageRoot, path, label) {
  let realPath;
  try {
    realPath = realpathSync(path);
  } catch (error) {
    throw new Error(`${label} cannot be resolved: ${path}`, { cause: error });
  }
  if (realPath !== packageRoot && !realPath.startsWith(`${packageRoot}${sep}`)) {
    throw new Error(`${label} is outside its package: ${path}`);
  }
  return realPath;
}

function cleanTypeScriptOutput({ directory, name }) {
  const outputDirectory = join(directory, "dist");
  let outputMetadata;
  try {
    outputMetadata = lstatSync(outputDirectory);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw new Error(`package output directory cannot be inspected: ${outputDirectory}`, {
      cause: error,
    });
  }
  if (outputMetadata.isSymbolicLink() || !outputMetadata.isDirectory()) {
    throw new Error(`package output directory must be a real directory: ${outputDirectory}`);
  }

  const packageRoot = realpathSync(directory);
  const realOutputDirectory = realPathInPackage(
    packageRoot,
    outputDirectory,
    "package output directory",
  );

  if (name !== "@synthryn/sytui") {
    rmSync(realOutputDirectory, { force: true, recursive: true });
    return;
  }

  const removals = [];
  for (const entry of readdirSync(realOutputDirectory, { withFileTypes: true })) {
    const entryPath = join(realOutputDirectory, entry.name);
    if (entry.name === "native") {
      if (entry.isSymbolicLink() || !entry.isDirectory()) {
        throw new Error(`package native output must be a real directory: ${entryPath}`);
      }
      realPathInPackage(packageRoot, entryPath, "package native output");
      continue;
    }
    if (entry.isSymbolicLink()) {
      throw new Error(`package output entry must not be a symlink: ${entryPath}`);
    }
    if (!entry.isDirectory() && !entry.isFile()) {
      throw new Error(`package output entry is not a file or directory: ${entryPath}`);
    }
    if (entry.isDirectory()) {
      const path = realPathInPackage(packageRoot, entryPath, "package output entry");
      removals.push({ path, recursive: true });
      continue;
    }
    removals.push({ path: entryPath, recursive: false });
  }
  for (const { path, recursive } of removals) {
    rmSync(path, recursive ? { force: true, recursive: true } : { force: true });
  }
}

function cleanWorkspaceTypeScriptOutputs(root, packages) {
  for (const packageInfo of packages.values()) cleanTypeScriptOutput(packageInfo);

  const directory = join(root, "showcase");
  if (!existsSync(join(directory, "package.json"))) return;
  cleanTypeScriptOutput({ directory, name: "showcase" });
}

export function buildPackages({
  root = ROOT,
  script = "build",
  execute = runPackageBuild,
  admit = () => {},
} = {}) {
  if (typeof script !== "string" || script.length === 0) {
    throw new Error("package build script is missing");
  }
  const packages = readPackages(root);
  const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const plan = Object.freeze(
    [...packages.values()].map((packageInfo) => {
      const { name } = packageInfo;
      const command = packageInfo.scripts[script];
      if (typeof command !== "string" || command.trim().length === 0) {
        throw new Error(`package ${name} has an invalid script ${script}`);
      }
      return Object.freeze({
        pnpm,
        root,
        directory: packageInfo.directory,
        name,
        script,
        command,
      });
    }),
  );
  // Admission rejects by throwing; a promise would let cleanup run before the verdict.
  const admission = admit(plan);
  if (
    admission !== null &&
    (typeof admission === "object" || typeof admission === "function") &&
    typeof admission.then === "function"
  ) {
    throw new Error("package build admission must be synchronous");
  }

  if (script === "build" || script === "build:typescript") {
    cleanWorkspaceTypeScriptOutputs(root, packages);
  }

  syncPackageNotices(root);

  for (const { pnpm: planPnpm, root: planRoot, directory, name, script: packageScript } of plan) {
    process.stdout.write(`build: ${name}\n`);
    execute({ pnpm: planPnpm, root: planRoot, directory, name, script: packageScript });
  }

  process.stdout.write("build: all packages complete\n");
}

// A bundled face linked in twice grows the library by megabytes without changing what it does.
export function assertFontsEmbeddedOnce(root = ROOT) {
  const addonPath = join(root, "packages/sytui/dist/native/addon.node");
  const fonts = join(root, "crates/sytui-engine-text/assets/fonts");
  if (!existsSync(addonPath) || !existsSync(fonts)) return;
  const addon = readFileSync(addonPath);
  for (const name of readdirSync(fonts).filter((file) => /\.[ot]tf$/u.test(file))) {
    const font = readFileSync(join(fonts, name));
    const first = addon.indexOf(font);
    if (first !== -1 && addon.indexOf(font, first + font.length) !== -1) {
      throw new Error(`the native library embeds ${name} more than once: ${addonPath}`);
    }
  }
}

// Inputs are fingerprinted before the build and compared after it, so edits during a build fail.
export function buildAndRecordPackages({
  root = ROOT,
  execute = runPackageBuild,
  stage = stageNativePackages,
} = {}) {
  // Notice copies are build inputs: without them first, a fresh checkout's build changes its inputs.
  syncPackageNotices(root);
  const preparedInputs = capturePreparedInputs(root);
  buildPackages({ root, execute });
  assertFontsEmbeddedOnce(root);
  stage(root);
  recordPreparedOutputs(root, preparedInputs);
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    if (process.argv.length > 2) throw new Error("package build script does not accept options");
    assertBuildRequirements({ root: ROOT });
    buildAndRecordPackages();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`build: ${message}\n`);
    process.exitCode = 1;
  }
}
