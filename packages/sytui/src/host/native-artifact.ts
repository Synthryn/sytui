import { at } from "../runtime/indexed.ts";
import {
  NATIVE_WIRE_CONTRACT_ID,
  NATIVE_WIRE_REVISION,
  NATIVE_WIRE_SPEC_REVISION,
} from "../spec/index.ts";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { digestIdentity, digestRemembered, verifiedDigest } from "./native-digest-memo.ts";
import { processReport } from "./process-report.ts";
import { cancelPrefetchedDigest, claimPrefetchedDigest } from "./native-digest-prefetch.ts";
import { isRecord } from "../runtime/guards.ts";

export type NativeArtifactErrorCode =
  | "SYTUI_NATIVE_ARTIFACT_INVALID"
  | "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED"
  | "SYTUI_NATIVE_PLATFORM_UNSUPPORTED"
  | "SYTUI_NATIVE_API_UNSUPPORTED";

export type NativeLibc = "gnu" | "musl";
export type NativeRuntime = "node" | "bun";

export interface NativeSelectionOptions {
  readonly platform?: string;
  readonly arch?: string;
  readonly libc?: NativeLibc;
  readonly runtime?: NativeRuntime;
  readonly runtimeVersion?: string;
}

export interface NativePlatformSelection {
  readonly platform: string;
  readonly arch: string;
  readonly libc?: NativeLibc;
  readonly runtime: NativeRuntime;
  readonly runtimeVersion: string;
}

export interface NativeArtifactDescriptor {
  readonly path: string;
  readonly sha256?: string;
  readonly attestation?: string;
  readonly napiVersion: number;
}

export interface NativeArtifactCell {
  readonly id: string;
  readonly os: string;
  readonly arch: string;
  readonly libc: NativeLibc | null;
  readonly platformAbi: string;
  readonly abi: string;
  readonly target: string;
  readonly artifact: string;
  readonly attestation: string;
  readonly libcFamily?: string;
}

export interface NativeArtifactManifest {
  readonly packageName: string;
  readonly crate: string;
  readonly contractId: string;
  readonly contractRevision: string;
  readonly specRevision: string;
  readonly napiVersion: number;
  readonly apiRanges: Readonly<Record<NativeRuntime, string>>;
  readonly cells: readonly NativeArtifactCell[];
  readonly artifacts: Readonly<Record<string, NativeArtifactDescriptor>>;
}

export interface NativeBuildConfiguration {
  readonly artifact: "dist/native/sytui-napi.node";
  readonly crate: "sytui-napi";
  readonly packageName: "@synthryn/sytui";
  readonly contractId: typeof NATIVE_WIRE_CONTRACT_ID;
  readonly contractRevision: typeof NATIVE_WIRE_REVISION;
  readonly specRevision: typeof NATIVE_WIRE_SPEC_REVISION;
  readonly napiVersion: 4;
}

export const NATIVE_BUILD_CONFIGURATION = Object.freeze({
  artifact: "dist/native/sytui-napi.node",
  crate: "sytui-napi",
  packageName: "@synthryn/sytui",
  contractId: NATIVE_WIRE_CONTRACT_ID,
  contractRevision: NATIVE_WIRE_REVISION,
  specRevision: NATIVE_WIRE_SPEC_REVISION,
  napiVersion: 4,
} satisfies NativeBuildConfiguration);

type Failure = (code: NativeArtifactErrorCode, message: string, path?: string) => Error;

const NATIVE_CELL_PATTERN = /^(?:darwin|linux|win32)-[a-z0-9]+(?:-(?:gnu|musl))?$/u;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const VERSION_PATTERN = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+].*)?$/u;
const RANGE_PATTERN = /^\s*>=\s*(\d+(?:\.\d+){0,2})\s+<\s*(\d+(?:\.\d+){0,2})\s*$/u;

