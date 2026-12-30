import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

import { packageEntries, sameJson } from "./pack-smoke-support.mjs";

const ROOT = resolve(import.meta.dirname, "..");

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

// npm 10, the npm of Node 22, runs these on `npm pack` of a directory despite `--ignore-scripts`;
// an installed package has no build tools for them.
const PACK_SCRIPTS = ["prepack", "prepare", "postpack"];

// pnpm hardlinks identical files and npm pack records them as tar hardlinks whose direction races,
// so pack from a copy that shares no inodes with the install tree.
export function copyForPacking(directory, staging) {
  cpSync(directory, staging, { recursive: true });
  const manifest = packageManifest(staging);
  const scripts = Object.entries(manifest.scripts ?? {});
  const kept = scripts.filter(([name]) => !PACK_SCRIPTS.includes(name));
  if (kept.length === scripts.length) return;
  manifest.scripts = Object.fromEntries(kept);
  writeFileSync(join(staging, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

export function withUnlinkedCopy(directory, run) {
  const staging = mkdtempSync(join(tmpdir(), "sytui-pack-external-"));
  try {
    copyForPacking(directory, staging);
    return run(staging);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export function tarballDigests(tarball) {
  const bytes = readFileSync(tarball);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const sha512 = createHash("sha512").update(bytes).digest("base64");
  return Object.freeze({
    sha256,
    sha1: createHash("sha1").update(bytes).digest("hex"),
    sha512,
    integrity: `sha512-${sha512}`,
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
            optional:
              field === "optionalDependencies" ||
              manifest.peerDependenciesMeta?.[dependency]?.optional === true,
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
