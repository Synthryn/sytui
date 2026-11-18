import { execFile, execFileSync } from "node:child_process";
import {
  cp,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { createOwnedDirectory } from "../../scripts/release/owned-temporary-directory.mjs";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import {
  packagedClosureArchives,
  resolveNpmInvocation,
} from "../../scripts/release/packaged-closure.mjs";
import {
  CANONICAL_NODE_ENGINE,
  supportsCanonicalNodeVersion,
} from "../../scripts/release/release-package-contract.mjs";
import {
  assertCleanSourceStatus,
  assertExactInternalPins,
  assertManifestMatches,
  assertNoLoaderEnvironment,
  assertPathWithin,
  assertTrustedFile,
} from "./packed-consumer-contract.mjs";
import {
  sha256,
  prepareAuthenticAggregateCandidate,
  verifyExportedNativeClosure,
  testMutation,
  applyNativePipelineMutation,
} from "./packed-native-closure.mjs";
import { thirdPartyClosure, assertInstalledPackages } from "./packed-installed-closure.mjs";
const execFileAsync = promisify(execFile);
const showcaseDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repositoryDirectory = path.resolve(showcaseDirectory, "..");
const packageDirectories = ["packages/sytui", "showcase"];
const packagedClosureNames = Object.freeze(["sytui", "sytui-showcase"]);
const runtime = readRuntime();
const GIT_COMMAND = trustedCommand("git");
const TAR_COMMAND = trustedCommand("tar");
const TRUSTED_PATHS = Object.freeze([
  path.dirname(GIT_COMMAND),
  path.dirname(TAR_COMMAND),
  ...(process.platform === "win32" ? ["C:\\Windows\\System32"] : ["/bin"]),
]);

async function pack(root, directory, destination, environment, npmCli) {
  await mkdir(destination, { recursive: true });
  const result = await execFileAsync(
    npmCli.command,
    [...npmCli.args, "pack", "--ignore-scripts", "--pack-destination", destination, "--json"],
    {
      cwd: path.join(root, directory),
      env: {
        ...environment,
        npm_config_cache: path.join(destination, "npm-cache"),
      },
      maxBuffer: 1_000_000,
    },
  );
  let records;
  try {
    records = JSON.parse(result.stdout);
  } catch (cause) {
    throw new Error(`npm pack returned invalid metadata for ${directory}`, {
      cause,
    });
  }
  const record = Array.isArray(records) ? records[0] : Object.values(records)[0];
  const filename = record?.filename;
  if (typeof filename !== "string") throw new Error(`npm pack did not archive ${directory}`);
  const archive = assertPathWithin(destination, path.resolve(destination, filename), "npm archive");
  return assertTrustedFile(archive, "npm archive");
}

function npmInvocation() {
  const requestedNode = runtime.name === "Node" ? runtime.command : process.env.npm_node_execpath;
  if (typeof requestedNode !== "string") {
    throw new Error("packed external consumer requires an absolute Node executable for npm");
  }
  const node = assertTrustedFile(requestedNode, "node");
  if (process.platform === "win32") {
    const invocation = resolveNpmInvocation({ execPath: node });
    return Object.freeze({
      command: assertTrustedFile(invocation.command, "npm node"),
      args: invocation.args.map((candidate) => assertTrustedFile(candidate, "npm CLI")),
      node,
    });
  }
  const cli = assertTrustedFile(
    path.resolve(path.dirname(node), "../lib/node_modules/npm/bin/npm-cli.js"),
    "npm CLI",
  );
  return Object.freeze({ command: node, args: [cli], node });
}

async function createIsolatedEnvironment(temporaryDirectory, npmNode = runtime.command) {
  assertNoLoaderEnvironment(process.env);
  const homeDirectory = path.join(temporaryDirectory, "home");
  const cacheDirectory = path.join(temporaryDirectory, "empty-cache");
  await mkdir(homeDirectory, { recursive: true });
  await mkdir(cacheDirectory, { recursive: true });
  const userConfig = path.join(temporaryDirectory, "npmrc");
  const globalConfig = path.join(temporaryDirectory, "global-npmrc");
  const gitConfig = path.join(temporaryDirectory, "gitconfig");
  await writeFile(userConfig, "\n");
  await writeFile(globalConfig, "\n");
  await writeFile(gitConfig, "\n");
  const inherited = {};
  for (const key of ["LANG", "LC_ALL", "TZ", "TERM", "SYSTEMROOT"]) {
    if (typeof process.env[key] === "string") inherited[key] = process.env[key];
  }
  const environment = {
    ...inherited,
    HOME: homeDirectory,
    USERPROFILE: homeDirectory,
    PATH: [
      ...new Set([path.dirname(runtime.command), path.dirname(npmNode), ...TRUSTED_PATHS]),
    ].join(path.delimiter),
    TMPDIR: temporaryDirectory,
    TEMP: temporaryDirectory,
    TMP: temporaryDirectory,
    COREPACK_HOME: path.join(homeDirectory, "corepack"),
    COREPACK_ENABLE_STRICT: "0",
    XDG_CACHE_HOME: path.join(homeDirectory, "cache"),
    XDG_CONFIG_HOME: path.join(homeDirectory, "config"),
    npm_config_audit: "false",
    npm_config_cache: cacheDirectory,
    npm_config_fund: "false",
    npm_config_globalconfig: globalConfig,
    npm_config_ignore_scripts: "true",
    npm_config_loglevel: "error",
    npm_config_offline: "true",
    npm_config_progress: "false",
    npm_config_registry: "http://127.0.0.1:9/",
    npm_config_update_notifier: "false",
    npm_config_userconfig: userConfig,
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    NO_COLOR: "",
    SOURCE_DATE_EPOCH: "0",
  };
  return Object.freeze(environment);
}

async function readSourceRevision(environment) {
  const status = await execFileAsync(GIT_COMMAND, ["status", "--porcelain"], {
    cwd: repositoryDirectory,
    env: environment,
    maxBuffer: 10_000,
  });
  assertCleanSourceStatus(status.stdout);
  const result = await execFileAsync(GIT_COMMAND, ["rev-parse", "HEAD"], {
    cwd: repositoryDirectory,
    env: environment,
    maxBuffer: 10_000,
  });
  const revision = result.stdout.trim();
  if (!/^[0-9a-f]{40}$/u.test(revision)) {
    throw new Error(`packed external consumer producer revision is invalid: ${revision}`);
  }
  const expectedRevision = process.env.SYTUI_SOURCE_REVISION?.trim();
  if (expectedRevision !== undefined && expectedRevision !== "") {
    if (!/^[0-9a-f]{40}$/u.test(expectedRevision)) {
      throw new Error(`packed external consumer expected revision is invalid: ${expectedRevision}`);
    }
    if (expectedRevision !== revision) {
      throw new Error(
        "packed external consumer producer revision does not match the recorded revision",
      );
    }
  }
  return revision;
}

async function readArchiveManifest(archive, name, environment) {
  const trustedArchive = assertTrustedFile(archive, `${name} archive`);
  const result = await execFileAsync(
    TAR_COMMAND,
    ["-xOf", trustedArchive, "package/package.json"],
    {
      cwd: repositoryDirectory,
      env: environment,
      maxBuffer: 1_000_000,
    },
  );
  let manifest;
  try {
    manifest = JSON.parse(result.stdout);
  } catch (cause) {
    throw new Error(`packed external consumer archive metadata is invalid for ${name}`, { cause });
  }
  if (manifest?.name !== name || typeof manifest.version !== "string") {
    throw new Error(`packed external consumer archive metadata is stale for ${name}`);
  }
  return manifest;
}

async function readArchiveEntries(archive, environment) {
  const trustedArchive = assertTrustedFile(archive, "consumer archive");
  const result = await execFileAsync(TAR_COMMAND, ["-tf", trustedArchive], {
    cwd: repositoryDirectory,
    env: environment,
    maxBuffer: 1_000_000,
  });
  return result.stdout.split(/\r?\n/u).filter(Boolean);
}

async function readArchiveMembers(archive) {
  const bytes = gunzipSync(await readFile(archive));
  const members = [];
  let offset = 0;
  while (offset + 512 <= bytes.byteLength) {
    const header = bytes.subarray(offset, offset + 512);
    if (header.every((value) => value === 0)) break;
    const name = tarText(header, 0, 100);
    const prefix = tarText(header, 345, 155);
    const size = tarNumber(header, 124, 12);
    const mode = tarNumber(header, 100, 8);
    const type = header[156] === 0 ? "0" : String.fromCharCode(header[156]);
    if (name.length === 0 || !Number.isSafeInteger(size) || size < 0) {
      throw new Error(`packed external consumer archive header is invalid at offset ${offset}`);
    }
    members.push(
      Object.freeze({
        mode,
        name: prefix.length === 0 ? name : `${prefix}/${name}`,
        offset,
        size,
        type,
      }),
    );
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return members;
}

function tarText(bytes, offset, length) {
  return bytes
    .subarray(offset, offset + length)
    .toString("utf8")
    .replace(/\0.*$/u, "")
    .trim();
}

function tarNumber(bytes, offset, length) {
  const text = tarText(bytes, offset, length);
  return text.length === 0 ? 0 : Number.parseInt(text, 8);
}

async function readArchiveFile(archive, member, environment) {
  const trustedArchive = assertTrustedFile(archive, "consumer archive");
  const result = await execFileAsync(TAR_COMMAND, ["-xOf", trustedArchive, member], {
    cwd: repositoryDirectory,
    env: environment,
    encoding: "buffer",
    maxBuffer: 16 * 1024 * 1024,
  });
  return Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout);
}

async function assertArchiveBytesEqual(candidate, fresh, name, environment) {
  const candidateBytes = await readFile(candidate);
  const freshBytes = await readFile(fresh);
  if (candidateBytes.equals(freshBytes)) return;
  const candidateEntries = new Set(await readArchiveEntries(candidate, environment));
  const freshEntries = new Set(await readArchiveEntries(fresh, environment));
  const differing = [];
  for (const member of new Set([...candidateEntries, ...freshEntries])) {
    if (!candidateEntries.has(member) || !freshEntries.has(member)) {
      differing.push(member);
      continue;
    }
    const [candidateMember, freshMember] = await Promise.all([
      readArchiveFile(candidate, member, environment),
      readArchiveFile(fresh, member, environment),
    ]);
    if (!candidateMember.equals(freshMember)) differing.push(member);
    if (differing.length >= 4) break;
  }
  throw new Error(
    `packed external consumer fresh archive differs for ${name}: ${differing.slice(0, 4).join(", ")}`,
  );
}

async function exportRecordedRevision(sourceRevision, temporaryDirectory, environment) {
  const exportRoot = assertPathWithin(
    temporaryDirectory,
    path.join(temporaryDirectory, "export"),
    "source export",
  );
  await execFileAsync(
    GIT_COMMAND,
    ["clone", "--no-local", "--no-checkout", "--no-tags", repositoryDirectory, exportRoot],
    {
      cwd: repositoryDirectory,
      env: environment,
      maxBuffer: 1_000_000,
    },
  );
  await execFileAsync(
    GIT_COMMAND,
    ["--no-pager", "-C", exportRoot, "checkout", "--detach", sourceRevision],
    {
      cwd: repositoryDirectory,
      env: environment,
      maxBuffer: 1_000_000,
    },
  );
  await assertFreshExportSources(exportRoot);
  await assertExportSymlinks(exportRoot, exportRoot);
  return Object.freeze({
    exportRoot,
  });
}

async function assertFreshExportSources(exportRoot) {
  const rootManifestPath = path.join(exportRoot, "package.json");
  const rootManifest = JSON.parse(await readFile(rootManifestPath, "utf8"));
  if (rootManifest?.workspaces === undefined) {
    throw new Error("packed external consumer source export has no workspace manifest");
  }
  for (const directory of packageDirectories) {
    const packageRoot = path.join(exportRoot, directory);
    const packageManifest = path.join(packageRoot, "package.json");
    try {
      await stat(packageManifest);
    } catch (cause) {
      throw new Error(`packed external consumer source export is missing ${directory}`, { cause });
    }
    try {
      await lstat(path.join(packageRoot, "dist"));
      throw new Error(`packed external consumer source export contains ignored dist: ${directory}`);
    } catch (cause) {
      if (cause?.code !== "ENOENT") throw cause;
    }
  }
}

async function readExportManifests(exportRoot) {
  const manifests = new Map();
  for (const directory of packageDirectories) {
    const manifestPath = path.join(exportRoot, directory, "package.json");
    let manifest;
    try {
      manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    } catch (cause) {
      throw new Error(`packed external consumer source manifest is invalid: ${directory}`, {
        cause,
      });
    }
    if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
      throw new Error(`packed external consumer source manifest is not an object: ${directory}`);
    }
    if (typeof manifest.name !== "string" || manifest.name.length === 0) {
      throw new Error(`packed external consumer source manifest has no name: ${directory}`);
    }
    if (manifests.has(manifest.name)) {
      throw new Error(`packed external consumer source has duplicate package: ${manifest.name}`);
    }
    manifests.set(manifest.name, manifest);
  }
  return manifests;
}

