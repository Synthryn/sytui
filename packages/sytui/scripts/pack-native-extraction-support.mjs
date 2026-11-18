import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import nativeProvenanceSchema from "../native-provenance-schema.json" with { type: "json" };
import { assertPackagedGnuProducers } from "./gnu-producer-schema.mjs";
import { assertPackagedWindowsMsvc } from "./windows-producer-schema.mjs";

export const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
export const SOURCE_REVISION_PATTERN = /^[a-f0-9]{40}$/u;
export const PACKAGED_CONFIG_SOURCE_PATH = "packages/sytui/native-artifacts.json";
export const PACKAGED_SCHEMA_SOURCE_PATH = "packages/sytui/native-provenance-schema.json";
const MUSL_PRODUCER_IDENTITIES = Object.freeze({
  "aarch64-unknown-linux-musl": Object.freeze({
    image:
      "ghcr.io/rust-cross/rust-musl-cross@sha256:df3a237bd30b35c63398598d15165bf7ff7a32c263fac6227f727256a274fabb",
    closureSha256: "3ea3c580a132e375f45aa6cbc1663e6df917a1a69cfbc456b8b3f8aacf9b187b",
  }),
  "x86_64-unknown-linux-musl": Object.freeze({
    image:
      "ghcr.io/rust-cross/rust-musl-cross@sha256:fb7229c2a7dd84957e3a46f8bec7d01c4ec7c295ad159606623093a0a9286253",
    closureSha256: "9c3fcac483d814152aca1db0e0ece70803a5b106888af81e24c8ec2ce86947a2",
  }),
});
const DARWIN_APPLE_POLICY = nativeProvenanceSchema.build.darwinApple;
export const PACKED_ARCHIVE_PATH_PATTERN =
  /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*[\\])(?!.*\/\/)package(?:\/|$)/u;
const SCHEMA_FIELDS = Object.freeze(Object.keys(nativeProvenanceSchema.fields));
const SCHEMA_PATHS = Object.freeze([
  "nativeBuildInputRoots",
  "nativeBuildInputFileRoots",
  "nativeBuildInputDirectoryRoots",
  "requiredNativeBuildInputs",
  "attestationSource",
  "provenanceSource",
  "provenanceNoticeFiles",
  "attestationNoticeFiles",
  "buildRecords",
  "compatibilityAttestation",
  "artifactChecksumSuffix",
]);

export function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, stableValue(entry)]),
  );
}

export function canonicalJson(value) {
  return JSON.stringify(stableValue(value));
}

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function assertRecord(value, label) {
  if (!isRecord(value)) throw new Error(`packed native provenance ${label} is malformed`);
  return value;
}

export function assertExactKeys(value, keys, label) {
  const record = assertRecord(value, label);
  if (
    canonicalJson(Object.keys(record).toSorted((left, right) => left.localeCompare(right))) !==
    canonicalJson([...keys].toSorted((left, right) => left.localeCompare(right)))
  ) {
    throw new Error(`packed native provenance ${label} has unexpected fields`);
  }
  return record;
}

export function assertSha256(value, label) {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    throw new Error(`packed native provenance ${label} is not a SHA-256 digest`);
  }
}

function assertSafeRelativePathValue(value, label) {
  if (typeof value === "string") {
    const segments = value.split("/");
    if (
      value.length === 0 ||
      value.startsWith("/") ||
      value.includes("\\") ||
      segments.some((segment) => segment === "" || segment === "." || segment === "..")
    ) {
      throw new Error(`packed native provenance ${label} contains an unsafe path`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      assertSafeRelativePathValue(entry, `${label}[${String(index)}]`),
    );
    return;
  }
  if (isRecord(value)) {
    Object.entries(value).forEach(([key, entry]) =>
      assertSafeRelativePathValue(entry, `${label}.${key}`),
    );
    return;
  }
  throw new Error(`packed native provenance ${label} is not a path value`);
}

export function parseJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`packed native provenance ${label} is invalid`, { cause: error });
  }
}

