#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stageNativePackages } from "./native-packages.mjs";
import { capturePreparedInputs, recordPreparedOutputs } from "../check/prepared-output.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SYTUI_PACKAGE_NAME = /^@sytui\/[a-z0-9][a-z0-9._-]*$/u;
const PACKAGE_DEPENDENCY_FIELDS = Object.freeze([
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
]);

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
    if (
      typeof name !== "string" ||
      name.length === 0 ||
      (name !== "sytui" && !SYTUI_PACKAGE_NAME.test(name))
    ) {
      throw new Error(`package manifest has an invalid name: ${packageJsonPath}`);
    }
    if (packages.has(name)) {
      throw new Error(`package manifest name is duplicated: ${name}`);
    }
    const dependencies = PACKAGE_DEPENDENCY_FIELDS.flatMap((field) => {
      const value = manifest[field];
      if (value === undefined) return [];
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        throw new Error(`package manifest ${field} is invalid: ${packageJsonPath}`);
      }
      // Per-platform native packages are staged by native-packages.mjs, not built here.
      return Object.keys(value).filter((dependency) => !dependency.startsWith("@sytui/native-"));
    });
    packages.set(name, {
      name,
      directory,
      dependencies,
      scripts: manifest.scripts ?? {},
    });
  }
  return packages;
}

function buildOrder(packages) {
  const visiting = new Set();
  const visited = new Set();
  const order = [];

  function visit(name) {
    if (visited.has(name)) return;
    if (visiting.has(name)) throw new Error(`package dependency cycle at ${name}`);
    const packageInfo = packages.get(name);
    if (packageInfo === undefined) throw new Error(`missing local package ${name}`);
    visiting.add(name);
    for (const dependency of packageInfo.dependencies) {
      if (!packages.has(dependency)) {
        if (dependency === "sytui" || SYTUI_PACKAGE_NAME.test(dependency)) {
          throw new Error(`missing local package ${dependency}`);
        }
        continue;
      }
      visit(dependency);
    }
    visiting.delete(name);
    visited.add(name);
    order.push(name);
  }

  for (const name of packages.keys()) visit(name);
  return order;
}

function packageBuildScript(packageInfo, requestedScript) {
  if (
    requestedScript === "build:typescript" &&
    packageInfo.scripts?.[requestedScript] === undefined
  ) {
    return "build";
  }
  return requestedScript;
}

function runPackageBuild({ npm, root, directory, script }) {
  const result = spawnSync(npm, ["--prefix", directory, "run", script], {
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

  if (name !== "@sytui/host-node") {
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

  const examplesRoot = join(root, "examples");
  if (!existsSync(examplesRoot)) return;
  for (const entry of readdirSync(examplesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = join(examplesRoot, entry.name);
    if (!existsSync(join(directory, "package.json"))) continue;
    cleanTypeScriptOutput({ directory, name: "example" });
  }
}

export function packageBuildOrder(root = ROOT) {
  return Object.freeze(buildOrder(readPackages(root)));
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
  const order = buildOrder(packages);
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const plan = Object.freeze(
    order.map((name) => {
      const packageInfo = packages.get(name);
      if (packageInfo === undefined) throw new Error(`missing local package ${name}`);
      const packageScript = packageBuildScript(packageInfo, script);
      const command = packageInfo.scripts?.[packageScript];
      if (typeof command !== "string" || command.trim().length === 0) {
        throw new Error(`package ${name} has an invalid script ${packageScript}`);
      }
      return Object.freeze({
        npm,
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

  for (const { npm: planNpm, root: planRoot, directory, name, script: packageScript } of plan) {
    process.stdout.write(`build: ${name}\n`);
    execute({ npm: planNpm, root: planRoot, directory, name, script: packageScript });
  }

  process.stdout.write("build: all packages complete\n");
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    if (process.argv.length > 2) throw new Error("package build script does not accept options");
    const preparedInputs = capturePreparedInputs(ROOT);
    buildPackages();
    stageNativePackages();
    recordPreparedOutputs(ROOT, preparedInputs);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`build: ${message}\n`);
    process.exitCode = 1;
  }
}
