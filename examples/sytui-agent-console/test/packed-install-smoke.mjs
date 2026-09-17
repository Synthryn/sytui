import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import {
  packagedClosureArchives,
  resolveNpmInvocation,
} from "../../../scripts/packaged-closure.mjs";
import {
  assertExactInternalPins,
  assertExactNativeClosureEntries,
  assertLocalLockfile,
  assertManifestMatches,
  assertNoLoaderEnvironment,
  assertPathWithin,
  assertTrustedFile,
  inspectInstalledTree,
} from "./packed-consumer-contract.mjs";

const execFileAsync = promisify(execFile);
const exampleDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repositoryDirectory = path.resolve(exampleDirectory, "../..");
const packageDirectories = [
  "packages/sytui-spec",
  "packages/sytui-core",
  "packages/sytui-controllers",
  "packages/sytui-extension-sdk",
  "packages/sytui-extension-host",
  "packages/sytui-host-node",
  "packages/sytui-jsx",
  "packages/sytui-testing",
  "packages/sytui-ui",
  "packages/sytui",
  "examples/sytui-agent-console",
];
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
    throw new Error(`npm pack returned invalid metadata for ${directory}`, { cause });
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

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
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
  if (status.stdout.trim().length > 0) {
    throw new Error("packed external consumer producer must come from a clean revision");
  }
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
  await cp(source, destination, { recursive: true, verbatimSymlinks: true });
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
    throw new Error("packed external consumer candidate is missing @sytui/host-node");
  }
  const hostRoot = path.join(exportRoot, "packages/sytui-host-node");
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
  const sourceHostRoot = path.join(repositoryDirectory, "packages/sytui-host-node");
  const sourceNativeRoot = path.join(sourceHostRoot, "dist/native");
  const destinationHostRoot = path.join(exportRoot, "packages/sytui-host-node");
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

async function assertExactNativeClosure(exportRoot) {
  const packageRoot = path.join(exportRoot, "packages/sytui-host-node");
  const nativeRoot = path.join(exportRoot, "packages/sytui-host-node/dist/native");
  const manifest = JSON.parse(await readFile(path.join(nativeRoot, "manifest.json"), "utf8"));
  const expected = new Set([
    "manifest.json",
    "checksums.json",
    "provenance.json",
    "provenance-attestation.json",
  ]);
  for (const record of manifest.artifacts ?? []) {
    if (record?.available !== true) continue;
    for (const relativePath of [record.artifact, record.attestation, `${record.artifact}.sha256`]) {
      const absolutePath = assertPathWithin(
        packageRoot,
        path.resolve(packageRoot, relativePath),
        "native closure",
      );
      expected.add(path.relative(nativeRoot, absolutePath).split(path.sep).join("/"));
    }
  }
  const entries = await readdir(nativeRoot, { withFileTypes: true });
  const actual = new Set();
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) {
      throw new Error(`packed external consumer native closure entry is not a file: ${entry.name}`);
    }
    actual.add(entry.name);
  }
  assertExactNativeClosureEntries(actual, expected);
}

async function writeJsonFile(pathname, value) {
  await rm(pathname, { force: true });
  await writeFile(pathname, `${JSON.stringify(value, null, 2)}\n`);
}

async function fileRecord(pathname, logicalPath) {
  const bytes = await readFile(pathname);
  return { path: logicalPath, sha256: sha256(bytes), bytes: bytes.byteLength };
}

function nativeCellIdentity(cell) {
  return Object.fromEntries(Object.entries(cell).filter(([key]) => key !== "absoluteArtifact"));
}

function nativeCellTarget(cell) {
  return {
    triple: cell.target,
    platform: cell.os,
    arch: cell.arch,
    libc: cell.libc ?? null,
  };
}

