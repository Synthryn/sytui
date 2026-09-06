import { createHash } from "node:crypto";

type RecordValue = Readonly<Record<string, unknown>>;

export interface DarwinAppleConfiguration {
  readonly sdk: string;
  readonly requiredFiles: readonly string[];
  readonly signatureFiles: readonly string[];
}

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function compareOrdinal(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function hasExactKeys(value: RecordValue, fields: readonly string[]): boolean {
  const actual = Object.keys(value).toSorted(compareOrdinal);
  const expected = [...fields].toSorted(compareOrdinal);
  return JSON.stringify(actual) === JSON.stringify(expected);
}

export function darwinTargetArch(target: string): string | null {
  if (target === "aarch64-apple-darwin") return "arm64";
  if (target === "x86_64-apple-darwin") return "x64";
  return null;
}

function validDarwinSignature(value: unknown, fields: readonly string[]): boolean {
  if (!isRecord(value) || !hasExactKeys(value, fields)) return false;
  return (
    typeof value.path === "string" &&
    typeof value.identifier === "string" &&
    value.identifier.length > 0 &&
    typeof value.teamIdentifier === "string" &&
    value.teamIdentifier.length > 0 &&
    typeof value.cdhash === "string" &&
    /^[a-f0-9]+$/u.test(value.cdhash) &&
    typeof value.authority === "string" &&
    value.authority.length > 0
  );
}

function validDarwinProducerIdentity(
  producer: RecordValue,
  targetArch: string,
  configuration: DarwinAppleConfiguration,
  producerFields: readonly string[],
  xcodeFields: readonly string[],
  sdkFields: readonly string[],
  signatureFields: readonly string[],
): boolean {
  const xcode = isRecord(producer.xcode) ? producer.xcode : null;
  const sdk = isRecord(producer.sdk) ? producer.sdk : null;
  const signatures = producer.signatures;
  return (
    hasExactKeys(producer, producerFields) &&
    producer.kind === "apple-clang" &&
    producer.targetArch === targetArch &&
    xcode !== null &&
    hasExactKeys(xcode, xcodeFields) &&
    (xcode.kind === "xcode" || xcode.kind === "command-line-tools") &&
    typeof xcode.version === "string" &&
    /^\d+(?:\.\d+){1,3}$/u.test(xcode.version) &&
    typeof xcode.build === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(xcode.build) &&
    sdk !== null &&
    hasExactKeys(sdk, sdkFields) &&
    sdk.name === configuration.sdk &&
    typeof sdk.version === "string" &&
    /^\d+(?:\.\d+){1,3}$/u.test(sdk.version) &&
    typeof sdk.build === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(sdk.build) &&
    Array.isArray(signatures) &&
    signatures.length === configuration.signatureFiles.length &&
    signatures.every((signature) => validDarwinSignature(signature, signatureFields)) &&
    JSON.stringify(signatures.map((signature) => (isRecord(signature) ? signature.path : null))) ===
      JSON.stringify(configuration.signatureFiles)
  );
}

export function validDarwinProducer(
  value: unknown,
  target: string,
  configuration: DarwinAppleConfiguration,
  producerFields: readonly string[],
  xcodeFields: readonly string[],
  sdkFields: readonly string[],
  signatureFields: readonly string[],
  validDigest: (value: unknown) => value is string,
  validFile: (value: unknown) => value is RecordValue,
): boolean {
  const producer = isRecord(value) ? value : null;
  const files = producer?.files;
  const targetArch = darwinTargetArch(target);
  if (
    producer === null ||
    targetArch === null ||
    !validDarwinProducerIdentity(
      producer,
      targetArch,
      configuration,
      producerFields,
      xcodeFields,
      sdkFields,
      signatureFields,
    ) ||
    !Array.isArray(files) ||
    files.some((file) => !validFile(file))
  )
    return false;
  const records = files as readonly RecordValue[];
  const digest = createHash("sha256");
  for (const file of records)
    digest.update(`${String(file.path)}\0${String(file.sha256)}\0${String(file.bytes)}\0`);
  return (
    JSON.stringify(records.map((file) => file.path)) ===
      JSON.stringify(configuration.requiredFiles) &&
    typeof producer.sha256 === "string" &&
    validDigest(producer.sha256) &&
    producer.sha256 === digest.digest("hex")
  );
}