function versionParts(value: string): readonly [number, number, number] | null {
  const match = VERSION_PATTERN.exec(value);
  if (match === null) return null;
  const parts = [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)] as const;
  return parts.every(Number.isSafeInteger) ? parts : null;
}

function compareVersions(
  left: readonly [number, number, number],
  right: readonly [number, number, number],
): number {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

function isRuntimeRange(range: string): boolean {
  return range.split("||").every((alternative) => RANGE_PATTERN.test(alternative));
}

function satisfiesRuntimeRange(version: string, range: string): boolean {
  return range.split("||").some((alternative) => satisfiesBounds(version, alternative));
}

function satisfiesBounds(version: string, range: string): boolean {
  const versionValue = versionParts(version);
  const rangeMatch = RANGE_PATTERN.exec(range);
  if (versionValue === null || rangeMatch === null) return false;
  const lower = versionParts(at(rangeMatch, 1));
  const upper = versionParts(at(rangeMatch, 2));
  return (
    lower !== null &&
    upper !== null &&
    compareVersions(versionValue, lower) >= 0 &&
    compareVersions(versionValue, upper) < 0
  );
}

function isAboveRuntimeRange(version: string, range: string): boolean {
  const versionValue = versionParts(version);
  return (
    versionValue !== null &&
    range.split("||").every((alternative) => {
      const upper = versionParts(RANGE_PATTERN.exec(alternative)?.[2] ?? "");
      return upper !== null && compareVersions(versionValue, upper) >= 0;
    })
  );
}

let warnedUntestedRuntime = false;

function readJson(path: string, fail: Failure): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (cause: unknown) {
    throw fail(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `could not read the native package manifest (${cause instanceof Error ? cause.message : "invalid JSON"})`,
      path,
    );
  }
}

function stringField(value: Readonly<Record<string, unknown>>, field: string): string | null {
  const fieldValue = value[field];
  return typeof fieldValue === "string" && fieldValue.length > 0 ? fieldValue : null;
}

function manifestArtifactPath(path: string, packageRoot: string): string | null {
  if (path.length === 0 || isAbsolute(path)) return null;
  const resolved = resolve(packageRoot, path);
  const relativePath = relative(packageRoot, resolved).replaceAll("\\", "/");
  if (relativePath === ".." || relativePath.startsWith("../") || isAbsolute(relativePath)) {
    return null;
  }
  return path;
}

interface NativeArtifactSources {
  readonly runtimeAbi: string;
  readonly nodeRange: string;
  readonly bunRange: string;
  readonly napiVersion: number;
  readonly cells: readonly NativeArtifactCell[];
}

function hasExactKeys(
  value: Readonly<Record<string, unknown>>,
  fields: readonly string[],
): boolean {
  const keys = Object.keys(value);
  return keys.length === fields.length && keys.every((key) => fields.includes(key));
}

function declaredNativeArtifactCell(
  value: unknown,
  packageRoot: string,
  runtimeAbi: string,
  configPath: string,
  fail: Failure,
): NativeArtifactCell {
  if (!isRecord(value) || Array.isArray(value)) {
    throw fail("SYTUI_NATIVE_ARTIFACT_INVALID", "native artifact cell is malformed", configPath);
  }
  const rawLibc = value.libc;
  const libc = rawLibc === null || rawLibc === "gnu" || rawLibc === "musl" ? rawLibc : null;
  const fields = [
    "id",
    "os",
    "arch",
    "libc",
    "platformAbi",
    "abi",
    "target",
    "artifact",
    "attestation",
  ];
  if (libc === "gnu") fields.push("libcFamily");
  const id = stringField(value, "id");
  const os = stringField(value, "os");
  const arch = stringField(value, "arch");
  const platformAbi = stringField(value, "platformAbi");
  const abi = stringField(value, "abi");
  const target = stringField(value, "target");
  const artifact = stringField(value, "artifact");
  const attestation = stringField(value, "attestation");
  const libcFamily = stringField(value, "libcFamily");
  if (
    !hasExactKeys(value, fields) ||
    (rawLibc !== null && rawLibc !== "gnu" && rawLibc !== "musl") ||
    id === null ||
    !NATIVE_CELL_PATTERN.test(id) ||
    os === null ||
    arch === null ||
    platformAbi === null ||
    abi !== runtimeAbi ||
    target === null ||
    artifact === null ||
    manifestArtifactPath(artifact, packageRoot) === null ||
    attestation === null ||
    manifestArtifactPath(attestation, packageRoot) === null ||
    (libc === "gnu" ? libcFamily !== "glibc" : libcFamily !== null)
  ) {
    throw fail(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `native artifact cell ${id ?? "<unknown>"} is malformed`,
      configPath,
    );
  }
  return Object.freeze({
    id,
    os,
    arch,
    libc,
    platformAbi,
    abi,
    target,
    artifact,
    attestation,
    ...(libc === "gnu" && libcFamily !== null ? { libcFamily } : {}),
  });
}

