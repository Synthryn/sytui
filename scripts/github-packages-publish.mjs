#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertPackagedClosure,
  packagedClosureArchives,
  resolveNpmInvocation,
  sourceRevision,
} from "./packaged-closure.mjs";
import { CANONICAL_RELEASE_PACKAGE_NAMES } from "./release-package-contract.mjs";

const ROOT = resolve(dirname(import.meta.dirname));
const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const SOURCE_REVISION_PATTERN = /^[0-9a-f]{40}$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const INTEGRITY_PATTERN = /^sha512-[A-Za-z0-9+/]+=*$/u;
const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/u;
const REPOSITORY_PART_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/u;
const PACKAGE_DEPENDENCY_FIELDS = Object.freeze([
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
  "devDependencies",
]);
const GITHUB_API_ACCEPT = "application/vnd.github+json";
const GITHUB_API_DEFAULT = "https://api.github.com";
export const GITHUB_PACKAGES_REGISTRY = "https://npm.pkg.github.com";
export const GITHUB_PACKAGE_NAMES = Object.freeze([...CANONICAL_RELEASE_PACKAGE_NAMES]);
const PLAN_SCHEMA_VERSION = 1;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalJson);
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalJson(entry)]),
  );
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`GitHub Packages ${label} is invalid: ${path}`, { cause: error });
  }
}

function assertRegistry(registry) {
  if (registry !== GITHUB_PACKAGES_REGISTRY) {
    throw new Error(`GitHub Packages registry must be ${GITHUB_PACKAGES_REGISTRY}`);
  }
  return registry;
}

function assertSourceRevision(revision) {
  if (typeof revision !== "string" || !SOURCE_REVISION_PATTERN.test(revision)) {
    throw new Error("GitHub Packages source revision must be a 40-character lowercase SHA");
  }
  return revision;
}

export function parseRepository(repository) {
  if (typeof repository !== "string") {
    throw new Error("GitHub Packages repository is required as owner/name");
  }
  const parts = repository.split("/");
  if (
    parts.length !== 2 ||
    !OWNER_PATTERN.test(parts[0] ?? "") ||
    !REPOSITORY_PART_PATTERN.test(parts[1] ?? "")
  ) {
    throw new Error(`GitHub Packages repository is invalid: ${repository}`);
  }
  return Object.freeze({ owner: parts[0], name: parts[1], value: repository });
}

export function assertRepositoryIdentity(repository, expected = process.env.GITHUB_REPOSITORY) {
  const parsed = parseRepository(repository);
  if (
    expected !== undefined &&
    expected !== "" &&
    parsed.value.toLowerCase() !== expected.toLowerCase()
  ) {
    throw new Error(
      `GitHub Packages repository mismatch: expected ${expected}, got ${parsed.value}`,
    );
  }
  const expectedOwner = process.env.GITHUB_REPOSITORY_OWNER;
  if (
    expectedOwner !== undefined &&
    expectedOwner !== "" &&
    parsed.owner.toLowerCase() !== expectedOwner.toLowerCase()
  ) {
    throw new Error(
      `GitHub Packages repository owner mismatch: expected ${expectedOwner}, got ${parsed.owner}`,
    );
  }
  return parsed;
}

export function publishedPackageNames(owner) {
  parseRepository(`${owner}/repository`);
  return Object.freeze(
    GITHUB_PACKAGE_NAMES.map((name) => `@${owner.toLowerCase()}/${name.replace(/^@sytui\//u, "")}`),
  );
}

function packageNameMap(owner) {
  const names = publishedPackageNames(owner);
  return new Map(GITHUB_PACKAGE_NAMES.map((name, index) => [name, names[index]]));
}

function repositoryMetadata(repository) {
  return {
    type: "git",
    url: `https://github.com/${repository.owner}/${repository.name}.git`,
  };
}

