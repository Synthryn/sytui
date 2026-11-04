import { NATIVE_WIRE_METADATA } from "@sytui/spec";
import * as fs from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, describe, expect, it, vi } from "vitest";

import {
  createNativeSession,
  loadNativeBinding,
  NATIVE_BUILD_CONFIGURATION,
  isLoadedNativeSession,
  resolveNativeArtifactPath,
} from "../src/index.ts";
import {
  nativeSessionOptionalInputCapabilities,
  registerLoadedNativeSession,
  type NativeArtifactIdentity,
  type NativeBinding,
  type NativeSessionHandle,
} from "../src/native.ts";
import {
  readNativeArtifactManifest,
  type NativeArtifactCell,
  type NativeRuntime,
  type NativeSelectionOptions,
  currentPlatformSelection,
  nativeCell,
  verifyArtifactIntegrity,
} from "../src/native-artifact.ts";
import { assertGlibcRuntimeSupported } from "../src/native-glibc.ts";
import { selectAttestedProvenanceCell } from "../src/native-loader.ts";
import {
  assertNativeAttestationShape,
  assertNativeBuildProvenanceIdentity,
  NATIVE_PROVENANCE_SCHEMA,
} from "../src/native-provenance.ts";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, readFileSync: vi.fn<typeof fs.readFileSync>(actual.readFileSync) };
});

function testArtifactFailure(code: string, message: string, path?: string): Error {
  const location = path === undefined ? "" : ` (${path})`;
  return new Error(`${code}: ${message}${location}`);
}

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function createNativeManifestFixture() {
  const root = fs.mkdtempSync(join(tmpdir(), "sytui-native-manifest-fixture-"));
  try {
    for (const file of [
      "package.json",
      "native-artifacts.json",
      "native-provenance-schema.json",
      "LICENSE",
      "THIRD-PARTY-NOTICES",
    ]) {
      fs.copyFileSync(join(PACKAGE_ROOT, file), join(root, file));
    }
    fs.cpSync(join(PACKAGE_ROOT, "src"), join(root, "src"), { recursive: true });
    fs.cpSync(join(PACKAGE_ROOT, "dist/native"), join(root, "dist/native"), {
      recursive: true,
    });
    let workspaceRoot = PACKAGE_ROOT;
    while (!fs.existsSync(join(workspaceRoot, "node_modules/@sytui/core"))) {
      const parent = dirname(workspaceRoot);
      if (parent === workspaceRoot)
        throw new Error("host package fixture dependencies are missing");
      workspaceRoot = parent;
    }
    fs.symlinkSync(
      join(workspaceRoot, "node_modules"),
      join(root, "node_modules"),
      process.platform === "win32" ? "junction" : "dir",
    );
    return {
      root,
      loaderUrl: pathToFileURL(join(root, "src/native-loader.ts")).href,
      dispose: () => fs.rmSync(root, { recursive: true, force: true }),
    };
  } catch (cause: unknown) {
    fs.rmSync(root, { recursive: true, force: true });
    throw cause;
  }
}

let nativeManifestFixture: ReturnType<typeof createNativeManifestFixture> | undefined;

function getNativeManifestFixture() {
  return (nativeManifestFixture ??= createNativeManifestFixture());
}

class InheritedCapabilitySpoof {
  pendingInputDeadline(): never {
    throw new Error("inherited capability spoof");
  }
}

const pendingInputDeadlineCapability = (): {
  readonly pending: false;
  readonly generation: string;
  readonly origin: string;
  readonly timeoutMs: number;
} => ({ pending: false, generation: "1", origin: "1", timeoutMs: 50 });
const advanceInputCapability = (): number => 0;
const eofCapability = (): number => 0;
const signalCapability = (): number => 0;
const compositionCapability = (): number => 0;

// Selection coverage must not shrink with the set of packaged artifacts.
const NATIVE_SELECTION_CELLS = Object.freeze([
  {
    id: "darwin-arm64",
    os: "darwin",
    arch: "arm64",
    libc: null,
    platformAbi: "darwin",
    abi: "node-api-4",
    target: "aarch64-apple-darwin",
    artifact: "dist/native/sytui-napi.node",
    attestation: "dist/native/sytui-napi.node.provenance.json",
  },
  {
    id: "darwin-x64",
    os: "darwin",
    arch: "x64",
    libc: null,
    platformAbi: "darwin",
    abi: "node-api-4",
    target: "x86_64-apple-darwin",
    artifact: "dist/native/sytui-napi-darwin-x64.node",
    attestation: "dist/native/sytui-napi-darwin-x64.node.provenance.json",
  },
  {
    id: "linux-arm64-gnu",
    os: "linux",
    arch: "arm64",
    libc: "gnu",
    libcFamily: "glibc",
    platformAbi: "gnu",
    abi: "node-api-4",
    target: "aarch64-unknown-linux-gnu",
    artifact: "dist/native/sytui-napi-linux-arm64-gnu.node",
    attestation: "dist/native/sytui-napi-linux-arm64-gnu.node.provenance.json",
  },
  {
    id: "linux-x64-gnu",
    os: "linux",
    arch: "x64",
    libc: "gnu",
    libcFamily: "glibc",
    platformAbi: "gnu",
    abi: "node-api-4",
    target: "x86_64-unknown-linux-gnu",
    artifact: "dist/native/sytui-napi-linux-x64-gnu.node",
    attestation: "dist/native/sytui-napi-linux-x64-gnu.node.provenance.json",
  },
  {
    id: "linux-arm64-musl",
    os: "linux",
    arch: "arm64",
    libc: "musl",
    platformAbi: "musl",
    abi: "node-api-4",
    target: "aarch64-unknown-linux-musl",
    artifact: "dist/native/sytui-napi-linux-arm64-musl.node",
    attestation: "dist/native/sytui-napi-linux-arm64-musl.node.provenance.json",
  },
  {
    id: "linux-x64-musl",
    os: "linux",
    arch: "x64",
    libc: "musl",
    platformAbi: "musl",
    abi: "node-api-4",
    target: "x86_64-unknown-linux-musl",
    artifact: "dist/native/sytui-napi-linux-x64-musl.node",
    attestation: "dist/native/sytui-napi-linux-x64-musl.node.provenance.json",
  },
  {
    id: "win32-arm64",
    os: "win32",
    arch: "arm64",
    libc: null,
    platformAbi: "msvc",
    abi: "node-api-4",
    target: "aarch64-pc-windows-msvc",
    artifact: "dist/native/sytui-napi-win32-arm64.node",
    attestation: "dist/native/sytui-napi-win32-arm64.node.provenance.json",
  },
  {
    id: "win32-x64",
    os: "win32",
    arch: "x64",
    libc: null,
    platformAbi: "msvc",
    abi: "node-api-4",
    target: "x86_64-pc-windows-msvc",
    artifact: "dist/native/sytui-napi-win32-x64.node",
    attestation: "dist/native/sytui-napi-win32-x64.node.provenance.json",
  },
] as const);

function canonicalNativeArtifactCells(): readonly NativeArtifactCell[] {
  return NATIVE_SELECTION_CELLS;
}

function declaredNativeArtifactCell(id: string): NativeArtifactCell {
  const cell = canonicalNativeArtifactCells().find((candidate) => candidate.id === id);
  if (cell === undefined) throw new Error(`native artifact fixture is missing: ${id}`);
  return cell;
}

function declaredNativeArtifactCellForArtifact(artifact: string): NativeArtifactCell {
  const cell = canonicalNativeArtifactCells().find((candidate) => candidate.artifact === artifact);
  if (cell === undefined) throw new Error(`native artifact fixture is missing: ${artifact}`);
  return cell;
}

function currentNativeArtifactCell(): NativeArtifactCell {
  return declaredNativeArtifactCell(nativeCell(currentPlatformSelection()));
}

function nativeOptionsForCell(
  cell: NativeArtifactCell,
  runtime: NativeRuntime = "node",
  runtimeVersion = "22.23.2",
): NativeSelectionOptions {
  return {
    platform: cell.os,
    arch: cell.arch,
    ...(cell.libc === null ? {} : { libc: cell.libc }),
    runtime,
    runtimeVersion,
  };
}

function requiredNativeIdentity(
  identity: NativeArtifactIdentity | undefined,
): NativeArtifactIdentity {
  if (identity === undefined) throw new Error("native binding did not expose artifact identity");
  return identity;
}

