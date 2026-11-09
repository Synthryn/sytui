import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isAuthenticatedReleaseRustExecution } from "./release-environment.mjs";

const RUST_WORKSPACE_MANIFEST = "Cargo.toml";
const RUST_LOCKFILE = "Cargo.lock";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function samePath(left, right) {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function isContained(parent, candidate, allowParent = false) {
  const child = relative(parent, candidate);
  if (child.length === 0) return allowParent;
  return child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

function inspectedPath(path, label) {
  try {
    return lstatSync(path);
  } catch (error) {
    throw new Error(`${label} is missing: ${path}`, { cause: error });
  }
}

function canonicalRoot(root) {
  if (typeof root !== "string" || root.length === 0) {
    throw new Error("release Rust workspace root is malformed");
  }
  const lexical = resolve(root);
  const metadata = inspectedPath(lexical, "release Rust workspace root");
  if (metadata.isSymbolicLink()) {
    throw new Error(`release Rust workspace root contains a symlink: ${lexical}`);
  }
  if (!metadata.isDirectory()) {
    throw new Error(`release Rust workspace root is not a directory: ${lexical}`);
  }
  let canonical;
  try {
    canonical = realpathSync(lexical);
  } catch (error) {
    throw new Error(`release Rust workspace root cannot be canonicalized: ${lexical}`, {
      cause: error,
    });
  }
  return Object.freeze({ lexical: canonical, canonical });
}

function canonicalPath(root, candidate, label, kind, allowRoot = false) {
  if (typeof candidate !== "string" || !isAbsolute(candidate)) {
    throw new Error(`${label} must be an absolute path`);
  }
  const lexical = resolve(candidate);
  if (!isContained(root.lexical, lexical, allowRoot)) {
    throw new Error(`${label} is outside the workspace: ${candidate}`);
  }
  const child = relative(root.lexical, lexical);
  let current = root.lexical;
  let metadata = inspectedPath(current, label);
  if (metadata.isSymbolicLink()) {
    throw new Error(`${label} contains a symlink: ${current}`);
  }
  if (!metadata.isDirectory()) {
    throw new Error(`${label} path component is not a directory: ${current}`);
  }
  const components = child.length === 0 ? [] : child.split(sep);
  for (const [index, component] of components.entries()) {
    current = join(current, component);
    metadata = inspectedPath(current, label);
    if (metadata.isSymbolicLink()) {
      throw new Error(`${label} contains a symlink: ${current}`);
    }
    if (index < components.length - 1 && !metadata.isDirectory()) {
      throw new Error(`${label} path component is not a directory: ${current}`);
    }
  }
  if (kind === "file" && !metadata.isFile()) {
    throw new Error(`${label} is not a regular file: ${lexical}`);
  }
  if (kind === "directory" && !metadata.isDirectory()) {
    throw new Error(`${label} is not a directory: ${lexical}`);
  }
  let canonical;
  try {
    canonical = realpathSync(lexical);
  } catch (error) {
    throw new Error(`${label} cannot be canonicalized: ${lexical}`, { cause: error });
  }
  if (!isContained(root.canonical, canonical, allowRoot)) {
    throw new Error(`${label} resolves outside the workspace: ${candidate}`);
  }
  return canonical;
}

function tomlSectionFields(source, section) {
  let activeSection = "";
  const fields = new Map();
  for (const line of source.split(/\r?\n/u)) {
    const header = /^\s*\[([^\]]+)\]\s*$/u.exec(line);
    if (header !== null) {
      activeSection = header[1];
      continue;
    }
    if (activeSection !== section) continue;
    const field = /^\s*([A-Za-z0-9_.-]+)\s*=\s*("[^"]*"|true|false)\s*(?:#.*)?$/u.exec(line);
    if (field !== null) fields.set(field[1], field[2]);
  }
  return fields;
}

function metadataRoot(root, metadata, label, requireRoot) {
  if (!isRecord(metadata) || metadata.version !== 1) {
    throw new Error(`${label} is malformed`);
  }
  if (typeof metadata.workspace_root !== "string" || !isAbsolute(metadata.workspace_root)) {
    throw new Error(`${label} workspace root is malformed`);
  }
  const workspaceRoot = canonicalPath(
    root,
    metadata.workspace_root,
    `${label} workspace root`,
    "directory",
    true,
  );
  if (requireRoot && !samePath(workspaceRoot, root.canonical)) {
    throw new Error(`${label} workspace root is outside the workspace`);
  }
}

function runCargoMetadata(root, execution, manifestPath, label) {
  if (!isAuthenticatedReleaseRustExecution(execution)) {
    throw new Error(
      "release Rust workspace metadata requires an authenticated pinned Rust execution",
    );
  }
  if (
    typeof execution.cargo !== "string" ||
    !isAbsolute(execution.cargo) ||
    !isRecord(execution.environment)
  ) {
    throw new Error("release Rust workspace metadata requires the pinned Cargo environment");
  }
  const result = spawnSync(
    execution.cargo,
    [
      "metadata",
      "--manifest-path",
      manifestPath,
      "--no-deps",
      "--all-features",
      "--format-version",
      "1",
      "--locked",
      "--offline",
    ],
    {
      cwd: root.lexical,
      encoding: "utf8",
      env: { ...execution.environment, CARGO_NET_OFFLINE: "true" },
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  if (result.error !== undefined) {
    throw new Error(
      `release Rust workspace metadata cannot be generated: ${result.error.message}`,
      {
        cause: result.error,
      },
    );
  }
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr]
      .filter((value) => typeof value === "string" && value.length > 0)
      .join("\n")
      .trim();
    throw new Error(
      `release Rust workspace metadata failed for ${label} with code ${String(result.status)}${
        detail.length > 0 ? `: ${detail}` : ""
      }`,
    );
  }
  if (typeof result.stdout !== "string" || result.stdout.length === 0) {
    throw new Error(`release Rust workspace metadata is empty for ${label}`);
  }
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(`release Rust workspace metadata is not valid JSON for ${label}`, {
      cause: error,
    });
  }
}

