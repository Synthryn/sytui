import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SCHEMA_VERSION = 1;
const INPUT_ROOTS = Object.freeze(["crates", "packages", "scripts", "spec"]);
const ROOT_INPUTS = Object.freeze([
  "Cargo.lock",
  "Cargo.toml",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "release-toolchain.json",
  "rust-toolchain.toml",
  "tsconfig.base.json",
  "tsconfig.json",
  "tsconfig.sytui.json",
]);
const OPTIONAL_ROOT_INPUTS = Object.freeze([".cargo/config.toml"]);
const IGNORED_DIRECTORIES = new Set([
  ".agents",
  ".cache",
  ".claude",
  ".codegraph",
  ".codex",
  ".git",
  ".solima",
  ".sytui-plan",
  ".worktrees",
  // Python writes bytecode beside a helper the first time a test runs it.
  "__pycache__",
  "coverage",
  "dist",
  "node_modules",
  "target",
]);
const IGNORED_FILES = new Set([".DS_Store", "AGENTS.md", "PLAN.md", "skills-lock.json"]);

export const PREPARED_OUTPUTS_ENV = "SYTUI_USE_PREPARED_OUTPUTS";

function digestFile(path, label) {
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (error) {
    throw new Error(`prepared output ${label} cannot be inspected: ${path}`, { cause: error });
  }
  if (metadata.isSymbolicLink() || !metadata.isFile()) {
    throw new Error(`prepared output ${label} must be a regular file: ${path}`);
  }
  const bytes = readFileSync(path);
  const after = lstatSync(path);
  if (
    after.isSymbolicLink() ||
    !after.isFile() ||
    after.size !== metadata.size ||
    after.mode !== metadata.mode
  ) {
    throw new Error(`prepared output ${label} changed while being checked: ${path}`);
  }
  return `${metadata.mode & 0o777}:${createHash("sha256").update(bytes).digest("hex")}`;
}

function treeDigest(root, directory, label) {
  const hash = createHash("sha256");
  function visit(path) {
    const metadata = lstatSync(path);
    const pathFromRoot = relative(root, path).split(sep).join("/");
    if (metadata.isSymbolicLink()) {
      throw new Error(`prepared output ${label} contains a symlink: ${pathFromRoot}`);
    }
    if (metadata.isDirectory()) {
      hash.update(`directory\0${pathFromRoot}\0${metadata.mode & 0o777}\0`);
      for (const entry of readdirSync(path).toSorted()) visit(join(path, entry));
    } else if (metadata.isFile()) {
      hash.update(`file\0${pathFromRoot}\0${digestFile(path, label)}\0`);
    } else {
      throw new Error(`prepared output ${label} contains a non-file entry: ${pathFromRoot}`);
    }
  }
  visit(directory);
  return hash.digest("hex");
}

function packageDirectories(root) {
  return readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, "packages", entry.name))
    .filter((directory) => existsSync(join(directory, "package.json")))
    .toSorted();
}

function workspaceSource(directory, declaration) {
  if (
    typeof declaration !== "string" ||
    !declaration.startsWith("./dist/") ||
    !declaration.endsWith(".d.ts")
  ) {
    return null;
  }
  const stem = declaration.slice("./dist/".length, -".d.ts".length);
  for (const extension of [".ts", ".tsx"]) {
    const candidate = join(directory, "src", `${stem}${extension}`);
    if (existsSync(candidate) && lstatSync(candidate).isFile()) return candidate;
  }
  return null;
}

/**
 * Workspace package specifiers mapped to the authored source behind the
 * declaration each export publishes. Input enumeration resolves workspace
 * imports through these, never through emitted declarations, so the certified
 * input graph cannot depend on whether (or where) declarations exist.
 */
function workspaceSourceMappings(directories) {
  const mappings = new Map();
  for (const directory of directories) {
    const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    if (typeof manifest.name !== "string" || manifest.exports === undefined) continue;
    for (const [key, value] of Object.entries(manifest.exports)) {
      if (key === "./package.json") continue;
      const source = workspaceSource(directory, typeof value === "string" ? value : value?.types);
      if (!key.startsWith(".") || key.includes("*") || source === null) {
        throw new Error(
          `prepared output workspace export has no unambiguous source: ${manifest.name} ${key}`,
        );
      }
      const specifier = key === "." ? manifest.name : `${manifest.name}${key.slice(1)}`;
      if (mappings.has(specifier)) {
        throw new Error(`prepared output workspace export is ambiguous: ${specifier}`);
      }
      mappings.set(specifier, source);
    }
  }
  return mappings;
}