function hasOptionalCompatibilityProvenance(): boolean {
  const optionalPaths = [
    join(PACKAGE_ROOT, NATIVE_PROVENANCE_SCHEMA.paths.compatibilityAttestation),
    join(PACKAGE_ROOT, `${NATIVE_BUILD_CONFIGURATION.artifact}.provenance.json`),
  ];
  return optionalPaths.every(
    (path) => fs.lstatSync(path, { throwIfNoEntry: false })?.isFile() === true,
  );
}

function statefulArtifactOptions(artifactPath: string) {
  let reads = 0;
  const options = new Proxy(
    { artifactPath, runtimeVersion: "22.22.1" },
    {
      get(target, property) {
        if (property === "artifactPath") {
          reads += 1;
          return reads === 1 ? artifactPath : "dist/native/missing.node";
        }
        if (property === "runtimeVersion") return target.runtimeVersion;
        return undefined;
      },
    },
  );
  return { options, reads: () => reads };
}

function statefulFileArtifactUrl(artifactPath: string): URL {
  const artifactUrl = pathToFileURL(artifactPath);
  let protocolReads = 0;
  Object.defineProperty(artifactUrl, "protocol", {
    configurable: true,
    get: () => {
      protocolReads += 1;
      return protocolReads <= 3 ? "file:" : "data:";
    },
  });
  return artifactUrl;
}

function objectPrototype(value: object): object {
  const prototype: unknown = Reflect.getPrototypeOf(value);
  if (prototype === null || typeof prototype !== "object") {
    throw new Error("value has no object prototype");
  }
  return prototype;
}

type TestCallable = (this: unknown, ...args: readonly unknown[]) => unknown;

function requireTestCallable(value: unknown, label: string): TestCallable {
  if (typeof value !== "function") throw new Error(`value is missing ${label}`);
  return function (this: unknown, ...args: readonly unknown[]): unknown {
    return Reflect.apply(value, this, args);
  };
}

function artifactIdentityGetter(value: object): TestCallable {
  const descriptor = Object.getOwnPropertyDescriptor(value, "artifactIdentity");
  const getter: unknown = descriptor === undefined ? undefined : Reflect.get(descriptor, "get");
  return requireTestCallable(getter, "artifact identity getter");
}

const patchedDefineProperty: typeof Object.defineProperty = (target) => target;
const patchedFreeze: typeof Object.freeze = <Value extends object>(value: Value): Readonly<Value> =>
  value;

function tamperProvenanceAfterFirstRead(
  provenancePath: string,
  original: string,
): Readonly<{ readonly reads: () => number; readonly restore: () => void }> {
  const readSpy = vi.mocked(fs.readFileSync);
  const originalRead = readSpy.getMockImplementation();
  if (originalRead === undefined) throw new Error("native loader read mock has no implementation");
  let provenanceReads = 0;
  readSpy.mockImplementation((...args) => {
    const result = originalRead(...args);
    if (String(args[0]) === provenancePath) {
      provenanceReads += 1;
      if (provenanceReads === 1) fs.writeFileSync(provenancePath, "{}");
    }
    return result;
  });
  return Object.freeze({
    reads: () => provenanceReads,
    restore: () => {
      readSpy.mockImplementation(originalRead);
      fs.writeFileSync(provenancePath, original);
    },
  });
}

function provenanceDigest(path: string): Record<string, unknown> {
  return { path, sha256: "a".repeat(64), bytes: 1 };
}

function producerToolchain(target: string): Record<string, unknown> {
  const identity = NATIVE_PROVENANCE_SCHEMA.producerToolchains[target];
  if (!isRecord(identity)) throw new Error(`fixture producer toolchain is missing: ${target}`);
  return cloneRecord(identity);
}

function gnuLinkerConfiguration(target: string): Record<string, unknown> {
  const configurations = NATIVE_PROVENANCE_SCHEMA.build.cargo.gnuTargetConfigurations;
  if (!isRecord(configurations) || !isRecord(configurations[target])) {
    throw new Error(`fixture GNU producer is missing: ${target}`);
  }
  return cloneRecord(configurations[target]);
}

function darwinLinkerConfiguration(target: string): Record<string, unknown> {
  const configuration = NATIVE_PROVENANCE_SCHEMA.build.darwinApple;
  const targetArch = target === "aarch64-apple-darwin" ? "arm64" : "x64";
  const files = configuration.requiredFiles.map((path) => ({
    path,
    sha256: "a".repeat(64),
    bytes: 1,
  }));
  const hash = createHash("sha256");
  for (const file of files) hash.update(`${file.path}\0${file.sha256}\0${String(file.bytes)}\0`);
  return {
    kind: "apple-clang",
    targetArch,
    xcode: { kind: "xcode", version: "16.4", build: "16F6" },
    sdk: { name: configuration.sdk, version: "15.5", build: "24F74" },
    signatures: configuration.signatureFiles.map((path) => ({
      path,
      identifier: "com.apple.fixture",
      teamIdentifier: "not set",
      cdhash: "b".repeat(40),
      authority: "Software Signing",
    })),
    files,
    sha256: hash.digest("hex"),
  };
}

function validAttestationFixture(): Record<string, unknown> {
  const source = Object.fromEntries(
    Object.entries(NATIVE_PROVENANCE_SCHEMA.paths.attestationSource).map(([field, path]) => [
      field,
      provenanceDigest(path),
    ]),
  );
  const buildRecords = Object.fromEntries(
    Object.entries(NATIVE_PROVENANCE_SCHEMA.paths.buildRecords).map(([field, path]) => [
      field,
      provenanceDigest(path),
    ]),
  );
  const build = {
    producer: NATIVE_PROVENANCE_SCHEMA.build.producer,
    profile: "release",
    sourceDateEpoch: "0",
    incremental: false,
    target: "aarch64-apple-darwin",
    cargoPackage: NATIVE_BUILD_CONFIGURATION.crate,
    cargoArgs: [...NATIVE_PROVENANCE_SCHEMA.build.cargoArgs, "aarch64-apple-darwin"],
    cargo: { ...NATIVE_PROVENANCE_SCHEMA.build.cargo },
    toolchain: producerToolchain("aarch64-apple-darwin"),
    linker: darwinLinkerConfiguration("aarch64-apple-darwin"),
  };
  const cell = {
    id: "darwin-arm64",
    os: "darwin",
    arch: "arm64",
    libc: null,
    platformAbi: "darwin",
    abi: NATIVE_PROVENANCE_SCHEMA.runtimeAbi,
    target: "aarch64-apple-darwin",
    artifact: NATIVE_BUILD_CONFIGURATION.artifact,
    attestation: `${NATIVE_BUILD_CONFIGURATION.artifact}.provenance.json`,
  };
  const artifact = provenanceDigest(cell.artifact);
  return {
    schemaVersion: NATIVE_PROVENANCE_SCHEMA.schemaVersion,
    packageName: NATIVE_PROVENANCE_SCHEMA.packageName,
    crate: NATIVE_PROVENANCE_SCHEMA.crate,
    artifact: cell.artifact,
    size: artifact.bytes,
    sha256: artifact.sha256,
    cell,
    target: { triple: cell.target, platform: cell.os, arch: cell.arch, libc: cell.libc },
    nodeApi: { abi: NATIVE_PROVENANCE_SCHEMA.runtimeAbi, version: 4 },
    sourceRevision: "a".repeat(40),
    sourceTreeSha256: "a".repeat(64),
    nativeBuildInputs:
      NATIVE_PROVENANCE_SCHEMA.paths.requiredNativeBuildInputs.map(provenanceDigest),
    source,
    spec: {
      contractId: NATIVE_WIRE_METADATA.source.native.contractId,
      contractRevision: NATIVE_WIRE_METADATA.source.native.revision,
      specRevision: NATIVE_WIRE_METADATA.source.native.specRevision,
      nativeManifestDigest: NATIVE_WIRE_METADATA.source.native.manifestDigest,
      specManifestDigest: NATIVE_WIRE_METADATA.source.core.manifestDigest,
    },
    dependencyInventorySha256: "a".repeat(64),
    noticeSha256: "a".repeat(64),
    noticeFiles: [provenanceDigest("THIRD-PARTY-NOTICES")],
    manifestSha256: buildRecords.manifest.sha256,
    checksumsSha256: buildRecords.checksums.sha256,
    nativeBuildProvenanceSha256: buildRecords.provenance.sha256,
    build,
    buildRecords,
  };
}