function readNativeArtifactSources(
  configPath: string,
  packageManifestPath: string,
  expected: NativeBuildConfiguration,
  fail: Failure,
): NativeArtifactSources {
  const configValue = readJson(configPath, fail);
  const packageValue = readJson(packageManifestPath, fail);
  if (!isRecord(configValue) || !isRecord(packageValue)) {
    throw fail("SYTUI_NATIVE_ARTIFACT_INVALID", "native package metadata is malformed", configPath);
  }
  const packageName = stringField(configValue, "packageName");
  const crate = stringField(configValue, "crate");
  const runtimeAbi = stringField(configValue, "runtimeAbi");
  const compatibilityArtifact = stringField(configValue, "compatibilityArtifact");
  const artifactExtension = stringField(configValue, "artifactExtension");
  const install = configValue.install;
  const packageManifestName = stringField(packageValue, "name");
  const engines = packageValue.engines;
  const nodeRange = isRecord(engines) ? stringField(engines, "node") : null;
  const bunRange = isRecord(engines) ? stringField(engines, "bun") : null;
  const napiMatch = runtimeAbi === null ? null : /^node-api-(\d+)$/u.exec(runtimeAbi);
  const napiVersion = napiMatch === null ? null : Number(napiMatch[1]);
  const cells = configValue.cells;
  if (
    configValue.schemaVersion !== "0.2" ||
    packageManifestName !== expected.packageName ||
    packageName !== expected.packageName ||
    crate !== expected.crate ||
    napiVersion !== expected.napiVersion ||
    compatibilityArtifact !== expected.artifact ||
    artifactExtension !== ".node" ||
    !isRecord(install) ||
    install.downloads !== false ||
    install.fallback !== false ||
    install.mode !== "packaged-artifact" ||
    runtimeAbi === null ||
    nodeRange === null ||
    bunRange === null ||
    !isRuntimeRange(nodeRange) ||
    !isRuntimeRange(bunRange) ||
    !Array.isArray(cells)
  ) {
    throw fail(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact identity does not match the host package",
      configPath,
    );
  }
  const declaredCells = cells.map((value) =>
    declaredNativeArtifactCell(value, resolve(dirname(configPath)), runtimeAbi, configPath, fail),
  );
  const required = configValue.requiredReleaseCells;
  const declaredIds = new Set(declaredCells.map((cell) => cell.id));
  if (
    !Array.isArray(required) ||
    required.length === 0 ||
    required.length > declaredCells.length ||
    new Set(required).size !== required.length ||
    required.some((id: unknown) => typeof id !== "string" || !declaredIds.has(id))
  ) {
    throw fail(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "required release cells are missing, unknown or duplicated",
      configPath,
    );
  }
  return { runtimeAbi, nodeRange, bunRange, napiVersion, cells: declaredCells };
}

