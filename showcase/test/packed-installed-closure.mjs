import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import {
  assertLocalLockfile,
  assertPathWithin,
  inspectInstalledTree,
} from "./packed-consumer-contract.mjs";

export async function thirdPartyClosure(exportRoot, firstPartyManifests) {
  const found = new Set();
  // The packed public declarations import React types, so the consumer needs them too.
  const pending = [
    "@types/react",
    ...[...firstPartyManifests.values()].flatMap((manifest) => [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.peerDependencies ?? {}),
    ]),
  ];
  while (pending.length > 0) {
    const name = pending.pop();
    if (name === undefined || found.has(name) || firstPartyManifests.has(name)) continue;
    found.add(name);
    const manifest = JSON.parse(
      await readFile(
        path.join(exportRoot, "node_modules", ...name.split("/"), "package.json"),
        "utf8",
      ),
    );
    pending.push(...Object.keys(manifest.dependencies ?? {}));
  }
  return [...found].toSorted((left, right) => left.localeCompare(right));
}

export async function assertInstalledPackages(temporaryDirectory, archives, manifests, lockfile) {
  const nodeModules = await realpath(path.join(temporaryDirectory, "node_modules"));
  const consumerRoot = await realpath(temporaryDirectory);
  const archivePaths = new Set();
  const archiveIntegrities = new Map();
  const archivePackages = new Map();
  for (const archive of archives.values()) {
    const bytes = await readFile(archive);
    const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
    archivePaths.add(path.resolve(archive));
    const canonical = await realpath(archive);
    archivePaths.add(canonical);
    archiveIntegrities.set(path.resolve(archive), integrity);
    archiveIntegrities.set(canonical, integrity);
  }
  for (const [name, archive] of archives) {
    const manifest = manifests.get(name);
    if (manifest === undefined) {
      throw new Error(`packed external consumer archive has no package metadata for ${name}`);
    }
    archivePackages.set(await realpath(archive), {
      name,
      version: manifest.version,
    });
  }
  assertLocalLockfile({
    consumerRoot: temporaryDirectory,
    nodeModulesRoot: nodeModules,
    lockfile,
    archivePaths,
    archiveIntegrities,
    archivePackages,
  });
  const inspected = await inspectInstalledTree(nodeModules);
  for (const packagePath of Object.keys(lockfile.packages)) {
    if (packagePath === "") continue;
    const lockedRoot = await realpath(
      path.join(nodeModules, packagePath.slice("node_modules/".length)),
    );
    if (!inspected.packages.has(lockedRoot)) {
      throw new Error(`packed external consumer lock package is not installed: ${packagePath}`);
    }
  }
  for (const [name] of archives) {
    const installed = path.join(nodeModules, ...name.split("/"));
    const installedRoot = await realpath(installed);
    assertPathWithin(nodeModules, installedRoot, `${name} install`);
    const actual = JSON.parse(await readFile(path.join(installedRoot, "package.json"), "utf8"));
    const expected = manifests.get(name);
    if (expected === undefined)
      throw new Error(`packed external consumer has no archive metadata for ${name}`);
    for (const field of [
      "name",
      "version",
      "dependencies",
      "peerDependencies",
      "optionalDependencies",
    ]) {
      if (JSON.stringify(actual[field] ?? {}) !== JSON.stringify(expected[field] ?? {})) {
        throw new Error(`packed external consumer changed ${name} ${field}`);
      }
    }
    const lockPath = `node_modules/${path.relative(nodeModules, installedRoot).split(path.sep).join("/")}`;
    const lockEntry = lockfile.packages[lockPath];
    if (lockEntry?.version !== actual.version) {
      throw new Error(`packed external consumer lock disagrees for ${name}`);
    }
  }
  for (const [packageRoot, manifest] of inspected.packages) {
    const lockPath = `node_modules/${path.relative(nodeModules, packageRoot).split(path.sep).join("/")}`;
    const lockEntry = lockfile.packages[lockPath];
    if (lockEntry === undefined)
      throw new Error(`packed external consumer package is not locked: ${lockPath}`);
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      for (const dependency of Object.keys(manifest[field] ?? {})) {
        const resolved = await resolveInstalledDependency(packageRoot, dependency, consumerRoot);
        const optionalPeer =
          field === "peerDependencies" &&
          manifest.peerDependenciesMeta?.[dependency]?.optional === true;
        if (resolved === undefined && (field === "optionalDependencies" || optionalPeer)) continue;
        if (resolved === undefined) {
          throw new Error(`packed external consumer dependency is unresolved: ${dependency}`);
        }
        assertPathWithin(nodeModules, resolved, `${dependency} resolution`);
        const resolvedManifest = inspected.packages.get(resolved);
        if (resolvedManifest === undefined) {
          throw new Error(`packed external consumer dependency has no manifest: ${dependency}`);
        }
        if (resolvedManifest.name !== dependency) {
          throw new Error(`packed external consumer dependency name differs: ${dependency}`);
        }
      }
    }
  }
}

export async function resolveInstalledDependency(fromPackage, name, consumerRoot) {
  let current = fromPackage;
  while (true) {
    const candidate = path.join(current, "node_modules", ...name.split("/"));
    try {
      return await realpath(candidate);
    } catch {
      const parent = path.dirname(current);
      if (current === consumerRoot || parent === current) return undefined;
      current = parent;
    }
  }
}