function validProvenanceCellFixture(): Record<string, unknown> {
  const attestation = validAttestationFixture();
  const attestationCell = nestedRecord(attestation, "cell");
  const build = nestedRecord(attestation, "build");
  const cell = {
    schemaVersion: NATIVE_PROVENANCE_SCHEMA.buildProvenanceSchemaVersion,
    packageName: NATIVE_PROVENANCE_SCHEMA.packageName,
    crate: NATIVE_PROVENANCE_SCHEMA.crate,
    runtimeAbi: NATIVE_PROVENANCE_SCHEMA.runtimeAbi,
    cell: fixtureString(attestationCell, "id"),
    target: fixtureString(attestationCell, "target"),
    profile: fixtureString(build, "profile"),
    attestation: fixtureString(attestationCell, "attestation"),
    artifact: {
      path: fixtureString(attestationCell, "artifact"),
      sha256: fixtureString(attestation, "sha256"),
      bytes: fixtureNumber(attestation, "size"),
    },
    source: {
      config: provenanceDigest(NATIVE_PROVENANCE_SCHEMA.paths.provenanceSource.config),
      cargoLock: provenanceDigest(NATIVE_PROVENANCE_SCHEMA.paths.provenanceSource.cargoLock),
    },
    toolchain: { rustc: null },
    reproducibility: {
      sourceDateEpoch: fixtureString(build, "sourceDateEpoch"),
      incremental: false,
      pathRemapPrefix: "/sytui",
      rebuild: { checked: false, sha256: null },
    },
    notices: {
      required: true,
      files: NATIVE_PROVENANCE_SCHEMA.paths.provenanceNoticeFiles.map(provenanceDigest),
    },
    glibc: null,
    symbol: { tool: "fixture", symbol: NATIVE_PROVENANCE_SCHEMA.nativeSymbol },
    load: { performed: false, reason: "fixture" },
    build,
    install: { ...NATIVE_PROVENANCE_SCHEMA.install },
    input: {
      artifact: {
        path: fixtureString(attestationCell, "artifact"),
        sha256: fixtureString(attestation, "sha256"),
        bytes: fixtureNumber(attestation, "size"),
      },
      attestation: provenanceDigest(fixtureString(attestationCell, "attestation")),
      artifactChecksum: provenanceDigest(
        `${fixtureString(attestationCell, "artifact")}${NATIVE_PROVENANCE_SCHEMA.paths.artifactChecksumSuffix}`,
      ),
      manifest: provenanceDigest(NATIVE_PROVENANCE_SCHEMA.paths.buildRecords.manifest),
      checksums: provenanceDigest(NATIVE_PROVENANCE_SCHEMA.paths.buildRecords.checksums),
      provenance: provenanceDigest(NATIVE_PROVENANCE_SCHEMA.paths.buildRecords.provenance),
      compatibilityAttestation: provenanceDigest(
        NATIVE_PROVENANCE_SCHEMA.paths.compatibilityAttestation,
      ),
    },
  };
  return cell;
}

function alternateProvenanceCellFixture(base: Record<string, unknown>): Record<string, unknown> {
  const cell = cloneRecord(base);
  const target = "x86_64-unknown-linux-gnu";
  cell.cell = "linux-x64-gnu";
  cell.target = target;
  cell.glibc = { family: "glibc", baseline: "2.28", maximumRequired: "2.28" };
  cell.attestation = "dist/native/sytui-napi-linux-x64-gnu.node.provenance.json";
  const artifact = nestedRecord(cell, "artifact");
  artifact.path = "dist/native/sytui-napi-linux-x64-gnu.node";
  artifact.sha256 = "b".repeat(64);
  artifact.bytes = 2;
  const build = nestedRecord(cell, "build");
  build.target = target;
  build.cargoArgs = [...NATIVE_PROVENANCE_SCHEMA.build.cargoArgs, target];
  build.toolchain = producerToolchain(target);
  build.linker = gnuLinkerConfiguration(target);
  nestedRecord(cell, "toolchain").rustc = "rustc fixture linux";
  nestedRecord(cell, "reproducibility").rebuild = {
    checked: true,
    sha256: "c".repeat(64),
  };
  nestedRecord(cell, "symbol").tool = "objdump";
  nestedRecord(cell, "load").performed = true;
  nestedRecord(cell, "load").reason = "fixture-loaded";
  const input = nestedRecord(cell, "input");
  nestedRecord(input, "artifact").path = artifact.path;
  nestedRecord(input, "artifact").sha256 = artifact.sha256;
  nestedRecord(input, "artifact").bytes = artifact.bytes;
  nestedRecord(input, "attestation").path = cell.attestation;
  nestedRecord(input, "artifactChecksum").path =
    `${fixtureString(artifact, "path")}${NATIVE_PROVENANCE_SCHEMA.paths.artifactChecksumSuffix}`;
  input.compatibilityAttestation = null;
  return cell;
}

function cloneRecord(value: Record<string, unknown>): Record<string, unknown> {
  const parsed: unknown = JSON.parse(JSON.stringify(value));
  if (!isRecord(parsed)) throw new Error("fixture clone is not an object");
  return parsed;
}

function parseRecord(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value);
  if (!isRecord(parsed)) throw new Error("fixture JSON is not an object");
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fixtureString(value: Record<string, unknown>, field: string): string {
  const fieldValue = value[field];
  if (typeof fieldValue !== "string") throw new Error(`fixture field ${field} is not a string`);
  return fieldValue;
}

function fixtureNumber(value: Record<string, unknown>, field: string): number {
  const fieldValue = value[field];
  if (typeof fieldValue !== "number") throw new Error(`fixture field ${field} is not a number`);
  return fieldValue;
}

function nestedRecord(value: Record<string, unknown>, field: string): Record<string, unknown> {
  const nested = value[field];
  if (!isRecord(nested)) {
    throw new Error(`fixture field ${field} is not an object`);
  }
  return nested;
}

function recordArrayField(
  value: Record<string, unknown>,
  field: string,
): Record<string, unknown>[] {
  const records = value[field];
  if (!Array.isArray(records)) {
    throw new Error(`fixture field ${field} is not an object array`);
  }
  const objectRecords = records.filter(isRecord);
  if (objectRecords.length !== records.length) {
    throw new Error(`fixture field ${field} is not an object array`);
  }
  return objectRecords;
}

function firstRecord(value: Record<string, unknown>, field: string): Record<string, unknown> {
  const first = recordArrayField(value, field)[0];
  if (first === undefined) throw new Error(`fixture field ${field} is empty`);
  return first;
}

function lastRecord(value: Record<string, unknown>, field: string): Record<string, unknown> {
  const last = recordArrayField(value, field).at(-1);
  if (last === undefined) throw new Error(`fixture field ${field} is empty`);
  return last;
}

function setFirstRecordPath(value: Record<string, unknown>, field: string, path: string): void {
  firstRecord(value, field).path = path;
}

function runNativeArtifactMutation(mutation: string) {
  const loaderUrl = new URL("../src/native-loader.ts", import.meta.url).href;
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
        import assert from "node:assert/strict";
        import { copyFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

        const loader = await import(${JSON.stringify(loaderUrl)});
        const options = { runtimeVersion: "22.23.2" };
        const artifactPath = loader.resolveNativeArtifactPath(undefined, options);
        const originalPath = artifactPath + ".race-" + process.pid;
        const originalDlopen = process.dlopen;
        let mutated = false;
        copyFileSync(artifactPath, originalPath);
        process.dlopen = function (...args) {
          process.dlopen = originalDlopen;
          ${mutation}
          mutated = true;
          return Reflect.apply(originalDlopen, process, args);
        };
        try {
          const binding = loader.loadNativeBinding(options);
          assert.equal(typeof binding.create, "function");
          assert.equal(mutated, true);
          process.stdout.write("mutated");
        } finally {
          process.dlopen = originalDlopen;
          rmSync(artifactPath, { force: true });
          renameSync(originalPath, artifactPath);
        }
      `,
    ],
    { encoding: "utf8" },
  );
}

function runNativeAdmissionRace() {
  const loaderUrl = new URL("../src/native-loader.ts", import.meta.url).href;
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
        import assert from "node:assert/strict";
        import { readFileSync, writeFileSync } from "node:fs";

        const loader = await import(${JSON.stringify(loaderUrl)});
        const options = { runtimeVersion: "22.23.2" };
        const artifactPath = loader.resolveNativeArtifactPath(undefined, options);
        const attestationPath = artifactPath + ".provenance.json";
        const originalAttestation = readFileSync(attestationPath);
        const originalDlopen = process.dlopen;
        let mutated = false;
        process.dlopen = function (...args) {
          writeFileSync(attestationPath, "{}");
          mutated = true;
          process.dlopen = originalDlopen;
          return Reflect.apply(originalDlopen, process, args);
        };
        try {
          const binding = loader.loadNativeBinding(options);
          assert.equal(typeof binding.create, "function");
          assert.equal(mutated, true);
          assert.throws(() => loader.loadNativeBinding(options), /attestation/u);
          process.stdout.write("race");
        } finally {
          process.dlopen = originalDlopen;
          writeFileSync(attestationPath, originalAttestation);
        }
      `,
    ],
    { encoding: "utf8" },
  );
}

