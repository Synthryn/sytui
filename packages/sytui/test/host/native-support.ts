import type * as NativeLoader from "../../src/host/native-loader.ts";
import { NATIVE_WIRE_METADATA } from "../../src/spec/index.ts";
import * as fs from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { vi } from "vitest";
import { NATIVE_BUILD_CONFIGURATION, type createNativeSession } from "../../src/host/index.ts";
import { type NativeArtifactIdentity } from "../../src/host/native.ts";
import {
  type NativeArtifactCell,
  type NativeRuntime,
  type NativeSelectionOptions,
  currentPlatformSelection,
  nativeCell,
} from "../../src/host/native-artifact.ts";

import { packageRoot as PACKAGE_ROOT, repoRoot } from "../support/paths.ts";

import { NATIVE_PROVENANCE_SCHEMA } from "../../src/host/native-provenance.ts";

export function testArtifactFailure(code: string, message: string, path?: string): Error {
  const location = path === undefined ? "" : ` (${path})`;
  return new Error(`${code}: ${message}${location}`);
}

/** `src` trees the loader never imports, and most of the files: not worth copying per fixture. */
const UNLOADED_SOURCE = /[\\/]src[\\/](?:components|controllers|react|tailwind)$/u;

export function createNativeManifestFixture() {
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
    fs.cpSync(join(PACKAGE_ROOT, "src"), join(root, "src"), {
      recursive: true,
      filter: (source) => !UNLOADED_SOURCE.test(source),
    });
    fs.cpSync(join(PACKAGE_ROOT, "dist/native"), join(root, "dist/native"), {
      recursive: true,
    });
    fs.symlinkSync(
      join(repoRoot, "node_modules"),
      join(root, "node_modules"),
      process.platform === "win32" ? "junction" : "dir",
    );
    return {
      root,
      loaderUrl: pathToFileURL(join(root, "src/host/native-loader.ts")).href,
      dispose: () => fs.rmSync(root, { recursive: true, force: true }),
    };
  } catch (cause: unknown) {
    fs.rmSync(root, { recursive: true, force: true });
    throw cause;
  }
}

let nativeManifestFixture: ReturnType<typeof createNativeManifestFixture> | undefined;

export function getNativeManifestFixture() {
  return (nativeManifestFixture ??= createNativeManifestFixture());
}

/** The loader copied into the private fixture package, so tests may rewrite its native files. */
export async function importFixtureLoader(): Promise<typeof NativeLoader> {
  return vi.importActual<typeof NativeLoader>(getNativeManifestFixture().loaderUrl);
}

export class InheritedCapabilitySpoof {
  pendingInputDeadline(): never {
    throw new Error("inherited capability spoof");
  }
}

export const pendingInputDeadlineCapability = (): {
  readonly pending: false;
  readonly generation: string;
  readonly origin: string;
  readonly timeoutMs: number;
} => ({ pending: false, generation: "1", origin: "1", timeoutMs: 50 });

export const advanceInputCapability = (): number => 0;

export const eofCapability = (): number => 0;

export const signalCapability = (): number => 0;

export const compositionCapability = (): number => 0;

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

export function declaredNativeArtifactCell(id: string): NativeArtifactCell {
  const cell = NATIVE_SELECTION_CELLS.find((candidate) => candidate.id === id);
  if (cell === undefined) throw new Error(`native artifact fixture is missing: ${id}`);
  return cell;
}

export function declaredNativeArtifactCellForArtifact(artifact: string): NativeArtifactCell {
  const cell = NATIVE_SELECTION_CELLS.find((candidate) => candidate.artifact === artifact);
  if (cell === undefined) throw new Error(`native artifact fixture is missing: ${artifact}`);
  return cell;
}

export function currentNativeArtifactCell(): NativeArtifactCell {
  return declaredNativeArtifactCell(nativeCell(currentPlatformSelection()));
}

