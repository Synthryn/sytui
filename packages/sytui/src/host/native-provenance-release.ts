import {
  darwinTargetArch,
  validDarwinProducer,
  type DarwinAppleConfiguration,
} from "./darwin-producer-provenance.ts";
import type { NATIVE_PROVENANCE_SCHEMA } from "./native-provenance-schema.ts";
import {
  validWindowsProducer,
  type WindowsMsvcConfiguration,
} from "./windows-producer-provenance.ts";

type JsonRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => [key, canonicalValue(entry)]),
  );
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value)) ?? "";
}

function hasExactKeys(value: JsonRecord, fields: readonly string[]): boolean {
  return JSON.stringify(Object.keys(value).toSorted()) === JSON.stringify([...fields].toSorted());
}

interface BuildInputSchema {
  readonly crate: string;
  readonly build: Readonly<{
    readonly producer: string;
    readonly profiles: readonly string[];
    readonly cargo: Readonly<{
      readonly targetConfigurations?: Readonly<Record<string, unknown>>;
      readonly gnuTargetConfigurations?: Readonly<Record<string, unknown>>;
      readonly [key: string]: unknown;
    }>;
    readonly cargoArgs: readonly string[];
    readonly cargoJobs: Readonly<{ readonly minimum: number; readonly maximum: number }>;
    readonly windowsMsvc: Readonly<WindowsMsvcConfiguration>;
    readonly darwinApple: Readonly<DarwinAppleConfiguration>;
  }>;
  readonly fields: (typeof NATIVE_PROVENANCE_SCHEMA)["fields"];
  readonly producerToolchains: Readonly<Record<string, JsonRecord>>;
}

function validCargoBuildArguments(
  value: unknown,
  target: string,
  schema: BuildInputSchema,
): boolean {
  if (!Array.isArray(value)) return false;
  const args: readonly unknown[] = value;
  const expected = [...schema.build.cargoArgs, target];
  if (JSON.stringify(args) === JSON.stringify(expected)) return true;
  if (
    args.length !== expected.length + 2 ||
    !expected.every((argument, index) => args[index] === argument) ||
    args[expected.length] !== "--jobs"
  ) {
    return false;
  }
  const jobs = args[expected.length + 1];
  if (typeof jobs !== "string" || !/^[1-9][0-9]*$/u.test(jobs)) return false;
  const parsed = Number(jobs);
  return (
    Number.isSafeInteger(parsed) &&
    parsed >= schema.build.cargoJobs.minimum &&
    parsed <= schema.build.cargoJobs.maximum
  );
}

function pinnedProducerToolchain(
  value: unknown,
  target: string,
  schema: BuildInputSchema,
  validDigest: (value: unknown) => value is string,
): value is JsonRecord {
  return (
    isRecord(value) &&
    hasExactKeys(value, schema.fields.producerToolchain) &&
    typeof value.channel === "string" &&
    value.channel.length > 0 &&
    typeof value.host === "string" &&
    value.host.length > 0 &&
    value.target === target &&
    validDigest(value.cargoSha256) &&
    validDigest(value.rustcSha256) &&
    value.sysroot === `${value.channel}-${value.host}` &&
    validDigest(value.toolchainTreeSha256) &&
    validDigest(value.targetRustStdTreeSha256) &&
    canonicalJson(value) === canonicalJson(schema.producerToolchains[target])
  );
}

export function verifyBuildInputShape(
  value: unknown,
  schema: BuildInputSchema,
  nativeCrateName: string,
  validDigest: (value: unknown) => value is string,
  validFile: (value: unknown) => value is JsonRecord,
): JsonRecord | null {
  if (!isRecord(value) || !hasExactKeys(value, schema.fields.buildInputs)) return null;
  const cargo = value.cargo;
  const toolchain = value.toolchain;
  if (
    typeof value.producer !== "string" ||
    value.producer !== schema.build.producer ||
    typeof value.profile !== "string" ||
    !schema.build.profiles.includes(value.profile) ||
    typeof value.sourceDateEpoch !== "string" ||
    value.sourceDateEpoch.length === 0 ||
    value.incremental !== false ||
    typeof value.target !== "string" ||
    value.target.length === 0 ||
    typeof value.cargoPackage !== "string" ||
    value.cargoPackage !== nativeCrateName ||
    !Array.isArray(value.cargoArgs) ||
    value.cargoArgs.length === 0 ||
    value.cargoArgs.some((argument) => typeof argument !== "string" || argument.length === 0) ||
    !validCargoBuildArguments(value.cargoArgs, value.target, schema) ||
    !isRecord(cargo) ||
    !hasExactKeys(cargo, Object.keys(schema.build.cargo)) ||
    canonicalJson(cargo) !== canonicalJson(schema.build.cargo) ||
    (darwinTargetArch(value.target) !== null
      ? !validDarwinProducer(
          value.linker,
          value.target,
          schema.build.darwinApple,
          schema.fields.darwinProducer,
          schema.fields.darwinProducerXcode,
          schema.fields.darwinProducerSdk,
          schema.fields.darwinProducerSignature,
          validDigest,
          validFile,
        )
      : schema.build.windowsMsvc.targets[value.target] === undefined
        ? canonicalJson(value.linker) !==
          canonicalJson(
            schema.build.cargo.gnuTargetConfigurations?.[value.target] ??
              schema.build.cargo.targetConfigurations?.[value.target] ??
              null,
          )
        : !isRecord(value.linker) ||
          !validWindowsProducer(
            value.linker,
            value.target,
            schema.build.windowsMsvc,
            schema.fields.windowsProducer,
            schema.fields.windowsProducerSignature,
            validFile,
          )) ||
    !pinnedProducerToolchain(toolchain, value.target, schema, validDigest)
  ) {
    return null;
  }
  return value;
}