function runNativeManifestRace(manifestPath: string) {
  const fixture = getNativeManifestFixture();
  const manifestPathname = join(fixture.root, manifestPath);
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
        import assert from "node:assert/strict";
        import { renameSync, rmSync, writeFileSync } from "node:fs";

        const loader = await import(${JSON.stringify(fixture.loaderUrl)});
        const manifestPath = ${JSON.stringify(manifestPathname)};
        const backupPath = manifestPath + ".race-original-" + process.pid;
        const replacementPath = manifestPath + ".race-replacement-" + process.pid;
        const options = { runtimeVersion: "22.23.2" };
        const artifactPath = loader.resolveNativeArtifactPath(undefined, options);
        const originalDlopen = process.dlopen;
        let mutated = false;
        process.dlopen = function (...args) {
          writeFileSync(replacementPath, "{}");
          renameSync(manifestPath, backupPath);
          renameSync(replacementPath, manifestPath);
          mutated = true;
          process.dlopen = originalDlopen;
          return Reflect.apply(originalDlopen, process, args);
        };
        try {
          const binding = loader.loadNativeBinding(options);
          assert.equal(typeof binding.create, "function");
          assert.equal(mutated, true);
          assert.throws(
            () => loader.loadNativeBinding(options),
            /native package manifest|native package metadata|native artifact identity|generated native artifact manifest/u,
          );
          process.stdout.write("race");
        } finally {
          process.dlopen = originalDlopen;
          rmSync(manifestPath, { force: true });
          renameSync(backupPath, manifestPath);
          rmSync(replacementPath, { force: true });
        }
      `,
    ],
    { encoding: "utf8" },
  );
}

function runNativeManifestSymlink(manifestPath: string) {
  const fixture = getNativeManifestFixture();
  const manifestPathname = join(fixture.root, manifestPath);
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
        import assert from "node:assert/strict";
        import { renameSync, rmSync, symlinkSync } from "node:fs";

        const loader = await import(${JSON.stringify(fixture.loaderUrl)});
        const manifestPath = ${JSON.stringify(manifestPathname)};
        const targetPath = manifestPath + ".symlink-target-" + process.pid;
        renameSync(manifestPath, targetPath);
        try {
          symlinkSync(targetPath, manifestPath);
          assert.throws(
            () => loader.loadNativeBinding({ runtimeVersion: "22.22.1" }),
            /symbolic link/u,
          );
          process.stdout.write("symlink");
        } finally {
          rmSync(manifestPath, { force: true });
          renameSync(targetPath, manifestPath);
        }
      `,
    ],
    { encoding: "utf8" },
  );
}