export function readNativeArtifactManifest(
  configPath: string,
  packageManifestPath: string,
  packageRoot: string,
  expected: NativeBuildConfiguration,
  fail: Failure,
): NativeArtifactManifest {
  const { runtimeAbi, nodeRange, bunRange, cells } = readNativeArtifactSources(
    configPath,
    packageManifestPath,
    expected,
    fail,
  );
  const generatedManifestPath = resolve(packageRoot, "dist/native/manifest.json");
  const generated = readGeneratedManifest(
    generatedManifestPath,
    packageRoot,
    expected,
    runtimeAbi,
    fail,
  );
  const artifacts: Record<string, NativeArtifactDescriptor> = {};
  const artifactPaths = new Set<string>();
  for (const { id: cell, artifact: path, attestation } of cells) {
    const generatedArtifact = generated.get(cell);
    if (
      generatedArtifact === undefined ||
      generatedArtifact.path !== path ||
      generatedArtifact.attestation !== attestation ||
      manifestArtifactPath(path, packageRoot) === null ||
      manifestArtifactPath(attestation, packageRoot) === null
    ) {
      throw fail(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `native artifact cell ${cell} is malformed`,
        configPath,
      );
    }
    if (artifacts[cell] !== undefined) {
      throw fail(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `duplicate native artifact cell ${cell}`,
        configPath,
      );
    }
    const absoluteArtifactPath = resolve(packageRoot, path);
    if (artifactPaths.has(absoluteArtifactPath)) {
      throw fail(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `duplicate native artifact path ${path}`,
        configPath,
      );
    }
    artifactPaths.add(absoluteArtifactPath);
    const { sha256 } = generatedArtifact;
    artifacts[cell] = Object.freeze({
      path,
      napiVersion: expected.napiVersion,
      ...(sha256 === undefined ? {} : { sha256 }),
      attestation,
    });
  }
  if (generated.size !== Object.keys(artifacts).length) {
    throw fail(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "generated native artifact manifest does not describe exactly the declared platform cells",
      generatedManifestPath,
    );
  }
  return Object.freeze({
    packageName: expected.packageName,
    crate: expected.crate,
    contractId: expected.contractId,
    contractRevision: expected.contractRevision,
    specRevision: expected.specRevision,
    napiVersion: expected.napiVersion,
    apiRanges: Object.freeze({ node: nodeRange, bun: bunRange }),
    cells: Object.freeze(cells),
    artifacts: Object.freeze(artifacts),
  });
}

interface GeneratedArtifact {
  readonly path: string;
  readonly sha256?: string;
  readonly attestation?: string;
}

interface GeneratedRecord {
  readonly cell: string;
  readonly artifact: string;
  readonly attestation?: string;
  readonly sha256?: string | null;
  readonly bytes?: number | null;
  readonly available?: boolean | null;
}

function validGeneratedDigest(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === "string" && SHA256_PATTERN.test(value))
  );
}

function validGeneratedBytes(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === "number" && Number.isSafeInteger(value) && value > 0)
  );
}

function validGeneratedAvailability(value: unknown): boolean {
  return value === null || value === undefined || typeof value === "boolean";
}

function validGeneratedArtifactRecord(
  value: unknown,
  packageRoot: string,
): value is GeneratedRecord {
  if (!isRecord(value)) return false;
  const cell = stringField(value, "cell");
  const artifactPath = stringField(value, "artifact");
  const attestation = value.attestation;
  return (
    cell !== null &&
    NATIVE_CELL_PATTERN.test(cell) &&
    artifactPath !== null &&
    manifestArtifactPath(artifactPath, packageRoot) !== null &&
    (attestation === undefined ||
      (typeof attestation === "string" &&
        manifestArtifactPath(attestation, packageRoot) !== null)) &&
    validGeneratedDigest(value.sha256) &&
    validGeneratedBytes(value.bytes) &&
    validGeneratedAvailability(value.available)
  );
}