function existingAncestor(path) {
  let current = dirname(path);
  while (true) {
    try {
      return realpathSync(current);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      const parent = dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
}

function assertExternalStaging(root, staging) {
  const repository = realpathSync(root);
  const output = resolve(staging);
  const parent = existingAncestor(output);
  const pathFromRepository = relative(repository, parent);
  if (
    pathFromRepository === "" ||
    (pathFromRepository !== ".." &&
      !pathFromRepository.startsWith(`..${sep}`) &&
      !isAbsolute(pathFromRepository))
  ) {
    throw new Error(`GitHub Packages staging must be outside the checkout: ${output}`);
  }
  if (existsSync(output)) {
    const metadata = lstatSync(output);
    const kind = metadata.isSymbolicLink()
      ? "symlink"
      : metadata.isDirectory()
        ? "directory"
        : "file";
    throw new Error(`GitHub Packages staging already exists as a ${kind}: ${output}`);
  }
  return output;
}

function readPackageEntries(root) {
  const packageRoot = join(root, "packages");
  const entries = new Map();
  for (const entry of readdirSync(packageRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const directory = join(packageRoot, entry.name);
    const manifestPath = join(directory, "package.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = readJson(manifestPath, "source package manifest");
    if (typeof manifest?.name !== "string") {
      throw new Error(`GitHub Packages source package has no name: ${manifestPath}`);
    }
    if (GITHUB_PACKAGE_NAMES.includes(manifest.name)) {
      if (entries.has(manifest.name)) {
        throw new Error(`GitHub Packages source package is duplicated: ${manifest.name}`);
      }
      entries.set(manifest.name, { directory, manifest, manifestPath });
    }
  }
  for (const name of GITHUB_PACKAGE_NAMES) {
    if (!entries.has(name)) throw new Error(`GitHub Packages source package is missing: ${name}`);
  }
  return entries;
}

function assertPackageVersions(entries) {
  const facade = entries.get("sytui");
  const version = facade?.manifest?.version;
  if (typeof version !== "string" || version.length === 0) {
    throw new Error("GitHub Packages source package version is missing");
  }
  for (const name of GITHUB_PACKAGE_NAMES) {
    const entry = entries.get(name);
    if (entry?.manifest?.private !== true) {
      throw new Error(`GitHub Packages source package is not private: ${name}`);
    }
    if (entry.manifest.version !== version) {
      throw new Error(
        `GitHub Packages package version mismatch: ${name} is ${String(entry.manifest.version)}, expected ${version}`,
      );
    }
  }
  return version;
}

function packageDependencyGraph(entries, version) {
  const names = new Set(GITHUB_PACKAGE_NAMES);
  const graph = new Map(GITHUB_PACKAGE_NAMES.map((name) => [name, new Set()]));
  for (const name of GITHUB_PACKAGE_NAMES) {
    const entry = entries.get(name);
    for (const field of PACKAGE_DEPENDENCY_FIELDS) {
      const dependencies = entry.manifest[field] ?? {};
      if (!isRecord(dependencies)) {
        throw new Error(`GitHub Packages ${name} ${field} section is malformed`);
      }
      for (const [dependency, requested] of Object.entries(dependencies)) {
        if (names.has(dependency)) {
          if (requested !== version) {
            throw new Error(
              `GitHub Packages internal dependency pin mismatch: ${name} requires ${dependency}@${String(requested)}, expected ${version}`,
            );
          }
          graph.get(name).add(dependency);
        } else if (dependency === "sytui" || dependency.startsWith("@sytui/")) {
          throw new Error(
            `GitHub Packages internal dependency is outside the closure: ${dependency}`,
          );
        }
      }
    }
  }
  return graph;
}

export function dependencyFirstOrder(entries, version) {
  const graph = packageDependencyGraph(entries, version);
  const visiting = new Set();
  const visited = new Set();
  const order = [];
  function visit(name) {
    if (visited.has(name)) return;
    if (visiting.has(name)) throw new Error(`GitHub Packages dependency cycle at ${name}`);
    visiting.add(name);
    for (const dependency of graph.get(name)) visit(dependency);
    visiting.delete(name);
    visited.add(name);
    order.push(name);
  }
  for (const name of GITHUB_PACKAGE_NAMES) visit(name);
  return Object.freeze(order);
}

export function transformManifest({
  manifest,
  originalName,
  publishedName,
  owner,
  repository,
  version,
}) {
  const repositoryIdentity =
    typeof repository === "string"
      ? assertRepositoryIdentity(repository)
      : parseRepository(repository?.value);
  if (repositoryIdentity.owner.toLowerCase() !== owner.toLowerCase()) {
    throw new Error(
      `GitHub Packages owner mismatch while transforming ${originalName}: ${owner} versus ${repositoryIdentity.owner}`,
    );
  }
  if (manifest.name !== originalName || manifest.version !== version || manifest.private !== true) {
    throw new Error(
      `GitHub Packages staged ${originalName} manifest is not the verified private version`,
    );
  }
  const transformed = {
    ...manifest,
    name: publishedName,
    repository: repositoryMetadata(repositoryIdentity),
  };
  delete transformed.private;
  const names = packageNameMap(owner);
  for (const field of PACKAGE_DEPENDENCY_FIELDS) {
    const dependencies = transformed[field];
    if (!isRecord(dependencies)) continue;
    const rewritten = {};
    for (const [dependency, requested] of Object.entries(dependencies)) {
      const mapped = names.get(dependency) ?? dependency;
      if (mapped in rewritten)
        throw new Error(`GitHub Packages dependency rewrite collides at ${mapped}`);
      rewritten[mapped] = requested;
    }
    transformed[field] = rewritten;
  }
  return transformed;
}

function sourceManifestSnapshot(entries) {
  return new Map(
    [...entries.values()].map(({ manifestPath }) => [manifestPath, readFileSync(manifestPath)]),
  );
}

function assertSourceManifestsUnchanged(snapshot) {
  for (const [path, expected] of snapshot) {
    let actual;
    try {
      actual = readFileSync(path);
    } catch (error) {
      throw new Error(`GitHub Packages source manifest changed: ${path}`, { cause: error });
    }
    if (!actual.equals(expected))
      throw new Error(`GitHub Packages source manifest changed: ${path}`);
  }
}

function packageDirectoryName(name) {
  return name.replaceAll("@", "").replaceAll("/", "-");
}

function runTar(args, label, { encoding = "utf8" } = {}) {
  const result = spawnSync(TAR_COMMAND, args, {
    cwd: ROOT,
    encoding,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  if (result.error !== undefined)
    throw new Error(`GitHub Packages ${label} failed`, { cause: result.error });
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr]
      .filter((value) => typeof value === "string" && value.length > 0)
      .join("\n")
      .trim();
    throw new Error(`GitHub Packages ${label} failed${detail.length > 0 ? `: ${detail}` : ""}`);
  }
  return result.stdout;
}

function assertArchiveEntries(archive, name) {
  const entries = runTar(["-tzf", archive], `listing ${name} archive`)
    .split(/\r?\n/u)
    .filter(Boolean);
  if (!entries.includes("package/package.json")) {
    throw new Error(`GitHub Packages ${name} archive has no package manifest`);
  }
  for (const entry of entries) {
    const normalized = entry.endsWith("/") ? entry.slice(0, -1) : entry;
    const parts = normalized.split("/");
    if (
      !normalized.startsWith("package/") ||
      normalized === "package" ||
      entry.includes("\\") ||
      parts.some((part) => part === "" || part === "." || part === "..")
    ) {
      throw new Error(`GitHub Packages ${name} archive path is unsafe: ${entry}`);
    }
  }
}

function extractArchive(archive, destination, name) {
  assertArchiveEntries(archive, name);
  const extraction = mkdtempSync(join(destination, ".extract-"));
  try {
    runTar(["-xzf", archive, "-C", extraction], `extracting ${name} archive`);
    const packageRoot = join(extraction, "package");
    if (!existsSync(packageRoot) || !lstatSync(packageRoot).isDirectory()) {
      throw new Error(`GitHub Packages ${name} archive did not extract a package directory`);
    }
    return packageRoot;
  } catch (error) {
    rmSync(extraction, { force: true, recursive: true });
    throw error;
  }
}

function assertExtractedTree(packageRoot, name) {
  const root = realpathSync(packageRoot);
  function visit(path) {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      const metadata = lstatSync(child);
      if (metadata.isSymbolicLink()) {
        throw new Error(`GitHub Packages ${name} staging contains a symlink: ${child}`);
      }
      if (!metadata.isFile() && !metadata.isDirectory()) {
        throw new Error(`GitHub Packages ${name} staging contains an unsupported entry: ${child}`);
      }
      const resolved = realpathSync(child);
      if (resolved !== root && !resolved.startsWith(`${root}${sep}`)) {
        throw new Error(`GitHub Packages ${name} staging escaped its directory: ${child}`);
      }
      if (metadata.isDirectory()) visit(child);
    }
  }
  visit(packageRoot);
}

function transformStagedManifest(
  packageRoot,
  { originalName, publishedName, owner, repository, version },
) {
  const manifestPath = join(packageRoot, "package.json");
  const before = readJson(manifestPath, `staged ${originalName} package manifest`);
  const expected = transformManifest({
    manifest: before,
    originalName,
    publishedName,
    owner,
    repository,
    version,
  });
  writeFileSync(manifestPath, `${JSON.stringify(expected, null, 2)}\n`);
  const written = readJson(manifestPath, `staged ${originalName} package manifest`);
  if (JSON.stringify(canonicalJson(written)) !== JSON.stringify(canonicalJson(expected))) {
    throw new Error(`GitHub Packages staged ${originalName} manifest changed during transform`);
  }
  if (
    written.private !== undefined ||
    written.name !== publishedName ||
    written.version !== version ||
    written.repository?.url !== repositoryMetadata(repository).url
  ) {
    throw new Error(`GitHub Packages staged ${originalName} manifest is not publishable`);
  }
}

function runNpmPack(directory, destination, environment, name) {
  const npm = resolveNpmInvocation({ execPath: process.execPath });
  const result = spawnSync(
    npm.command,
    [
      ...npm.args,
      "pack",
      "--ignore-scripts",
      "--pack-destination",
      destination,
      "--json",
      "--loglevel=error",
    ],
    {
      cwd: directory,
      encoding: "utf8",
      env: environment,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      shell: false,
    },
  );
  if (result.error !== undefined)
    throw new Error(`GitHub Packages packing ${name} failed`, { cause: result.error });
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr]
      .filter((value) => typeof value === "string" && value.length > 0)
      .join("\n")
      .trim();
    throw new Error(
      `GitHub Packages packing ${name} failed${detail.length > 0 ? `: ${detail}` : ""}`,
    );
  }
  let records;
  try {
    records = JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(`GitHub Packages packing ${name} returned invalid npm metadata`, {
      cause: error,
    });
  }
  const filename = records?.[0]?.filename;
  if (records?.length !== 1 || typeof filename !== "string" || filename.length === 0) {
    throw new Error(`GitHub Packages packing ${name} returned no archive`);
  }
  const archive = resolve(destination, filename);
  const archiveRelative = relative(destination, archive);
  if (
    archiveRelative === "" ||
    archiveRelative === ".." ||
    archiveRelative.startsWith(`..${sep}`) ||
    isAbsolute(archiveRelative) ||
    !existsSync(archive)
  ) {
    throw new Error(`GitHub Packages packing ${name} escaped its destination`);
  }
  return archive;
}

function packedManifest(archive, name) {
  let manifest;
  try {
    manifest = JSON.parse(
      runTar(["-xOf", archive, "package/package.json"], `reading ${name} archive manifest`),
    );
  } catch (error) {
    throw new Error(`GitHub Packages packed ${name} manifest is invalid`, { cause: error });
  }
  return manifest;
}

function archiveDigest(archive) {
  const bytes = readFileSync(archive);
  return Object.freeze({
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
  });
}

export function assertExistingPackage({ name, version, integrity, existing }) {
  if (existing === undefined || existing === null) return "new";
  if (!isRecord(existing) || existing.name !== name || existing.version !== version) {
    throw new Error(
      `GitHub Packages existing version mismatch for ${name}: expected ${version}, got ${String(existing?.version)}`,
    );
  }
  const existingIntegrity = existing.dist?.integrity ?? existing.integrity;
  if (typeof existingIntegrity !== "string" || existingIntegrity.length === 0) {
    throw new Error(`GitHub Packages existing ${name}@${version} has no immutable integrity`);
  }
  if (existingIntegrity !== integrity) {
    throw new Error(`GitHub Packages existing ${name}@${version} bytes differ from the candidate`);
  }
  return "existing";
}

export function buildPublishPlan({
  sourceRevision: revision,
  registry,
  version,
  packages,
  packageNames = GITHUB_PACKAGE_NAMES,
  scope,
  repository,
}) {
  assertSourceRevision(revision);
  assertRegistry(registry);
  if (typeof version !== "string" || version.length === 0) {
    throw new Error("GitHub Packages publish version is missing");
  }
  if (!Array.isArray(packageNames) || packageNames.length !== GITHUB_PACKAGE_NAMES.length) {
    throw new Error("GitHub Packages publish plan package names are not the exact closure");
  }
  if (new Set(packageNames).size !== packageNames.length) {
    throw new Error("GitHub Packages publish plan package names are duplicated");
  }
  if (!Array.isArray(packages) || packages.length !== packageNames.length) {
    throw new Error(
      `GitHub Packages publish plan must contain ${String(packageNames.length)} packages`,
    );
  }
  const expected = new Set(packageNames);
  const seen = new Set();
  const records = packages.map((record) => {
    if (!isRecord(record) || typeof record.name !== "string" || !expected.has(record.name)) {
      throw new Error("GitHub Packages publish plan contains an unexpected package");
    }
    if (seen.has(record.name))
      throw new Error(`GitHub Packages publish plan duplicates ${record.name}`);
    seen.add(record.name);
    if (record.version !== version) {
      throw new Error(`GitHub Packages publish plan version mismatch for ${record.name}`);
    }
    if (
      !SHA256_PATTERN.test(record.sha256) ||
      !INTEGRITY_PATTERN.test(record.integrity) ||
      !Number.isSafeInteger(record.bytes) ||
      record.bytes < 1
    ) {
      throw new Error(`GitHub Packages publish plan digest is invalid for ${record.name}`);
    }
    return {
      name: record.name,
      version: record.version,
      archive: record.archive,
      bytes: record.bytes,
      sha256: record.sha256,
      integrity: record.integrity,
      state: record.state,
      command: [
        "npm",
        "publish",
        record.archive,
        "--dry-run",
        `--registry=${registry}`,
        "--access=restricted",
      ],
    };
  });
  if (seen.size !== expected.size)
    throw new Error("GitHub Packages publish plan package set is incomplete");
  records.sort((left, right) => packageNames.indexOf(left.name) - packageNames.indexOf(right.name));
  const planScope = scope ?? packageNames[0]?.split("/", 1)[0];
  if (typeof planScope !== "string" || !/^@[a-z0-9][a-z0-9-]*$/u.test(planScope)) {
    throw new Error("GitHub Packages publish plan scope is invalid");
  }
  if (repository !== undefined) parseRepository(repository);
  return {
    schemaVersion: PLAN_SCHEMA_VERSION,
    sourceRevision: revision,
    registry,
    scope: planScope,
    ...(repository === undefined ? {} : { repository }),
    version,
    packageCount: records.length,
    packages: records,
  };
}

function assertToken(token) {
  if (typeof token !== "string" || token.length === 0) {
    throw new Error("GitHub Packages authenticated token is required");
  }
  if (/[\r\n]/u.test(token)) {
    throw new Error("GitHub Packages authenticated token must not contain line breaks");
  }
  return token;
}

function apiEndpoint(apiBase, path) {
  if (typeof apiBase !== "string" || !apiBase.startsWith("https://")) {
    throw new Error("GitHub Packages API base must use HTTPS");
  }
  return `${apiBase.replace(/\/+$/u, "")}${path}`;
}

function requestGitHubApi({ url, token }) {
  const authorization = `Authorization: Bearer ${assertToken(token)}\n`;
  const result = spawnSync(
    "curl",
    [
      "--silent",
      "--show-error",
      "--location",
      "--max-time",
      "30",
      "--header",
      "@-",
      "--header",
      `Accept: ${GITHUB_API_ACCEPT}`,
      "--write-out",
      "\n%{http_code}",
      url,
    ],
    {
      cwd: ROOT,
      encoding: "utf8",
      input: authorization,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: false,
    },
  );
  if (result.error !== undefined)
    throw new Error(`GitHub Packages API request failed: ${url}`, { cause: result.error });
  if (result.status !== 0) {
    const exitReason =
      result.status === null
        ? `signal ${result.signal ?? "unknown"}`
        : `exit status ${String(result.status)}`;
    throw new Error(`GitHub Packages API request failed: curl ${exitReason} for ${url}`);
  }
  const match = /\n(\d{3})\s*$/u.exec(result.stdout);
  if (match === null) throw new Error(`GitHub Packages API response is malformed: ${url}`);
  return { status: Number(match[1]), body: result.stdout.slice(0, match.index) };
}

function readApiJson(response, endpoint) {
  if (response.status !== 200) {
    throw new Error(
      `GitHub Packages owner visibility failed for ${endpoint}: HTTP ${String(response.status)}`,
    );
  }
  try {
    return JSON.parse(response.body);
  } catch (error) {
    throw new Error(`GitHub Packages API returned invalid JSON for ${endpoint}`, { cause: error });
  }
}

function readApiArray(response, endpoint) {
  const value = readApiJson(response, endpoint);
  if (!Array.isArray(value)) {
    throw new Error(`GitHub Packages API returned a non-list for ${endpoint}`);
  }
  return value;
}

function resolveGithubAccount({ repository, token, apiBase, request }) {
  const endpoint = apiEndpoint(apiBase, `/users/${encodeURIComponent(repository.owner)}`);
  const value = readApiJson(request({ url: endpoint, token }), endpoint);
  const type = typeof value?.type === "string" ? value.type.toLowerCase() : "";
  if (type !== "user" && type !== "organization") {
    throw new Error(`GitHub Packages owner account type is unsupported for ${repository.owner}`);
  }
  if (type === "user") {
    const authenticatedEndpoint = apiEndpoint(apiBase, "/user");
    const authenticated = readApiJson(
      request({ url: authenticatedEndpoint, token }),
      authenticatedEndpoint,
    );
    const login = typeof authenticated?.login === "string" ? authenticated.login : "";
    if (login.toLowerCase() !== repository.owner.toLowerCase()) {
      throw new Error(
        `GitHub Packages authenticated owner mismatch: expected ${repository.owner}, got ${login || "unknown"}`,
      );
    }
  }
  return Object.freeze({
    owner: repository.owner,
    repository,
    basePath: type === "organization" ? `/orgs/${encodeURIComponent(repository.owner)}` : "/user",
  });
}

function inventoryPages({ path, repository, token, apiBase, request }) {
  const records = [];
  for (let page = 1; page <= 20; page += 1) {
    const endpoint = apiEndpoint(
      apiBase,
      `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${String(page)}`,
    );
    const batch = readApiArray(request({ url: endpoint, token }), endpoint);
    records.push(...batch);
    if (batch.length < 100) return records;
  }
  throw new Error(`GitHub Packages API pagination exceeded the limit for ${repository.value}`);
}

function normalizeInventoryName(value, owner) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("GitHub Packages inventory contains a package without a name");
  }
  if (value.startsWith("@")) return value.toLowerCase();
  if (value.includes("/")) return `@${value}`.toLowerCase();
  return `@${owner.toLowerCase()}/${value}`;
}