async function prepareNonHostAvailableRecord(exportRoot, hostCell, nonHost) {
  const hostRoot = path.join(exportRoot, "packages/sytui-host-node");
  const nativeRoot = path.join(hostRoot, "dist/native");
  const manifestPath = path.join(nativeRoot, "manifest.json");
  const checksumsPath = path.join(nativeRoot, "checksums.json");
  const hostAttestationPath = path.join(hostRoot, hostCell.attestation);
  const provenancePath = path.join(nativeRoot, "provenance.json");
  const hostManifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const hostChecksums = JSON.parse(await readFile(checksumsPath, "utf8"));
  const hostAttestation = JSON.parse(await readFile(hostAttestationPath, "utf8"));
  const hostProvenance = JSON.parse(await readFile(provenancePath, "utf8"));
  const provenanceSchema = JSON.parse(
    await readFile(path.join(hostRoot, "native-provenance-schema.json"), "utf8"),
  );
  const hostRecord = hostManifest.artifacts.find((record) => record?.cell === hostCell.id);
  const hostChecksum = hostChecksums.cells.find((record) => record?.cell === hostCell.id);
  if (hostRecord === undefined || hostChecksum === undefined) {
    throw new Error("packed external consumer test mutation has no host checksum record");
  }
  const nonHostRecord = {
    ...hostRecord,
    cell: nonHost.id,
    target: nonHost.target,
    artifact: nonHost.artifact,
    attestation: nonHost.attestation,
    available: true,
  };
  const nonHostChecksum = {
    ...hostChecksum,
    cell: nonHost.id,
    target: nonHost.target,
    artifact: nonHost.artifact,
    attestation: nonHost.attestation,
    available: true,
  };
  hostManifest.artifacts = hostManifest.artifacts.map((record) =>
    record?.cell === nonHost.id ? nonHostRecord : record,
  );
  hostChecksums.cells = hostChecksums.cells.map((record) =>
    record?.cell === nonHost.id ? nonHostChecksum : record,
  );
  hostChecksums.artifacts = [
    ...hostChecksums.artifacts,
    {
      path: nonHost.artifact,
      sha256: hostChecksum.sha256,
      bytes: hostChecksum.bytes,
    },
  ];
  hostManifest.aggregate = true;
  const manifestBytes = Buffer.from(`${JSON.stringify(hostManifest, null, 2)}\n`);
  const checksumsBytes = Buffer.from(`${JSON.stringify(hostChecksums, null, 2)}\n`);
  await rm(manifestPath, { force: true });
  await writeFile(manifestPath, manifestBytes);
  await rm(checksumsPath, { force: true });
  await writeFile(checksumsPath, checksumsBytes);

  const hostArtifactPath = path.join(hostRoot, hostCell.artifact);
  const nonHostArtifactPath = path.join(hostRoot, nonHost.artifact);
  const nonHostAttestationPath = path.join(hostRoot, nonHost.attestation);
  const hostArtifact = await fileRecord(hostArtifactPath, hostCell.artifact);
  await cp(hostArtifactPath, nonHostArtifactPath);
  await cp(`${hostArtifactPath}.sha256`, `${nonHostArtifactPath}.sha256`);
  await cp(hostAttestationPath, nonHostAttestationPath);

  const buildFor = (cell) => ({
    ...hostAttestation.build,
    target: cell.target,
    cargoArgs: [...hostAttestation.build.cargoArgs.slice(0, -1), cell.target],
    linker:
      cell.os === "darwin"
        ? {
            ...hostAttestation.build.linker,
            targetArch: cell.arch === "x64" ? "x64" : "arm64",
          }
        : hostAttestation.build.linker,
    toolchain:
      provenanceSchema.producerToolchains?.[cell.target] ?? hostAttestation.build.toolchain,
  });
  const inputFor = async (cell, attestationPath) => ({
    artifact: { ...hostArtifact, path: cell.artifact },
    attestation: await fileRecord(path.join(hostRoot, attestationPath), attestationPath),
    artifactChecksum: await fileRecord(
      `${path.join(hostRoot, cell.artifact)}.sha256`,
      `${cell.artifact}.sha256`,
    ),
    manifest: await fileRecord(manifestPath, "dist/native/manifest.json"),
    checksums: await fileRecord(checksumsPath, "dist/native/checksums.json"),
    provenance: {
      path: "dist/native/provenance.json",
      sha256: sha256(Buffer.from(JSON.stringify(hostProvenance))),
      bytes: JSON.stringify(hostProvenance).length,
    },
    compatibilityAttestation:
      cell.artifact === "dist/native/sytui-napi.node"
        ? await fileRecord(
            path.join(nativeRoot, "provenance-attestation.json"),
            "dist/native/provenance-attestation.json",
          )
        : null,
  });
  const hostInput = await inputFor(hostCell, hostCell.attestation);
  const nonHostInput = await inputFor(nonHost, nonHost.attestation);
  const aggregateCell = (cell, artifact, input) => ({
    schemaVersion: hostProvenance.schemaVersion,
    packageName: hostProvenance.packageName,
    crate: hostProvenance.crate,
    runtimeAbi: hostProvenance.runtimeAbi,
    cell: cell.id,
    target: cell.target,
    profile: hostProvenance.profile,
    attestation: cell.attestation,
    artifact: { path: cell.artifact, sha256: artifact.sha256, bytes: artifact.bytes },
    source: hostProvenance.source,
    toolchain: hostProvenance.toolchain,
    reproducibility: hostProvenance.reproducibility,
    notices: hostProvenance.notices,
    glibc: hostProvenance.glibc,
    symbol: hostProvenance.symbol,
    load: hostProvenance.load,
    build: buildFor(cell),
    install: hostProvenance.install,
    input,
  });
  const aggregateProvenance = {
    schemaVersion: hostProvenance.schemaVersion,
    packageName: hostProvenance.packageName,
    crate: hostProvenance.crate,
    runtimeAbi: hostProvenance.runtimeAbi,
    aggregate: true,
    cell: hostCell.id,
    target: hostCell.target,
    profile: hostProvenance.profile,
    source: hostProvenance.source,
    toolchain: hostProvenance.toolchain,
    reproducibility: hostProvenance.reproducibility,
    notices: hostProvenance.notices,
    glibc: hostProvenance.glibc,
    artifact: hostArtifact,
    cells: [
      aggregateCell(hostCell, hostArtifact, hostInput),
      aggregateCell(nonHost, hostArtifact, nonHostInput),
    ],
    symbol: hostProvenance.symbol,
    load: hostProvenance.load,
    install: hostProvenance.install,
  };
  await writeJsonFile(provenancePath, aggregateProvenance);
  const provenanceBytes = await readFile(provenancePath);
  const attestationFor = (cell) => ({
    ...hostAttestation,
    artifact: cell.artifact,
    cell: nativeCellIdentity(cell),
    target: nativeCellTarget(cell),
    build: buildFor(cell),
    manifestSha256: sha256(manifestBytes),
    checksumsSha256: sha256(checksumsBytes),
    nativeBuildProvenanceSha256: sha256(provenanceBytes),
    buildRecords: {
      ...hostAttestation.buildRecords,
      manifest: {
        ...hostAttestation.buildRecords.manifest,
        sha256: sha256(manifestBytes),
        bytes: manifestBytes.byteLength,
      },
      checksums: {
        ...hostAttestation.buildRecords.checksums,
        sha256: sha256(checksumsBytes),
        bytes: checksumsBytes.byteLength,
      },
      provenance: {
        ...hostAttestation.buildRecords.provenance,
        sha256: sha256(provenanceBytes),
        bytes: provenanceBytes.byteLength,
      },
    },
  });
  await writeJsonFile(hostAttestationPath, attestationFor(hostCell));
  await writeJsonFile(nonHostAttestationPath, attestationFor(nonHost));
}

