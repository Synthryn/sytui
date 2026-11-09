import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

const LOADER_VARIABLES = Object.freeze(["NODE_OPTIONS", "NODE_PATH"]);
const INTERNAL_PACKAGE_FIELDS = Object.freeze([
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
]);

export function assertCleanSourceStatus(statusOutput) {
  if (statusOutput.trim().length > 0) {
    throw new Error(
      `packed external consumer producer must come from a clean revision: ${JSON.stringify(statusOutput)}`,
    );
  }
}

export function assertNoLoaderEnvironment(environment) {
  for (const key of LOADER_VARIABLES) {
    if (typeof environment[key] === "string" && environment[key].trim().length > 0) {
      throw new Error(`packed external consumer rejects ${key} loader configuration`);
    }
  }
}

export function assertTrustedFile(
  candidate,
  label,
  { realpath: resolveRealpath = realpathSync, stat = statSync } = {},
) {
  if (typeof candidate !== "string" || !isAbsolute(candidate)) {
    throw new Error(`packed external consumer ${label} path must be absolute`);
  }
  let canonical;
  try {
    canonical = resolveRealpath(candidate);
  } catch (cause) {
    throw new Error(`packed external consumer ${label} path cannot be resolved`, { cause });
  }
  if (!isAbsolute(canonical) || !stat(canonical).isFile()) {
    throw new Error(`packed external consumer ${label} path is not a regular file`);
  }
  return canonical;
}

export function assertPathWithin(root, candidate, label) {
  const resolvedRoot = resolve(root);
  const resolvedCandidate = resolve(candidate);
  const candidateRelative = relative(resolvedRoot, resolvedCandidate);
  if (
    candidateRelative === "" ||
    candidateRelative === ".." ||
    candidateRelative.startsWith(`..${sep}`) ||
    isAbsolute(candidateRelative)
  ) {
    throw new Error(`packed external consumer ${label} escapes its root`);
  }
  return resolvedCandidate;
}

export function assertManifestMatches(name, source, archive) {
  if (canonicalJson(source) !== canonicalJson(archive)) {
    throw new Error(`packed external consumer archive manifest differs for ${name}`);
  }
}

export function assertExactNativeClosureEntries(actualEntries, expectedEntries) {
  const actual = new Set(actualEntries);
  const expected = new Set(expectedEntries);
  const missing = [...expected].filter((entry) => !actual.has(entry));
  const extra = [...actual].filter((entry) => !expected.has(entry));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `packed external consumer native closure differs (missing: ${missing.join(", ")}; extra: ${extra.join(", ")})`,
    );
  }
}

export function resolveNativeHostCell({ cells, records, manifest, provenance }) {
  const builtCell = manifest?.built?.cell;
  const provenanceCell = provenance?.cell;
  if (
    (builtCell !== undefined && typeof builtCell !== "string") ||
    (provenanceCell !== undefined && typeof provenanceCell !== "string")
  ) {
    throw new Error("packed external consumer native host provenance is malformed");
  }
  if (builtCell !== undefined && provenanceCell !== undefined && builtCell !== provenanceCell) {
    throw new Error("packed external consumer native host provenance disagrees");
  }
  const declaredCell = builtCell ?? provenanceCell;
  const availableCells = cells.filter((cell) => records.get(cell.id)?.available === true);
  const hostCell =
    (declaredCell === undefined
      ? availableCells.length === 1
        ? availableCells[0]
        : undefined
      : cells.find((cell) => cell.id === declaredCell)) ?? undefined;
  if (hostCell === undefined || records.get(hostCell.id)?.available !== true) {
    throw new Error("packed external consumer native host cell is unavailable");
  }
  return hostCell;
}

export function assertExactInternalPins(manifests) {
  const versions = new Map(
    [...manifests.entries()]
      .filter(([name]) => name === "sytui" || name.startsWith("@sytui/"))
      .map(([name, manifest]) => [name, manifest.version]),
  );
  for (const [name, manifest] of manifests) {
    for (const field of INTERNAL_PACKAGE_FIELDS) {
      for (const [dependency, version] of Object.entries(manifest[field] ?? {})) {
        const expectedVersion = versions.get(dependency);
        if (expectedVersion !== undefined && version !== expectedVersion) {
          throw new Error(`packed external consumer ${name} has a non-exact ${dependency} pin`);
        }
      }
    }
  }
}