function linkedRepository(record) {
  const repository = record?.repository;
  if (typeof repository === "string") return repository;
  if (!isRecord(repository)) return undefined;
  return repository.full_name ?? repository.fullName ?? repository.name;
}

function assertPackageAssociation(record, repository, packageName) {
  const linked = linkedRepository(record);
  if (typeof linked !== "string" || linked.length === 0) {
    throw new Error(`GitHub Packages repository association is missing for ${packageName}`);
  }
  if (linked.toLowerCase() !== repository.value.toLowerCase()) {
    throw new Error(
      `GitHub Packages repository association mismatch for ${packageName}: expected ${repository.value}, got ${linked}`,
    );
  }
}

export function authoritativePackageInventory({
  repository,
  token,
  expectedPackageNames,
  apiBase = process.env.GITHUB_API_URL ?? GITHUB_API_DEFAULT,
  request = requestGitHubApi,
} = {}) {
  const parsed = parseRepository(repository);
  assertToken(token);
  const account = resolveGithubAccount({ repository: parsed, token, apiBase, request });
  const expected =
    expectedPackageNames === undefined
      ? undefined
      : new Set(expectedPackageNames.map((name) => name.toLowerCase()));
  const records = inventoryPages({
    path: `${account.basePath}/packages?package_type=npm`,
    repository: parsed,
    token,
    apiBase,
    request,
  });
  const inventory = new Map();
  for (const record of records) {
    if (!isRecord(record)) throw new Error("GitHub Packages inventory contains a malformed record");
    const name = normalizeInventoryName(record.name, parsed.owner);
    if (expected !== undefined && !expected.has(name)) continue;
    assertPackageAssociation(record, parsed, name);
    if (inventory.has(name)) throw new Error(`GitHub Packages inventory duplicates ${name}`);
    inventory.set(name, record);
  }
  return inventory;
}

