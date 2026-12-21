#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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

  let packageRoot;
  let realOutputDirectory;
  try {
    packageRoot = realpathSync(directory);
    realOutputDirectory = realpathSync(outputDirectory);
  } catch (error) {
    throw new Error(`package output directory cannot be resolved: ${outputDirectory}`, {
      cause: error,
    });
  }
  if (
    realOutputDirectory !== packageRoot &&
    !realOutputDirectory.startsWith(`${packageRoot}${sep}`)
  ) {
    throw new Error(`package output directory is outside its package: ${outputDirectory}`);
  }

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
      let realNativeDirectory;
      try {
        realNativeDirectory = realpathSync(entryPath);
      } catch (error) {
        throw new Error(`package native output cannot be resolved: ${entryPath}`, {
          cause: error,
        });
      }
      if (
        realNativeDirectory !== packageRoot &&
        !realNativeDirectory.startsWith(`${packageRoot}${sep}`)
      ) {
        throw new Error(`package native output is outside its package: ${entryPath}`);
      }
      continue;
    }
    if (entry.isSymbolicLink()) {
      throw new Error(`package output entry must not be a symlink: ${entryPath}`);
    }
    if (!entry.isDirectory() && !entry.isFile()) {
      throw new Error(`package output entry is not a file or directory: ${entryPath}`);
    }
    if (entry.isDirectory()) {
      let realEntryPath;
      try {
        realEntryPath = realpathSync(entryPath);
      } catch (error) {
        throw new Error(`package output entry cannot be resolved: ${entryPath}`, {
          cause: error,
        });
      }
      if (realEntryPath !== packageRoot && !realEntryPath.startsWith(`${packageRoot}${sep}`)) {
        throw new Error(`package output entry is outside its package: ${entryPath}`);
      }
      removals.push({ path: realEntryPath, recursive: true });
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
      const packageScript = script;
      const command = packageInfo.scripts?.[packageScript];
      if (typeof command !== "string" || command.trim().length === 0) {
        throw new Error(`package ${name} has an invalid script ${packageScript}`);
      }
      return Object.freeze({
        pnpm,
        root,
        directory: packageInfo.directory,
        name,
        script: packageScript,
        command,
      });
    }),
  );
  // Admission rejects by throwing; synchronous return values are ignored.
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

/** Fingerprints inputs before the build and records outputs after it, so edits during a build fail. */
export function buildAndRecordPackages({
  root = ROOT,
  execute = runPackageBuild,
  stage = stageNativePackages,
} = {}) {
  // The notice copies are build inputs: make them before fingerprinting, or a fresh checkout's first build changes its own inputs.
  syncPackageNotices(root);
  const preparedInputs = capturePreparedInputs(root);
  buildPackages({ root, execute });
  stage(root);
  recordPreparedOutputs(root, preparedInputs);
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    if (process.argv.length > 2) throw new Error("package build script does not accept options");
    buildAndRecordPackages();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`build: ${message}\n`);
    process.exitCode = 1;
  }
}
