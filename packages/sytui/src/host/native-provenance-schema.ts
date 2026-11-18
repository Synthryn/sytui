import { createRequire } from "node:module";
import { join } from "node:path";

import { packageRoot } from "./package-root.ts";
import { type WindowsMsvcConfiguration } from "./windows-producer-provenance.ts";

interface CanonicalProvenanceSchema {
  readonly schemaVersion: string;
  readonly buildProvenanceSchemaVersion: string;
  readonly packageName: string;
  readonly crate: string;
  readonly runtimeAbi: string;
  readonly nativeApiVersion: number;
  readonly nativeSymbol: string;
  readonly install: Readonly<Record<string, unknown>>;
  readonly build: Readonly<{
    readonly producer: string;
    readonly profiles: readonly string[];
    readonly cargo: Readonly<Record<string, unknown>>;
    readonly cargoJobs: Readonly<{ readonly minimum: number; readonly maximum: number }>;
    readonly windowsMsvc: Readonly<WindowsMsvcConfiguration>;
    readonly darwinApple: Readonly<{
      readonly sdk: string;
      readonly requiredFiles: readonly string[];
      readonly signatureFiles: readonly string[];
    }>;
    readonly cargoArgs: readonly string[];
  }>;
  readonly producerToolchains: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly fields: Readonly<{
    readonly digestRecord: readonly string[];
    readonly attestationSource: readonly string[];
    readonly attestationCell: readonly string[];
    readonly attestationTarget: readonly string[];
    readonly attestationNodeApi: readonly string[];
    readonly attestation: readonly string[];
    readonly attestationBuildRecords: readonly string[];
    readonly provenanceToolchain: readonly string[];
    readonly windowsProducer: readonly string[];
    readonly windowsProducerSignature: readonly string[];
    readonly darwinProducer: readonly string[];
    readonly darwinProducerXcode: readonly string[];
    readonly darwinProducerSdk: readonly string[];
    readonly darwinProducerSignature: readonly string[];
    readonly provenanceReproducibility: readonly string[];
    readonly provenanceRebuild: readonly string[];
    readonly provenanceGlibc: readonly string[];
    readonly provenanceNotices: readonly string[];
    readonly provenanceSymbol: readonly string[];
    readonly provenanceLoad: readonly string[];
    readonly provenanceInstall: readonly string[];
    readonly producerToolchain: readonly string[];
    readonly buildInputs: readonly string[];
    readonly buildProvenanceCell: readonly string[];
    readonly buildProvenanceAggregate: readonly string[];
    readonly buildProvenanceInput: readonly string[];
    readonly buildProvenanceSource: readonly string[];
  }>;
  readonly paths: Readonly<{
    readonly nativeBuildInputRoots: readonly string[];
    readonly nativeBuildInputFileRoots: readonly string[];
    readonly nativeBuildInputDirectoryRoots: readonly string[];
    readonly requiredNativeBuildInputs: readonly string[];
    readonly attestationSource: Readonly<
      Record<
        | "config"
        | "cargoLock"
        | "buildScript"
        | "provenanceScript"
        | "nativeSliceManifest"
        | "specManifest"
        | "dependencyInventory"
        | "licenseSourceManifest"
        | "notice",
        string
      >
    >;
    readonly provenanceSource: Readonly<Record<"config" | "cargoLock", string>>;
    readonly provenanceNoticeFiles: readonly string[];
    readonly attestationNoticeFiles: readonly string[];
    readonly buildRecords: Readonly<Record<"manifest" | "checksums" | "provenance", string>>;
    readonly compatibilityAttestation: string;
    readonly artifactChecksumSuffix: string;
  }>;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isCargoJobsPolicy(
  value: unknown,
): value is CanonicalProvenanceSchema["build"]["cargoJobs"] {
  return (
    isRecord(value) &&
    Object.keys(value).toSorted().join(",") === "maximum,minimum" &&
    typeof value.minimum === "number" &&
    Number.isSafeInteger(value.minimum) &&
    typeof value.maximum === "number" &&
    Number.isSafeInteger(value.maximum) &&
    value.minimum === 1 &&
    value.maximum === 4
  );
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isStringRecord(value: unknown): value is Readonly<Record<string, string>> {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

function isRecordMap(
  value: unknown,
): value is Readonly<Record<string, Readonly<Record<string, unknown>>>> {
  return isRecord(value) && Object.values(value).every(isRecord);
}

function isCanonicalBuildPolicy(value: unknown): value is CanonicalProvenanceSchema["build"] {
  const windowsMsvc = isRecord(value) ? value.windowsMsvc : undefined;
  const darwinApple = isRecord(value) ? value.darwinApple : undefined;
  return (
    isRecord(value) &&
    typeof value.producer === "string" &&
    isStringArray(value.profiles) &&
    isRecord(value.cargo) &&
    isCargoJobsPolicy(value.cargoJobs) &&
    isRecord(windowsMsvc) &&
    isRecord(windowsMsvc.codeSigning) &&
    typeof windowsMsvc.codeSigning.eku === "string" &&
    isStringArray(windowsMsvc.codeSigning.rootSha256) &&
    isStringArray(windowsMsvc.driverFiles) &&
    isStringArray(windowsMsvc.msvcLibraries) &&
    isStringArray(windowsMsvc.sdkUmLibraries) &&
    isStringArray(windowsMsvc.sdkUcrtLibraries) &&
    isRecord(windowsMsvc.targets) &&
    Object.values(windowsMsvc.targets).every(
      (target) =>
        isRecord(target) &&
        typeof target.host === "string" &&
        typeof target.arch === "string" &&
        typeof target.machine === "number",
    ) &&
    isRecord(darwinApple) &&
    typeof darwinApple.sdk === "string" &&
    isStringArray(darwinApple.requiredFiles) &&
    isStringArray(darwinApple.signatureFiles) &&
    isStringArray(value.cargoArgs)
  );
}

function isCanonicalProvenanceSchema(value: unknown): value is CanonicalProvenanceSchema {
  if (!isRecord(value)) return false;
  const build = value.build;
  const fields = value.fields;
  const paths = value.paths;
  if (
    typeof value.schemaVersion !== "string" ||
    typeof value.buildProvenanceSchemaVersion !== "string" ||
    typeof value.packageName !== "string" ||
    typeof value.crate !== "string" ||
    typeof value.runtimeAbi !== "string" ||
    typeof value.nativeApiVersion !== "number" ||
    !Number.isSafeInteger(value.nativeApiVersion) ||
    typeof value.nativeSymbol !== "string" ||
    !isRecord(value.install) ||
    !isCanonicalBuildPolicy(build) ||
    !isRecordMap(value.producerToolchains) ||
    !isRecord(fields) ||
    !isRecord(paths)
  ) {
    return false;
  }
  for (const field of [
    "digestRecord",
    "attestationCell",
    "attestationTarget",
    "attestationNodeApi",
    "attestation",
    "attestationBuildRecords",
    "provenanceToolchain",
    "windowsProducer",
    "windowsProducerSignature",
    "darwinProducer",
    "darwinProducerXcode",
    "darwinProducerSdk",
    "darwinProducerSignature",
    "provenanceReproducibility",
    "provenanceRebuild",
    "provenanceGlibc",
    "provenanceNotices",
    "provenanceSymbol",
    "provenanceLoad",
    "provenanceInstall",
    "producerToolchain",
    "buildInputs",
    "buildProvenanceCell",
    "buildProvenanceAggregate",
    "buildProvenanceInput",
    "buildProvenanceSource",
  ]) {
    if (!isStringArray(fields[field])) return false;
  }
  return (
    isStringArray(paths.nativeBuildInputRoots) &&
    isStringArray(paths.nativeBuildInputFileRoots) &&
    isStringArray(paths.nativeBuildInputDirectoryRoots) &&
    isStringArray(paths.requiredNativeBuildInputs) &&
    isStringRecord(paths.attestationSource) &&
    isStringRecord(paths.provenanceSource) &&
    isStringArray(paths.provenanceNoticeFiles) &&
    isStringArray(paths.attestationNoticeFiles) &&
    isStringRecord(paths.buildRecords) &&
    typeof paths.compatibilityAttestation === "string" &&
    typeof paths.artifactChecksumSuffix === "string"
  );
}

const loadSchema = createRequire(import.meta.url);
const loadedSchema: unknown = loadSchema(join(packageRoot(), "native-provenance-schema.json"));
if (!isCanonicalProvenanceSchema(loadedSchema)) {
  throw new Error("native provenance canonical schema is malformed");
}

export const NATIVE_PROVENANCE_SCHEMA = loadedSchema;