/** A path target that is a workspace package's own source file, or below its dist (as its source). */
function existingPathSource(directories, target) {
  if (
    existsSync(target) &&
    directories.some((directory) => target.startsWith(`${join(directory, "src")}${sep}`))
  ) {
    return target;
  }
  const owner = directories.find((directory) =>
    target.startsWith(`${join(directory, "dist")}${sep}`),
  );
  const source =
    owner === undefined
      ? null
      : workspaceSource(
          owner,
          `./dist/${relative(join(owner, "dist"), target).split(sep).join("/")}`,
        );
  if (source === null) {
    throw new Error(`prepared output TypeScript path mapping is unsupported: ${target}`);
  }
  return source;
}

/**
 * A temporary configuration next to the package build configuration that only
 * redirects workspace imports to source for input enumeration. The package
 * build recipe and its emitted semantics are untouched.
 */
function withWorkspaceSourceConfig(directories, project, configuration, enumerate) {
  const authored = JSON.parse(readFileSync(project, "utf8"));
  const paths = configuration.compilerOptions?.paths ?? {};
  if (authored.compilerOptions?.paths === undefined && Object.keys(paths).length > 0) {
    throw new Error(
      "prepared output TypeScript path mappings must be authored in the build config",
    );
  }
  const mapped = {};
  for (const [specifier, source] of workspaceSourceMappings(directories))
    mapped[specifier] = [source];
  for (const [specifier, targets] of Object.entries(paths)) {
    mapped[specifier] = targets.map((target) =>
      existingPathSource(directories, resolve(dirname(project), target)),
    );
  }
  const temporary = join(dirname(project), `.prepared-inputs-${process.pid}-${basename(project)}`);
  writeFileSync(
    temporary,
    JSON.stringify({
      extends: `./${basename(project)}`,
      compilerOptions: { paths: mapped, rootDir: resolve(dirname(project), "../..") },
    }),
    { flag: "wx" },
  );
  try {
    return enumerate(temporary);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function compilerInputs(root, compilerPath) {
  const directories = packageDirectories(root);
  const outputs = directories.map((directory) => join(directory, "dist"));
  const files = new Set();
  const configurations = [];
  for (const directory of directories) {
    const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    const script =
      manifest.scripts?.build === "pnpm run build:typescript && pnpm run build:native"
        ? manifest.scripts["build:typescript"]
        : manifest.scripts?.build;
    const match =
      typeof script === "string"
        ? /^tsc -p ([\w./-]+)(?: && node scripts\/bundle-package\.mjs)?$/u.exec(script)
        : null;
    if (match === null) throw new Error("prepared output TypeScript build recipe is unsupported");
    const project = resolve(directory, match[1]);
    const query = (option, config = project) => {
      const result = spawnSync(compilerPath, ["-p", config, option, "--pretty", "false"], {
        cwd: directory,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (result.error !== undefined || result.status !== 0) {
        throw new Error("prepared output TypeScript inputs cannot be enumerated", {
          cause: result.error,
        });
      }
      return result.stdout;
    };
    const configuration = JSON.parse(query("--showConfig"));
    configurations.push(configuration);
    const listed = withWorkspaceSourceConfig(directories, project, configuration, (config) =>
      query("--listFilesOnly", config),
    );
    for (const path of listed.split(/\r?\n/u).filter(Boolean)) {
      if (!isAbsolute(path)) throw new Error("prepared output TypeScript input path is invalid");
      const file = resolve(path);
      // Dependency declarations emitted by this build are already bound as outputs.
      if (outputs.some((output) => file.startsWith(`${output}${sep}`))) continue;
      files.add(file);
    }
  }
  return {
    files: [...files].toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0)),
    configurations,
  };
}

function inputDigest(root, compilerPath) {
  const entries = [];
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true }).toSorted((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    )) {
      if (IGNORED_DIRECTORIES.has(entry.name)) continue;
      if (entry.isSymbolicLink()) {
        throw new Error(
          `prepared output build input contains a symlink: ${relative(root, join(directory, entry.name))}`,
        );
      }
      const path = join(directory, entry.name);
      const relativePath = relative(root, path).split(sep).join("/");
      if (entry.isDirectory()) {
        entries.push(["directory", relativePath, entry.mode & 0o777]);
        visit(path);
      } else if (
        entry.isFile() &&
        !IGNORED_FILES.has(entry.name) &&
        !entry.name.endsWith(".log") &&
        !entry.name.endsWith(".tgz") &&
        !entry.name.endsWith(".tsbuildinfo") &&
        !entry.name.startsWith(".env")
      ) {
        entries.push(["file", relativePath, digestFile(path, "build input")]);
      }
    }
  }

  for (const name of INPUT_ROOTS) {
    const path = join(root, name);
    if (!existsSync(path)) throw new Error(`prepared output build input is missing: ${name}`);
    const metadata = lstatSync(path);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new Error(`prepared output build input is invalid: ${name}`);
    }
    visit(path);
  }
  for (const name of ROOT_INPUTS) {
    const path = join(root, name);
    if (!existsSync(path)) throw new Error(`prepared output build input is missing: ${name}`);
    entries.push(["file", name, digestFile(path, "build input")]);
  }
  for (const name of OPTIONAL_ROOT_INPUTS) {
    const path = join(root, name);
    if (existsSync(path)) entries.push(["file", name, digestFile(path, "build input")]);
  }

  const hash = createHash("sha256");
  const compiler = compilerInputs(root, compilerPath);
  for (const file of compiler.files) {
    entries.push([
      "file",
      relative(root, file).split(sep).join("/"),
      digestFile(file, "TypeScript input"),
    ]);
  }
  hash.update(JSON.stringify(compiler.configurations));
  for (const entry of entries.toSorted((left, right) => {
    const leftPath = left[1];
    const rightPath = right[1];
    return leftPath < rightPath ? -1 : leftPath > rightPath ? 1 : 0;
  })) {
    hash.update(JSON.stringify(entry));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function packageRoot(require, name) {
  let manifest;
  try {
    manifest = require.resolve(`${name}/package.json`);
  } catch (error) {
    throw new Error(`prepared output toolchain package is missing: ${name}`, { cause: error });
  }
  return realpathSync(dirname(manifest));
}

function toolchain(root) {
  const require = createRequire(join(root, "package.json"));
  const typescriptRoot = packageRoot(require, "typescript");
  const typescriptManifest = JSON.parse(readFileSync(join(typescriptRoot, "package.json"), "utf8"));
  // pnpm exposes transitive packages only to their dependents, so resolve each from its parent.
  const compilerRoot = packageRoot(
    createRequire(join(typescriptRoot, "package.json")),
    `@typescript/typescript-${process.platform}-${process.arch}`,
  );
  const compilerPath = join(compilerRoot, "lib", process.platform === "win32" ? "tsc.exe" : "tsc");
  const nodeTypesRoot = packageRoot(require, "@types/node");
  const nodeTypesRequire = createRequire(join(nodeTypesRoot, "package.json"));
  const reactTypesRoot = packageRoot(
    createRequire(join(root, "packages", "sytui", "package.json")),
    "@types/react",
  );
  const declarations = [
    ["@types", dirname(nodeTypesRoot)],
    ["csstype", packageRoot(createRequire(join(reactTypesRoot, "package.json")), "csstype")],
    ["undici-types", packageRoot(nodeTypesRequire, "undici-types")],
  ].toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const pnpm = process.env.npm_execpath;
  const nodePath = realpathSync(process.execPath);
  return {
    arch: process.arch,
    compiler: {
      path: realpathSync(compilerPath),
      sha256: digestFile(compilerPath, "TypeScript compiler"),
      treeSha256: treeDigest(root, compilerRoot, "TypeScript compiler toolchain"),
    },
    declarations: declarations.map(([name, path]) => ({
      name,
      root: path,
      sha256: treeDigest(root, path, `${name} declarations`),
    })),
    node: process.version,
    nodeExec: nodePath,
    nodeSha256: digestFile(nodePath, "Node toolchain"),
    nodeVersions: process.versions,
    pnpmExec: pnpm === undefined ? null : realpathSync(pnpm),
    pnpmExecSha256: pnpm === undefined ? null : digestFile(realpathSync(pnpm), "pnpm toolchain"),
    platform: process.platform,
    typescriptRoot,
    typescriptSha256: treeDigest(root, typescriptRoot, "TypeScript package"),
    typescriptVersion: typescriptManifest.version,
  };
}

function inputState(root = ROOT, identity = toolchain(root)) {
  const canonicalRoot = realpathSync(root);
  return {
    schemaVersion: SCHEMA_VERSION,
    root: canonicalRoot,
    inputsSha256: inputDigest(canonicalRoot, identity.compiler.path),
    toolchain: identity,
  };
}

export function capturePreparedInputs(root = ROOT) {
  return inputState(root);
}

function rootId(root) {
  return createHash("sha256").update(realpathSync(root)).digest("hex").slice(0, 16);
}

function markerPath(root) {
  const require = createRequire(join(root, "package.json"));
  const typescriptRoot = packageRoot(require, "typescript");
  const nodeModules = dirname(typescriptRoot);
  return join(nodeModules, ".cache", "sytui", `prepared-output-${rootId(root)}.json`);
}

function outputDigest(root) {
  const packages = packageDirectories(root);
  if (packages.length === 0) throw new Error("prepared output packages are missing");
  const hash = createHash("sha256");
  let nativePackage;
  for (const directory of packages) {
    const output = join(directory, "dist");
    let metadata;
    try {
      metadata = lstatSync(output);
    } catch (error) {
      throw new Error(`prepared output package build is missing: ${relative(root, output)}`, {
        cause: error,
      });
    }
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new Error(`prepared output package build is invalid: ${relative(root, output)}`);
    }
    hash.update(`${relative(root, directory)}\0${treeDigest(root, output, "package build")}\0`);
    const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    if (manifest.name === "@synthryn/sytui") nativePackage = directory;
  }
  if (nativePackage === undefined) throw new Error("prepared output native package is missing");
  const artifact = JSON.parse(
    readFileSync(join(nativePackage, "dist", "native", "manifest.json"), "utf8"),
  ).built?.artifact?.path;
  if (typeof artifact !== "string" || isAbsolute(artifact)) {
    throw new Error("prepared output native artifact path is invalid");
  }
  const artifactPath = resolve(nativePackage, artifact);
  const artifactFromNative = relative(join(nativePackage, "dist", "native"), artifactPath);
  if (
    artifactFromNative.length === 0 ||
    artifactFromNative === ".." ||
    artifactFromNative.startsWith(`..${sep}`) ||
    isAbsolute(artifactFromNative)
  ) {
    throw new Error("prepared output native artifact path is invalid");
  }
  digestFile(artifactPath, "native artifact");
  return hash.digest("hex");
}