async function prepareNonHostCorruptionFixture(exportRoot) {
  const hostRoot = path.join(exportRoot, "packages/sytui-host-node");
  const config = JSON.parse(await readFile(path.join(hostRoot, "native-artifacts.json"), "utf8"));
  const manifest = JSON.parse(
    await readFile(path.join(hostRoot, "dist/native/manifest.json"), "utf8"),
  );
  const available = manifest.artifacts?.find((record) => record?.available === true);
  const hostCell = config.cells?.find((cell) => cell?.id === available?.cell);
  const nonHost = config.cells?.find((cell) => cell?.id !== hostCell?.id);
  const nonHostRecord = manifest.artifacts?.find((record) => record?.cell === nonHost?.id);
  if (
    available === undefined ||
    hostCell === undefined ||
    nonHost === undefined ||
    nonHostRecord === undefined ||
    nonHostRecord.available === true
  ) {
    throw new Error("packed external consumer test mutation has no non-host cell");
  }
  await prepareNonHostAvailableRecord(exportRoot, hostCell, nonHost);
  return path.join(hostRoot, nonHost.artifact);
}

async function verifyExportedNativeClosure(exportRoot, sourceRevision) {
  const provenance = await import(
    pathToFileURL(path.join(exportRoot, "packages/sytui/scripts/native-provenance.mjs")).href
  );
  const hostRoot = path.join(exportRoot, "packages/sytui-host-node");
  const config = JSON.parse(await readFile(path.join(hostRoot, "native-artifacts.json"), "utf8"));
  const manifest = JSON.parse(
    await readFile(path.join(hostRoot, "dist/native/manifest.json"), "utf8"),
  );
  const sourceTreeSha256 = provenance.sourceTreeSha256(exportRoot);
  for (const record of manifest.artifacts ?? []) {
    if (record?.available !== true) continue;
    const cell = config.cells?.find((candidate) => candidate?.id === record.cell);
    if (cell === undefined) {
      throw new Error(
        `packed external consumer native manifest has no config cell: ${record.cell}`,
      );
    }
    provenance.assertNativeArtifactAttestation({
      artifactPath: path.join(hostRoot, cell.artifact),
      artifactRelativePath: cell.artifact,
      metadataPath: path.join(hostRoot, cell.attestation),
      expectedCell: cell,
      expectedTarget: provenance.cellTargetDescriptor(cell),
      expectedSourceRevision: sourceRevision,
      expectedSourceTreeSha256: sourceTreeSha256,
      buildInputRoot: exportRoot,
    });
  }
  await assertExactNativeClosure(exportRoot);
}

