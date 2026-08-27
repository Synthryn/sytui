import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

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
  readonly napiVersion: number;
}

export interface NativeArtifactManifest {
  readonly packageName: string;
  readonly crate: string;
  readonly contractId: string;
  readonly contractRevision: string;
  readonly specRevision: string;
  readonly napiVersion: number;
  readonly apiRanges: Readonly<Record<NativeRuntime, string>>;
  readonly artifacts: Readonly<Record<string, NativeArtifactDescriptor>>;
}

export interface NativeBuildConfiguration {
  readonly artifact: "dist/native/sytui-napi.node";
  readonly crate: "sytui-napi";
  readonly packageName: "@sytui/host-node";
  readonly contractId: "sytui.native.slice";
  readonly contractRevision: "0.1";
  readonly specRevision: "0.8";
  readonly napiVersion: 4;
}

export const NATIVE_BUILD_CONFIGURATION = Object.freeze({
  artifact: "dist/native/sytui-napi.node",
  crate: "sytui-napi",
  packageName: "@sytui/host-node",
  contractId: "sytui.native.slice",
  contractRevision: "0.1",
  specRevision: "0.8",
  napiVersion: 4,
} satisfies NativeBuildConfiguration);

type NativeArtifactIdentity = NativeBuildConfiguration;

type Failure = (code: NativeArtifactErrorCode, message: string, path?: string) => Error;

const NATIVE_CELL_PATTERN = /^(?:darwin|linux|win32)-[a-z0-9]+(?:-(?:gnu|musl))?$/u;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const VERSION_PATTERN = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+].*)?$/u;
const RANGE_PATTERN = /^\s*>=\s*(\d+(?:\.\d+){0,2})\s+<\s*(\d+(?:\.\d+){0,2})\s*$/u;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function versionParts(value: string): readonly [number, number, number] | null {
  const match = VERSION_PATTERN.exec(value);
  if (match === null) return null;
  const parts = [match[1], match[2], match[3]].map((part) =>
    part === undefined ? 0 : Number(part),
  );
  if (parts.some((part) => !Number.isSafeInteger(part) || part < 0)) return null;
  const major = parts[0];
  const minor = parts[1];
  const patch = parts[2];
  if (major === undefined || minor === undefined || patch === undefined) return null;
  return [major, minor, patch];
}

function compareVersions(
  left: readonly [number, number, number],
  right: readonly [number, number, number],
): number {
  for (let index = 0; index < left.length; index += 1) {
    const difference = left[index] - right[index];
    if (difference !== 0) return difference;
  }
  return 0;
}

function satisfiesRuntimeRange(version: string, range: string): boolean {
  const versionValue = versionParts(version);
  const rangeMatch = RANGE_PATTERN.exec(range);
  if (versionValue === null || rangeMatch === null) return false;
  const lower = versionParts(rangeMatch[1]);
  const upper = versionParts(rangeMatch[2]);
  return (
    lower !== null &&
    upper !== null &&
    compareVersions(versionValue, lower) >= 0 &&
    compareVersions(versionValue, upper) < 0
  );
}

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

function positiveIntegerField(
  value: Readonly<Record<string, unknown>>,
  field: string,
): number | null {
  const fieldValue = value[field];
  return typeof fieldValue === "number" && Number.isSafeInteger(fieldValue) && fieldValue > 0
    ? fieldValue
    : null;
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

function nativeArtifactDescriptor(
  value: unknown,
  packageRoot: string,
  expectedNapiVersion: number,
  sha256?: unknown,
): NativeArtifactDescriptor | null {
  if (typeof value === "string") {
    const path = manifestArtifactPath(value, packageRoot);
    if (
      path === null ||
      (sha256 !== undefined && (typeof sha256 !== "string" || !SHA256_PATTERN.test(sha256)))
    ) {
      return null;
    }
    return {
      path,
      napiVersion: expectedNapiVersion,
      ...(typeof sha256 === "string" ? { sha256 } : {}),
    };
  }
  if (!isRecord(value)) return null;
  const pathValue = stringField(value, "path");
  const path = pathValue === null ? null : manifestArtifactPath(pathValue, packageRoot);
  const napiVersion = positiveIntegerField(value, "napiVersion") ?? expectedNapiVersion;
  const descriptorSha256 = sha256 ?? value.sha256;
  if (
    path === null ||
    (descriptorSha256 !== undefined &&
      (typeof descriptorSha256 !== "string" || !SHA256_PATTERN.test(descriptorSha256))) ||
    napiVersion !== expectedNapiVersion
  ) {
    return null;
  }
  return Object.freeze({
    path,
    napiVersion,
    ...(typeof descriptorSha256 === "string" ? { sha256: descriptorSha256 } : {}),
  });
}

interface NativeArtifactSources {
  readonly runtimeAbi: string;
  readonly nodeRange: string;
  readonly bunRange: string;
  readonly napiVersion: number;
  readonly cells: readonly unknown[];
}

function readNativeArtifactSources(
  configPath: string,
  packageManifestPath: string,
  expected: NativeArtifactIdentity,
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
    !RANGE_PATTERN.test(nodeRange) ||
    !RANGE_PATTERN.test(bunRange) ||
    !Array.isArray(cells)
  ) {
    throw fail(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact identity does not match the host package",
      configPath,
    );
  }
  return { runtimeAbi, nodeRange, bunRange, napiVersion, cells };
}