function ensureMarkerDirectory(root) {
  const marker = markerPath(root);
  const directories = [dirname(dirname(marker)), dirname(marker)];
  for (const directory of directories) {
    let metadata;
    try {
      metadata = lstatSync(directory);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      mkdirSync(directory);
      metadata = lstatSync(directory);
    }
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new Error(`prepared output marker directory is invalid: ${directory}`);
    }
  }
  return marker;
}

function assertSameInputs(expected, current, phase) {
  if (JSON.stringify(expected) !== JSON.stringify(current)) {
    throw new Error(
      `prepared build inputs or toolchain changed during ${phase} (${changedKeys(expected, current)}); rerun pnpm run build`,
    );
  }
}

export function recordPreparedOutputs(root = ROOT, beforeBuild) {
  if (beforeBuild === undefined) {
    throw new Error("prepared build input identity must be captured before building");
  }
  const identity = toolchain(root);
  assertSameInputs(beforeBuild.toolchain, identity, "build");
  const beforeOutputHash = inputState(root, identity);
  assertSameInputs(beforeBuild, beforeOutputHash, "build");
  const outputsSha256 = outputDigest(realpathSync(root));
  assertSameInputs(beforeBuild, inputState(root), "build");

  const path = ensureMarkerDirectory(root);
  const metadata = (() => {
    try {
      return lstatSync(path);
    } catch (error) {
      if (error?.code === "ENOENT") return undefined;
      throw error;
    }
  })();
  if (metadata?.isSymbolicLink() || (metadata !== undefined && !metadata.isFile())) {
    throw new Error("prepared output marker is not a regular file");
  }
  const recorded = { ...beforeBuild, outputsSha256 };
  writeFileSync(path, `${JSON.stringify(recorded)}\n`);
  return recorded;
}