async function copyWorkspaceDependencies(exportRoot) {
  const source = await findWorkspaceDependencies();
  const destination = path.join(exportRoot, "node_modules");
  let metadata;
  try {
    metadata = await lstat(source);
  } catch (cause) {
    throw new Error("packed external consumer requires npm dependencies in the producer checkout", {
      cause,
    });
  }
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new Error("packed external consumer producer node_modules must be a real directory");
  }
  await mkdir(destination);
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (
      entry.name === "sytui-showcase" ||
      entry.name === "@sytui" ||
      entry.name === "sytui" ||
      entry.name === ".cache" ||
      entry.name === ".vite" ||
      entry.name === ".vite-temp" ||
      entry.name === ".vitest-cache"
    ) {
      continue;
    }
    await cp(await realpath(path.join(source, entry.name)), path.join(destination, entry.name), {
      recursive: true,
      verbatimSymlinks: true,
    });
  }
  for (const directory of packageDirectories) {
    const packageRoot = path.join(exportRoot, directory);
    const manifest = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8"));
    if (typeof manifest.name !== "string") {
      throw new Error(`packed external consumer source is missing ${directory}`);
    }
    const linkPath = path.join(destination, ...manifest.name.split("/"));
    await mkdir(path.dirname(linkPath), { recursive: true });
    const linkTarget =
      process.platform === "win32"
        ? packageRoot
        : path.relative(path.dirname(linkPath), packageRoot);
    await symlink(linkTarget, linkPath, process.platform === "win32" ? "junction" : "dir");
  }
  await assertExportSymlinks(exportRoot, destination, { allowMissing: true });
  return destination;
}