function generatedAvailabilityIsConsistent(
  digest: unknown,
  bytes: unknown,
  available: unknown,
): boolean {
  if (available === true) return typeof digest === "string" && typeof bytes === "number";
  if (available === false) return digest === null || digest === undefined;
  return true;
}

function validGeneratedManifestIdentity(
  value: Readonly<Record<string, unknown>>,
  expected: NativeBuildConfiguration,
  runtimeAbi: string,
): value is Readonly<Record<string, unknown>> & { readonly artifacts: readonly unknown[] } {
  return (
    value.schemaVersion === "0.2" &&
    value.packageName === expected.packageName &&
    value.crate === expected.crate &&
    value.runtimeAbi === runtimeAbi &&
    value.compatibilityArtifact === expected.artifact &&
    value.artifactDirectory === "dist/native" &&
    Array.isArray(value.artifacts)
  );
}

function readGeneratedManifest(
  path: string,
  packageRoot: string,
  expected: NativeBuildConfiguration,
  runtimeAbi: string,
  fail: Failure,
): ReadonlyMap<string, GeneratedArtifact> {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (cause: unknown) {
    throw fail(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `could not read the generated native artifact manifest (${cause instanceof Error ? cause.message : "invalid JSON"})`,
      path,
    );
  }
  if (!isRecord(value) || !validGeneratedManifestIdentity(value, expected, runtimeAbi)) {
    throw fail(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "generated native artifact manifest identity is invalid",
      path,
    );
  }
  const result = new Map<string, GeneratedArtifact>();
  for (const record of value.artifacts) {
    if (!validGeneratedArtifactRecord(record, packageRoot)) {
      throw fail("SYTUI_NATIVE_ARTIFACT_INVALID", "generated artifact record is malformed", path);
    }
    const { cell, artifact: artifactPath, attestation, sha256, bytes, available } = record;
    if (result.has(cell)) {
      throw fail(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `duplicate generated artifact cell ${cell}`,
        path,
      );
    }
    if (!generatedAvailabilityIsConsistent(sha256, bytes, available)) {
      throw fail(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `generated artifact ${cell} has inconsistent availability metadata`,
        path,
      );
    }
    const artifact: GeneratedArtifact = {
      path: artifactPath,
      ...(attestation === undefined ? {} : { attestation }),
      ...(typeof sha256 === "string" ? { sha256 } : {}),
    };
    result.set(cell, Object.freeze(artifact));
  }
  return result;
}

function detectLibc(): NativeLibc | null {
  try {
    const report = processReport();
    const header = isRecord(report) ? report.header : undefined;
    if (isRecord(header) && typeof header.glibcVersionRuntime === "string") return "gnu";
  } catch {
    return null;
  }
  return typeof process.report?.getReport === "function" ? "musl" : null;
}

function primitiveSelectionString(value: unknown, fallback: string, field: string): string {
  const selected = value === undefined ? fallback : value;
  if (typeof selected !== "string") {
    throw new TypeError(`native ${field} must be a primitive string`);
  }
  return selected;
}

export function currentPlatformSelection(
  options: NativeSelectionOptions = {},
): NativePlatformSelection {
  const runtime = primitiveSelectionString(
    options.runtime,
    process.versions.bun === undefined ? "node" : "bun",
    "runtime",
  );
  if (runtime !== "node" && runtime !== "bun") {
    throw new TypeError("native runtime must be node or bun");
  }
  const defaultRuntimeVersion = runtime === "bun" ? process.versions.bun : process.versions.node;
  const requestedRuntimeVersion = options.runtimeVersion;
  if (requestedRuntimeVersion === undefined && defaultRuntimeVersion === undefined) {
    throw new Error(
      `the ${runtime} runtime did not report a version; use a supported Node or Bun release`,
    );
  }
  const runtimeVersion = primitiveSelectionString(
    requestedRuntimeVersion,
    defaultRuntimeVersion ?? "",
    "runtimeVersion",
  );
  const platform = primitiveSelectionString(options.platform, process.platform, "platform");
  const arch = primitiveSelectionString(options.arch, process.arch, "arch");
  const requestedLibc = options.libc;
  if (requestedLibc !== undefined && requestedLibc !== "gnu" && requestedLibc !== "musl") {
    throw new TypeError("native libc must be gnu or musl");
  }
  const libc =
    platform === "linux"
      ? (requestedLibc ?? (platform === process.platform ? (detectLibc() ?? undefined) : undefined))
      : undefined;
  return Object.freeze({
    platform,
    arch,
    ...(libc === undefined ? {} : { libc }),
    runtime,
    runtimeVersion,
  });
}

