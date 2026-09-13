#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { trustedGitExecutable } from "../packages/sytui/scripts/native-provenance-format.mjs";

const SOURCE_REVISION_PATTERN = /^[0-9a-f]{40}$/u;
const STORE_PREFIX = "sytui-act-git-";
const MAX_OBJECT_BYTES = 128 * 1024 * 1024;
const LOCAL_ACT_GIT_DIR = "/sytui-act-git";
const GIT_SPECIAL_PATH_CHARACTERS = Object.freeze(["*", "?", "[", "]", "~", "%", "\\"]);

function fail(message) {
  throw new Error(`local Act Git store: ${message}`);
}

function hasControlCharacter(path) {
  for (const character of path) {
    const code = character.codePointAt(0);
    if (code !== undefined && (code <= 0x1f || (code >= 0x7f && code <= 0x9f))) return true;
  }
  return false;
}

function assertSafeGitPath(path, label) {
  if (
    typeof path !== "string" ||
    path.length === 0 ||
    !path.startsWith("/") ||
    hasControlCharacter(path) ||
    GIT_SPECIAL_PATH_CHARACTERS.some((character) => path.includes(character))
  ) {
    fail(`${label} is not a literal physical path`);
  }
}

export function verifyLocalActCheckout({
  act = process.env.ACT,
  gitDirectory = process.env.SYTUI_GIT_DIR,
  workspace = process.env.GITHUB_WORKSPACE,
  currentDirectory = process.cwd(),
  realpath = realpathSync,
} = {}) {
  if (act !== "true") return null;
  if (gitDirectory !== LOCAL_ACT_GIT_DIR) fail(`ACT requires SYTUI_GIT_DIR=${LOCAL_ACT_GIT_DIR}`);
  assertSafeGitPath(workspace, "GITHUB_WORKSPACE");
  let physicalCurrent;
  let physicalWorkspace;
  try {
    physicalCurrent = realpath(currentDirectory);
    physicalWorkspace = realpath(workspace);
  } catch (error) {
    throw new Error("local Act Git store: could not resolve the checkout path", { cause: error });
  }
  assertSafeGitPath(physicalCurrent, "current checkout");
  assertSafeGitPath(physicalWorkspace, "GITHUB_WORKSPACE");
  if (physicalCurrent !== physicalWorkspace)
    fail("GITHUB_WORKSPACE does not match the physical current checkout");
  return Object.freeze({ gitDirectory: LOCAL_ACT_GIT_DIR, workspace: physicalCurrent });
}

function gitEnvironment(overrides = {}) {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.toLowerCase().startsWith("git_")),
  );
  Object.assign(environment, {
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    ...overrides,
  });
  return environment;
}

function gitText(git, args, cwd, environment = gitEnvironment()) {
  return execFileSync(git, args, { cwd, encoding: "utf8", env: environment }).trim();
}

function gitBytes(git, args, cwd, environment = gitEnvironment()) {
  return execFileSync(git, args, {
    cwd,
    encoding: "buffer",
    env: environment,
    maxBuffer: MAX_OBJECT_BYTES,
  });
}

function gitStoreText(git, store, repositoryRoot, args) {
  return gitText(
    git,
    ["--git-dir", store, "--work-tree", repositoryRoot, ...args],
    repositoryRoot,
    gitEnvironment(),
  );
}

