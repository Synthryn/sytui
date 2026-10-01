import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA_VERSION = 1;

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
  if (lstatSync(path).size !== metadata.size) {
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

function inputDigest(root) {
  const result = spawnSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (result.error !== undefined || result.status !== 0 || typeof result.stdout !== "string") {
    throw new Error("prepared output build inputs cannot be enumerated with Git", {
      cause: result.error,
    });
  }
  const hash = createHash("sha256");
  for (const path of result.stdout.split("\0").filter(Boolean).toSorted()) {
    hash.update(`${path}\0${digestFile(join(root, path), "build input")}\0`);
  }
  return hash.digest("hex");
}

function packageDirectories(root) {
  return readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, "packages", entry.name))
    .filter((directory) => existsSync(join(directory, "package.json")))
    .toSorted();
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
    if (manifest.name === "@sytui/host-node") nativePackage = directory;
  }
  if (nativePackage === undefined) throw new Error("prepared output native package is missing");
  const artifact = JSON.parse(readFileSync(join(nativePackage, "package.json"), "utf8")).native
    ?.artifact;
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

function toolchain(root) {
  const require = createRequire(join(root, "package.json"));
  let typescriptManifest;
  try {
    typescriptManifest = require.resolve("typescript/package.json");
  } catch (error) {
    throw new Error("prepared output TypeScript toolchain is missing", { cause: error });
  }
  const typescriptRoot = realpathSync(dirname(typescriptManifest));
  const npm = process.env.npm_execpath;
  return {
    arch: process.arch,
    node: process.version,
    nodeExec: realpathSync(process.execPath),
    nodeVersions: process.versions,
    npm: process.env.npm_config_user_agent ?? null,
    npmExec: npm === undefined ? null : realpathSync(npm),
    npmExecSha256: npm === undefined ? null : digestFile(realpathSync(npm), "npm toolchain"),
    platform: process.platform,
    typescriptRoot,
    typescriptSha256: treeDigest(root, typescriptRoot, "TypeScript toolchain"),
    typescriptVersion: JSON.parse(readFileSync(typescriptManifest, "utf8")).version,
  };
}

function rootId(root) {
  return createHash("sha256").update(realpathSync(root)).digest("hex").slice(0, 16);
}

function markerPath(root) {
  const require = createRequire(join(root, "package.json"));
  const typescriptManifest = require.resolve("typescript/package.json");
  const nodeModules = dirname(dirname(realpathSync(typescriptManifest)));
  return join(nodeModules, ".cache", "sytui", `prepared-output-${rootId(root)}.json`);
}

function snapshot(root = ROOT) {
  const canonicalRoot = realpathSync(root);
  return {
    schemaVersion: SCHEMA_VERSION,
    root: canonicalRoot,
    inputsSha256: inputDigest(canonicalRoot),
    outputsSha256: outputDigest(canonicalRoot),
    toolchain: toolchain(canonicalRoot),
  };
}

export function recordPreparedOutputs(root = ROOT) {
  const path = markerPath(root);
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true });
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
  writeFileSync(path, `${JSON.stringify(snapshot(root))}\n`);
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
      throw new Error("prepared output marker is missing; run npm run build", { cause: error });
    }
    if (error instanceof SyntaxError) {
      throw new Error("prepared output marker is malformed; run npm run build", { cause: error });
    }
    throw error;
  }
  if (JSON.stringify(recorded) !== JSON.stringify(snapshot(root))) {
    throw new Error("prepared package outputs are stale; run npm run build");
  }
}