export function assertLocalLockfile({
  consumerRoot,
  nodeModulesRoot,
  lockfile,
  archivePaths,
  archiveIntegrities = new Map(),
  archivePackages = new Map(),
}) {
  if (
    lockfile?.lockfileVersion !== 3 ||
    lockfile.packages === null ||
    typeof lockfile.packages !== "object" ||
    Array.isArray(lockfile.packages)
  ) {
    throw new Error("packed external consumer install lock is not npm lockfile v3");
  }
  const root = lockfile.packages[""];
  if (root === null || typeof root !== "object" || Array.isArray(root)) {
    throw new Error("packed external consumer install lock has no root package");
  }
  for (const field of [
    "dependencies",
    "optionalDependencies",
    "devDependencies",
    "peerDependencies",
  ]) {
    const dependencies = root[field];
    if (dependencies === undefined) continue;
    if (dependencies === null || typeof dependencies !== "object" || Array.isArray(dependencies)) {
      throw new Error(`packed external consumer lock root ${field} is invalid`);
    }
    for (const [name, value] of Object.entries(dependencies)) {
      const archive = assertLockedResolution(value, consumerRoot, archivePaths, name);
      const expectedPackage = archivePackages.get(archive);
      if (archivePackages.size > 0 && expectedPackage?.name !== name) {
        throw new Error(`packed external consumer lock root archive package differs: ${name}`);
      }
    }
  }
  for (const [packagePath, entry] of Object.entries(lockfile.packages)) {
    if (packagePath === "") continue;
    if (!packagePath.startsWith("node_modules/") || packagePath.includes("\\")) {
      throw new Error(`packed external consumer lock path is not local: ${packagePath}`);
    }
    assertPathWithin(
      nodeModulesRoot,
      resolve(nodeModulesRoot, packagePath.slice("node_modules/".length)),
      "install lock package",
    );
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`packed external consumer lock package entry is invalid: ${packagePath}`);
    }
    if (entry.link === true) {
      throw new Error(`packed external consumer lock contains a package link: ${packagePath}`);
    }
    const archive = assertLockedResolution(entry.resolved, consumerRoot, archivePaths, packagePath);
    const expectedIntegrity = archiveIntegrities.get(archive);
    if (typeof expectedIntegrity !== "string") {
      throw new Error(
        `packed external consumer lock archive has no expected integrity: ${packagePath}`,
      );
    }
    if (entry.integrity !== expectedIntegrity) {
      throw new Error(`packed external consumer lock integrity changed: ${packagePath}`);
    }
    const expectedPackage = archivePackages.get(archive);
    if (archivePackages.size > 0 && expectedPackage === undefined) {
      throw new Error(
        `packed external consumer lock archive is not an exact package member: ${packagePath}`,
      );
    }
    if (
      expectedPackage !== undefined &&
      (entry.version !== expectedPackage.version ||
        packageNameFromLockPath(packagePath) !== expectedPackage.name)
    ) {
      throw new Error(`packed external consumer lock archive package differs: ${packagePath}`);
    }
  }
}

export async function inspectInstalledTree(nodeModulesRoot) {
  const root = await realpath(nodeModulesRoot);
  const packages = new Map();
  const links = [];

  async function visit(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = resolve(directory, entry.name);
      const metadata = await lstat(entryPath);
      if (metadata.isSymbolicLink()) {
        const target = await realpath(entryPath);
        assertPathWithin(root, target, "installed symlink");
        links.push(Object.freeze({ path: entryPath, target }));
        continue;
      }
      if (metadata.isDirectory()) {
        await visit(entryPath);
        continue;
      }
      if (entry.name !== "package.json") continue;
      const manifest = JSON.parse(await readFile(entryPath, "utf8"));
      // Nameless manifests are module-format markers inside a package (e.g. nanoid/async), not installs.
      if (typeof manifest.name !== "string") continue;
      packages.set(resolve(directory), manifest);
    }
  }

  await visit(root);
  return Object.freeze({ packages, links });
}

function assertLockedResolution(value, consumerRoot, archivePaths, label) {
  if (typeof value !== "string") {
    throw new Error(`packed external consumer lock resolution is invalid: ${label}`);
  }
  if (/^(?:https?|git|github|workspace|link):/iu.test(value)) {
    throw new Error(`packed external consumer lock has a non-local resolution: ${value}`);
  }
  if (!value.startsWith("file:")) {
    throw new Error(`packed external consumer lock has an unsupported resolution: ${value}`);
  }
  const archive = resolve(consumerRoot, value.slice("file:".length));
  if (!archivePaths.has(archive)) {
    let canonicalCandidate;
    try {
      canonicalCandidate = realpathSync(archive);
    } catch {
      canonicalCandidate = undefined;
    }
    if (canonicalCandidate === undefined || !archivePaths.has(canonicalCandidate)) {
      throw new Error(`packed external consumer lock archive is outside its pack set: ${value}`);
    }
  }
  let canonical = archive;
  try {
    canonical = realpathSync(archive);
    if (!statSync(canonical).isFile()) throw new Error();
  } catch {
    throw new Error(`packed external consumer lock archive is unavailable: ${label}`);
  }
  if (!archivePaths.has(archive) && !archivePaths.has(canonical)) {
    throw new Error(`packed external consumer lock archive is outside its pack set: ${value}`);
  }
  return archivePaths.has(canonical) ? canonical : archive;
}

function packageNameFromLockPath(packagePath) {
  const segments = packagePath.slice("node_modules/".length).split("/");
  return segments[0]?.startsWith("@") ? `${segments[0]}/${segments[1] ?? ""}` : (segments[0] ?? "");
}

function canonicalJson(value) {
  if (Array.isArray(value)) return JSON.stringify(value.map(canonicalJson));
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(value)
        .toSorted(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, JSON.parse(canonicalJson(entry))]),
    ),
  );
}