function copyObject({ git, repositoryRoot, objectsRoot, type, objectId, copied }) {
  if (copied.has(objectId)) return;
  const body = gitBytes(git, ["cat-file", type, objectId], repositoryRoot);
  const result = spawnSync(git, ["hash-object", "-w", "--stdin", "-t", type], {
    cwd: repositoryRoot,
    env: gitEnvironment({ GIT_OBJECT_DIRECTORY: objectsRoot }),
    input: body,
    encoding: "utf8",
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) fail(`could not copy ${type} ${objectId}`);
  if (result.stdout.trim() !== objectId)
    fail(`copied ${type} ${objectId} with a different identity`);
  copied.add(objectId);
}

function copyTree({ git, repositoryRoot, objectsRoot, treeId, copied }) {
  copyObject({
    git,
    repositoryRoot,
    objectsRoot,
    type: "tree",
    objectId: treeId,
    copied,
  });
  const entries = gitBytes(git, ["ls-tree", "-z", treeId], repositoryRoot)
    .toString("utf8")
    .split("\0")
    .filter((entry) => entry.length > 0);
  for (const entry of entries) {
    const separator = entry.indexOf("\t");
    if (separator < 0) fail(`tree ${treeId} has a malformed entry`);
    const [mode, type, objectId] = entry.slice(0, separator).split(" ");
    if (!/^[0-7]{6}$/u.test(mode) || !SOURCE_REVISION_PATTERN.test(objectId)) {
      fail(`tree ${treeId} has a malformed entry identity`);
    }
    if (type === "tree") {
      copyTree({ git, repositoryRoot, objectsRoot, treeId: objectId, copied });
    } else if (type === "blob") {
      copyObject({
        git,
        repositoryRoot,
        objectsRoot,
        type,
        objectId,
        copied,
      });
    } else if (type === "commit") {
      copyObject({
        git,
        repositoryRoot,
        objectsRoot,
        type,
        objectId,
        copied,
      });
    } else {
      fail(`tree ${treeId} contains unsupported object type ${type}`);
    }
  }
}

function writeStoreConfig(store) {
  writeFileSync(
    join(store, "config"),
    [
      "[core]",
      "\trepositoryformatversion = 0",
      "\tfilemode = false",
      "\tbare = false",
      "\tlogallrefupdates = false",
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
}

function assertStoreShape(store, sourceRevision, copied) {
  const entries = readdirSync(store).toSorted();
  if (entries.join("\0") !== ["HEAD", "config", "index", "objects", "refs"].join("\0"))
    fail("isolated store contains unexpected metadata");
  const config = readFileSync(join(store, "config"), "utf8");
  if (/\b(?:remote|credential|include)\b/iu.test(config))
    fail("isolated config contains a remote, credential, or include");
  const refs = [];
  function collectRefs(path, prefix) {
    if (!existsSync(path)) return;
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const entryPath = join(path, entry.name);
      const name = `${prefix}${entry.name}`;
      if (entry.isDirectory()) collectRefs(entryPath, `${name}/`);
      else refs.push(name);
    }
  }
  collectRefs(join(store, "refs"), "refs/");
  if (refs.length !== 1 || refs[0] !== "refs/heads/act-source")
    fail("isolated store contains unexpected refs");
  if (existsSync(join(store, "packed-refs")) || existsSync(join(store, "logs")))
    fail("isolated store contains packed refs or reflogs");
  const actualObjects = new Set();
  const objectsRoot = join(store, "objects");
  if (existsSync(join(objectsRoot, "info")) || existsSync(join(objectsRoot, "pack")))
    fail("isolated store contains alternates or packs");
  for (const fanout of readdirSync(objectsRoot, { withFileTypes: true })) {
    if (!fanout.isDirectory() || !/^[0-9a-f]{2}$/u.test(fanout.name))
      fail("isolated object store contains an unexpected directory");
    for (const object of readdirSync(join(objectsRoot, fanout.name))) {
      if (!/^[0-9a-f]{38}$/u.test(object)) fail("isolated object store contains an invalid object");
      actualObjects.add(`${fanout.name}${object}`);
    }
  }
  if (actualObjects.size !== copied.size || [...actualObjects].some((id) => !copied.has(id)))
    fail(`isolated object store is not limited to the selected ${sourceRevision} closure`);
}

function makeStoreReadable(path) {
  chmodSync(path, 0o755);
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const entryPath = join(path, entry.name);
    if (entry.isDirectory()) makeStoreReadable(entryPath);
    else chmodSync(entryPath, 0o444);
  }
}

export function createIsolatedGitStore({
  repositoryRoot = resolve(import.meta.dirname, ".."),
  sourceRevision,
  temporaryParent,
} = {}) {
  const root = resolve(repositoryRoot);
  const git = trustedGitExecutable();
  const revision =
    sourceRevision === undefined ? gitText(git, ["rev-parse", "HEAD"], root) : sourceRevision;
  if (!SOURCE_REVISION_PATTERN.test(revision)) fail("source revision is not a 40-character SHA");
  if (gitText(git, ["rev-parse", "HEAD"], root) !== revision)
    fail("source revision is not the current commit");
  const commit = gitBytes(git, ["cat-file", "commit", revision], root).toString("utf8");
  const tree = /^tree ([0-9a-f]{40})$/mu.exec(commit)?.[1];
  if (tree === undefined) fail("source commit has no valid tree");
  const storeParent =
    temporaryParent ?? (process.platform === "darwin" ? "/private/tmp" : tmpdir());
  mkdirSync(storeParent, { recursive: true });
  const store = mkdtempSync(join(storeParent, STORE_PREFIX));
  const objectsRoot = join(store, "objects");
  const cleanup = () => rmSync(store, { force: true, recursive: true });
  try {
    mkdirSync(join(store, "refs", "heads"), { recursive: true, mode: 0o700 });
    mkdirSync(objectsRoot, { mode: 0o700 });
    writeStoreConfig(store);
    writeFileSync(join(store, "HEAD"), "ref: refs/heads/act-source\n", { mode: 0o600 });
    writeFileSync(join(store, "refs", "heads", "act-source"), `${revision}\n`, { mode: 0o600 });
    const copied = new Set();
    copyObject({
      git,
      repositoryRoot: root,
      objectsRoot,
      type: "commit",
      objectId: revision,
      copied,
    });
    copyTree({ git, repositoryRoot: root, objectsRoot, treeId: tree, copied });
    gitStoreText(git, store, root, ["read-tree", `${revision}^{tree}`]);
    if (existsSync(join(store, "index.lock"))) fail("isolated index lock was left behind");
    assertStoreShape(store, revision, copied);
    if (gitStoreText(git, store, root, ["rev-parse", "HEAD"]) !== revision)
      fail("isolated HEAD does not resolve to the selected commit");
    if (gitStoreText(git, store, root, ["rev-parse", "HEAD^{tree}"]) !== tree)
      fail("isolated HEAD does not resolve to the selected tree");
    makeStoreReadable(store);
    return Object.freeze({
      root: store,
      revision,
      tree,
      objectIds: Object.freeze([...copied]),
      cleanup,
    });
  } catch (error) {
    cleanup();
    throw error;
  }
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    process.stdout.write(`${createIsolatedGitStore().root}\n`);
  } catch (error) {
    process.stderr.write(
      `local-ci-git-store: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