async function buildFreshStyleBundle(exportRoot) {
  const buildStyleBundle = await import(
    pathToFileURL(path.join(exportRoot, "scripts/build-style-bundle.mjs")).href
  );
  const outputRoot = path.join(exportRoot, "packages/sytui-host-node/dist");
  buildStyleBundle.buildStyleBundle({
    root: exportRoot,
    output: path.join(outputRoot, "style-bundle.bin"),
    metadata: path.join(outputRoot, "style-bundle.json"),
    manifest: path.join(outputRoot, "style-bundle.manifest.json"),
    sourceMap: path.join(outputRoot, "style-bundle.map.json"),
    cacheDirectory: path.join(exportRoot, ".style-cache"),
  });
  const digests = new Map();
  for (const name of [
    "style-bundle.bin",
    "style-bundle.json",
    "style-bundle.manifest.json",
    "style-bundle.map.json",
  ]) {
    const metadata = await lstat(path.join(outputRoot, name));
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`packed external consumer fresh style artifact is invalid: ${name}`);
    }
    digests.set(name, sha256(await readFile(path.join(outputRoot, name))));
  }
  return digests;
}

async function assertFreshStyleBundle(exportRoot, digests) {
  const outputRoot = path.join(exportRoot, "packages/sytui-host-node/dist");
  for (const [name, expected] of digests) {
    const actual = sha256(await readFile(path.join(outputRoot, name)));
    if (actual !== expected) {
      throw new Error(`packed external consumer fresh style artifact changed: ${name}`);
    }
  }
}

function testMutation() {
  const mutation = process.env.SYTUI_PACKED_TEST_MUTATION?.trim();
  return mutation === undefined || mutation === "" ? undefined : mutation;
}

async function applyNativePipelineMutation(exportRoot) {
  const mutation = testMutation();
  if (mutation === undefined || !mutation.startsWith("native-")) return;
  const hostRoot = path.join(exportRoot, "packages/sytui-host-node");
  const nativeRoot = path.join(hostRoot, "dist/native");
  const config = JSON.parse(await readFile(path.join(hostRoot, "native-artifacts.json"), "utf8"));
  const manifest = JSON.parse(await readFile(path.join(nativeRoot, "manifest.json"), "utf8"));
  const available = manifest.artifacts?.find((record) => record?.available === true);
  const hostCell = config.cells?.find((cell) => cell?.id === available?.cell);
  if (available === undefined || hostCell === undefined) {
    throw new Error("packed external consumer test mutation has no available host cell");
  }
  if (mutation === "native-host-corrupt") {
    const artifactPath = path.join(hostRoot, hostCell.artifact);
    await rm(artifactPath, { force: true });
    await writeFile(artifactPath, Buffer.from("corrupt"));
    return;
  }
  if (mutation === "native-host-missing") {
    await rm(path.join(hostRoot, hostCell.artifact), { force: true });
    return;
  }
  if (mutation === "native-host-extra") {
    await writeFile(path.join(nativeRoot, "forged-host.node"), Buffer.from("forged"));
    return;
  }
  const nonHost = config.cells?.find((cell) => cell?.id !== hostCell.id);
  if (nonHost === undefined)
    throw new Error("packed external consumer test mutation has no non-host cell");
  const nonHostRecord = manifest.artifacts?.find((record) => record?.cell === nonHost.id);
  if (nonHostRecord === undefined || nonHostRecord.available === true) {
    throw new Error(
      `packed external consumer test mutation requires an unavailable non-host cell: ${nonHost.id}`,
    );
  }
  if (mutation === "native-nonhost-extra") {
    await writeFile(path.join(hostRoot, nonHost.artifact), Buffer.from("forged"));
    return;
  }
  await prepareNonHostAvailableRecord(exportRoot, hostCell, nonHost);
  if (mutation === "native-nonhost-missing") {
    await rm(path.join(hostRoot, nonHost.artifact), { force: true });
    return;
  }
  if (mutation === "native-nonhost-corrupt") {
    const artifactPath = path.join(hostRoot, nonHost.artifact);
    await rm(artifactPath, { force: true });
    await writeFile(artifactPath, Buffer.from("corrupt"));
    return;
  }
  throw new Error(`packed external consumer test mutation is unsupported: ${mutation}`);
}