export function nativeOptionsForCell(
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

export function requiredNativeIdentity(
  identity: NativeArtifactIdentity | undefined,
): NativeArtifactIdentity {
  if (identity === undefined) throw new Error("native binding did not expose artifact identity");
  return identity;
}

export function hasOptionalCompatibilityProvenance(): boolean {
  const optionalPaths = [
    join(PACKAGE_ROOT, NATIVE_PROVENANCE_SCHEMA.paths.compatibilityAttestation),
    join(PACKAGE_ROOT, `${NATIVE_BUILD_CONFIGURATION.artifact}.provenance.json`),
  ];
  return optionalPaths.every(
    (path) => fs.lstatSync(path, { throwIfNoEntry: false })?.isFile() === true,
  );
}

export function statefulArtifactOptions(artifactPath: string) {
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

export function statefulFileArtifactUrl(artifactPath: string): URL {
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

export function objectPrototype(value: object): object {
  const prototype: unknown = Reflect.getPrototypeOf(value);
  if (prototype === null || typeof prototype !== "object") {
    throw new Error("value has no object prototype");
  }
  return prototype;
}

export type TestCallable = (this: unknown, ...args: readonly unknown[]) => unknown;

export function requireTestCallable(value: unknown, label: string): TestCallable {
  if (typeof value !== "function") throw new Error(`value is missing ${label}`);
  return function (this: unknown, ...args: readonly unknown[]): unknown {
    return Reflect.apply(value, this, args);
  };
}

export function artifactIdentityGetter(value: object): TestCallable {
  const descriptor = Object.getOwnPropertyDescriptor(value, "artifactIdentity");
  const getter: unknown = descriptor === undefined ? undefined : Reflect.get(descriptor, "get");
  return requireTestCallable(getter, "artifact identity getter");
}

export const patchedDefineProperty: typeof Object.defineProperty = (target) => target;

export const patchedFreeze: typeof Object.freeze = <Value extends object>(
  value: Value,
): Readonly<Value> => value;

export function tamperProvenanceAfterFirstRead(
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

export function provenanceDigest(path: string): Record<string, unknown> {
  return { path, sha256: "a".repeat(64), bytes: 1 };
}

export function producerToolchain(target: string): Record<string, unknown> {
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

export function validAttestationFixture(): Record<string, unknown> {
  const source = Object.fromEntries(
    Object.entries(NATIVE_PROVENANCE_SCHEMA.paths.attestationSource).map(([field, path]) => [
      field,
      provenanceDigest(path),
    ]),
  );
  const records = NATIVE_PROVENANCE_SCHEMA.paths.buildRecords;
  const buildRecords = {
    manifest: provenanceDigest(records.manifest),
    checksums: provenanceDigest(records.checksums),
    provenance: provenanceDigest(records.provenance),
  };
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

export function validProvenanceCellFixture(): Record<string, unknown> {
  const attestation = validAttestationFixture();
  const attestationCell = nestedRecord(attestation, "cell");
  const build = nestedRecord(attestation, "build");
  return {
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
}

export function alternateProvenanceCellFixture(
  base: Record<string, unknown>,
): Record<string, unknown> {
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

export function cloneRecord(value: Record<string, unknown>): Record<string, unknown> {
  const parsed: unknown = JSON.parse(JSON.stringify(value));
  if (!isRecord(parsed)) throw new Error("fixture clone is not an object");
  return parsed;
}

export function parseRecord(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value);
  if (!isRecord(parsed)) throw new Error("fixture JSON is not an object");
  return parsed;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function fixtureString(value: Record<string, unknown>, field: string): string {
  const fieldValue = value[field];
  if (typeof fieldValue !== "string") throw new Error(`fixture field ${field} is not a string`);
  return fieldValue;
}

function fixtureNumber(value: Record<string, unknown>, field: string): number {
  const fieldValue = value[field];
  if (typeof fieldValue !== "number") throw new Error(`fixture field ${field} is not a number`);
  return fieldValue;
}

export function nestedRecord(
  value: Record<string, unknown>,
  field: string,
): Record<string, unknown> {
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

export function firstRecord(
  value: Record<string, unknown>,
  field: string,
): Record<string, unknown> {
  const first = recordArrayField(value, field)[0];
  if (first === undefined) throw new Error(`fixture field ${field} is empty`);
  return first;
}

/** Builds a forged receiver: typed as `witness`, inheriting from `prototype`. */
export function forgeFrom<T extends object>(witness: T, prototype: object | null = witness): T {
  const forged: unknown = Object.create(prototype);
  const hasPrototype = (value: unknown): value is T =>
    typeof value === "object" && value !== null && Reflect.getPrototypeOf(value) === prototype;
  if (!hasPrototype(forged)) throw new Error("Object.create did not use the requested prototype");
  return forged;
}

export function lastRecord(value: Record<string, unknown>, field: string): Record<string, unknown> {
  const last = recordArrayField(value, field).at(-1);
  if (last === undefined) throw new Error(`fixture field ${field} is empty`);
  return last;
}

export function setFirstRecordPath(
  value: Record<string, unknown>,
  field: string,
  path: string,
): void {
  firstRecord(value, field).path = path;
}

export function runNativeArtifactMismatch() {
  const loaderUrl = getNativeManifestFixture().loaderUrl;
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
        copyFileSync(artifactPath, originalPath);
        try {
          writeFileSync(artifactPath, "tampered native artifact");
          process.dlopen = () => { throw new Error("dlopen must not run"); };
          assert.throws(
            () => loader.loadNativeBinding(options),
            (error) => error.code === "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED",
          );
          process.stdout.write("rejected");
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

export function runNativeAdmissionRace() {
  const loaderUrl = getNativeManifestFixture().loaderUrl;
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

export function runNativeManifestRace(manifestPath: string) {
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

export function runNativeManifestSymlink(manifestPath: string) {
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

export function runNativeLoadFailure() {
  const loaderUrl = new URL("../../src/host/native-loader.ts", import.meta.url).href;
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

export async function waitForReadyInputEvents(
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

export function disposeNativeManifestFixture(): void {
  nativeManifestFixture?.dispose();
  nativeManifestFixture = undefined;
}
