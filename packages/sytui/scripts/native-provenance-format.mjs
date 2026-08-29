import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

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

function trustedGitExecutable() {
  const suffix = process.platform === "win32" ? ".exe" : "";
  const candidates = TRUSTED_GIT_DIRECTORIES.map((directory) => join(directory, `git${suffix}`));
  if (process.platform === "win32") {
    const systemRoot = process.env.SystemRoot;
    if (typeof systemRoot === "string" && systemRoot.length > 0) {
      candidates.push(join(systemRoot, "System32", `git${suffix}`));
    }
  }
  for (const candidate of candidates) {
    const path = resolve(candidate);
    try {
      const metadata = statSync(path);
      if (metadata.isFile() && (process.platform === "win32" || (metadata.mode & 0o111) !== 0)) {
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
