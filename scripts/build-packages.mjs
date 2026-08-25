#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES_ROOT = join(ROOT, "packages");
const PACKAGE_NAME = /^sytui(?:-|$)/u;

function readPackages() {
  const packages = new Map();
  if (!existsSync(PACKAGES_ROOT)) return packages;
  for (const entry of readdirSync(PACKAGES_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory() || !PACKAGE_NAME.test(entry.name)) continue;
    const directory = join(PACKAGES_ROOT, entry.name);
    const packageJsonPath = join(directory, "package.json");
    if (!existsSync(packageJsonPath)) continue;
    const manifest = JSON.parse(readFileSync(packageJsonPath, "utf8"));
    if (typeof manifest.name !== "string") {
      throw new Error(`package manifest has no name: ${packageJsonPath}`);
    }
    packages.set(manifest.name, {
      directory,
      dependencies: Object.keys(manifest.dependencies ?? {}),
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
      if (packages.has(dependency)) visit(dependency);
    }
    visiting.delete(name);
    visited.add(name);
    order.push(name);
  }

  for (const name of packages.keys()) visit(name);
  return order;
}

const packages = readPackages();
const order = buildOrder(packages);
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

for (const name of order) {
  const packageInfo = packages.get(name);
  if (packageInfo === undefined) throw new Error(`missing local package ${name}`);
  process.stdout.write(`build: ${name}\n`);
  const result = spawnSync(npm, ["--prefix", packageInfo.directory, "run", "build"], {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

process.stdout.write("build: all packages complete\n");