export function authoritativePackageVersions({
  repository,
  packageName,
  token,
  apiBase = process.env.GITHUB_API_URL ?? GITHUB_API_DEFAULT,
  request = requestGitHubApi,
} = {}) {
  const parsed = parseRepository(repository);
  assertToken(token);
  const scope = `@${parsed.owner.toLowerCase()}/`;
  if (typeof packageName !== "string" || !packageName.toLowerCase().startsWith(scope)) {
    throw new Error(
      `GitHub Packages package is outside the repository owner scope: ${packageName}`,
    );
  }
  const account = resolveGithubAccount({ repository: parsed, token, apiBase, request });
  const encodedName = encodeURIComponent(packageName.toLowerCase());
  const records = inventoryPages({
    path: `${account.basePath}/packages/npm/${encodedName}/versions`,
    repository: parsed,
    token,
    apiBase,
    request,
  });
  const versions = new Set();
  for (const record of records) {
    const linked = linkedRepository(record);
    if (linked !== undefined && linked.toLowerCase() !== parsed.value.toLowerCase()) {
      throw new Error(
        `GitHub Packages repository association mismatch for ${packageName}: expected ${parsed.value}, got ${linked}`,
      );
    }
    const version = record?.name ?? record?.metadata?.npm?.version ?? record?.metadata?.version;
    if (typeof version !== "string" || version.length === 0) {
      throw new Error(`GitHub Packages version inventory is malformed for ${packageName}`);
    }
    versions.add(version);
  }
  return versions;
}