export function nativeCell(selection: NativePlatformSelection): string {
  const cell = `${selection.platform}-${selection.arch}`;
  return selection.platform === "linux" && selection.libc !== undefined
    ? `${cell}-${selection.libc}`
    : cell;
}

export function assertRuntimeSupported(
  manifest: NativeArtifactManifest,
  selection: NativePlatformSelection,
  fail: Failure,
): void {
  const range = manifest.apiRanges[selection.runtime];
  if (satisfiesRuntimeRange(selection.runtimeVersion, range)) return;
  // Node-API is stable, so a Node newer than the tested range runs with a warning.
  if (selection.runtime === "node" && isAboveRuntimeRange(selection.runtimeVersion, range)) {
    if (!warnedUntestedRuntime) {
      warnedUntestedRuntime = true;
      process.emitWarning(
        `SyTUI is not tested on Node ${selection.runtimeVersion} (tested range ${range})`,
      );
    }
    return;
  }
  throw fail(
    "SYTUI_NATIVE_API_UNSUPPORTED",
    `${selection.runtime} ${selection.runtimeVersion} is outside the native API range ${range}; use a supported runtime`,
  );
}

export function selectedArtifact(
  manifest: NativeArtifactManifest,
  selection: NativePlatformSelection,
  fail: Failure,
): NativeArtifactDescriptor {
  const cell = nativeCell(selection);
  const descriptor = manifest.artifacts[cell];
  if (descriptor === undefined) {
    const supported = Object.keys(manifest.artifacts).toSorted().join(", ");
    throw fail(
      "SYTUI_NATIVE_PLATFORM_UNSUPPORTED",
      `no native artifact is published for ${cell}; supported cells: ${supported}`,
    );
  }
  return descriptor;
}

export function verifyArtifactIntegrity(
  path: string,
  descriptor: NativeArtifactDescriptor,
  fail: Failure,
  fileDescriptor?: number,
): Uint8Array | null {
  if (descriptor.sha256 === undefined) {
    throw fail(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact has no authenticated checksum; rebuild or install a complete package",
      path,
    );
  }
  let bytes: Uint8Array | null = null;
  const identity = digestIdentity(path);
  // The native binary is tens of megabytes; an unchanged one that was verified before is not read.
  if (digestRemembered(path, identity, descriptor.sha256)) {
    cancelPrefetchedDigest(path);
    return null;
  }
  // A memo that is filling records what it hashes itself, so it does not take the prefetch.
  let actual = identity === null ? claimPrefetchedDigest(path) : undefined;
  if (actual === undefined) {
    try {
      bytes = readFileSync(fileDescriptor ?? path);
    } catch (cause: unknown) {
      throw fail(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `could not read the native artifact for integrity verification (${cause instanceof Error ? cause.message : "read failed"})`,
        path,
      );
    }
    actual = verifiedDigest(path, identity, bytes, descriptor.sha256);
  }
  if (actual !== descriptor.sha256) {
    throw fail(
      "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED",
      `native artifact checksum ${actual} does not match the published checksum; reinstall the package`,
      path,
    );
  }
  return bytes;
}