export function assertDigestRecord(record, label, schema, expectedPath) {
  const value = assertExactKeys(record, schema.fields.digestRecord, label);
  if (typeof value.path !== "string" || value.path.length === 0) {
    throw new Error(`packed native provenance ${label} path is invalid`);
  }
  if (expectedPath !== undefined && value.path !== expectedPath) {
    throw new Error(`packed native provenance ${label} path is stale`);
  }
  assertSha256(value.sha256, `${label} digest`);
  if (!Number.isSafeInteger(value.bytes) || value.bytes < 1) {
    throw new Error(`packed native provenance ${label} size is invalid`);
  }
  return value;
}

export function cellIdentity(cell) {
  return Object.freeze(
    Object.fromEntries(Object.entries(cell).filter(([key]) => key !== "absoluteArtifact")),
  );
}

export function assertPackagedSchema(schema) {
  const verified = assertExactKeys(
    schema,
    [
      "schemaVersion",
      "buildProvenanceSchemaVersion",
      "packageName",
      "crate",
      "runtimeAbi",
      "nativeApiVersion",
      "nativeSymbol",
      "install",
      "build",
      "producerToolchains",
      "fields",
      "paths",
    ],
    "native provenance schema",
  );
  if (
    verified.schemaVersion !== nativeProvenanceSchema.schemaVersion ||
    verified.buildProvenanceSchemaVersion !== nativeProvenanceSchema.buildProvenanceSchemaVersion ||
    typeof verified.packageName !== "string" ||
    typeof verified.crate !== "string" ||
    typeof verified.runtimeAbi !== "string" ||
    verified.nativeApiVersion !== 4 ||
    typeof verified.nativeSymbol !== "string"
  ) {
    throw new Error("packed native provenance schema identity is invalid");
  }
  assertExactKeys(verified.install, ["downloads", "fallback", "mode"], "schema install policy");
  if (
    verified.install.downloads !== false ||
    verified.install.fallback !== false ||
    verified.install.mode !== "packaged-artifact"
  ) {
    throw new Error("packed native provenance schema install policy is invalid");
  }
  const build = assertExactKeys(
    verified.build,
    ["producer", "profiles", "cargo", "windowsMsvc", "darwinApple", "cargoJobs", "cargoArgs"],
    "schema build policy",
  );
  if (
    typeof build.producer !== "string" ||
    !Array.isArray(build.profiles) ||
    build.profiles.length === 0
  ) {
    throw new Error("packed native provenance schema build policy is invalid");
  }
  const cargoJobs = assertExactKeys(
    build.cargoJobs,
    ["minimum", "maximum"],
    "schema Cargo jobs policy",
  );
  if (
    !Number.isSafeInteger(cargoJobs.minimum) ||
    !Number.isSafeInteger(cargoJobs.maximum) ||
    cargoJobs.minimum !== 1 ||
    cargoJobs.maximum !== 4
  ) {
    throw new Error("packed native provenance schema Cargo jobs policy is invalid");
  }
  const cargo = assertExactKeys(
    build.cargo,
    ["offline", "source", "gnuTargetConfigurations", "targetConfigurations"],
    "schema Cargo policy",
  );
  if (cargo.offline !== false || cargo.source !== "crates.io" || !Array.isArray(build.cargoArgs)) {
    throw new Error("packed native provenance schema Cargo policy is invalid");
  }
  const darwinApple = assertExactKeys(
    build.darwinApple,
    ["sdk", "requiredFiles", "signatureFiles"],
    "schema Darwin Apple policy",
  );
  if (canonicalJson(darwinApple) !== canonicalJson(DARWIN_APPLE_POLICY)) {
    throw new Error("packed native provenance schema Darwin Apple policy is invalid");
  }
  assertPackagedGnuProducers(cargo, assertExactKeys, assertSafeRelativePathValue);
  const targetConfigurations = assertExactKeys(
    cargo.targetConfigurations,
    ["aarch64-unknown-linux-musl", "x86_64-unknown-linux-musl"],
    "schema Cargo target configurations",
  );
  for (const [target, configuration] of Object.entries(targetConfigurations)) {
    const expectedProducer = MUSL_PRODUCER_IDENTITIES[target];
    const targetConfiguration = assertExactKeys(
      configuration,
      ["rustflags", "producer", "dynamicDependencies"],
      `schema Cargo target configuration ${target}`,
    );
    const producer = assertExactKeys(
      targetConfiguration.producer,
      ["image", "sourceRoot", "closureSha256", "gccVersion", "driver", "requiredPaths"],
      `schema Cargo target producer ${target}`,
    );
    const gccRoot = `lib/gcc/${target}/12.4.0`;
    const expectedPaths = [
      `bin/${target}-gcc`,
      `bin/${target}-ld`,
      `libexec/gcc/${target}/12.4.0/collect2`,
      `${gccRoot}/crtbeginS.o`,
      `${gccRoot}/crtendS.o`,
      `${target}/lib/crti.o`,
      `${target}/lib/crtn.o`,
      `${target}/lib/libc.so`,
      `${target}/lib/libgcc_s.so.1`,
    ];
    if (
      JSON.stringify(targetConfiguration.rustflags) !==
        JSON.stringify(["-C", "target-feature=-crt-static"]) ||
      JSON.stringify(targetConfiguration.dynamicDependencies) !==
        JSON.stringify(["libgcc_s.so.1", "libc.so"]) ||
      producer.image !== expectedProducer.image ||
      producer.sourceRoot !== "/usr/local/musl" ||
      producer.closureSha256 !== expectedProducer.closureSha256 ||
      producer.gccVersion !== "12.4.0" ||
      producer.driver !== `bin/${target}-gcc` ||
      JSON.stringify(producer.requiredPaths) !== JSON.stringify(expectedPaths)
    ) {
      throw new Error(`packed native provenance schema Cargo target ${target} is invalid`);
    }
  }
  assertPackagedWindowsMsvc(build, assertExactKeys, canonicalJson);
  if (
    !isRecord(verified.producerToolchains) ||
    Object.values(verified.producerToolchains).some((toolchain) => !isRecord(toolchain))
  ) {
    throw new Error("packed native provenance producer toolchains are invalid");
  }
  const fields = assertExactKeys(verified.fields, SCHEMA_FIELDS, "schema fields");
  for (const field of SCHEMA_FIELDS) {
    if (!Array.isArray(fields[field]) || fields[field].some((value) => typeof value !== "string")) {
      throw new Error(`packed native provenance schema field ${field} is invalid`);
    }
  }
  const paths = assertExactKeys(verified.paths, SCHEMA_PATHS, "schema paths");
  for (const path of SCHEMA_PATHS) {
    const value = paths[path];
    if (typeof value !== "string" && !Array.isArray(value) && !isRecord(value)) {
      throw new Error(`packed native provenance schema path ${path} is invalid`);
    }
    assertSafeRelativePathValue(value, `schema path ${path}`);
  }
  if (
    paths.attestationSource.config !== PACKAGED_CONFIG_SOURCE_PATH ||
    paths.provenanceSource.config !== PACKAGED_CONFIG_SOURCE_PATH ||
    paths.buildRecords.manifest !== "dist/native/manifest.json" ||
    paths.buildRecords.checksums !== "dist/native/checksums.json" ||
    paths.buildRecords.provenance !== "dist/native/provenance.json" ||
    paths.compatibilityAttestation !== "dist/native/provenance-attestation.json" ||
    paths.artifactChecksumSuffix !== ".sha256" ||
    canonicalJson(paths.provenanceNoticeFiles) !==
      canonicalJson(["LICENSE", "THIRD-PARTY-NOTICES"]) ||
    canonicalJson(paths.attestationNoticeFiles) !== canonicalJson(["THIRD-PARTY-NOTICES"]) ||
    !paths.nativeBuildInputFileRoots.includes(PACKAGED_SCHEMA_SOURCE_PATH)
  ) {
    throw new Error("packed native provenance schema paths are not canonical");
  }
  return verified;
}
