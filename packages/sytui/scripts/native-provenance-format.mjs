import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve, win32 } from "node:path";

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
  "C:\\Program Files\\Git\\cmd",
  "C:\\Program Files\\Git\\bin",
  "C:\\Program Files (x86)\\Git\\cmd",
  "C:\\Program Files (x86)\\Git\\bin",
]);
const WINDOWS_PROGRAM_FILES_ROOTS = Object.freeze([
  Object.freeze({ environment: "ProgramFiles", leaf: "Program Files" }),
  Object.freeze({ environment: "ProgramFiles(x86)", leaf: "Program Files (x86)" }),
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

function normalizedWindowsRoot(value) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value !== value.trim() ||
    !/^[A-Za-z]:[\\/]/u.test(value)
  ) {
    return null;
  }
  return win32.resolve(value);
}

function environmentValue(environment, name) {
  const direct = environment[name];
  if (typeof direct === "string") return direct;
  const key = Object.keys(environment).find(
    (candidate) => candidate.toLowerCase() === name.toLowerCase(),
  );
  return key === undefined ? undefined : environment[key];
}

function trustedWindowsDriveRoot(value, leaf) {
  const root = normalizedWindowsRoot(value);
  if (root === null || win32.basename(root).toLowerCase() !== leaf.toLowerCase()) return null;
  if (win32.dirname(root).toLowerCase() !== win32.parse(root).root.toLowerCase()) return null;
  return root;
}

function windowsGitDirectories(environment) {
  const directories = [...TRUSTED_WINDOWS_GIT_DIRECTORIES];
  for (const { environment: name, leaf } of WINDOWS_PROGRAM_FILES_ROOTS) {
    const root = trustedWindowsDriveRoot(environmentValue(environment, name), leaf);
    if (root === null) continue;
    directories.push(win32.join(root, "Git", "cmd"), win32.join(root, "Git", "bin"));
  }
  const systemRoot = trustedWindowsDriveRoot(
    environmentValue(environment, "SystemRoot"),
    "Windows",
  );
  if (systemRoot !== null) directories.push(win32.join(systemRoot, "System32"));
  return directories;
}

export function trustedGitExecutable({
  platform = process.platform,
  environment = process.env,
  inspect = statSync,
} = {}) {
  const windows = platform === "win32";
  const suffix = windows ? ".exe" : "";
  const pathApi = windows ? win32 : { join, resolve };
  const directories = windows ? windowsGitDirectories(environment) : TRUSTED_GIT_DIRECTORIES;
  const candidates = directories.map((directory) => pathApi.join(directory, `git${suffix}`));
  const visited = new Set();
  for (const candidate of candidates) {
    const path = pathApi.resolve(candidate);
    const identity = windows ? path.toLowerCase() : path;
    if (visited.has(identity)) continue;
    visited.add(identity);
    try {
      const metadata = inspect(path);
      if (metadata.isFile() && (windows || (metadata.mode & 0o111) !== 0)) {
        return path;
      }
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  throw new Error("native provenance trusted Git executable is missing");
}

export function runTrustedGit(args, root) {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !name.startsWith("GIT_CONFIG_") &&
        ![
          "GIT_DIR",
          "GIT_WORK_TREE",
          "GIT_INDEX_FILE",
          "GIT_COMMON_DIR",
          "GIT_OBJECT_DIRECTORY",
          "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        ].includes(name),
    ),
  );
  Object.assign(environment, {
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
  });
  return execFileSync(trustedGitExecutable(), ["--no-replace-objects", ...args], {
    cwd: root,
    encoding: "utf8",
    env: environment,
  });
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