export function queryExistingPackage({
  name,
  version,
  registry = GITHUB_PACKAGES_REGISTRY,
  environment = process.env,
  npm = resolveNpmInvocation({ execPath: process.execPath }),
} = {}) {
  assertRegistry(registry);
  const result = spawnSync(
    npm.command,
    [...npm.args, "view", `${name}@${version}`, "--json", `--registry=${registry}`],
    {
      cwd: ROOT,
      encoding: "utf8",
      env: environment,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      shell: false,
    },
  );
  const output = [result.stdout, result.stderr]
    .filter((value) => typeof value === "string" && value.length > 0)
    .join("\n");
  if (result.error !== undefined)
    throw new Error(`GitHub Packages lookup failed for ${name}`, { cause: result.error });
  if (result.status !== 0) {
    throw new Error(
      `GitHub Packages lookup is ambiguous for ${name}; authenticated inventory did not prove visibility (HTTP/CLI status ${String(result.status)}): ${output.trim()}`,
    );
  }
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(`GitHub Packages lookup returned invalid metadata for ${name}`, {
      cause: error,
    });
  }
}

export function prepareGitHubPackagesPublish({
  root = ROOT,
  repository,
  closureDirectory,
  stagingDirectory,
  expectedSourceRevision,
  registry = GITHUB_PACKAGES_REGISTRY,
  checkExisting = false,
  token = process.env.NODE_AUTH_TOKEN,
  apiBase = process.env.GITHUB_API_URL ?? GITHUB_API_DEFAULT,
  packageInventory,
  versionInventory = authoritativePackageVersions,
  existingPackages,
  query = queryExistingPackage,
  environment = {
    ...process.env,
    SOURCE_DATE_EPOCH: "0",
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_loglevel: "error",
    npm_config_registry: GITHUB_PACKAGES_REGISTRY,
  },
} = {}) {
  assertRegistry(registry);
  const repositoryIdentity = assertRepositoryIdentity(repository);
  if (typeof closureDirectory !== "string" || closureDirectory.length === 0) {
    throw new Error("GitHub Packages packaged closure is required");
  }
  if (typeof stagingDirectory !== "string" || stagingDirectory.length === 0) {
    throw new Error("GitHub Packages staging directory is required");
  }
  const sourceEntries = readPackageEntries(root);
  const sourceSnapshots = sourceManifestSnapshot(sourceEntries);
  const version = assertPackageVersions(sourceEntries);
  const order = dependencyFirstOrder(sourceEntries, version);
  const names = packageNameMap(repositoryIdentity.owner);
  const publishedOrder = order.map((name) => names.get(name));
  if (publishedOrder.some((name) => name === undefined)) {
    throw new Error("GitHub Packages dependency order is incomplete");
  }
  const revision = assertSourceRevision(expectedSourceRevision ?? sourceRevision(root));
  assertPackagedClosure(closureDirectory, {
    expectedSourceRevision: revision,
    repositoryRoot: root,
  });
  const archivePaths = packagedClosureArchives(closureDirectory, GITHUB_PACKAGE_NAMES, {
    expectedSourceRevision: revision,
  });
  const staging = assertExternalStaging(root, stagingDirectory);
  mkdirSync(join(staging, "packages"), { recursive: true });
  const archiveDirectory = join(staging, "archives");
  mkdirSync(archiveDirectory, { recursive: true });
  let visiblePackages;
  if (checkExisting) {
    assertToken(token);
    visiblePackages =
      packageInventory ??
      authoritativePackageInventory({
        repository: repositoryIdentity.value,
        token,
        expectedPackageNames: publishedOrder,
        apiBase,
      });
  }
  const records = [];
  try {
    for (const name of order) {
      const archive = archivePaths.get(name);
      if (archive === undefined) throw new Error(`GitHub Packages closure is missing ${name}`);
      const publishedName = names.get(name);
      if (publishedName === undefined)
        throw new Error(`GitHub Packages name map is missing ${name}`);
      const extracted = extractArchive(archive, staging, name);
      const packageRoot = join(staging, "packages", packageDirectoryName(publishedName));
      renameSync(extracted, packageRoot);
      rmSync(dirname(extracted), { force: true, recursive: true });
      assertExtractedTree(packageRoot, name);
      transformStagedManifest(packageRoot, {
        originalName: name,
        publishedName,
        owner: repositoryIdentity.owner,
        repository: repositoryIdentity,
        version,
      });
      const publishArchive = runNpmPack(packageRoot, archiveDirectory, environment, publishedName);
      const metadata = packedManifest(publishArchive, publishedName);
      if (
        metadata.name !== publishedName ||
        metadata.version !== version ||
        metadata.private !== undefined ||
        metadata.repository?.url !== repositoryMetadata(repositoryIdentity).url
      ) {
        throw new Error(
          `GitHub Packages packed ${publishedName} metadata is not the exact publish candidate`,
        );
      }
      const digest = archiveDigest(publishArchive);
      let state = "unchecked";
      if (checkExisting) {
        const packageVisible = visiblePackages.has(publishedName);
        let metadataFromRegistry;
        if (packageVisible) {
          const versions = versionInventory({
            repository: repositoryIdentity.value,
            packageName: publishedName,
            token,
            apiBase,
          });
          if (versions.has(version)) {
            metadataFromRegistry =
              existingPackages instanceof Map
                ? existingPackages.get(publishedName)
                : existingPackages?.[publishedName];
            if (metadataFromRegistry === undefined) {
              metadataFromRegistry = query({
                name: publishedName,
                version,
                registry,
                environment,
              });
            }
            state = assertExistingPackage({
              name: publishedName,
              version,
              integrity: digest.integrity,
              existing: metadataFromRegistry,
            });
          } else {
            state = "new";
          }
        } else {
          state = "new";
        }
      }
      records.push({
        name: publishedName,
        version,
        archive: relative(staging, publishArchive).replaceAll("\\", "/"),
        ...digest,
        state,
      });
    }
    const plan = buildPublishPlan({
      sourceRevision: revision,
      registry,
      version,
      packages: records,
      packageNames: publishedOrder,
      scope: `@${repositoryIdentity.owner.toLowerCase()}`,
      repository: repositoryIdentity.value,
    });
    const planPath = join(staging, "publish-plan.json");
    writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`);
    assertSourceManifestsUnchanged(sourceSnapshots);
    return Object.freeze({ stagingDirectory: staging, planPath, plan });
  } catch (error) {
    assertSourceManifestsUnchanged(sourceSnapshots);
    throw error;
  }
}

export function parseArguments(argumentsList = process.argv.slice(2)) {
  const args = [...argumentsList];
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    return Object.freeze({ help: true });
  }
  const options = { help: false, dryRun: false, checkExisting: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (argument === "--check-existing") {
      options.checkExisting = true;
      continue;
    }
    const match = /^(--closure|--staging|--source-sha|--registry|--repository)=(.*)$/u.exec(
      argument,
    );
    if (match !== null) {
      const optionName = {
        "--closure": "closure",
        "--staging": "staging",
        "--source-sha": "sourceSha",
        "--registry": "registry",
        "--repository": "repository",
      }[match[1]];
      options[optionName] = match[2];
      continue;
    }
    throw new Error(`unknown GitHub Packages option: ${argument}`);
  }
  if (!options.dryRun) throw new Error("GitHub Packages pipeline requires --dry-run");
  if (
    options.closure === undefined ||
    options.staging === undefined ||
    options.repository === undefined
  ) {
    throw new Error("GitHub Packages pipeline requires --closure, --staging, and --repository");
  }
  return Object.freeze(options);
}

export function publishHelp() {
  return [
    "Usage:",
    "  node scripts/github-packages-publish.mjs --dry-run --closure=<dir> --staging=<dir>",
    "      --repository=<owner/name> [--source-sha=<40-char-sha>] [--check-existing]",
    "",
    "The command stages verified package archives outside the checkout, removes only",
    "the private manifest field, rewrites owner-scoped names and dependencies, and writes",
    "a GitHub Packages dry-run plan. It never",
    "uploads or invokes npm publish. The registry is fixed to https://npm.pkg.github.com.",
  ].join("\n");
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    const options = parseArguments();
    if (options.help) {
      process.stdout.write(`${publishHelp()}\n`);
    } else {
      const revision =
        options.sourceSha ?? process.env.SYTUI_SOURCE_REVISION ?? sourceRevision(ROOT);
      const result = prepareGitHubPackagesPublish({
        repository: options.repository,
        closureDirectory: resolve(options.closure),
        stagingDirectory: resolve(options.staging),
        expectedSourceRevision: revision,
        registry: options.registry ?? GITHUB_PACKAGES_REGISTRY,
        checkExisting: options.checkExisting,
      });
      process.stdout.write(`${JSON.stringify(result.plan, null, 2)}\n`);
      process.stdout.write("github-packages: dry-run plan created; no upload\n");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`github-packages: ${message}\n`);
    process.exitCode = 1;
  }
}
