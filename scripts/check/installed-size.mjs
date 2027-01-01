#!/usr/bin/env node
// What `npm install @synthryn/sytui react` puts on disk, as a table: the files of the package and of
// this host's native package as they are staged for npm, and every package they depend on. Fails
// above the budget.
//
//   node scripts/check/installed-size.mjs     after the build; needs the workspace's node_modules

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { mainPackageContent, withPackageCopy } from "../release/npm-stage.mjs";
import { resolveNpmInvocation } from "../release/packaged-closure.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const PACKAGE = join(ROOT, "packages/sytui");
/** About a tenth above the largest measured install; raise it on purpose, with the reason. */
const MAX_INSTALL_BYTES = 55_000_000;
/** What darwin-x64, the largest install, has over linux-x64-gnu, the only one CI measures. */
const DARWIN_X64_EXTRA_BYTES = 1_400_000;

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

/** Bytes of the files npm would publish from `directory`. */
function packedBytes(directory) {
  const npm = resolveNpmInvocation({ execPath: process.execPath });
  const packed = spawnSync(
    npm.command,
    [...npm.args, "pack", "--dry-run", "--json", "--ignore-scripts"],
    { cwd: directory, encoding: "utf8", env: { ...process.env, COREPACK_ENABLE_STRICT: "0" } },
  );
  if (packed.status !== 0) throw new Error(`npm pack failed:\n${packed.stderr}`);
  // npm 10 reports an array, npm 12 an object keyed by package name.
  const [{ files }] = Object.values(JSON.parse(packed.stdout));
  return files.reduce((total, file) => total + file.size, 0);
}

/** This host's platform, or the only one built: the musl package is built on a glibc host. */
function builtCell() {
  const libc = process.report.getReport().header.glibcVersionRuntime ? "gnu" : "musl";
  const suffix = process.platform === "linux" ? `-${libc}` : "";
  const host = `${process.platform}-${process.arch}${suffix}`;
  const built = readdirSync(join(ROOT, "native")).filter((cell) =>
    existsSync(join(ROOT, "native", cell, "dist/native")),
  );
  const cell = built.includes(host) ? host : built.length === 1 ? built[0] : undefined;
  if (cell === undefined) {
    throw new Error(`no native package is staged for ${host}; run \`pnpm run build\` first`);
  }
  return cell;
}

/** The main package with the docs and skills staging adds, and the host's native package. */
async function ownRows(cell) {
  const native = join(ROOT, "native", cell);
  const main = withPackageCopy(
    PACKAGE,
    { ...(await mainPackageContent()), exclude: join(PACKAGE, "dist/native") },
    packedBytes,
  );
  return [
    { name: `native package, ${cell}`, bytes: packedBytes(native) },
    { name: "@synthryn/sytui, without the native package", bytes: main },
  ];
}

const megabytes = (bytes) => (bytes / 1_000_000).toFixed(2);

try {
  const cell = builtCell();
  const budget = MAX_INSTALL_BYTES - (cell === "linux-x64-gnu" ? DARWIN_X64_EXTRA_BYTES : 0);
  const rows = [...(await ownRows(cell)), ...dependencyRows()].toSorted(
    (a, b) => b.bytes - a.bytes,
  );
  const total = rows.reduce((sum, row) => sum + row.bytes, 0);
  console.log("| Part | MB |\n| --- | ---: |");
  for (const row of rows) console.log(`| ${row.name} | ${megabytes(row.bytes)} |`);
  console.log(`| **total** | **${megabytes(total)}** |`);
  if (total > budget) {
    console.error(`installed-size: ${total} bytes, above the budget of ${budget} for ${cell}`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`installed-size: ${error.message}`);
  process.exitCode = 1;
}