function packageMetadata(root, value, label) {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    value.source !== null ||
    typeof value.name !== "string" ||
    value.name.length === 0 ||
    typeof value.manifest_path !== "string" ||
    !isAbsolute(value.manifest_path) ||
    !Array.isArray(value.dependencies) ||
    !Array.isArray(value.targets)
  ) {
    throw new Error(`${label} package metadata is malformed`);
  }
  const manifestPath = canonicalPath(root, value.manifest_path, `${label} manifest`, "file");
  for (const target of value.targets) {
    if (!isRecord(target) || typeof target.src_path !== "string" || !isAbsolute(target.src_path)) {
      throw new Error(`${label} Cargo target metadata is malformed`);
    }
    const targetName =
      typeof target.name === "string" && target.name.length > 0 ? target.name : "unknown";
    canonicalPath(root, target.src_path, `${label} Cargo target ${targetName} source`, "file");
  }
  for (const [field, description] of [
    ["readme", "README"],
    ["license_file", "license"],
  ]) {
    if (value[field] === null) continue;
    if (typeof value[field] !== "string") {
      throw new Error(`${label} ${description} input metadata is malformed`);
    }
    const inputPath = isAbsolute(value[field])
      ? value[field]
      : resolve(dirname(manifestPath), value[field]);
    canonicalPath(root, inputPath, `${label} ${description} input`, "file");
  }
  return Object.freeze({ manifestPath, package: value });
}

function dependencyPath(root, owner, dependency) {
  if (!isRecord(dependency) || typeof dependency.name !== "string") {
    throw new Error(`${owner} Cargo dependency metadata is malformed`);
  }
  const hasPath = Object.hasOwn(dependency, "path");
  if (!hasPath) {
    if (dependency.source === null) {
      throw new Error(`${owner} has a local Cargo dependency without a path`);
    }
    return undefined;
  }
  if (
    dependency.source !== null ||
    typeof dependency.path !== "string" ||
    !isAbsolute(dependency.path)
  ) {
    throw new Error(`${owner} local Cargo dependency path is malformed: ${dependency.name}`);
  }
  const directory = canonicalPath(
    root,
    dependency.path,
    `${owner} local Cargo dependency ${dependency.name}`,
    "directory",
  );
  const manifestPath = canonicalPath(
    root,
    join(directory, RUST_WORKSPACE_MANIFEST),
    `${owner} local Cargo dependency ${dependency.name} manifest`,
    "file",
  );
  return Object.freeze({ dependency, manifestPath });
}

function collectCargoMetadata(root, execution, workspaceManifest) {
  const rootMetadata = runCargoMetadata(root, execution, workspaceManifest, "workspace");
  const pending = [{ metadata: rootMetadata, requireRoot: true }];
  const packages = new Map();
  const manifests = new Map();
  const metadataRoots = new Set();
  while (pending.length > 0) {
    const pendingEntry = pending.shift();
    const metadata = pendingEntry.metadata;
    metadataRoot(root, metadata, "release Rust workspace metadata", pendingEntry.requireRoot);
    if (!Array.isArray(metadata.packages) || metadata.packages.length === 0) {
      throw new Error("release Rust workspace metadata has no packages");
    }
    for (const value of metadata.packages) {
      const entry = packageMetadata(root, value, "release Rust workspace");
      const existing = packages.get(value.id);
      if (existing !== undefined) {
        if (!samePath(existing.manifestPath, entry.manifestPath)) {
          throw new Error(`release Rust package metadata has a duplicate id: ${value.id}`);
        }
      } else {
        const manifestOwner = manifests.get(entry.manifestPath);
        if (manifestOwner !== undefined && manifestOwner !== value.id) {
          throw new Error(
            `release Rust package metadata has duplicate manifests: ${entry.manifestPath}`,
          );
        }
        packages.set(value.id, entry);
        manifests.set(entry.manifestPath, value.id);
      }
      if (metadataRoots.has(value.id)) continue;
      metadataRoots.add(value.id);
      for (const dependency of value.dependencies) {
        const pathDependency = dependencyPath(root, value.name, dependency);
        if (pathDependency === undefined || manifests.has(pathDependency.manifestPath)) continue;
        const dependencyMetadata = runCargoMetadata(
          root,
          execution,
          pathDependency.manifestPath,
          `${value.name} dependency ${dependency.name}`,
        );
        pending.push({ metadata: dependencyMetadata, requireRoot: false });
      }
    }
  }
  return Object.freeze({ metadata: rootMetadata, packages, manifests });
}

