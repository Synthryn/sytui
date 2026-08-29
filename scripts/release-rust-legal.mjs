import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const RUST_WORKSPACE_MANIFEST = "Cargo.toml";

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

function cargoMetadata(root, execution) {
  if (
    execution === null ||
    typeof execution !== "object" ||
    typeof execution.cargo !== "string" ||
    !isAbsolute(execution.cargo) ||
    execution.environment === null ||
    typeof execution.environment !== "object"
  ) {
    throw new Error("release Rust workspace metadata requires the pinned Cargo environment");
  }
  const result = spawnSync(
    execution.cargo,
    [
      "metadata",
      "--manifest-path",
      join(root, RUST_WORKSPACE_MANIFEST),
      "--no-deps",
      "--format-version",
      "1",
      "--locked",
      "--offline",
    ],
    {
      cwd: root,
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
      `release Rust workspace metadata failed with code ${String(result.status)}${
        detail.length > 0 ? `: ${detail}` : ""
      }`,
    );
  }
  if (typeof result.stdout !== "string" || result.stdout.length === 0) {
    throw new Error("release Rust workspace metadata is empty");
  }
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error("release Rust workspace metadata is not valid JSON", { cause: error });
  }
}

function effectiveWorkspaceMembers(root, metadata) {
  if (
    metadata === null ||
    typeof metadata !== "object" ||
    Array.isArray(metadata) ||
    metadata.version !== 1 ||
    typeof metadata.workspace_root !== "string" ||
    !isAbsolute(metadata.workspace_root) ||
    resolve(metadata.workspace_root) !== resolve(root) ||
    !Array.isArray(metadata.workspace_members) ||
    metadata.workspace_members.length === 0 ||
    !Array.isArray(metadata.packages)
  ) {
    throw new Error("release Rust workspace metadata is malformed");
  }
  const packages = new Map();
  for (const value of metadata.packages) {
    if (
      value === null ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      typeof value.id !== "string" ||
      value.id.length === 0 ||
      packages.has(value.id)
    ) {
      throw new Error("release Rust workspace package metadata is malformed");
    }
    packages.set(value.id, value);
  }
  const members = [];
  const memberIds = new Set();
  const manifestPaths = new Set();
  for (const id of metadata.workspace_members) {
    if (typeof id !== "string" || id.length === 0 || memberIds.has(id)) {
      throw new Error("release Rust workspace member metadata is malformed or duplicated");
    }
    memberIds.add(id);
    const value = packages.get(id);
    if (value === undefined) {
      throw new Error(`release Rust workspace member metadata is missing package: ${id}`);
    }
    if (typeof value.name !== "string" || value.name.length === 0) {
      throw new Error(`release Rust workspace member metadata has no package name: ${id}`);
    }
    if (typeof value.manifest_path !== "string" || !isAbsolute(value.manifest_path)) {
      throw new Error(`release Rust workspace member manifest is malformed: ${value.name}`);
    }
    const manifestPath = resolve(value.manifest_path);
    const relativeManifestPath = relative(root, manifestPath);
    if (
      relativeManifestPath.length === 0 ||
      relativeManifestPath.startsWith(`..${sep}`) ||
      isAbsolute(relativeManifestPath) ||
      manifestPaths.has(manifestPath)
    ) {
      throw new Error(
        `release Rust workspace member manifest is outside the workspace: ${value.name}`,
      );
    }
    let manifestMetadata;
    try {
      manifestMetadata = lstatSync(manifestPath);
    } catch (error) {
      throw new Error(`release Rust workspace member manifest is missing: ${value.name}`, {
        cause: error,
      });
    }
    if (manifestMetadata.isSymbolicLink() || !manifestMetadata.isFile()) {
      throw new Error(
        `release Rust workspace member manifest is not a regular file: ${value.name}`,
      );
    }
    manifestPaths.add(manifestPath);
    members.push({ manifestPath, package: value });
  }
  return members;
}

export function assertRustLegalAssets(root, execution) {
  const workspacePath = join(root, RUST_WORKSPACE_MANIFEST);
  if (!existsSync(workspacePath) || !statSync(workspacePath).isFile()) {
    throw new Error("release Rust workspace manifest is missing");
  }
  const workspaceSource = readFileSync(workspacePath, "utf8");
  const workspaceFields = tomlSectionFields(workspaceSource, "workspace.package");
  if (workspaceFields.get("license") !== '"MIT"') {
    throw new Error("release Rust workspace license is not MIT");
  }
  if (workspaceFields.get("publish") !== "false") {
    throw new Error("release Rust workspace is publishable");
  }
  const members = effectiveWorkspaceMembers(root, cargoMetadata(root, execution));
  for (const { package: value } of members) {
    if (value.license !== "MIT") {
      throw new Error(`release Rust package ${value.name} license is not MIT`);
    }
    if (!Array.isArray(value.publish) || value.publish.length !== 0) {
      throw new Error(`release Rust package ${value.name} is publishable`);
    }
  }
}
