import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve, win32 } from "node:path";
import { verifyLocalActCheckout } from "../../../scripts/local-act-checkout.mjs";

const REPOSITORY_ROOT = resolve(import.meta.dirname, "../../..");
const OXFMT_PACKAGE_PATH = resolve(REPOSITORY_ROOT, "node_modules/oxfmt/package.json");
const OXFMT_CONFIG_PATH = resolve(REPOSITORY_ROOT, ".oxfmtrc.json");
const TRUSTED_GIT_DIRECTORIES = Object.freeze([
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/opt/local/bin",
]);
const TRUSTED_WINDOWS_GIT_DIRECTORIES = Object.freeze([
  // Keep Windows discovery on fixed protected roots; never derive candidates from PATH or env.
  "C:\\Program Files\\Git\\cmd",
  "C:\\Program Files\\Git\\bin",
  "C:\\Program Files (x86)\\Git\\cmd",
  "C:\\Program Files (x86)\\Git\\bin",
]);
function assertRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("native provenance oxfmt package is malformed");
  return value;
}

export function prettyJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function canonicalSpecJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalSpecJson).join(",")}]`;
  return `{${Object.keys(value)
    .toSorted()
    .map((key) => `${JSON.stringify(key)}:${canonicalSpecJson(value[key])}`)
    .join(",")}}`;
}

export function assertCanonicalManifestDigest(manifest, label, sha256) {
  const { manifestDigest, ...payload } = manifest;
  if (sha256(Buffer.from(canonicalSpecJson(payload))) !== manifestDigest) {
    throw new Error(`native provenance ${label} digest is stale`);
  }
}

function windowsPathChain(path) {
  const chain = [];
  let current = path;
  while (true) {
    chain.push(current);
    const parent = win32.dirname(current);
    if (parent === current) return chain.toReversed();
    current = parent;
  }
}

function comparableWindowsPath(path) {
  const normalized = win32.normalize(path);
  return (normalized.length > 3 ? normalized.replace(/[\\/]$/u, "") : normalized).toLowerCase();
}

function inspectTrustedWindowsExecutable(path, lstat, realpath) {
  // Canonicalize every parent so file and directory reparse points fail closed.
  for (const entry of windowsPathChain(path)) {
    let metadata;
    try {
      metadata = lstat(entry);
    } catch (error) {
      if (error?.code === "ENOENT") return false;
      throw error;
    }
    if (metadata.isSymbolicLink()) return false;
    let canonical;
    try {
      canonical = realpath(entry);
    } catch (error) {
      if (error?.code === "ENOENT") return false;
      throw error;
    }
    if (comparableWindowsPath(canonical) !== comparableWindowsPath(entry)) return false;
    if (entry === path ? !metadata.isFile() : !metadata.isDirectory()) return false;
  }
  return true;
}

export function trustedGitExecutable({
  platform = process.platform,
  inspect = statSync,
  lstat = lstatSync,
  realpath = realpathSync,
} = {}) {
  const windows = platform === "win32";
  const suffix = windows ? ".exe" : "";
  const pathApi = windows ? win32 : { join, resolve };
  const directories = windows ? TRUSTED_WINDOWS_GIT_DIRECTORIES : TRUSTED_GIT_DIRECTORIES;
  const candidates = directories.map((directory) => pathApi.join(directory, `git${suffix}`));
  const visited = new Set();
  for (const candidate of candidates) {
    const path = pathApi.resolve(candidate);
    const identity = windows ? path.toLowerCase() : path;
    if (visited.has(identity)) continue;
    visited.add(identity);
    if (windows) {
      if (inspectTrustedWindowsExecutable(path, lstat, realpath)) return path;
      continue;
    }
    try {
      const metadata = inspect(path);
      if (metadata.isFile() && (metadata.mode & 0o111) !== 0) return path;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  throw new Error("native provenance trusted Git executable is missing");
}

export function runTrustedGit(
  args,
  root,
  {
    environment: inheritedEnvironment = process.env,
    platform = process.platform,
    lstat = lstatSync,
    realpath = realpathSync,
    execute = execFileSync,
  } = {},
) {
  let safeDirectory;
  // Hosted Forgejo also sets ACT; only the local wrapper supplies an isolated Git store.
  if (inheritedEnvironment.ACT === "true" && inheritedEnvironment.SYTUI_GIT_DIR !== undefined) {
    const checkout = verifyLocalActCheckout({
      act: inheritedEnvironment.ACT,
      gitDirectory: inheritedEnvironment.SYTUI_GIT_DIR,
      workspace: inheritedEnvironment.GITHUB_WORKSPACE,
      currentDirectory: root,
      realpath,
    });
    if (platform === "linux") {
      safeDirectory = checkout.workspace;
    }
  }
  const environment = Object.fromEntries(
    Object.entries(inheritedEnvironment).filter(([name]) => !name.toLowerCase().startsWith("git_")),
  );
  Object.assign(environment, {
    GIT_CONFIG_GLOBAL: platform === "win32" ? "NUL" : "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
  });
  return execute(
    trustedGitExecutable({ platform, lstat, realpath }),
    [
      ...(safeDirectory === undefined ? [] : ["-c", `safe.directory=${safeDirectory}`]),
      "--no-replace-objects",
      ...args,
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: environment,
    },
  );
}

export function formatGeneratedJson(path) {
  if (!existsSync(OXFMT_PACKAGE_PATH))
    throw new Error("native provenance requires the repository oxfmt dependency");
  let formatterPackage;
  try {
    formatterPackage = assertRecord(JSON.parse(readFileSync(OXFMT_PACKAGE_PATH, "utf8")));
  } catch (error) {
    throw new Error("native provenance could not read the oxfmt package", { cause: error });
  }
  const formatterBin =
    typeof formatterPackage.bin === "string" ? formatterPackage.bin : formatterPackage.bin?.oxfmt;
  if (typeof formatterBin !== "string")
    throw new Error("native provenance oxfmt package does not declare its CLI");
  const formatterCli = resolve(dirname(OXFMT_PACKAGE_PATH), formatterBin);
  execFileSync(process.execPath, [formatterCli, "--config", OXFMT_CONFIG_PATH, "--write", path], {
    cwd: REPOSITORY_ROOT,
    stdio: "inherit",
  });
}

export function assertAggregateArtifactChecksums(context, manifest, checksums, recordFields) {
  const { assertExactKeys, sha256Pattern: SHA256_PATTERN } = context;
  const manifestRecords = manifest.artifacts;
  if (!Array.isArray(checksums.artifacts)) {
    throw new Error("native provenance aggregate artifact checksums are missing");
  }
  if (!Array.isArray(manifestRecords)) {
    throw new Error("native provenance aggregate manifest artifacts are missing");
  }
  const expected = new Map();
  for (const value of manifestRecords) {
    const manifestRecord = assertExactKeys(
      value,
      recordFields,
      "aggregate manifest artifact record",
    );
    if (manifestRecord.available !== true) continue;
    if (typeof manifestRecord.artifact !== "string" || expected.has(manifestRecord.artifact)) {
      throw new Error("native provenance aggregate artifact paths are duplicated");
    }
    expected.set(manifestRecord.artifact, manifestRecord);
  }
  if (checksums.artifacts.length !== expected.size) {
    throw new Error(
      "native provenance aggregate artifact checksums are not an exact one-to-one set",
    );
  }
  const seen = new Set();
  for (const value of checksums.artifacts) {
    const record = assertExactKeys(
      value,
      ["path", "sha256", "bytes"],
      "aggregate artifact checksum record",
    );
    if (
      typeof record.path !== "string" ||
      seen.has(record.path) ||
      !SHA256_PATTERN.test(record.sha256) ||
      !Number.isSafeInteger(record.bytes) ||
      record.bytes < 1
    ) {
      throw new Error("native provenance aggregate artifact checksums are malformed or duplicated");
    }
    const expectedRecord = expected.get(record.path);
    if (
      expectedRecord === undefined ||
      record.sha256 !== expectedRecord.sha256 ||
      record.bytes !== expectedRecord.bytes
    ) {
      throw new Error(
        "native provenance aggregate artifact checksums are not an exact one-to-one set",
      );
    }
    seen.add(record.path);
  }
  if (seen.size !== expected.size) {
    throw new Error(
      "native provenance aggregate artifact checksums are not an exact one-to-one set",
    );
  }
}
