import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

import { packageEntries } from "./pack-smoke-support.mjs";

const ROOT = resolve(import.meta.dirname, "..");

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function packageManifest(directory) {
  return JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
}

function resolveInstalledPackageDirectory(fromDirectory, name) {
  const segments = name.split("/");
  let current = fromDirectory;
  while (true) {
    const directory = join(current, "node_modules", ...segments);
    if (existsSync(join(directory, "package.json"))) return directory;
    const parent = resolve(current, "..");
    if (parent === current) break;
    current = parent;
  }
  throw new Error("missing installed package " + name);
}

/**
 * Runs `run` on a copy of an installed package that shares no inodes with the install tree.
 * pnpm hardlinks identical files, and `npm pack` then records one of them as a tar hardlink to
 * the other. Which of the pair becomes the link depends on a stat race, and a link that sorts
 * before its target extracts to nothing, so the packed bytes (and the consumer) vary per run.
 */
export function withUnlinkedCopy(directory, run) {
  const staging = mkdtempSync(join(tmpdir(), "sytui-pack-external-"));
  try {
    cpSync(directory, staging, { recursive: true });
    return run(staging);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export function tarballDigests(tarball) {
  const bytes = readFileSync(tarball);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const sha512Bytes = createHash("sha512").update(bytes).digest();
  return Object.freeze({
    sha256,
    sha1: createHash("sha1").update(bytes).digest("hex"),
    sha512: sha512Bytes.toString("base64"),
    integrity: `sha512-${sha512Bytes.toString("base64")}`,
  });
}

export function externalPackageDirectories(packageNames, entries = packageEntries()) {
  const directories = new Map();
  const visited = new Set();
  const queue = packageNames.map((name) => ({ name, optional: false, fromDirectory: ROOT }));

  while (queue.length > 0) {
    const item = queue.pop();
    if (item === undefined || visited.has(item.name)) continue;
    const name = item.name;
    visited.add(name);
    const local = entries.get(name);
    let directory;
    try {
      // pnpm links dependencies into place; only the real directory sees the package's own siblings.
      directory =
        local?.directory ??
        realpathSync(resolveInstalledPackageDirectory(item.fromDirectory, name));
    } catch (error) {
      if (item.optional) continue;
      throw error;
    }
    const manifest = local?.manifest ?? packageManifest(directory);
    if (local === undefined) directories.set(name, directory);
    for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
      for (const dependency of Object.keys(manifest[field] ?? {})) {
        if (!entries.has(dependency))
          queue.push({
            name: dependency,
            optional: field === "optionalDependencies",
            fromDirectory: directory,
          });
      }
    }
  }
  return directories;
}

export function assertInstalledRuntimeGraph(
  consumerDirectory,
  targetName,
  expectedNames,
  packedManifests,
) {
  const consumerModules = resolve(join(consumerDirectory, "node_modules"));
  const expected = new Set(expectedNames);
  const installed = new Map();
  for (const name of expected) {
    const directory = resolveInstalledPackageDirectory(consumerDirectory, name);
    if (!resolve(directory).startsWith(`${consumerModules}${sep}`)) {
      throw new Error(`${targetName} resolved ${name} outside its clean consumer`);
    }
    if (installed.has(name)) throw new Error(`${targetName} installed duplicate ${name}`);
    installed.set(name, directory);
    const packedManifest = packedManifests.get(name);
    if (packedManifest === undefined) throw new Error(`missing packed metadata for ${name}`);
    const installedManifest = packageManifest(directory);
    for (const field of ["name", "version", "dependencies", "peerDependencies"]) {
      if (!sameJson(installedManifest[field], packedManifest[field])) {
        throw new Error(`${targetName} installed ${name} changed its ${field} metadata`);
      }
    }
  }
  if (installed.size !== expected.size) {
    throw new Error(
      `${targetName} installed ${String(installed.size)} of ${String(expected.size)} local packages`,
    );
  }
  if (!installed.has(targetName)) throw new Error(`${targetName} clean consumer omitted its root`);
  for (const [name, directory] of installed) {
    const manifest = packageManifest(directory);
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      if (!expected.has(dependency)) continue;
      const resolved = resolveInstalledPackageDirectory(directory, dependency);
      if (resolve(resolved) !== resolve(installed.get(dependency))) {
        throw new Error(`${name} installed dependency edge does not resolve to ${dependency}`);
      }
    }
  }
  return installed;
}
