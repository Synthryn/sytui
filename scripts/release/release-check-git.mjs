import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SOURCE_REVISION_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const SOURCE_OBJECT_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const GENERATED_OUTPUT_PATHS = Object.freeze([
  "node_modules/",
  "target/",
  "dist/",
  "coverage/",
  ".cache/",
  "debug/",
  "packages/*/node_modules/",
  "packages/*/dist/",
  "packages/*/coverage/",
  "packages/sytui/.native-cells/",
  "packages/sytui/LICENSE",
  "packages/sytui/THIRD-PARTY-NOTICES",
  "native/*/dist/",
  "native/*/LICENSE",
  "native/*/THIRD-PARTY-NOTICES",
  "native/*/native-artifacts.json",
  "showcase/node_modules/",
  "showcase/dist/",
  "showcase/coverage/",
]);
const PRIVATE_LOCAL_PATHS = Object.freeze(["AGENTS.md", "PLAN.md"]);
const RELEASE_GIT_CONFIG_KEY_PATTERN =
  /^(?:credential(?:\..*)?\.helper|http(?:\..*)?\.extraheader)$/iu;
const TRUSTED_GIT_DIRECTORIES = Object.freeze([
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/opt/homebrew/bin",
  "/opt/local/bin",
]);
function releaseGitEnvironment() {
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
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
  });
  return environment;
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
    const absoluteCandidate = resolve(candidate);
    let metadata;
    try {
      metadata = lstatSync(absoluteCandidate);
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw new Error(`release trusted Git executable cannot be inspected: ${absoluteCandidate}`, {
        cause: error,
      });
    }
    let executable = absoluteCandidate;
    if (metadata.isSymbolicLink()) {
      try {
        executable = realpathSync(absoluteCandidate);
        metadata = lstatSync(executable);
      } catch (error) {
        throw new Error(
          `release trusted Git executable cannot be inspected: ${absoluteCandidate}`,
          {
            cause: error,
          },
        );
      }
    }
    if (!metadata.isFile()) continue;
    if (process.platform !== "win32" && (metadata.mode & 0o111) === 0) continue;
    return executable;
  }
  throw new Error("release trusted Git executable is missing");
}

function readGit(args, root, label, { allowMissing = false, executable } = {}) {
  const git = executable ?? trustedGitExecutable();
  if (!isAbsolute(git)) {
    throw new Error(`release ${label} requires an absolute Git executable`);
  }
  const result = spawnSync(git, ["--no-replace-objects", ...args], {
    cwd: root,
    encoding: "utf8",
    env: releaseGitEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  if (result.error !== undefined) {
    throw new Error(`release ${label} cannot be inspected: ${result.error.message}`, {
      cause: result.error,
    });
  }
  if (result.status !== 0 && !(allowMissing && result.status === 1)) {
    const detail = [result.stdout, result.stderr]
      .filter((value) => typeof value === "string" && value.length > 0)
      .join("\n")
      .trim();
    throw new Error(
      `release ${label} cannot be inspected${detail.length > 0 ? `: ${detail}` : ""}`,
    );
  }
  return result.stdout;
}

function generatedOutputPath(path) {
  const normalized = path.replaceAll("\\", "/").replace(/\/+$/u, "");
  if (normalized.length === 0) return false;
  const pathSegments = normalized.split("/");
  return GENERATED_OUTPUT_PATHS.some((pattern) => {
    const directoryPattern = pattern.endsWith("/");
    const patternSegments = pattern.replace(/\/$/u, "").split("/");
    if (!directoryPattern && pathSegments.length !== patternSegments.length) return false;
    if (directoryPattern && pathSegments.length < patternSegments.length) return false;
    return patternSegments.every(
      (segment, index) => segment === "*" || segment === pathSegments[index],
    );
  });
}

function privateLocalPath(path) {
  return PRIVATE_LOCAL_PATHS.includes(path);
}

function releaseTreeEntries(output) {
  const entries = [];
  for (const record of output.split("\0")) {
    if (record.length === 0) continue;
    const separator = record.indexOf("\t");
    if (separator <= 0 || separator === record.length - 1) {
      throw new Error("release source tree is malformed");
    }
    const metadata = record.slice(0, separator).split(" ");
    if (metadata.length !== 3 || metadata.some((value) => value.length === 0)) {
      throw new Error("release source tree is malformed");
    }
    entries.push({
      mode: metadata[0],
      object: metadata[2],
      path: record.slice(separator + 1),
      type: metadata[1],
    });
  }
  return entries;
}

function gitBlobDigest(contents, objectFormat) {
  const algorithm = objectFormat === "sha256" ? "sha256" : "sha1";
  const hash = createHash(algorithm);
  hash.update(`blob ${String(contents.byteLength)}\0`);
  hash.update(contents);
  return hash.digest("hex");
}

function trackedWorktreeMismatches(root, revision, entries, executable) {
  const objectFormat = readGit(
    ["rev-parse", "--show-object-format"],
    root,
    "source object format",
    { executable },
  ).trim();
  if (objectFormat !== "sha1" && objectFormat !== "sha256") {
    throw new Error("release source object format is unsupported");
  }
  const objectLength = objectFormat === "sha256" ? 64 : 40;
  const tree =
    entries ??
    releaseTreeEntries(
      readGit(["ls-tree", "--full-tree", "-r", "-z", revision], root, "source tree entries", {
        executable,
      }),
    );
  const repositoryRoot = resolve(root);
  const mismatches = [];
  for (const entry of tree) {
    if (!SOURCE_OBJECT_PATTERN.test(entry.object) || entry.object.length !== objectLength) {
      throw new Error("release source tree contains an invalid object id");
    }
    const path = resolve(repositoryRoot, entry.path);
    if (path !== repositoryRoot && !path.startsWith(`${repositoryRoot}${sep}`)) {
      mismatches.push(entry.path);
      continue;
    }
    let metadata;
    try {
      metadata = lstatSync(path);
    } catch (error) {
      if (error?.code === "ENOENT") {
        mismatches.push(entry.path);
        continue;
      }
      throw new Error(`release source/worktree path cannot be inspected: ${entry.path}`, {
        cause: error,
      });
    }
    if (entry.type !== "blob") {
      mismatches.push(entry.path);
      continue;
    }
    const isSymlink = entry.mode === "120000";
    if (isSymlink !== metadata.isSymbolicLink()) {
      mismatches.push(entry.path);
      continue;
    }
    if (!isSymlink && (!entry.mode.startsWith("100") || !metadata.isFile())) {
      mismatches.push(entry.path);
      continue;
    }
    let contents;
    try {
      contents = isSymlink ? Buffer.from(readlinkSync(path)) : readFileSync(path);
    } catch (error) {
      throw new Error(`release source/worktree path cannot be read: ${entry.path}`, {
        cause: error,
      });
    }
    if (gitBlobDigest(contents, objectFormat) !== entry.object) {
      mismatches.push(entry.path);
      continue;
    }
    if (
      !isSymlink &&
      process.platform !== "win32" &&
      ((metadata.mode & 0o111) !== 0) !== (entry.mode === "100755")
    ) {
      mismatches.push(entry.path);
    }
  }
  return mismatches;
}

function assertReleaseGitConfiguration(root, executable) {
  const output = readGit(
    [
      "config",
      "--includes",
      "--null",
      "--name-only",
      "--show-scope",
      "--get-regexp",
      "credential|extraheader",
    ],
    root,
    "repository Git configuration",
    { allowMissing: true, executable },
  );
  const fields = output.split("\0");
  if (fields.at(-1) === "") fields.pop();
  if (fields.length % 2 !== 0) {
    throw new Error("release repository Git configuration is malformed");
  }
  const unsafeKeys = [];
  for (let index = 0; index < fields.length; index += 2) {
    const scope = fields[index];
    const key = fields[index + 1];
    if (scope !== "local" && scope !== "worktree") continue;
    if (RELEASE_GIT_CONFIG_KEY_PATTERN.test(key)) unsafeKeys.push(key);
  }
  if (unsafeKeys.length > 0) {
    throw new Error(
      "release repository Git configuration contains credential helpers or authorization extraheaders",
    );
  }
}

function releaseStatusEntries(output) {
  const records = output.split("\0");
  const entries = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record.length === 0) continue;
    if (record.length < 4 || record[2] !== " ") {
      throw new Error("release source/worktree status is malformed");
    }
    const status = record.slice(0, 2);
    const path = record.slice(3);
    if (path.length === 0) throw new Error("release source/worktree status has no path");
    entries.push({ status, path });
    if (status[0] === "R" || status[0] === "C") {
      const previousPath = records[index + 1];
      if (previousPath === undefined || previousPath.length === 0) {
        throw new Error("release source/worktree rename status has no source path");
      }
      entries.push({ status, path: previousPath });
      index += 1;
    }
  }
  return entries;
}