function versionParts(value: unknown): readonly number[] | null {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)+$/u.test(value)) return null;
  const parts = value.split(".").map(Number);
  return parts.every((part) => Number.isSafeInteger(part) && part >= 0) ? parts : null;
}

function compareVersions(left: readonly number[], right: readonly number[]): number {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function validProvenanceGlibc(
  value: unknown,
  target: unknown,
  configurations: Readonly<Record<string, unknown>>,
  fields: readonly string[],
): boolean {
  const configured = typeof target === "string" ? configurations[target] : undefined;
  if (configured === undefined) return value === null;
  if (!isRecord(configured)) return false;
  const configuration = configured;
  const producer = isRecord(configuration.producer) ? configuration.producer : null;
  const baseline = isRecord(value) ? versionParts(value.baseline) : null;
  const maximumRequired = isRecord(value) ? versionParts(value.maximumRequired) : null;
  return (
    isRecord(value) &&
    JSON.stringify(Object.keys(value).toSorted()) === JSON.stringify([...fields].toSorted()) &&
    value.family === "glibc" &&
    producer !== null &&
    value.baseline === producer.glibcBaseline &&
    baseline !== null &&
    maximumRequired !== null &&
    compareVersions(maximumRequired, baseline) <= 0
  );
}

export function validProvenanceToolchain(value: unknown, fields: readonly string[]): boolean {
  return (
    isRecord(value) &&
    JSON.stringify(Object.keys(value).toSorted()) === JSON.stringify([...fields].toSorted()) &&
    (value.rustc === null || (typeof value.rustc === "string" && value.rustc.length > 0))
  );
}

export function validProvenanceLoad(value: unknown, fields: readonly string[]): boolean {
  return (
    isRecord(value) &&
    JSON.stringify(Object.keys(value).toSorted()) === JSON.stringify([...fields].toSorted()) &&
    typeof value.performed === "boolean" &&
    typeof value.reason === "string" &&
    value.reason.length > 0
  );
}

export function validProvenanceSymbol(
  value: unknown,
  fields: readonly string[],
  nativeSymbol: string,
): boolean {
  return (
    isRecord(value) &&
    JSON.stringify(Object.keys(value).toSorted()) === JSON.stringify([...fields].toSorted()) &&
    value.symbol === nativeSymbol &&
    typeof value.tool === "string" &&
    value.tool.length > 0
  );
}

export function validProvenanceInstall(
  value: unknown,
  fields: readonly string[],
  policy: JsonRecord,
): boolean {
  return (
    isRecord(value) &&
    JSON.stringify(Object.keys(value).toSorted()) === JSON.stringify([...fields].toSorted()) &&
    value.downloads === policy.downloads &&
    value.fallback === policy.fallback &&
    value.mode === policy.mode
  );
}

export function validProvenanceArtifact(
  value: unknown,
  fields: readonly string[],
  validDigest: (value: unknown) => value is string,
): value is JsonRecord {
  return (
    isRecord(value) &&
    JSON.stringify(Object.keys(value).toSorted()) === JSON.stringify([...fields].toSorted()) &&
    typeof value.path === "string" &&
    value.path.length > 0 &&
    validDigest(value.sha256) &&
    typeof value.bytes === "number" &&
    Number.isSafeInteger(value.bytes) &&
    value.bytes > 0
  );
}

export function validProvenanceReproducibility(
  value: unknown,
  fields: readonly string[],
  rebuildFields: readonly string[],
  validDigest: (value: unknown) => value is string,
): boolean {
  if (
    !isRecord(value) ||
    JSON.stringify(Object.keys(value).toSorted()) !== JSON.stringify([...fields].toSorted()) ||
    typeof value.sourceDateEpoch !== "string" ||
    value.sourceDateEpoch.length === 0 ||
    value.incremental !== false ||
    value.pathRemapPrefix !== "/sytui" ||
    !isRecord(value.rebuild) ||
    JSON.stringify(Object.keys(value.rebuild).toSorted()) !==
      JSON.stringify([...rebuildFields].toSorted()) ||
    typeof value.rebuild.checked !== "boolean"
  ) {
    return false;
  }
  return value.rebuild.checked ? validDigest(value.rebuild.sha256) : value.rebuild.sha256 === null;
}
