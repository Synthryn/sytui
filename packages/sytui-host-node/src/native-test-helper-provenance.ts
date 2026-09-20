import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";

export const HELPER_PROTOCOL_REVISION = Object.freeze({ major: 0, minor: 2 });
export const SHA256 = /^[a-f0-9]{64}$/u;

export interface NativeTestHelperResponse {
  readonly requestId?: string;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: Readonly<Record<string, unknown>>;
}

export interface HelperProvenance {
  readonly artifact: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly buildDigest: string;
  readonly sourceDigest: string;
  readonly compilerVersion: string;
  readonly compilerDigest: string;
  readonly target: string;
  readonly profile: "debug" | "release";
  readonly cargoArgs: readonly string[];
}

export class NativeTestHelperError extends Error {
  readonly code = "SYTUI_NATIVE_TEST_HELPER_INVALID" as const;

  constructor(message: string) {
    super(`SYTUI_NATIVE_TEST_HELPER_INVALID: ${message}`);
    this.name = "NativeTestHelperError";
  }
}

export function readProvenance(
  path: string,
  target: string | undefined,
  profile: "debug" | "release",
): HelperProvenance {
  const canonical = realpath(path, "native test helper provenance");
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(canonical, "utf8")) as unknown;
  } catch (cause: unknown) {
    throw new NativeTestHelperError(
      `helper provenance is invalid (${cause instanceof Error ? cause.message : "read failed"})`,
    );
  }
  if (
    !isRecord(value) ||
    value.schema !== "sytui.native-test-helper:0.1" ||
    typeof value.artifact !== "string" ||
    typeof value.sha256 !== "string" ||
    !SHA256.test(value.sha256) ||
    typeof value.bytes !== "number" ||
    !Number.isSafeInteger(value.bytes) ||
    value.bytes <= 0 ||
    typeof value.buildDigest !== "string" ||
    !SHA256.test(value.buildDigest) ||
    typeof value.sourceDigest !== "string" ||
    !SHA256.test(value.sourceDigest) ||
    typeof value.compilerVersion !== "string" ||
    value.compilerVersion.length === 0 ||
    value.compilerVersion.length > 256 ||
    typeof value.compilerDigest !== "string" ||
    !SHA256.test(value.compilerDigest) ||
    typeof value.target !== "string" ||
    (value.profile !== "debug" && value.profile !== "release") ||
    !isStringArray(value.cargoArgs) ||
    JSON.stringify(value.cargoArgs) !== JSON.stringify(expectedCargoArgs(target, profile)) ||
    value.protocol !== "sytui-native-test" ||
    !isProtocolRevision(value.protocolRevision) ||
    value.productionPackageExcluded !== true
  ) {
    throw new NativeTestHelperError("helper provenance envelope is malformed");
  }
  return {
    artifact: value.artifact,
    sha256: value.sha256,
    bytes: value.bytes,
    buildDigest: value.buildDigest,
    sourceDigest: value.sourceDigest,
    compilerVersion: value.compilerVersion,
    compilerDigest: value.compilerDigest,
    target: value.target,
    profile: value.profile,
    cargoArgs: value.cargoArgs,
  };
}

export function validateHandshake(
  value: Readonly<Record<string, unknown>>,
  provenance: HelperProvenance,
  maxResponseBytes: number,
): void {
  const artifact = value.artifact;
  const build = value.build;
  const revision = value.protocolRevision;
  const limits = value.limits;
  if (
    value.kind !== "ready" ||
    value.protocol !== "sytui-native-test" ||
    value.buildDigest !== provenance.buildDigest ||
    !isRecord(artifact) ||
    artifact.kind !== "executable" ||
    artifact.digest !== provenance.sha256 ||
    artifact.bytes !== provenance.bytes ||
    !isRecord(build) ||
    build.digest !== provenance.buildDigest ||
    build.sourceDigest !== provenance.sourceDigest ||
    build.compilerVersion !== provenance.compilerVersion ||
    build.compilerDigest !== provenance.compilerDigest ||
    build.target !== provenance.target ||
    build.profile !== provenance.profile ||
    !isRecord(revision) ||
    revision.major !== HELPER_PROTOCOL_REVISION.major ||
    revision.minor !== HELPER_PROTOCOL_REVISION.minor ||
    !isRecord(limits) ||
    limits.maxRequestBytes !== 1024 * 1024 ||
    limits.maxResponseBytes !== maxResponseBytes
  ) {
    throw new NativeTestHelperError("helper handshake does not match build provenance");
  }
}

export function expectedCargoArgs(
  target: string | undefined,
  profile: "debug" | "release",
): readonly string[] {
  return [
    "build",
    "--locked",
    "--no-default-features",
    "--package",
    "sytui-native-test",
    ...(target === undefined ? [] : ["--target", target]),
    ...(profile === "release" ? ["--release"] : []),
  ];
}

export function isProtocolRevision(value: unknown): boolean {
  return (
    isRecord(value) &&
    value.major === HELPER_PROTOCOL_REVISION.major &&
    value.minor === HELPER_PROTOCOL_REVISION.minor
  );
}

export function realpath(path: string, label: string): string {
  try {
    return realpathSync(path);
  } catch (cause: unknown) {
    throw new NativeTestHelperError(
      `${label} is unavailable (${cause instanceof Error ? cause.message : "read failed"})`,
    );
  }
}

export function assertRegularFile(path: string, label: string, maximum: number): void {
  let metadata: ReturnType<typeof lstatSync>;
  try {
    metadata = lstatSync(path);
  } catch (cause: unknown) {
    throw new NativeTestHelperError(
      `${label} is unavailable (${cause instanceof Error ? cause.message : "read failed"})`,
    );
  }
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    metadata.size <= 0 ||
    metadata.size > maximum
  ) {
    throw new NativeTestHelperError(`${label} must be a bounded regular file`);
  }
}

export function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

export function isResponse(value: unknown): value is NativeTestHelperResponse {
  return (
    isRecord(value) &&
    typeof value.ok === "boolean" &&
    (value.requestId === undefined || typeof value.requestId === "string") &&
    (value.ok ? "result" in value && value.error === undefined : isRecord(value.error))
  );
}