function lockPackages(root, lockPath) {
  const source = readFileSync(lockPath, "utf8");
  const packages = [];
  let current;
  for (const line of source.split(/\r?\n/u)) {
    if (line.trim() === "[[package]]") {
      if (current !== undefined) packages.push(current);
      current = {};
      continue;
    }
    if (current === undefined) continue;
    const name = /^\s*name\s*=\s*"([^"\\]+)"\s*$/u.exec(line);
    if (name !== null) current.name = name[1];
    const version = /^\s*version\s*=\s*"([^"\\]+)"\s*$/u.exec(line);
    if (version !== null) current.version = version[1];
    const sourceField = /^\s*source\s*=\s*"([^"\\]+)"\s*$/u.exec(line);
    if (sourceField !== null) current.source = sourceField[1];
  }
  if (current !== undefined) packages.push(current);
  if (
    packages.some((value) => typeof value.name !== "string" || typeof value.version !== "string")
  ) {
    throw new Error("release Rust Cargo.lock package metadata is malformed");
  }
  return packages;
}

function assertLockedClosure(root, closure) {
  const lockPath = canonicalPath(
    root,
    join(root.lexical, RUST_LOCKFILE),
    "release Rust Cargo.lock",
    "file",
  );
  const records = lockPackages(root, lockPath);
  for (const { package: value } of closure) {
    const matches = records.filter(
      (record) => record.name === value.name && record.version === value.version,
    );
    if (matches.filter((record) => record.source === undefined).length !== 1) {
      throw new Error(
        `release Rust Cargo.lock is missing the local package ${value.name} ${value.version}`,
      );
    }
  }
}

function effectiveWorkspaceMembers(root, collected) {
  const metadata = collected.metadata;
  metadataRoot(root, metadata, "release Rust workspace metadata", true);
  if (
    !Array.isArray(metadata.workspace_members) ||
    metadata.workspace_members.length === 0 ||
    new Set(metadata.workspace_members).size !== metadata.workspace_members.length
  ) {
    throw new Error("release Rust workspace member metadata is malformed or duplicated");
  }
  const members = [];
  const memberIds = new Set();
  for (const id of metadata.workspace_members) {
    if (typeof id !== "string" || id.length === 0 || memberIds.has(id)) {
      throw new Error("release Rust workspace member metadata is malformed or duplicated");
    }
    memberIds.add(id);
    const entry = collected.packages.get(id);
    if (entry === undefined) {
      throw new Error(`release Rust workspace member metadata is missing package: ${id}`);
    }
    members.push({ id, ...entry });
  }

  const visited = new Set();
  const closure = [];
  function visit(id) {
    if (visited.has(id)) return;
    const entry = collected.packages.get(id);
    if (entry === undefined) {
      throw new Error(`release Rust local Cargo dependency is missing from metadata: ${id}`);
    }
    visited.add(id);
    closure.push({ id, ...entry });
    for (const dependency of entry.package.dependencies) {
      const pathDependency = dependencyPath(root, entry.package.name, dependency);
      if (pathDependency === undefined) continue;
      const dependencyId = collected.manifests.get(pathDependency.manifestPath);
      if (dependencyId === undefined) {
        throw new Error(
          `release Rust local Cargo dependency is missing from metadata: ${entry.package.name} -> ${dependency.name}`,
        );
      }
      visit(dependencyId);
    }
  }
  for (const member of members) visit(member.id);
  return Object.freeze({ closure });
}

export function assertRustLegalAssets(root, execution) {
  if (!isAuthenticatedReleaseRustExecution(execution)) {
    throw new Error(
      "release Rust workspace metadata requires an authenticated pinned Rust execution",
    );
  }
  const workspace = canonicalRoot(root);
  const workspacePath = canonicalPath(
    workspace,
    join(workspace.lexical, RUST_WORKSPACE_MANIFEST),
    "release Rust workspace manifest",
    "file",
  );
  const workspaceSource = readFileSync(workspacePath, "utf8");
  const workspaceFields = tomlSectionFields(workspaceSource, "workspace.package");
  if (workspaceFields.get("license") !== '"MIT"') {
    throw new Error("release Rust workspace license is not MIT");
  }
  if (workspaceFields.get("publish") !== "false") {
    throw new Error("release Rust workspace is publishable");
  }
  const collected = collectCargoMetadata(workspace, execution, workspacePath);
  const { closure } = effectiveWorkspaceMembers(workspace, collected);
  for (const { package: value } of closure) {
    if (value.license !== "MIT") {
      throw new Error(`release Rust package ${value.name} license is not MIT`);
    }
    if (!Array.isArray(value.publish) || value.publish.length !== 0) {
      throw new Error(`release Rust package ${value.name} is publishable`);
    }
  }
  assertLockedClosure(workspace, closure);
}