async function applyStylePipelineMutation(exportRoot) {
  if (testMutation() !== "style-corrupt") return;
  const stylePath = path.join(exportRoot, "packages/sytui-host-node/dist/style-bundle.bin");
  await rm(stylePath, { force: true });
  await writeFile(stylePath, Buffer.from("corrupt style"));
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
    pathToFileURL(path.join(exportRoot, "scripts/build-packages.mjs")).href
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
    [
      ...npm.args,
      "--prefix",
      path.join(exportRoot, "examples/sytui-agent-console"),
      "run",
      "build",
    ],
    { cwd: exportRoot, env: environment, label: "building fresh agent-console example" },
  );
}

async function assertNode22(nodeExecutable, environment) {
  const result = await execFileAsync(nodeExecutable, ["--version"], {
    cwd: repositoryDirectory,
    env: environment,
    maxBuffer: 10_000,
  });
  const version = result.stdout.trim();
  if (!version.startsWith("v22.")) {
    throw new Error(`packed external consumer requires Node.js 22.x; received ${version}`);
  }
}

async function assertInstalledPackages(temporaryDirectory, archives, manifests, lockfile) {
  const nodeModules = await realpath(path.join(temporaryDirectory, "node_modules"));
  const consumerRoot = await realpath(temporaryDirectory);
  const archivePaths = new Set();
  const archiveIntegrities = new Map();
  const archivePackages = new Map();
  for (const archive of archives.values()) {
    const bytes = await readFile(archive);
    const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
    archivePaths.add(path.resolve(archive));
    const canonical = await realpath(archive);
    archivePaths.add(canonical);
    archiveIntegrities.set(path.resolve(archive), integrity);
    archiveIntegrities.set(canonical, integrity);
  }
  for (const [name, archive] of archives) {
    const manifest = manifests.get(name);
    if (manifest === undefined) {
      throw new Error(`packed external consumer archive has no package metadata for ${name}`);
    }
    archivePackages.set(await realpath(archive), {
      name,
      version: manifest.version,
    });
  }
  assertLocalLockfile({
    consumerRoot: temporaryDirectory,
    nodeModulesRoot: nodeModules,
    lockfile,
    archivePaths,
    archiveIntegrities,
    archivePackages,
  });
  const inspected = await inspectInstalledTree(nodeModules);
  for (const packagePath of Object.keys(lockfile.packages)) {
    if (packagePath === "") continue;
    const lockedRoot = await realpath(
      path.join(nodeModules, packagePath.slice("node_modules/".length)),
    );
    if (!inspected.packages.has(lockedRoot)) {
      throw new Error(`packed external consumer lock package is not installed: ${packagePath}`);
    }
  }
  for (const [name] of archives) {
    const installed = path.join(nodeModules, ...name.split("/"));
    const installedRoot = await realpath(installed);
    assertPathWithin(nodeModules, installedRoot, `${name} install`);
    const actual = JSON.parse(await readFile(path.join(installedRoot, "package.json"), "utf8"));
    const expected = manifests.get(name);
    if (expected === undefined)
      throw new Error(`packed external consumer has no archive metadata for ${name}`);
    for (const field of [
      "name",
      "version",
      "dependencies",
      "peerDependencies",
      "optionalDependencies",
    ]) {
      if (JSON.stringify(actual[field] ?? {}) !== JSON.stringify(expected[field] ?? {})) {
        throw new Error(`packed external consumer changed ${name} ${field}`);
      }
    }
    const lockPath = `node_modules/${path.relative(nodeModules, installedRoot).split(path.sep).join("/")}`;
    const lockEntry = lockfile.packages[lockPath];
    if (lockEntry?.version !== actual.version) {
      throw new Error(`packed external consumer lock disagrees for ${name}`);
    }
  }
  for (const [packageRoot, manifest] of inspected.packages) {
    const lockPath = `node_modules/${path.relative(nodeModules, packageRoot).split(path.sep).join("/")}`;
    const lockEntry = lockfile.packages[lockPath];
    if (lockEntry === undefined)
      throw new Error(`packed external consumer package is not locked: ${lockPath}`);
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      for (const dependency of Object.keys(manifest[field] ?? {})) {
        const resolved = await resolveInstalledDependency(packageRoot, dependency, consumerRoot);
        const optionalPeer =
          field === "peerDependencies" &&
          manifest.peerDependenciesMeta?.[dependency]?.optional === true;
        if (resolved === undefined && (field === "optionalDependencies" || optionalPeer)) continue;
        if (resolved === undefined) {
          throw new Error(`packed external consumer dependency is unresolved: ${dependency}`);
        }
        assertPathWithin(nodeModules, resolved, `${dependency} resolution`);
        const resolvedManifest = inspected.packages.get(resolved);
        if (resolvedManifest === undefined) {
          throw new Error(`packed external consumer dependency has no manifest: ${dependency}`);
        }
        if (resolvedManifest.name !== dependency) {
          throw new Error(`packed external consumer dependency name differs: ${dependency}`);
        }
      }
    }
  }
}