export function readNativeArtifactManifest(
  configPath: string,
  packageManifestPath: string,
  packageRoot: string,
  expected: NativeArtifactIdentity,
  fail: Failure,
): NativeArtifactManifest {
  const { runtimeAbi, nodeRange, bunRange, cells } = readNativeArtifactSources(
    configPath,
    packageManifestPath,
    expected,
    fail,
  );
  const generatedManifestPath = resolve(packageRoot, "dist/native/manifest.json");
  const generated = readGeneratedManifest(generatedManifestPath, fail);
  const artifacts: Record<string, NativeArtifactDescriptor> = {};
  const artifactPaths = new Set<string>();
  for (const cellValue of cells) {
    if (!isRecord(cellValue)) {
      throw fail("SYTUI_NATIVE_ARTIFACT_INVALID", "native artifact cell is malformed", configPath);
    }
    const cell = stringField(cellValue, "id");
    const path = stringField(cellValue, "artifact");
    const cellAbi = stringField(cellValue, "abi");
    const descriptor =
      cell === null || path === null
        ? null
        : nativeArtifactDescriptor(
            path,
            packageRoot,
            expected.napiVersion,
            generated.get(cell)?.sha256,
          );
    if (
      cell === null ||
      !NATIVE_CELL_PATTERN.test(cell) ||
      cellAbi !== runtimeAbi ||
      descriptor === null
    ) {
      throw fail(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `native artifact cell ${cell ?? "<unknown>"} is malformed`,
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
    const absoluteArtifactPath = resolve(packageRoot, descriptor.path);
    if (artifactPaths.has(absoluteArtifactPath)) {
      throw fail(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `duplicate native artifact path ${descriptor.path}`,
        configPath,
      );
    }
    artifactPaths.add(absoluteArtifactPath);
    artifacts[cell] = descriptor;
  }
  if (Object.keys(artifacts).length === 0) {
    throw fail(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact manifest has no platform cells",
      configPath,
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
    artifacts: Object.freeze(artifacts),
  });
}

interface GeneratedArtifact {
  readonly sha256?: string;
}

function readGeneratedManifest(
  path: string,
  fail: Failure,
): ReadonlyMap<string, GeneratedArtifact> {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (cause: unknown) {
    if (isRecord(cause) && cause.code === "ENOENT") return new Map();
    throw fail(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `could not read the generated native artifact manifest (${cause instanceof Error ? cause.message : "invalid JSON"})`,
      path,
    );
  }
  if (!isRecord(value) || !Array.isArray(value.artifacts)) {
    throw fail(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "generated native artifact manifest is malformed",
      path,
    );
  }
  const result = new Map<string, GeneratedArtifact>();
  for (const record of value.artifacts) {
    if (!isRecord(record)) {
      throw fail("SYTUI_NATIVE_ARTIFACT_INVALID", "generated artifact record is malformed", path);
    }
    const cell = stringField(record, "cell");
    const sha256 = record.sha256;
    if (
      cell === null ||
      (sha256 !== null &&
        sha256 !== undefined &&
        (typeof sha256 !== "string" || !SHA256_PATTERN.test(sha256)))
    ) {
      throw fail("SYTUI_NATIVE_ARTIFACT_INVALID", "generated artifact record is malformed", path);
    }
    const artifact: GeneratedArtifact = typeof sha256 === "string" ? { sha256 } : {};
    result.set(cell, Object.freeze(artifact));
  }
  return result;
}

function detectLibc(): NativeLibc | null {
  try {
    const report: unknown = process.report?.getReport();
    const header = isRecord(report) ? report.header : undefined;
    if (isRecord(header) && typeof header.glibcVersionRuntime === "string") return "gnu";
  } catch (cause: unknown) {
    if (cause instanceof Error) return null;
    return null;
  }
  return typeof process.report?.getReport === "function" ? "musl" : null;
}

export function currentPlatformSelection(
  options: NativeSelectionOptions = {},
): NativePlatformSelection {
  const runtime = options.runtime ?? (process.versions.bun === undefined ? "node" : "bun");
  const runtimeVersion =
    options.runtimeVersion ?? (runtime === "bun" ? process.versions.bun : process.versions.node);
  if (runtimeVersion === undefined) {
    throw new Error(
      `the ${runtime} runtime did not report a version; use a supported Node or Bun release`,
    );
  }
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const detectedLibc =
    platform === "linux"
      ? (options.libc ?? (platform === process.platform ? detectLibc() : null))
      : undefined;
  const libc = detectedLibc === null ? undefined : detectedLibc;
  return { platform, arch, ...(libc === undefined ? {} : { libc }), runtime, runtimeVersion };
}

export function nativeCell(selection: NativePlatformSelection): string {
  if (selection.platform === "linux") {
    if (selection.libc === undefined) return `${selection.platform}-${selection.arch}`;
    return `${selection.platform}-${selection.arch}-${selection.libc}`;
  }
  return `${selection.platform}-${selection.arch}`;
}

export function assertRuntimeSupported(
  manifest: NativeArtifactManifest,
  selection: NativePlatformSelection,
  fail: Failure,
): void {
  const range = manifest.apiRanges[selection.runtime];
  if (!satisfiesRuntimeRange(selection.runtimeVersion, range)) {
    throw fail(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      `${selection.runtime} ${selection.runtimeVersion} is outside the native API range ${range}; use a supported runtime`,
    );
  }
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
      `no native artifact is published for ${cell}; supported cells: ${supported}. Build or install a package containing this cell`,
    );
  }
  return descriptor;
}

export function verifyArtifactIntegrity(
  path: string,
  descriptor: NativeArtifactDescriptor,
  fail: Failure,
): void {
  if (descriptor.sha256 === undefined) return;
  let actual: string;
  try {
    actual = createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch (cause: unknown) {
    throw fail(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `could not read the native artifact for integrity verification (${cause instanceof Error ? cause.message : "read failed"})`,
      path,
    );
  }
  if (actual !== descriptor.sha256) {
    throw fail(
      "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED",
      `native artifact checksum ${actual} does not match the published checksum; reinstall the package`,
      path,
    );
  }
}