async function findWorkspaceDependencies() {
  let current = repositoryDirectory;
  while (true) {
    const candidate = path.join(current, "node_modules");
    try {
      const metadata = await lstat(candidate);
      if (metadata.isDirectory() && !metadata.isSymbolicLink()) return candidate;
    } catch (cause) {
      if (cause?.code !== "ENOENT") throw cause;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error("packed external consumer requires npm dependencies in the producer checkout");
}

async function assertExportSymlinks(exportRoot, directory, { allowMissing = false } = {}) {
  const exportRootReal = await realpath(exportRoot);
  async function visit(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      const metadata = await lstat(entryPath);
      if (metadata.isSymbolicLink()) {
        let target;
        try {
          target = await realpath(entryPath);
        } catch (cause) {
          if (!allowMissing) throw cause;
          target = await resolvePotentialPath(
            path.resolve(path.dirname(entryPath), await readlink(entryPath)),
          );
        }
        try {
          assertPathWithin(exportRootReal, target, "source export symlink");
        } catch (cause) {
          throw new Error(
            `packed external consumer source export symlink escapes: ${entryPath} -> ${target}`,
            { cause },
          );
        }
        continue;
      }
      if (metadata.isDirectory()) await visit(entryPath);
    }
  }
  await visit(directory);
}

async function resolvePotentialPath(candidate) {
  let current = candidate;
  const suffix = [];
  while (true) {
    try {
      return path.join(await realpath(current), ...suffix.toReversed());
    } catch (cause) {
      const parent = path.dirname(current);
      if (parent === current) throw cause;
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}

async function copyArchiveMembers(archive, members, destination, environment) {
  const archiveEntries = await readArchiveMembers(archive);
  const copied = new Set();
  for (const entry of archiveEntries) {
    const member = entry.name;
    if (!members.some((prefix) => member === prefix || member.startsWith(`${prefix}/`))) continue;
    if (entry.type !== "0" || member.includes("\\") || !member.startsWith("package/")) continue;
    const relativeMember = member.slice("package/".length);
    const target = assertPathWithin(
      destination,
      path.resolve(destination, relativeMember),
      "fresh export artifact",
    );
    if (copied.has(target))
      throw new Error(`packed external consumer archive member is duplicated: ${member}`);
    copied.add(target);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, await readArchiveFile(archive, member, environment));
    await chmod(target, entry.mode & 0o7777);
  }
  return copied;
}

async function restoreCandidateArtifacts(candidate, exportRoot, environment) {
  if (candidate === undefined) {
    throw new Error("packed external consumer candidate is missing sytui");
  }
  const hostRoot = path.join(exportRoot, "packages/sytui");
  const nativeMembers = await copyArchiveMembers(
    candidate,
    ["package/dist/native"],
    hostRoot,
    environment,
  );
  if (nativeMembers.size === 0) {
    throw new Error("packed external consumer candidate has no native host artifacts");
  }
}

async function restoreLocalArtifacts(exportRoot) {
  const sourceHostRoot = path.join(repositoryDirectory, "packages/sytui");
  const sourceNativeRoot = path.join(sourceHostRoot, "dist/native");
  const destinationHostRoot = path.join(exportRoot, "packages/sytui");
  const destinationNativeRoot = path.join(destinationHostRoot, "dist/native");
  let nativeMetadata;
  try {
    nativeMetadata = await lstat(sourceNativeRoot);
  } catch (cause) {
    throw new Error("packed external consumer requires built native artifacts", { cause });
  }
  if (!nativeMetadata.isDirectory() || nativeMetadata.isSymbolicLink()) {
    throw new Error("packed external consumer native artifacts must be a real directory");
  }
  await cp(sourceNativeRoot, destinationNativeRoot, {
    recursive: true,
    verbatimSymlinks: true,
  });
  await assertExportSymlinks(exportRoot, destinationNativeRoot);
}

function runCommandSync(command, args, { cwd, env, label }) {
  try {
    return execFileSync(command, args, {
      cwd,
      env,
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (cause) {
    const output =
      cause instanceof Error
        ? `${cause.stdout ?? ""}\n${cause.stderr ?? ""}`.trim()
        : String(cause);
    throw new Error(`packed external consumer ${label} failed${output ? `\n${output}` : ""}`, {
      cause,
    });
  }
}

async function buildFreshExport(exportRoot, environment, npm) {
  const buildModule = await import(
    pathToFileURL(path.join(exportRoot, "scripts/build/build-packages.mjs")).href
  );
  buildModule.buildPackages({
    root: exportRoot,
    script: "build:typescript",
    execute: ({ directory, root, script, name }) => {
      runCommandSync(npm.command, [...npm.args, "--prefix", directory, "run", script], {
        cwd: root,
        env: environment,
        label: `building fresh ${name}`,
      });
    },
  });
  runCommandSync(
    npm.command,
    [...npm.args, "--prefix", path.join(exportRoot, "showcase"), "run", "build"],
    { cwd: exportRoot, env: environment, label: "building fresh showcase" },
  );
}

async function assertNode22(nodeExecutable, environment) {
  const result = await execFileAsync(nodeExecutable, ["--version"], {
    cwd: repositoryDirectory,
    env: environment,
    maxBuffer: 10_000,
  });
  const version = result.stdout.trim().replace(/^v/u, "");
  if (!supportsCanonicalNodeVersion(version)) {
    throw new Error(
      `packed external consumer requires Node.js ${CANONICAL_NODE_ENGINE}; received ${version}`,
    );
  }
}

async function assertFixtureContract() {
  const packageFile = JSON.parse(
    await readFile(path.join(showcaseDirectory, "package.json"), "utf8"),
  );
  if (packageFile.dependencies?.sytui !== "0.0.0") {
    throw new Error("showcase runtime must depend on the public sytui package");
  }

  const manifest = JSON.parse(
    await readFile(path.join(showcaseDirectory, "sytui.manifest.json"), "utf8"),
  );
  if (JSON.stringify(manifest.publicImports) !== JSON.stringify(["sytui", "sytui/testing"])) {
    throw new Error("showcase manifest must name only public SyTUI roots");
  }
  if (Object.hasOwn(manifest, "artifactDigest")) {
    throw new Error("showcase manifest must not claim an unverified artifact digest");
  }
  const contract = JSON.parse(
    await readFile(path.join(repositoryDirectory, "spec/sytui/manifest.json"), "utf8"),
  );
  if (
    manifest.contractId !== contract.contractId ||
    manifest.contractRevision !== contract.revision
  ) {
    throw new Error("showcase manifest must identify the current producer contract");
  }
  if (manifest.artifactVersion !== packageFile.version) {
    throw new Error("showcase manifest version must match its package version");
  }
}

async function assertTypoPropRejected(
  temporaryDirectory,
  environment,
  nodeExecutable,
  typescriptCli,
) {
  const configPath = path.join(temporaryDirectory, "typed-probe.tsconfig.json");
  const compilerOptions = {
    exactOptionalPropertyTypes: true,
    forceConsistentCasingInFileNames: true,
    module: "NodeNext",
    moduleResolution: "NodeNext",
    noEmit: true,
    strict: true,
    target: "ES2024",
    types: [],
    jsx: "react-jsx",
    jsxImportSource: "sytui",
  };
  await writeFile(
    configPath,
    `${JSON.stringify({ compilerOptions, include: ["typed-probe.tsx"] }, null, 2)}\n`,
  );
  const runProbe = async (source) => {
    const probePath = path.join(temporaryDirectory, "typed-probe.tsx");
    await writeFile(probePath, source);
    try {
      await execFileAsync(
        nodeExecutable,
        [typescriptCli, "--project", configPath, "--pretty", "false"],
        {
          cwd: temporaryDirectory,
          env: environment,
          maxBuffer: 1_000_000,
        },
      );
      return "";
    } catch (error) {
      return error instanceof Error
        ? `${error.message}\n${error.stdout ?? ""}\n${error.stderr ?? ""}`
        : String(error);
    }
  };
  const validDiagnostics = await runProbe(
    'import { Button } from "sytui";\n\nexport const valid = <Button>valid</Button>;\n',
  );
  if (validDiagnostics.length > 0) {
    throw new Error(`packed consumer valid type control failed: ${validDiagnostics}`);
  }
  const negativeDiagnostics = await runProbe(
    'import { Button } from "sytui";\n\nexport const typo = <Button typoProp>valid</Button>;\n',
  );
  const codes = [...negativeDiagnostics.matchAll(/\bTS\d{4}\b/gu)].map(([code]) => code);
  if (
    codes.length !== 1 ||
    codes[0] !== "TS2322" ||
    // Exact props report `never` at the attribute, so pin its position (line 3, column 29).
    !/typed-probe\.tsx\(3,29\)/u.test(negativeDiagnostics) ||
    !/(?:does not exist on type|not assignable to type)/u.test(negativeDiagnostics)
  ) {
    throw new Error(`packed consumer typo-prop diagnostic was not exact: ${negativeDiagnostics}`);
  }
}

function readTrustedClosure(directory, sourceRevision, environment) {
  const previousEnvironment = { ...process.env };
  for (const key of Object.keys(process.env)) Reflect.deleteProperty(process.env, key);
  Object.assign(process.env, environment);
  try {
    return packagedClosureArchives(directory, packagedClosureNames, {
      expectedSourceRevision: sourceRevision,
    });
  } finally {
    for (const key of Object.keys(process.env)) Reflect.deleteProperty(process.env, key);
    Object.assign(process.env, previousEnvironment);
  }
}

async function main() {
  const startedAt = performance.now();
  const keepTemporaryDirectory = process.argv.includes("--adversarial-prepare");
  await assertFixtureContract();
  const temporaryDirectory = keepTemporaryDirectory
    ? await mkdtemp(path.join(tmpdir(), "sytui-showcase-pack-"))
    : createOwnedDirectory("sytui-showcase-pack-");
  let producerRevision = "unknown";
  let facadeArchiveHash = "unknown";
  let installLockHash = "unknown";
  let retainTemporaryDirectory = false;
  try {
    if (runtime.name === "Node" && !supportsCanonicalNodeVersion(process.versions.node)) {
      throw new Error(
        `packed external consumer requires Node.js ${CANONICAL_NODE_ENGINE}; received ${process.versions.node}`,
      );
    }
    const nodeExecutable = assertTrustedFile(runtime.command, runtime.name.toLowerCase());
    const npm = npmInvocation();
    const environment = await createIsolatedEnvironment(temporaryDirectory, npm.node);
    await assertNode22(npm.node, environment);
    const sourceRevision = await readSourceRevision(environment);
    producerRevision = sourceRevision;
    const closureArchives =
      process.env.SYTUI_TEST_PACKAGED_CLOSURE_DIR === undefined
        ? undefined
        : readTrustedClosure(
            process.env.SYTUI_TEST_PACKAGED_CLOSURE_DIR,
            sourceRevision,
            environment,
          );

    const exported = await exportRecordedRevision(sourceRevision, temporaryDirectory, environment);
    await copyWorkspaceDependencies(exported.exportRoot);
    const typescriptCli = assertTrustedFile(
      path.join(exported.exportRoot, "node_modules/typescript/bin/tsc"),
      "TypeScript compiler",
    );
    assertPathWithin(await realpath(exported.exportRoot), typescriptCli, "TypeScript compiler");
    const sourceManifests = await readExportManifests(exported.exportRoot);
    assertExactInternalPins(sourceManifests);
    if (closureArchives === undefined) {
      await restoreLocalArtifacts(exported.exportRoot);
    } else {
      await restoreCandidateArtifacts(
        closureArchives.get("sytui"),
        exported.exportRoot,
        environment,
      );
    }
    await buildFreshExport(exported.exportRoot, environment, npm);
    await applyNativePipelineMutation(exported.exportRoot, sourceRevision);
    await verifyExportedNativeClosure(exported.exportRoot, sourceRevision);
    await assertExportSymlinks(exported.exportRoot, path.join(exported.exportRoot, "node_modules"));

    const freshDirectory = path.join(temporaryDirectory, "fresh-packs");
    await mkdir(freshDirectory, { recursive: true });
    const freshEntries = [];
    const candidateManifests = new Map();
    for (const directory of packageDirectories) {
      const manifest = JSON.parse(
        await readFile(path.join(exported.exportRoot, directory, "package.json"), "utf8"),
      );
      if (typeof manifest?.name !== "string") {
        throw new Error(`packed external consumer source is missing ${directory}`);
      }
      const archive = await pack(
        exported.exportRoot,
        directory,
        path.join(freshDirectory, directory.replaceAll("/", "-")),
        environment,
        npm,
      );
      const archiveManifest = await readArchiveManifest(archive, manifest.name, environment);
      assertManifestMatches(manifest.name, manifest, archiveManifest);
      const candidate = closureArchives?.get(manifest.name);
      if (closureArchives !== undefined && candidate === undefined) {
        throw new Error(`packed external consumer closure is missing archive for ${manifest.name}`);
      }
      if (candidate !== undefined) {
        await assertArchiveBytesEqual(candidate, archive, manifest.name, environment);
      }
      freshEntries.push([manifest.name, archive]);
      candidateManifests.set(manifest.name, archiveManifest);
    }
    const archives = new Map(freshEntries);
    if (archives.size !== packageDirectories.length) {
      throw new Error("packed external consumer archived duplicate package names");
    }

    const producerArchives = [];
    for (const [name, archive] of freshEntries) {
      producerArchives.push({
        name,
        sha256: sha256(await readFile(archive)),
      });
    }
    const producer = { sourceRevision, archives: producerArchives };
    await writeFile(
      path.join(temporaryDirectory, "producer.json"),
      `${JSON.stringify(producer)}\n`,
    );
    const recordedProducer = JSON.parse(
      await readFile(path.join(temporaryDirectory, "producer.json"), "utf8"),
    );
    if (
      recordedProducer.sourceRevision !== sourceRevision ||
      !Array.isArray(recordedProducer.archives) ||
      recordedProducer.archives.length !== archives.size ||
      recordedProducer.archives.some(
        (record) =>
          typeof record?.name !== "string" ||
          typeof record.sha256 !== "string" ||
          !/^[0-9a-f]{64}$/u.test(record.sha256),
      )
    ) {
      throw new Error("packed external consumer producer evidence is invalid");
    }
    facadeArchiveHash =
      recordedProducer.archives.find((record) => record.name === "sytui")?.sha256 ?? "unknown";

    // The first-party closure depends on third-party React packages. The offline
    // consumer install has no registry, so the producer's exact copies are
    // packed and locked like the first-party closure.
    for (const name of await thirdPartyClosure(exported.exportRoot, candidateManifests)) {
      const archive = await pack(
        exported.exportRoot,
        path.join("node_modules", name),
        path.join(freshDirectory, `node_modules-${name.replaceAll("/", "-")}`),
        environment,
        npm,
      );
      archives.set(name, archive);
      candidateManifests.set(name, await readArchiveManifest(archive, name, environment));
    }

    const dependencies = Object.fromEntries(
      [...archives].map(([name, archive]) => [name, `file:${archive}`]),
    );
    await writeFile(
      path.join(temporaryDirectory, "package.json"),
      `${JSON.stringify({ private: true, type: "module", dependencies }, null, 2)}\n`,
    );
    await rm(environment.npm_config_cache, { recursive: true, force: true });
    await mkdir(environment.npm_config_cache, { recursive: true });
    await execFileAsync(
      npm.command,
      [
        ...npm.args,
        "install",
        "--ignore-scripts",
        "--offline",
        "--no-audit",
        "--no-fund",
        "--package-lock=true",
      ],
      {
        cwd: temporaryDirectory,
        env: environment,
        maxBuffer: 1_000_000,
      },
    );
    const lockPath = path.join(temporaryDirectory, "package-lock.json");
    const lockfile = JSON.parse(await readFile(lockPath, "utf8"));
    installLockHash = sha256(await readFile(lockPath));
    await writeFile(path.join(temporaryDirectory, "package-lock.sha256"), `${installLockHash}\n`);
    await assertInstalledPackages(temporaryDirectory, archives, candidateManifests, lockfile);

    const probe = `
      import { createElement } from "react";
      import { COMPONENT_DOCS, Showcase, filterDocs } from "sytui-showcase";
      import { Button, componentThemeCss, run, useRenderContext } from "sytui";
      import { render } from "sytui/testing";

      for (const value of [Showcase, filterDocs, Button, render, run, useRenderContext]) {
        if (typeof value !== "function") throw new Error("packed public export is not callable");
      }
      const nodeModulesUrl = new URL("node_modules/", import.meta.url).href;
      for (const packageName of ["sytui-showcase", "sytui", "sytui/testing"]) {
        const resolved = await import.meta.resolve(packageName);
        if (!resolved.startsWith(nodeModulesUrl)) {
          throw new Error("packed consumer resolved outside its local node_modules");
        }
      }
      if (filterDocs(COMPONENT_DOCS, "sl")[0]?.slug !== "slider") {
        throw new Error("packed consumer filter did not find Slider");
      }
      const view = await render(createElement(Showcase, { initialSlug: "button" }), {
        columns: 100,
        rows: 32,
        tailwind: { theme: componentThemeCss() },
      });
      if (!view.frame().includes("SyTUI showcase")) {
        throw new Error("packed consumer did not render the showcase shell");
      }
      await view.user.keyboard("sw");
      await view.user.keyboard("{Enter}");
      if (view.queryByRole("document", { name: "Switch" }) === null) {
        throw new Error("packed consumer keyboard route did not open the Switch page");
      }
      await view.unmount();
    `;
    const probePath = path.join(temporaryDirectory, "probe.mjs");
    await writeFile(probePath, probe);
    await execFileAsync(nodeExecutable, [probePath], {
      cwd: temporaryDirectory,
      env: environment,
      maxBuffer: 1_000_000,
    });
    await assertTypoPropRejected(temporaryDirectory, environment, nodeExecutable, typescriptCli);
    retainTemporaryDirectory = keepTemporaryDirectory;
  } finally {
    if (!retainTemporaryDirectory) {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  }
  const elapsedMs = Math.round(performance.now() - startedAt);
  process.stdout.write(
    `sytui: packed external consumer gate passed (${String(elapsedMs)}ms; producer ${producerRevision}; sytui ${facadeArchiveHash}; lock ${installLockHash})\n`,
  );
  if (keepTemporaryDirectory) {
    process.stdout.write(`sytui: adversarial fixture ready: ${temporaryDirectory}\n`);
  }
}

async function verifyPreparedFixture() {
  const verifyIndex = process.argv.indexOf("--verify-prepared");
  const exportRoot = path.resolve(process.argv[verifyIndex + 1] ?? "");
  const sourceRevision = process.argv[verifyIndex + 2];
  if (!/^[0-9a-f]{40}$/u.test(sourceRevision ?? "")) {
    throw new Error("packed external consumer prepared fixture revision is invalid");
  }
  const mutation = testMutation();
  if (mutation === undefined) {
    throw new Error("packed external consumer prepared fixture mutation is missing");
  }
  if (mutation === "native-nonhost-corrupt") {
    const artifactPath = await prepareAuthenticAggregateCandidate(exportRoot, sourceRevision);
    await verifyExportedNativeClosure(exportRoot, sourceRevision);
    await rm(artifactPath, { force: true });
    await writeFile(artifactPath, Buffer.from("corrupt"));
    await verifyExportedNativeClosure(exportRoot, sourceRevision);
  } else if (mutation.startsWith("native-")) {
    await applyNativePipelineMutation(exportRoot, sourceRevision);
    await verifyExportedNativeClosure(exportRoot, sourceRevision);
  } else {
    throw new Error(
      `packed external consumer prepared fixture mutation is unsupported: ${mutation}`,
    );
  }
}

function readRuntime() {
  const requestedRuntime = process.argv.at(-1) === "bun" ? "bun" : "node";
  if (requestedRuntime === "node") {
    return {
      command: assertTrustedFile(process.execPath, "node"),
      name: "Node",
    };
  }
  if (requestedRuntime === "bun") {
    if (typeof process.versions.bun !== "string") {
      throw new Error("packed external consumer requires Bun when invoked with bun");
    }
    return { command: assertTrustedFile(process.execPath, "bun"), name: "Bun" };
  }
  throw new Error(`unsupported packed runtime: ${String(requestedRuntime)}`);
}

function trustedCommand(name) {
  const candidates =
    process.platform === "win32"
      ? name === "git"
        ? ["C:\\Program Files\\Git\\cmd\\git.exe", "C:\\Program Files\\Git\\bin\\git.exe"]
        : ["C:\\Windows\\System32\\tar.exe"]
      : name === "git"
        ? ["/usr/bin/git", "/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"]
        : ["/usr/bin/tar", "/bin/tar", "/usr/local/bin/tar", "/opt/homebrew/bin/tar"];
  for (const candidate of candidates) {
    try {
      return assertTrustedFile(candidate, name);
    } catch {
      // Try the next fixed system location; never consult PATH.
    }
  }
  throw new Error(`packed external consumer ${name} executable is unavailable`);
}

if (process.argv.includes("--verify-prepared")) await verifyPreparedFixture();
else await main();