async function resolveInstalledDependency(fromPackage, name, consumerRoot) {
  let current = fromPackage;
  while (true) {
    const candidate = path.join(current, "node_modules", ...name.split("/"));
    try {
      return await realpath(candidate);
    } catch {
      const parent = path.dirname(current);
      if (current === consumerRoot || parent === current) return undefined;
      current = parent;
    }
  }
}

async function assertFixtureContract() {
  const packageFile = JSON.parse(
    await readFile(path.join(exampleDirectory, "package.json"), "utf8"),
  );
  if (packageFile.dependencies?.sytui !== "0.0.0") {
    throw new Error("agent-console runtime must depend on the public sytui package");
  }
  if (Object.hasOwn(packageFile.dependencies ?? {}, "@sytui/ui")) {
    throw new Error("agent-console must not depend directly on the internal @sytui/ui package");
  }
  if (packageFile.devDependencies?.["@sytui/testing"] !== "0.0.0") {
    throw new Error("agent-console testing helpers must remain development-only");
  }

  const manifest = JSON.parse(
    await readFile(path.join(exampleDirectory, "sytui.manifest.json"), "utf8"),
  );
  if (
    JSON.stringify(manifest.publicImports) !==
    JSON.stringify(["@sytui/testing", "sytui", "sytui/ui"])
  ) {
    throw new Error("agent-console manifest must name only public SyTUI roots");
  }
  if (Object.hasOwn(manifest, "artifactDigest")) {
    throw new Error("agent-console manifest must not claim an unverified artifact digest");
  }
  const contract = JSON.parse(
    await readFile(path.join(repositoryDirectory, "spec/sytui/manifest.json"), "utf8"),
  );
  if (
    manifest.contractId !== contract.contractId ||
    manifest.contractRevision !== contract.revision
  ) {
    throw new Error("agent-console manifest must identify the current producer contract");
  }
  if (manifest.artifactVersion !== packageFile.version) {
    throw new Error("agent-console manifest version must match its package version");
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
  };
  await writeFile(
    configPath,
    `${JSON.stringify({ compilerOptions, include: ["typed-probe.ts"] }, null, 2)}\n`,
  );
  const runProbe = async (source) => {
    const probePath = path.join(temporaryDirectory, "typed-probe.ts");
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
    'import { Text, type TextProps } from "sytui/ui";\n\nconst props: TextProps = { text: "valid" };\nText(props);\n',
  );
  if (validDiagnostics.length > 0) {
    throw new Error(`packed consumer valid type control failed: ${validDiagnostics}`);
  }
  const negativeDiagnostics = await runProbe(
    'import { Text, type TextProps } from "sytui/ui";\n\nconst props: TextProps = { text: "valid", typoProp: true };\nText(props);\n',
  );
  const codes = [...negativeDiagnostics.matchAll(/\bTS\d{4}\b/gu)].map(([code]) => code);
  if (
    codes.length !== 1 ||
    codes[0] !== "TS2353" ||
    !/typoProp/u.test(negativeDiagnostics) ||
    !/(?:does not exist in type|only specify known properties)/u.test(negativeDiagnostics)
  ) {
    throw new Error(`packed consumer typo-prop diagnostic was not exact: ${negativeDiagnostics}`);
  }
}

