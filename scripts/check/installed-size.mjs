#!/usr/bin/env node
// What `npm install @synthryn/sytui react` puts on disk, as a table: the package's own files, the
// native module of this host, and every package it depends on. Fails above the budget.
//
//   node scripts/check/installed-size.mjs     after the build; needs the workspace's node_modules

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { resolveNpmInvocation } from "../release/packaged-closure.mjs";

const PACKAGE = resolve(import.meta.dirname, "../../packages/sytui");
/** About a tenth above the largest measured install; raise it on purpose, with the reason. */
const MAX_INSTALL_BYTES = 50_000_000;

const manifestOf = (directory) => JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));

/** The directory `name` resolves to from a package at `from`, as Node looks it up. */
function packageDirectory(name, from) {
  for (let at = from; ; at = dirname(at)) {
    const candidate = join(at, "node_modules", name);
    if (existsSync(candidate)) return realpathSync(candidate);
    if (dirname(at) === at) throw new Error(`${name} is not installed for ${from}`);
  }
}

/** Bytes of the files under `directory`, without the packages nested in it. */
function bytesOf(directory) {
  let total = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) total += entry.name === "node_modules" ? 0 : bytesOf(path);
    else if (entry.isFile()) total += statSync(path).size;
  }
  return total;
}

/** `react` (the peer an app installs) and every dependency, each once. */
function dependencyRows() {
  const rows = new Map();
  const visit = (name, from) => {
    const directory = packageDirectory(name, from);
    if (rows.has(directory)) return;
    const manifest = manifestOf(directory);
    rows.set(directory, { name: `${name} ${manifest.version}`, bytes: bytesOf(directory) });
    for (const next of Object.keys(manifest.dependencies ?? {})) visit(next, directory);
  };
  for (const name of [...Object.keys(manifestOf(PACKAGE).dependencies), "react"]) {
    visit(name, PACKAGE);
  }
  return [...rows.values()];
}

/** The files npm would publish, split into the native module and the rest. */
function ownRows() {
  const npm = resolveNpmInvocation({ execPath: process.execPath });
  const packed = spawnSync(
    npm.command,
    [...npm.args, "pack", "--dry-run", "--json", "--ignore-scripts"],
    { cwd: PACKAGE, encoding: "utf8", env: { ...process.env, COREPACK_ENABLE_STRICT: "0" } },
  );
  if (packed.status !== 0) throw new Error(`npm pack failed:\n${packed.stderr}`);
  const [{ files }] = JSON.parse(packed.stdout);
  const sum = (native) =>
    files
      .filter((file) => file.path.startsWith("dist/native/") === native)
      .reduce((total, file) => total + file.size, 0);
  const native = sum(true);
  if (native === 0) throw new Error("no native module in dist/native; build first");
  return [
    { name: `native module, ${process.platform}-${process.arch}`, bytes: native },
    { name: "@synthryn/sytui, without the native module", bytes: sum(false) },
  ];
}

const megabytes = (bytes) => (bytes / 1_000_000).toFixed(2);

try {
  const rows = [...ownRows(), ...dependencyRows()].toSorted((a, b) => b.bytes - a.bytes);
  const total = rows.reduce((sum, row) => sum + row.bytes, 0);
  console.log("| Part | MB |\n| --- | ---: |");
  for (const row of rows) console.log(`| ${row.name} | ${megabytes(row.bytes)} |`);
  console.log(`| **total** | **${megabytes(total)}** |`);
  if (total > MAX_INSTALL_BYTES) {
    console.error(`installed-size: ${total} bytes, above the budget of ${MAX_INSTALL_BYTES}`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`installed-size: ${error.message}`);
  process.exitCode = 1;
}
