import { createHash } from "node:crypto";

export interface WindowsMsvcConfiguration {
  readonly codeSigning: Readonly<{ readonly eku: string; readonly rootSha256: readonly string[] }>;
  readonly driverFiles: readonly string[];
  readonly msvcLibraries: readonly string[];
  readonly sdkUmLibraries: readonly string[];
  readonly sdkUcrtLibraries: readonly string[];
  readonly targets: Readonly<
    Record<
      string,
      Readonly<{ readonly host: string; readonly arch: string; readonly machine: number }>
    >
  >;
}

type RecordValue = Readonly<Record<string, unknown>>;

function compareOrdinal(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function producerPaths(configuration: WindowsMsvcConfiguration): string[] {
  return [
    ...configuration.driverFiles.map((name) => `bin/${name}`),
    ...configuration.msvcLibraries.map((name) => `lib/msvc/${name}`),
    ...configuration.sdkUmLibraries.map((name) => `lib/um/${name}`),
    ...configuration.sdkUcrtLibraries.map((name) => `lib/ucrt/${name}`),
  ].toSorted();
}

function producerDigest(files: readonly RecordValue[]): string {
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(`${String(file.path)}\0${String(file.sha256)}\0${String(file.bytes)}\0`);
  }
  return hash.digest("hex");
}

export function validWindowsProducer(
  value: RecordValue,
  target: string,
  configuration: WindowsMsvcConfiguration,
  expectedFields: readonly string[],
  expectedSignatureFields: readonly string[],
  validFile: (file: unknown) => file is RecordValue,
): boolean {
  const targetConfiguration = configuration.targets[target];
  const signatures = value.signatures;
  const files = value.files;
  if (
    targetConfiguration === undefined ||
    JSON.stringify(Object.keys(value).toSorted()) !==
      JSON.stringify([...expectedFields].toSorted()) ||
    value.kind !== "windows-msvc" ||
    value.targetArch !== targetConfiguration.arch ||
    typeof value.toolsetVersion !== "string" ||
    !/^\d+(?:\.\d+){2,3}$/u.test(value.toolsetVersion) ||
    typeof value.sdkVersion !== "string" ||
    !/^\d+(?:\.\d+){2,3}$/u.test(value.sdkVersion) ||
    !Array.isArray(signatures) ||
    signatures.length !== configuration.driverFiles.length ||
    signatures.some(
      (signature) =>
        !isRecord(signature) ||
        JSON.stringify(Object.keys(signature).toSorted(compareOrdinal)) !==
          JSON.stringify([...expectedSignatureFields].toSorted(compareOrdinal)) ||
        typeof signature.path !== "string" ||
        typeof signature.subject !== "string" ||
        signature.subject.length === 0 ||
        typeof signature.signerSha256 !== "string" ||
        !/^[a-f0-9]{64}$/u.test(signature.signerSha256) ||
        typeof signature.rootSha256 !== "string" ||
        !configuration.codeSigning.rootSha256.includes(signature.rootSha256),
    ) ||
    JSON.stringify(signatures.map((signature) => (isRecord(signature) ? signature.path : null))) !==
      JSON.stringify(
        configuration.driverFiles.map((name) => `bin/${name}`).toSorted(compareOrdinal),
      ) ||
    !Array.isArray(files) ||
    files.some((file) => !validFile(file))
  ) {
    return false;
  }
  const records = files as readonly RecordValue[];
  return (
    JSON.stringify(records.map((file) => file.path)) ===
      JSON.stringify(producerPaths(configuration)) &&
    typeof value.sha256 === "string" &&
    /^[a-f0-9]{64}$/u.test(value.sha256) &&
    value.sha256 === producerDigest(records)
  );
}

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