function runNativeLoadFailure() {
  const loaderUrl = new URL("../src/native-loader.ts", import.meta.url).href;
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
        import assert from "node:assert/strict";

        const loader = await import(${JSON.stringify(loaderUrl)});
        const options = { runtimeVersion: "22.23.2" };
        const artifactPath = loader.resolveNativeArtifactPath(undefined, options);
        const originalDlopen = process.dlopen;
        let failure;
        process.dlopen = function (_module, filename) {
          throw new Error("private snapshot: " + filename);
        };
        try {
          loader.loadNativeBinding(options);
        } catch (cause) {
          failure = cause;
        } finally {
          process.dlopen = originalDlopen;
        }
        assert.equal(failure?.code, "SYTUI_NATIVE_LOAD_FAILED");
        assert.equal(
          failure?.message,
          "SYTUI_NATIVE_LOAD_FAILED: Node-API failed to load the verified native artifact",
        );
        assert.equal(failure?.artifactPath, artifactPath);
        process.stdout.write("redacted");
      `,
    ],
    { encoding: "utf8" },
  );
}

describe("host native loader", () => {
  afterAll(() => {
    nativeManifestFixture?.dispose();
    nativeManifestFixture = undefined;
  });

  it("keeps native build metadata in the existing host package", () => {
    expect(NATIVE_BUILD_CONFIGURATION).toEqual({
      artifact: "dist/native/sytui-napi.node",
      crate: "sytui-napi",
      packageName: "@sytui/host-node",
      contractId: "sytui.native.slice",
      contractRevision: "0.14",
      specRevision: "0.12",
      napiVersion: 4,
    });
    const currentCell = currentNativeArtifactCell();
    expect(basename(resolveNativeArtifactPath())).toBe(basename(currentCell.artifact));
  });

  it("loads the verified artifact when its declared path is swapped before dlopen", () => {
    const result = runNativeArtifactMutation(
      'rmSync(artifactPath); writeFileSync(artifactPath, "swapped native artifact");',
    );

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("mutated");
  });

  it("loads the immutable snapshot when the verified inode is overwritten before dlopen", () => {
    const result = runNativeArtifactMutation(
      'writeFileSync(artifactPath, "overwritten native artifact");',
    );

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("mutated");
  });

  it("does not cache a binding when a verified input changes during admission", () => {
    const result = runNativeAdmissionRace();

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("race");
  });

  it.each(["package.json", "native-artifacts.json", "dist/native/manifest.json"])(
    "re-reads and rejects a manifest swapped after the first load (%s)",
    (manifestPath) => {
      const result = runNativeManifestRace(manifestPath);

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe("race");
    },
  );

  it.runIf(process.platform !== "win32")("rejects a symlinked trust input before admission", () => {
    const options = { runtimeVersion: "22.22.1" };
    const artifactPath = resolveNativeArtifactPath(undefined, options);
    const attestationPath = `${artifactPath}.provenance.json`;
    const targetPath = `${attestationPath}.symlink-target-${process.pid}`;
    fs.renameSync(attestationPath, targetPath);
    try {
      fs.symlinkSync(targetPath, attestationPath);
      expect(() => loadNativeBinding(options)).toThrowError(/symbolic link/u);
    } finally {
      fs.rmSync(attestationPath, { force: true });
      fs.renameSync(targetPath, attestationPath);
    }
  });

  it
    .runIf(process.platform !== "win32")
    .each(["package.json", "native-artifacts.json", "dist/native/manifest.json"])(
    "rejects a symlinked manifest before parsing (%s)",
    (manifestPath) => {
      const result = runNativeManifestSymlink(manifestPath);

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe("symlink");
    },
  );

  it("reads artifactPath once for the cache key and admission", () => {
    const artifactPath = resolveNativeArtifactPath(undefined, { runtimeVersion: "22.22.1" });
    const stateful = statefulArtifactOptions(artifactPath);

    expect(() => loadNativeBinding(stateful.options)).not.toThrow();
    expect(stateful.reads()).toBe(1);
  });

  it("rejects malformed selection fields before cold and warm cache lookup", () => {
    const runtimeVersion = "22.24.11";
    const malformedFields = [
      ["platform", process.platform],
      ["arch", process.arch],
      ["libc", "gnu"],
      ["runtime", "node"],
      ["runtimeVersion", runtimeVersion],
    ] as const;
    for (const [field, serialized] of malformedFields) {
      const malformed = { runtimeVersion };
      Object.defineProperty(malformed, field, {
        value: { toJSON: () => serialized },
      });
      expect(() => loadNativeBinding(malformed)).toThrowError(/primitive string|gnu or musl/u);
      expect(() => loadNativeBinding({ runtimeVersion })).not.toThrow();
      expect(() => loadNativeBinding(malformed)).toThrowError(/primitive string|gnu or musl/u);
    }
  });

  it("uses one normalized artifact URL for cold and warm admission", () => {
    const runtimeVersion = "22.24.12";
    const cacheEligible = hasOptionalCompatibilityProvenance();
    const artifactPath = resolveNativeArtifactPath(undefined, { runtimeVersion });
    const coldStateful = statefulFileArtifactUrl(artifactPath);
    const first = loadNativeBinding({ artifactPath: coldStateful, runtimeVersion });
    const warmStateful = statefulFileArtifactUrl(artifactPath);
    const repeated = loadNativeBinding({ artifactPath: warmStateful, runtimeVersion });
    expect(repeated === first).toBe(cacheEligible);
    expect(requiredNativeIdentity(repeated.artifactIdentity)).toEqual(
      requiredNativeIdentity(first.artifactIdentity),
    );
  });

  it("redacts private snapshot paths from native load failures", () => {
    const result = runNativeLoadFailure();

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("redacted");
  });

  it("loads the built Node-API artifact and disposes an opaque handle idempotently", () => {
    const artifactPath = resolveNativeArtifactPath();
    const currentCell = currentNativeArtifactCell();
    expect(fs.existsSync(artifactPath)).toBe(true);
    expect(fs.readFileSync(artifactPath).byteLength).toBeGreaterThan(0);

    const binding = loadNativeBinding();
    const session = createNativeSession();
    const constructed = new binding.NativeSession();
    expect(typeof binding.create).toBe("function");
    expect(isLoadedNativeSession(session)).toBe(true);
    expect(isLoadedNativeSession(constructed)).toBe(true);
    const identity = requiredNativeIdentity(binding.artifactIdentity);
    expect(identity.artifact).toBe(currentCell.artifact);
    expect(identity.cell).toBe(currentCell.id);
    expect(identity.target).toBe(currentCell.target);
    expect(identity.bytes).toBe(fs.readFileSync(artifactPath).byteLength);
    expect(identity.cell.length).toBeGreaterThan(0);
    expect(identity.compiler.length).toBeGreaterThan(0);
    expect(identity.profile.length).toBeGreaterThan(0);
    expect(identity.routeHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(identity.runtimeAbi).toBe(NATIVE_PROVENANCE_SCHEMA.runtimeAbi);
    expect(identity.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(identity.sourceRevision).toMatch(/^[a-f0-9]{40}$/u);
    expect(identity.sourceTreeSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(identity.target.length).toBeGreaterThan(0);
    expect(session.artifactIdentity).toEqual(identity);
    expect(constructed.artifactIdentity).toEqual(identity);
    expect(Object.isExtensible(constructed)).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(constructed, "artifactIdentity")).toBe(true);
    expect(() =>
      Object.defineProperty(constructed, "artifactIdentity", { value: null }),
    ).toThrowError(/Cannot redefine property|not extensible/u);
    expect(session.isDisposed()).toBe(false);
    expect(constructed.isDisposed()).toBe(false);
    session.dispose();
    constructed.dispose();
    expect(session.isDisposed()).toBe(true);
    expect(constructed.isDisposed()).toBe(true);
    expect(() => session.dispose()).not.toThrow();
  });

  it.each([
    { options: { headless: true }, timeoutMs: 50 },
    { options: { headless: true, standaloneEscapeTimeoutMs: 125 }, timeoutMs: 125 },
  ])("transports the Rust Escape window $timeoutMs", ({ options, timeoutMs }) => {
    const session = createNativeSession(options);
    try {
      const deadline = requireTestCallable(
        nativeSessionOptionalInputCapabilities(session).pendingInputDeadline,
        "native deadline",
      );
      expect(session.feedInput(Uint8Array.of(0x1b))).toBe(0);
      expect(deadline.call(session)).toMatchObject({ pending: true, origin: "1", timeoutMs });
      expect(session.feedInput(Uint8Array.of(0x5b))).toBe(0);
      expect(deadline.call(session)).toMatchObject({
        pending: true,
        origin: "2",
        timeoutMs: 5_000,
      });
      expect(session.feedInput(Uint8Array.of(0x41, 0x1b))).toBe(1);
      expect(deadline.call(session)).toMatchObject({ pending: true, origin: "3", timeoutMs });
      expect(session.feedInput(Uint8Array.of(0x78))).toBe(1);
      expect(deadline.call(session)).toMatchObject({ pending: false, origin: "0" });
    } finally {
      session.dispose();
    }
  });

  it.each([0, -1, 0.5, Number.NaN, 0x1_0000_0000])(
    "rejects invalid standalone Escape timeout %s",
    (timeoutMs) => {
      expect(() => createNativeSession({ standaloneEscapeTimeoutMs: timeoutMs })).toThrow(
        "standaloneEscapeTimeoutMs must be a positive uint32",
      );
    },
  );

  it("snapshots only own callable native input capabilities", () => {
    const inherited = new InheritedCapabilitySpoof();
    registerLoadedNativeSession(inherited);
    expect(nativeSessionOptionalInputCapabilities(inherited).pendingInputDeadline).toBeUndefined();

    const nonCallable = { pendingInputDeadline: "spoof" };
    registerLoadedNativeSession(nonCallable);
    expect(
      nativeSessionOptionalInputCapabilities(nonCallable).pendingInputDeadline,
    ).toBeUndefined();

    const supported = {
      pendingInputDeadline: pendingInputDeadlineCapability,
      advanceInput: advanceInputCapability,
      eof: eofCapability,
      signal: signalCapability,
      composition: compositionCapability,
    };
    registerLoadedNativeSession(supported);
    const capabilities = nativeSessionOptionalInputCapabilities(supported);
    expect(capabilities.pendingInputDeadline).toBe(pendingInputDeadlineCapability);
    expect(capabilities.advanceInput).toBe(advanceInputCapability);
    expect(capabilities.eof).toBe(eofCapability);
    expect(capabilities.signal).toBe(signalCapability);
    expect(capabilities.composition).toBe(compositionCapability);

    Object.defineProperty(supported, "pendingInputDeadline", { value: "widened" });
    expect(capabilities.pendingInputDeadline).toBe(pendingInputDeadlineCapability);
  });

  it("reuses one admitted binding only for the same runtime request", () => {
    const cacheEligible = hasOptionalCompatibilityProvenance();
    const first = loadNativeBinding({ runtimeVersion: "22.23.2" });
    const repeated = loadNativeBinding({ runtimeVersion: "22.23.2" });
    expect(repeated === first).toBe(cacheEligible);
    expect(requiredNativeIdentity(repeated.artifactIdentity)).toEqual(
      requiredNativeIdentity(first.artifactIdentity),
    );
    expect(loadNativeBinding({ runtimeVersion: "22.22.1" })).not.toBe(first);
  });

  it("keeps cached binding reuse separate from fresh session state", () => {
    const binding = loadNativeBinding({ runtimeVersion: "22.23.2" });
    const first = binding.create({ headless: true });
    const second = binding.create({ headless: true });
    try {
      expect(second).not.toBe(first);
      expect(first.diagnostics()).toMatchObject({
        disposed: false,
        pendingEvents: 0,
        pendingInputEvents: 0,
        pendingOutputBytes: 0,
      });
      expect(second.diagnostics()).toMatchObject({
        disposed: false,
        pendingEvents: 0,
        pendingInputEvents: 0,
        pendingOutputBytes: 0,
      });
      first.dispose();
      expect(second.isDisposed()).toBe(false);
    } finally {
      first.dispose();
      second.dispose();
    }
  });

  it("keeps both session creation routes hardened after primordials are patched", () => {
    const options = nativeOptionsForCell(currentNativeArtifactCell());
    const originalDefineProperty = Object.defineProperty;
    const originalFreeze = Object.freeze;
    const sessions: Array<ReturnType<typeof createNativeSession>> = [];
    try {
      Object.defineProperty = patchedDefineProperty;
      Object.freeze = patchedFreeze;
      const binding = loadNativeBinding(options);
      const created = binding.create();
      const constructed = new binding.NativeSession();
      sessions.push(created, constructed);

      expect(Object.isExtensible(binding)).toBe(false);
      expect(Reflect.defineProperty(binding, "create", { value: null })).toBe(false);
      for (const session of sessions) {
        expect(Object.isExtensible(session)).toBe(false);
        expect(requiredNativeIdentity(session.artifactIdentity)).toEqual(
          requiredNativeIdentity(binding.artifactIdentity),
        );
        expect(Reflect.defineProperty(session, "artifactIdentity", { value: null })).toBe(false);
        expect(Reflect.set(session, "artifactIdentity", null)).toBe(false);
      }
      expect(Object.isFrozen(binding.NativeSession)).toBe(true);
      const constructorPrototype = objectPrototype(constructed);
      expect(Object.isFrozen(constructorPrototype)).toBe(true);
      expect(
        Reflect.defineProperty(constructorPrototype, "isDisposed", {
          value: () => true,
        }),
      ).toBe(false);
      expect(Reflect.set(constructorPrototype, "isDisposed", () => true)).toBe(false);
      expect(Reflect.set(binding.NativeSession, "prototype", Object.prototype)).toBe(false);
      for (const method of [
        "dispose",
        "close",
        "isDisposed",
        "commit",
        "drainEvents",
        "pendingEvents",
        "feedInput",
        "pendingInputDeadline",
        "advanceInput",
        "drainInputEvents",
        "pendingInputEvents",
        "resize",
        "drainOutput",
        "pendingOutput",
        "lastFrameRevision",
        "diagnostics",
        "setWakeHandler",
        "wakeCount",
      ]) {
        const descriptor = Object.getOwnPropertyDescriptor(constructed, method);
        expect(descriptor?.configurable, method).toBe(false);
        expect(descriptor?.writable, method).toBe(false);
      }

      // Object.create has an untyped return in the Node lib, so this models a forged binding.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const forgedBinding = Object.create(binding) as NativeBinding;
      expect(() => forgedBinding.create()).toThrowError(/invalid receiver/u);
      expect(() => binding.create.call(forgedBinding)).toThrowError(/invalid receiver/u);

      // Object.create has an untyped return in the Node lib, so this models a forged session.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const forgedCreated = Object.create(created) as ReturnType<typeof createNativeSession>;
      expect(() => forgedCreated.isDisposed()).toThrowError(/invalid receiver/u);
      expect(() => created.isDisposed.call(forgedCreated)).toThrowError(/invalid receiver/u);
      expect(() => created.isDisposed.apply(forgedCreated, [])).toThrowError(/invalid receiver/u);

      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const forgedConstructed = Object.create(constructed) as ReturnType<
        typeof createNativeSession
      >;
      expect(() => forgedConstructed.isDisposed()).toThrowError(/private member|invalid receiver/u);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const derivedConstructed = Object.create(Reflect.getPrototypeOf(constructed)) as ReturnType<
        typeof createNativeSession
      >;
      expect(() => derivedConstructed.isDisposed()).toThrowError(
        /private member|invalid receiver/u,
      );
      expect(() => forgedConstructed.artifactIdentity).toThrowError(
        /private member|invalid receiver/u,
      );
      expect(created.isDisposed()).toBe(false);
      expect(constructed.isDisposed()).toBe(false);
    } finally {
      Object.defineProperty = originalDefineProperty;
      Object.freeze = originalFreeze;
      for (const session of sessions) session.dispose();
    }
  });

  it("binds every constructed session operation to its own receiver", () => {
    const binding = loadNativeBinding();
    const first = new binding.NativeSession();
    const second = new binding.NativeSession();
    const methodCases: ReadonlyArray<{
      readonly args: readonly unknown[];
      readonly name: keyof NativeSessionHandle;
    }> = [
      { name: "dispose", args: [] },
      { name: "close", args: [] },
      { name: "isDisposed", args: [] },
      { name: "commit", args: [new Uint8Array()] },
      { name: "drainEvents", args: [1] },
      { name: "pendingEvents", args: [] },
      { name: "feedInput", args: [new Uint8Array()] },
      { name: "pendingInputDeadline", args: [] },
      { name: "advanceInput", args: ["0"] },
      { name: "drainInputEvents", args: [1] },
      { name: "pendingInputEvents", args: [] },
      { name: "resize", args: [20, 1] },
      { name: "drainOutput", args: [1] },
      { name: "pendingOutput", args: [] },
      { name: "lastFrameRevision", args: [] },
      { name: "diagnostics", args: [] },
      { name: "setWakeHandler", args: [null] },
      { name: "wakeCount", args: [] },
    ];
    const beforeFirst = first.diagnostics();
    const beforeSecond = second.diagnostics();

    try {
      for (const methodCase of methodCases) {
        for (const [owner, peer] of [
          [first, second],
          [second, first],
        ] as const) {
          const method = requireTestCallable(owner[methodCase.name], methodCase.name);
          expect(() => method.call(peer, ...methodCase.args)).toThrowError(/invalid receiver/u);
          expect(() => method.apply(peer, [...methodCase.args])).toThrowError(/invalid receiver/u);
        }
      }

      for (const [owner, peer] of [
        [first, second],
        [second, first],
      ] as const) {
        const getter = artifactIdentityGetter(owner);
        expect(() => getter.call(peer)).toThrowError(/invalid receiver/u);
        expect(() => getter.apply(peer, [])).toThrowError(/invalid receiver/u);
        expect(() => Reflect.get(owner, "artifactIdentity", peer)).toThrowError(
          /invalid receiver/u,
        );
      }

      expect(first.diagnostics()).toEqual(beforeFirst);
      expect(second.diagnostics()).toEqual(beforeSecond);
      expect(first.isDisposed()).toBe(false);
      expect(second.isDisposed()).toBe(false);
    } finally {
      first.dispose();
      second.dispose();
    }
  });

  it("rejects an undeclared artifact path before loading", () => {
    expect(() => loadNativeBinding({ artifactPath: "dist/native/missing.node" })).toThrowError(
      /manifest-declared artifact/u,
    );
  });

  it("rejects a tampered artifact and descriptors without an authenticated checksum", () => {
    const directory = fs.mkdtempSync(join(tmpdir(), "sytui-native-loader-"));
    const artifactPath = join(directory, "native.node");
    try {
      fs.writeFileSync(artifactPath, "native bytes");
      expect(() =>
        verifyArtifactIntegrity(
          artifactPath,
          { path: "dist/native/native.node", napiVersion: 4, sha256: "0".repeat(64) },
          testArtifactFailure,
        ),
      ).toThrowError(/checksum/u);
      expect(() =>
        verifyArtifactIntegrity(
          artifactPath,
          { path: "dist/native/native.node", napiVersion: 4 },
          testArtifactFailure,
        ),
      ).toThrowError(/authenticated checksum/u);
    } finally {
      fs.rmSync(directory, { force: true, recursive: true });
    }
  });

  it("rejects tampered and missing native attestation metadata", () => {
    const artifactPath = resolveNativeArtifactPath();
    const attestationPath = `${artifactPath}.provenance.json`;
    const original = fs.readFileSync(attestationPath, "utf8");
    try {
      fs.writeFileSync(
        attestationPath,
        original.replace(/"sha256": "[a-f0-9]{64}"/u, `"sha256": "${"0".repeat(64)}"`),
      );
      expect(() => loadNativeBinding()).toThrowError(/attestation/u);
      fs.rmSync(attestationPath);
      expect(() => loadNativeBinding()).toThrowError(/attestation/u);
    } finally {
      fs.writeFileSync(attestationPath, original);
    }
  });

  it("binds identity to the provenance snapshot verified before loading", () => {
    const provenancePath = fileURLToPath(
      new URL(`../${NATIVE_PROVENANCE_SCHEMA.paths.buildRecords.provenance}`, import.meta.url),
    );
    const original = fs.readFileSync(provenancePath, "utf8");
    const tamper = tamperProvenanceAfterFirstRead(provenancePath, original);
    try {
      expect(() => loadNativeBinding()).not.toThrow();
      expect(tamper.reads()).toBe(1);
    } finally {
      tamper.restore();
    }
  });

  it("rejects pack-side provenance shape mutations before loading", () => {
    const artifactPath = resolveNativeArtifactPath();
    const attestationPath = `${artifactPath}.provenance.json`;
    const original = fs.readFileSync(attestationPath, "utf8");
    const valid = parseRecord(original);
    const mutations: Array<(value: Record<string, unknown>) => void> = [
      (value) => {
        setFirstRecordPath(value, "nativeBuildInputs", "untrusted.bin");
      },
      (value) => {
        setFirstRecordPath(value, "noticeFiles", "LICENSE");
      },
      (value) => {
        nestedRecord(value, "source").config = provenanceDigest("other.json");
      },
      (value) => {
        nestedRecord(value, "buildRecords").manifest = {
          ...provenanceDigest(NATIVE_PROVENANCE_SCHEMA.paths.buildRecords.manifest),
          sha256: "b".repeat(64),
        };
      },
    ];
    try {
      for (const mutate of mutations) {
        const mutated = cloneRecord(valid);
        mutate(mutated);
        fs.writeFileSync(attestationPath, JSON.stringify(mutated));
        expect(() => loadNativeBinding()).toThrowError(/attestation/u);
      }
    } finally {
      fs.writeFileSync(attestationPath, original);
    }
  });

  it("fails closed when the generated checksum manifest is missing", () => {
    const directory = fs.mkdtempSync(join(tmpdir(), "sytui-native-loader-"));
    const configPath = join(directory, "native-artifacts.json");
    const packageManifestPath = join(directory, "package.json");
    try {
      fs.writeFileSync(
        configPath,
        JSON.stringify({
          schemaVersion: "0.2",
          requiredReleaseCells: ["darwin-arm64"],
          packageName: "@sytui/host-node",
          crate: "sytui-napi",
          runtimeAbi: "node-api-4",
          artifactExtension: ".node",
          compatibilityArtifact: "dist/native/sytui-napi.node",
          install: { downloads: false, fallback: false, mode: "packaged-artifact" },
          cells: [
            {
              id: "darwin-arm64",
              os: "darwin",
              arch: "arm64",
              libc: null,
              platformAbi: "darwin",
              abi: "node-api-4",
              target: "aarch64-apple-darwin",
              artifact: "dist/native/sytui-napi.node",
              attestation: "dist/native/sytui-napi.node.provenance.json",
            },
          ],
        }),
      );
      fs.writeFileSync(
        packageManifestPath,
        JSON.stringify({
          name: "@sytui/host-node",
          engines: { node: ">=22.22.1 <23", bun: ">=1.3 <2" },
        }),
      );
      expect(() =>
        readNativeArtifactManifest(
          configPath,
          packageManifestPath,
          directory,
          NATIVE_BUILD_CONFIGURATION,
          testArtifactFailure,
        ),
      ).toThrowError(/generated native artifact manifest/u);
    } finally {
      fs.rmSync(directory, { force: true, recursive: true });
    }
  });

  it("selects one declared artifact for each supported runtime cell", () => {
    const currentCell = currentNativeArtifactCell();
    const currentOptions = nativeOptionsForCell(currentCell);
    expect(resolveNativeArtifactPath(undefined, currentOptions)).toBe(
      join(PACKAGE_ROOT, currentCell.artifact),
    );

    const compatibilityCell = declaredNativeArtifactCellForArtifact(
      NATIVE_BUILD_CONFIGURATION.artifact,
    );
    const compatibilityOptions = nativeOptionsForCell(compatibilityCell);
    expect(resolveNativeArtifactPath(undefined, compatibilityOptions)).toBe(
      join(PACKAGE_ROOT, "dist/native/sytui-napi.node"),
    );

    const linuxMuslCell = declaredNativeArtifactCell("linux-x64-musl");
    const linuxMuslOptions = nativeOptionsForCell(linuxMuslCell, "bun", "1.3.14");
    expect(resolveNativeArtifactPath(linuxMuslCell.artifact, linuxMuslOptions)).toBe(
      join(PACKAGE_ROOT, "dist/native/sytui-napi-linux-x64-musl.node"),
    );
  });

  it("selects exactly one aggregate provenance record for every native cell", () => {
    const first = {
      cell: "darwin-arm64",
      target: "aarch64-apple-darwin",
      artifact: { path: "dist/native/sytui-napi.node", sha256: "a".repeat(64), bytes: 1 },
    };
    const second = {
      cell: "linux-x64-gnu",
      target: "x86_64-unknown-linux-gnu",
      artifact: {
        path: "dist/native/sytui-napi-linux-x64-gnu.node",
        sha256: "b".repeat(64),
        bytes: 2,
      },
    };
    const aggregate = {
      aggregate: true,
      cell: first.cell,
      target: first.target,
      cells: [first, second],
    };
    expect(selectAttestedProvenanceCell(aggregate, second.cell)).toEqual(second);
    expect(selectAttestedProvenanceCell(aggregate, "linux-arm64-gnu")).toBeNull();
    expect(
      selectAttestedProvenanceCell({ ...aggregate, cells: [first, second, second] }, second.cell),
    ).toBeNull();
  });

  it("rejects an internally consistent pre-retained-projection native spec cohort", () => {
    const old = validAttestationFixture();
    old.spec = {
      contractId: "sytui.native.slice",
      contractRevision: "0.9",
      specRevision: "0.12",
      nativeManifestDigest: "93c2d670ba27bbc9c4c204829c5b0519cc81fc86a6ec4f3a19b57268bbefcd48",
      specManifestDigest: "180d3d02870cfebcb4144eb1a42aa0df2ad52f53be1475f6f6c847ba4382cbe9",
    };
    expect(() => assertNativeAttestationShape(old, "fixture", testArtifactFailure)).toThrowError(
      /incompatible with the compiled host/u,
    );
  });

  it("rejects pack-side provenance mutations with the same structural envelope", () => {
    const valid = validAttestationFixture();
    expect(() => assertNativeAttestationShape(valid, "fixture", testArtifactFailure)).not.toThrow();

    const mutations: Array<(value: Record<string, unknown>) => void> = [
      (value) => {
        setFirstRecordPath(value, "nativeBuildInputs", "untrusted.bin");
      },
      (value) => {
        setFirstRecordPath(value, "noticeFiles", "LICENSE");
      },
      (value) => {
        nestedRecord(value, "source").config = provenanceDigest("other.json");
      },
      (value) => {
        nestedRecord(value, "buildRecords").manifest = {
          ...provenanceDigest("dist/native/manifest.json"),
          sha256: "b".repeat(64),
        };
      },
    ];
    for (const mutate of mutations) {
      const mutated = cloneRecord(valid);
      mutate(mutated);
      expect(() =>
        assertNativeAttestationShape(mutated, "fixture", testArtifactFailure),
      ).toThrowError(/native artifact attestation/u);
    }
  });

  it("records only bounded Cargo job overrides in build provenance", () => {
    const valid = validAttestationFixture();
    const build = nestedRecord(valid, "build");
    const target = fixtureString(build, "target");
    const baseCargoArgs = [...NATIVE_PROVENANCE_SCHEMA.build.cargoArgs, target];
    build.cargoArgs = [...baseCargoArgs, "--jobs", "1"];
    expect(() => assertNativeAttestationShape(valid, "fixture", testArtifactFailure)).not.toThrow();

    for (const jobs of ["0", "5", "01", "1.5", "9007199254740992"]) {
      const mutated = cloneRecord(valid);
      nestedRecord(mutated, "build").cargoArgs = [...baseCargoArgs, "--jobs", jobs];
      expect(() =>
        assertNativeAttestationShape(mutated, "fixture", testArtifactFailure),
      ).toThrowError(/attestation build inputs/u);
    }

    const priorAttestation = cloneRecord(valid);
    priorAttestation.schemaVersion = "0.6";
    expect(() =>
      assertNativeAttestationShape(priorAttestation, "fixture", testArtifactFailure),
    ).toThrowError(/attestation identity is invalid/u);

    const priorProvenance = validProvenanceCellFixture();
    priorProvenance.schemaVersion = "0.5";
    expect(() =>
      assertNativeBuildProvenanceIdentity(priorProvenance, "fixture", testArtifactFailure),
    ).toThrowError(/provenance identity is invalid/u);
  });

  it("rejects consistent substituted producer identities", () => {
    const attestation = validAttestationFixture();
    const provenance = validProvenanceCellFixture();
    nestedRecord(nestedRecord(attestation, "build"), "toolchain").cargoSha256 = "d".repeat(64);
    nestedRecord(nestedRecord(provenance, "build"), "toolchain").cargoSha256 = "d".repeat(64);
    expect(() =>
      assertNativeAttestationShape(attestation, "fixture", testArtifactFailure),
    ).toThrowError(/attestation build inputs/u);
    expect(() =>
      assertNativeBuildProvenanceIdentity(provenance, "fixture", testArtifactFailure),
    ).toThrowError(/provenance identity is invalid/u);
  });

  it("rejects aggregate provenance metadata mutations", () => {
    const aggregateCell = validProvenanceCellFixture();
    const alternateCell = alternateProvenanceCellFixture(aggregateCell);
    const expectedCells: NativeArtifactCell[] = [
      {
        id: "darwin-arm64",
        os: "darwin",
        arch: "arm64",
        libc: null,
        platformAbi: "darwin",
        abi: NATIVE_PROVENANCE_SCHEMA.runtimeAbi,
        target: "aarch64-apple-darwin",
        artifact: NATIVE_BUILD_CONFIGURATION.artifact,
        attestation: `${NATIVE_BUILD_CONFIGURATION.artifact}.provenance.json`,
      },
      {
        id: "linux-x64-gnu",
        os: "linux",
        arch: "x64",
        libc: "gnu",
        libcFamily: "glibc",
        platformAbi: "gnu",
        abi: NATIVE_PROVENANCE_SCHEMA.runtimeAbi,
        target: "x86_64-unknown-linux-gnu",
        artifact: "dist/native/sytui-napi-linux-x64-gnu.node",
        attestation: "dist/native/sytui-napi-linux-x64-gnu.node.provenance.json",
      },
    ];
    const aggregate = {
      schemaVersion: NATIVE_PROVENANCE_SCHEMA.buildProvenanceSchemaVersion,
      packageName: NATIVE_PROVENANCE_SCHEMA.packageName,
      crate: NATIVE_PROVENANCE_SCHEMA.crate,
      runtimeAbi: NATIVE_PROVENANCE_SCHEMA.runtimeAbi,
      aggregate: true,
      cell: fixtureString(aggregateCell, "cell"),
      target: fixtureString(aggregateCell, "target"),
      profile: fixtureString(aggregateCell, "profile"),
      source: cloneRecord(nestedRecord(aggregateCell, "source")),
      toolchain: cloneRecord(nestedRecord(aggregateCell, "toolchain")),
      reproducibility: cloneRecord(nestedRecord(aggregateCell, "reproducibility")),
      notices: cloneRecord(nestedRecord(aggregateCell, "notices")),
      glibc: null,
      artifact: cloneRecord(nestedRecord(aggregateCell, "artifact")),
      cells: [aggregateCell, alternateCell],
      symbol: cloneRecord(nestedRecord(aggregateCell, "symbol")),
      load: cloneRecord(nestedRecord(aggregateCell, "load")),
      install: cloneRecord(nestedRecord(aggregateCell, "install")),
    };
    const assertIdentity = (value: Record<string, unknown>): void => {
      assertNativeBuildProvenanceIdentity(
        value,
        "fixture",
        (message, path) => testArtifactFailure("SYTUI_NATIVE_ARTIFACT_INVALID", message, path),
        expectedCells,
      );
    };
    expect(() => assertIdentity(aggregate)).not.toThrow();

    const mutations: Array<(value: Record<string, unknown>) => void> = [
      (value) => {
        nestedRecord(value, "source").config = provenanceDigest("other.json");
      },
      (value) => {
        nestedRecord(value, "reproducibility").sourceDateEpoch = "1";
      },
      (value) => {
        const notices = nestedRecord(value, "notices");
        lastRecord(notices, "files").sha256 = "b".repeat(64);
      },
      (value) => {
        nestedRecord(firstRecord(value, "cells"), "source").config = provenanceDigest("other.json");
      },
    ];
    for (const mutate of mutations) {
      const mutated = cloneRecord(aggregate);
      mutate(mutated);
      expect(() => assertIdentity(mutated)).toThrowError(/provenance identity is invalid/u);
    }

    const localMutations: Array<(value: Record<string, unknown>) => void> = [
      (value) => {
        nestedRecord(firstRecord(value, "cells"), "toolchain").rustc = "";
      },
      (value) => {
        nestedRecord(lastRecord(value, "cells"), "reproducibility").rebuild = {
          checked: true,
          sha256: "not-a-digest",
        };
      },
      (value) => {
        nestedRecord(lastRecord(value, "cells"), "symbol").tool = "";
      },
      (value) => {
        nestedRecord(lastRecord(value, "cells"), "load").reason = "";
      },
    ];
    for (const mutate of localMutations) {
      const mutated = cloneRecord(aggregate);
      mutate(mutated);
      expect(() => assertIdentity(mutated)).toThrowError(/provenance identity is invalid/u);
    }

    const misbound = cloneRecord(aggregate);
    const misboundCell = lastRecord(misbound, "cells");
    misboundCell.target = "aarch64-unknown-linux-musl";
    const misboundBuild = nestedRecord(misboundCell, "build");
    misboundBuild.target = "aarch64-unknown-linux-musl";
    misboundBuild.cargoArgs = [
      ...NATIVE_PROVENANCE_SCHEMA.build.cargoArgs,
      "aarch64-unknown-linux-musl",
    ];
    expect(() => assertIdentity(misbound)).toThrowError(/provenance identity is invalid/u);

    const rogue = cloneRecord(aggregate);
    lastRecord(rogue, "cells").cell = "linux-x64-rogue";
    expect(() => assertIdentity(rogue)).toThrowError(/provenance identity is invalid/u);
  });

  it("rejects hostile platform cells and runtime API versions before loading", () => {
    expect(() =>
      resolveNativeArtifactPath(undefined, {
        platform: "solaris",
        arch: "x64",
        runtime: "node",
        runtimeVersion: "22.23.2",
      }),
    ).toThrowError(/SYTUI_NATIVE_PLATFORM_UNSUPPORTED/u);
    expect(() =>
      resolveNativeArtifactPath(undefined, {
        platform: "darwin",
        arch: "arm64",
        runtime: "node",
        runtimeVersion: "21.0.0",
      }),
    ).toThrowError(/SYTUI_NATIVE_API_UNSUPPORTED/u);
    expect(() =>
      resolveNativeArtifactPath(undefined, {
        platform: "linux",
        arch: "s390x",
        libc: "gnu",
        runtime: "node",
        runtimeVersion: "22.23.2",
      }),
    ).toThrowError(/SYTUI_NATIVE_PLATFORM_UNSUPPORTED/u);
  });

  it("rejects an older glibc host before native loading", () => {
    const provenance = {
      aggregate: true,
      cells: [
        {
          cell: "linux-x64-gnu",
          glibc: { family: "glibc", baseline: "2.28", maximumRequired: "2.17" },
        },
      ],
    };
    const cell = { id: "linux-x64-gnu", libc: "gnu" };
    expect(() =>
      assertGlibcRuntimeSupported(cell, provenance, "artifact.node", testArtifactFailure, "2.27"),
    ).toThrowError(
      /SYTUI_NATIVE_PLATFORM_UNSUPPORTED: host GLIBC_2\.27 is older than the supported GLIBC_2\.28 baseline; use a host with glibc 2\.28 or newer/u,
    );
    expect(() =>
      assertGlibcRuntimeSupported(cell, provenance, "artifact.node", testArtifactFailure, "2.28"),
    ).not.toThrow();
  });

  it("exposes bounded input, resize, output, close, and diagnostics through the facade", async () => {
    const session = createNativeSession();

    expect(session.diagnostics()).toEqual({
      disposed: false,
      pendingEvents: 0,
      pendingInputEvents: 0,
      pendingOutputBytes: 0,
      wakeCount: 0,
      lastFrameRevision: null,
      frameWarnings: [],
    });
    expect(session.resize(40, 8)).toMatchObject({ columns: 40, rows: 8, woke: true });
    expect(session.feedInput(new Uint8Array([0x1b, 0x5b, 0x41]))).toBe(1);
    expect(session.pendingInputEvents()).toBe(2);
    await waitForReadyInputEvents(session, 2);
    expect(session.drainInputEvents(2).byteLength).toBeGreaterThan(0);
    expect(session.pendingInputEvents()).toBe(0);

    session.close();
    expect(session.isDisposed()).toBe(true);
    expect(session.diagnostics()).toMatchObject({ disposed: true });
    expect(() => session.close()).not.toThrow();
    expect(() => session.pendingInputEvents()).toThrowError(/SYTUI_NAPI_INVALID_STATE/u);
  });
});

async function waitForReadyInputEvents(
  session: ReturnType<typeof createNativeSession>,
  expected: number,
): Promise<void> {
  const pendingReadyInputEvents = session.pendingReadyInputEvents;
  if (pendingReadyInputEvents === undefined) {
    throw new Error("native artifact does not expose pending ready input events");
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (pendingReadyInputEvents.call(session) >= expected) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`native input events did not become ready: expected ${expected}`);
}