export function assertCleanReleaseSource(root = ROOT, expected) {
  const executable = trustedGitExecutable();
  const repositoryRoot = readGit(["rev-parse", "--show-toplevel"], root, "source repository", {
    executable,
  }).trim();
  if (realpathSync(repositoryRoot) !== realpathSync(root)) {
    throw new Error("release source/worktree is not the repository root");
  }
  assertReleaseGitConfiguration(root, executable);
  const revision = readGit(["rev-parse", "--verify", "HEAD^{commit}"], root, "source revision", {
    executable,
  }).trim();
  if (!SOURCE_REVISION_PATTERN.test(revision)) {
    throw new Error("release source/worktree candidate revision is invalid");
  }
  const tree = readGit(["rev-parse", "--verify", `${revision}^{tree}`], root, "source tree", {
    executable,
  }).trim();
  if (!SOURCE_REVISION_PATTERN.test(tree)) {
    throw new Error("release source/worktree candidate tree is invalid");
  }
  if (expected !== undefined && (expected.revision !== revision || expected.tree !== tree)) {
    throw new Error(
      "release source/worktree candidate revision changed while the gate was running",
    );
  }
  const output = readGit(
    ["status", "--porcelain=v1", "--untracked-files=all", "--ignored=matching", "-z"],
    root,
    "source/worktree status",
    { executable },
  );
  const treeEntries = releaseTreeEntries(
    readGit(["ls-tree", "--full-tree", "-r", "-z", revision], root, "source tree entries", {
      executable,
    }),
  );
  const trackedPaths = new Set(treeEntries.map(({ path }) => path));
  const dirty = releaseStatusEntries(output).filter(
    ({ status, path }) =>
      !(
        (generatedOutputPath(path) || privateLocalPath(path)) &&
        !trackedPaths.has(path) &&
        (status === "??" || status === "!!")
      ),
  );
  for (const path of trackedWorktreeMismatches(root, revision, treeEntries, executable)) {
    if (!dirty.some((entry) => entry.path === path)) dirty.push({ path, status: " M" });
  }
  if (dirty.length > 0) {
    throw new Error(
      `release source/worktree is dirty or untracked at ${revision}:\n${dirty
        .map(({ status, path }) => `${status} ${path}`)
        .join("\n")}`,
    );
  }
  return Object.freeze({ revision, tree });
}