/** Names the top-level fields that differ, so a stale report says what moved. */
function changedKeys(before, after) {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  const changed = [...keys].filter(
    (key) => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]),
  );
  return changed.length === 0 ? "unknown" : changed.join(", ");
}

export function assertPreparedOutputs(root = ROOT) {
  const path = markerPath(root);
  let recorded;
  try {
    const metadata = lstatSync(path);
    if (metadata.isSymbolicLink() || !metadata.isFile()) {
      throw new Error("prepared output marker is not a regular file");
    }
    recorded = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") {
      throw new Error("prepared output marker is missing; run pnpm run build", { cause: error });
    }
    if (error instanceof SyntaxError) {
      throw new Error("prepared output marker is malformed; run pnpm run build", { cause: error });
    }
    throw error;
  }
  const identity = toolchain(root);
  if (JSON.stringify(recorded?.toolchain) !== JSON.stringify(identity)) {
    throw new Error(
      `prepared package outputs are stale (toolchain: ${changedKeys(recorded?.toolchain, identity)}); run pnpm run build`,
    );
  }
  const beforeOutputHash = inputState(root, identity);
  const outputsSha256 = outputDigest(realpathSync(root));
  assertSameInputs(beforeOutputHash, inputState(root), "verification");
  const current = { ...beforeOutputHash, outputsSha256 };
  if (JSON.stringify(recorded) !== JSON.stringify(current)) {
    throw new Error(
      `prepared package outputs are stale (${changedKeys(recorded, current)}); run pnpm run build`,
    );
  }
  return recorded;
}