function readTrustedClosure(directory, sourceRevision, environment) {
  const previousEnvironment = { ...process.env };
  for (const key of Object.keys(process.env)) Reflect.deleteProperty(process.env, key);
  Object.assign(process.env, environment);
  try {
    return packagedClosureArchives(directory, undefined, {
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
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "sytui-agent-console-pack-"));
  let producerRevision = "unknown";
  let facadeArchiveHash = "unknown";
  let installLockHash = "unknown";
  let retainTemporaryDirectory = false;
  try {
    if (runtime.name === "Node" && !process.versions.node.startsWith("22.")) {
      throw new Error(
        `packed external consumer requires Node.js 22.x; received ${process.versions.node}`,
      );
    }
    const nodeExecutable = assertTrustedFile(runtime.command, runtime.name.toLowerCase());
    const npm = npmInvocation();
    const environment = await createIsolatedEnvironment(temporaryDirectory, npm.node);
    await assertNode22(npm.node, environment);
    const sourceRevision = await readSourceRevision(environment);
    producerRevision = sourceRevision;
    const closureArchives =
      process.env.SYTUI_PACKAGED_CLOSURE_DIR === undefined
        ? undefined
        : readTrustedClosure(process.env.SYTUI_PACKAGED_CLOSURE_DIR, sourceRevision, environment);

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
        closureArchives.get("@sytui/host-node"),
        exported.exportRoot,
        environment,
      );
    }
    await buildFreshExport(exported.exportRoot, environment, npm);
    await applyNativePipelineMutation(exported.exportRoot);
    await verifyExportedNativeClosure(exported.exportRoot, sourceRevision);
    const styleDigests = await buildFreshStyleBundle(exported.exportRoot);
    await applyStylePipelineMutation(exported.exportRoot);
    await assertFreshStyleBundle(exported.exportRoot, styleDigests);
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
      import {
        createAgentConsoleModel,
        createAgentProductModel,
      } from "@example/sytui-agent-console";
      import { testRender } from "@sytui/testing";
      import {
        AgentStream,
        AgentStreamController,
        ApprovalQueue,
        ApprovalQueueController,
        Text,
      } from "sytui/ui";
      import { createAppSource, createSytuiApp } from "sytui";

      for (const value of [
        createAgentConsoleModel,
        createAgentProductModel,
        testRender,
        AgentStream,
        AgentStreamController,
        ApprovalQueue,
        ApprovalQueueController,
        Text,
        createAppSource,
        createSytuiApp,
      ]) {
        if (typeof value !== "function") throw new Error("packed public export is not callable");
      }
      const nodeModulesUrl = new URL("node_modules/", import.meta.url).href;
      for (const packageName of [
        "@example/sytui-agent-console",
        "@sytui/testing",
        "sytui",
        "sytui/ui",
      ]) {
        const resolved = await import.meta.resolve(packageName);
        if (!resolved.startsWith(nodeModulesUrl)) {
          throw new Error("packed consumer resolved outside its local node_modules");
        }
      }
      const model = createAgentConsoleModel();
      const renderer = testRender(shiftSceneIds(model.source, 9_000n), {
        actions: model.actions,
        viewport: { columns: 80, rows: 24 },
      });
      if (renderer.scene.nodes.length === 0 || !renderer.screen.text.includes("agent console")) {
        throw new Error("packed consumer did not render a semantic surface");
      }
      const keyboard = await renderer.user.keyboard("Enter");
      if (!keyboard.ok || !model.source.getSnapshot().paletteOpen) {
        throw new Error("packed consumer keyboard dispatch did not open the palette");
      }
      const close = await renderer.user.keyboard("Escape");
      if (!close.ok || model.source.getSnapshot().paletteOpen) {
        throw new Error("packed consumer keyboard dispatch did not close the palette");
      }
      const dialogButton = renderer.screen.getByRole("button", {
        name: "open confirmation dialog",
      });
      const dialogNodeId = dialogButton.nodeId;
      if (dialogNodeId === null) throw new Error("packed consumer dialog button was not identified");
      const dialogRegion = renderer.output.interaction.hitRegions.find(
        (region) =>
          region.ownerId.toString() === dialogNodeId || region.targetId.toString() === dialogNodeId,
      );
      if (dialogRegion === undefined) throw new Error("packed consumer dialog button was not rendered");
      const pointer = await renderer.user.click(
        dialogRegion.rect.column,
        dialogRegion.rect.row,
      );
      if (!pointer.ok || !model.controllers.dialog.snapshot.open) {
        throw new Error("packed consumer pointer dispatch did not open the dialog");
      }
      const invalidKeyboard = await renderer.user.keyboard("");
      if (invalidKeyboard.ok || invalidKeyboard.error.code !== "component-test-invalid-input") {
        throw new Error("packed consumer did not expose a typed keyboard input error");
      }
      model.appendStreamChunk("packed\\n");
      model.flushStream();
      const transcript = model.controllers.transcript.snapshot;
      if (transcript.entries.at(-1)?.content !== "packed") {
        throw new Error("packed consumer did not append stream content");
      }
      if (model.source.getSnapshot().streamEntries !== transcript.entries.length) {
        throw new Error("packed consumer did not append stream content");
      }
      const product = createAgentProductModel();
      const productRenderer = testRender(product.source, {
        actions: product.actions,
        viewport: { columns: 80, rows: 24 },
      });
      if (!productRenderer.screen.text.includes("Inspecting the repository")) {
        throw new Error("packed consumer did not render the agent stream");
      }
      const approval = productRenderer.screen.getByRole("button", { name: "approve" });
      const approved = await productRenderer.user.clickTarget(approval);
      if (
        !approved.ok ||
        product.approvals.snapshot.pending.length !== 0 ||
        product.approvals.snapshot.history.at(-1)?.decision !== "approved"
      ) {
        throw new Error("packed consumer approval action did not dispatch");
      }
      if (!productRenderer.dispose().ok) throw new Error("packed agent product did not dispose");
      product.dispose();
      if (!renderer.dispose().ok) throw new Error("packed consumer renderer did not dispose");
      model.dispose();
      const disposedAppend = model.controllers.transcript.append({
        id: "after-dispose",
        content: "discarded",
        kind: "plain",
        role: "assistant",
      });
      if (disposedAppend.ok || disposedAppend.error.code !== "controller-disposed") {
        throw new Error("packed consumer did not expose a typed disposed-controller error");
      }

      function shiftSceneIds(source, offset) {
        return {
          getSnapshot: () => source.getSnapshot(),
          subscribe: (listener) => source.subscribe(listener),
          render: (state, context) => shiftElementIds(source.render(state, context), offset),
          dispose: () => undefined,
        };
      }

      function shiftElementIds(element, offset) {
        const id = element.props.id;
        const semantics = element.props.semantics;
        const shiftedSemantics =
          semantics !== null && typeof semantics === "object" &&
          Array.isArray(semantics.relationships)
            ? {
                ...semantics,
                relationships: semantics.relationships.map((relationship) =>
                  typeof relationship === "bigint" ? relationship + offset : relationship,
                ),
              }
            : semantics;
        const props = {
          ...element.props,
          ...(typeof id === "bigint" ? { id: id + offset } : {}),
          ...(shiftedSemantics === undefined ? {} : { semantics: shiftedSemantics }),
        };
        return {
          ...element,
          props,
          children: element.children.map((child) => shiftElementIds(child, offset)),
        };
      }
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
    const artifactPath = await prepareNonHostCorruptionFixture(exportRoot);
    await verifyExportedNativeClosure(exportRoot, sourceRevision);
    await rm(artifactPath, { force: true });
    await writeFile(artifactPath, Buffer.from("corrupt"));
    await verifyExportedNativeClosure(exportRoot, sourceRevision);
  } else if (mutation.startsWith("native-")) {
    await applyNativePipelineMutation(exportRoot);
    await verifyExportedNativeClosure(exportRoot, sourceRevision);
  } else if (mutation === "style-corrupt") {
    const rawDigests = process.env.SYTUI_PACKED_TEST_STYLE_DIGESTS;
    if (rawDigests === undefined) {
      throw new Error("packed external consumer prepared style digests are missing");
    }
    const styleDigests = new Map(Object.entries(JSON.parse(rawDigests)));
    await applyStylePipelineMutation(exportRoot);
    await assertFreshStyleBundle(exportRoot, styleDigests);
  } else {
    throw new Error(
      `packed external consumer prepared fixture mutation is unsupported: ${mutation}`,
    );
  }
}

function readRuntime() {
  const requestedRuntime = process.argv.at(-1) === "bun" ? "bun" : "node";
  if (requestedRuntime === "node") {
    return { command: assertTrustedFile(process.execPath, "node"), name: "Node" };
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
