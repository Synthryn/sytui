import provenanceSchema from "../native-provenance-schema.json" with { type: "json" };
import { createHash } from "node:crypto";

export const DEFAULT_SCHEMA = provenanceSchema;

export const AGGREGATE_INVARIANT_FIELDS = ["source", "notices", "install"];
export const REPRODUCIBILITY_SEMANTIC_FIELDS = [
  "sourceDateEpoch",
  "incremental",
  "pathRemapPrefix",
];
export const AGGREGATE_FIRST_CELL_FIELDS = [
  "toolchain",
  "reproducibility",
  "glibc",
  "symbol",
  "load",
];
export const AGGREGATE_CELL_RECORD_FIELDS = [
  "cell",
  "target",
  "artifact",
  "attestation",
  "sha256",
  "bytes",
  "available",
];

export function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function compareOrdinal(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function versionParts(value) {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)+$/u.test(value)) return null;
  const parts = value.split(".").map(Number);
  return parts.every((part) => Number.isSafeInteger(part) && part >= 0) ? parts : null;
}

export function compareVersions(left, right) {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function windowsProducerDigest(files) {
  const hash = createHash("sha256");
  for (const file of files) hash.update(`${file.path}\0${file.sha256}\0${String(file.bytes)}\0`);
  return hash.digest("hex");
}

function windowsProducerPaths(configuration) {
  return [
    ...configuration.driverFiles.map((name) => `bin/${name}`),
    ...configuration.msvcLibraries.map((name) => `lib/msvc/${name}`),
    ...configuration.sdkUmLibraries.map((name) => `lib/um/${name}`),
    ...configuration.sdkUcrtLibraries.map((name) => `lib/ucrt/${name}`),
  ].toSorted(compareOrdinal);
}

function darwinProducerDigest(files) {
  const hash = createHash("sha256");
  for (const file of files) hash.update(`${file.path}\0${file.sha256}\0${String(file.bytes)}\0`);
  return hash.digest("hex");
}

function darwinTargetArch(target) {
  if (target === "aarch64-apple-darwin") return "arm64";
  if (target === "x86_64-apple-darwin") return "x64";
  return null;
}

function validCargoBuildArguments({ schema, canonicalJson }, value, target) {
  const expected = [...schema.build.cargoArgs, target];
  if (!Array.isArray(value)) return false;
  if (canonicalJson(value) === canonicalJson(expected)) return true;
  if (
    value.length !== expected.length + 2 ||
    !expected.every((argument, index) => value[index] === argument) ||
    value[expected.length] !== "--jobs"
  ) {
    return false;
  }
  const jobs = value[expected.length + 1];
  if (typeof jobs !== "string" || !/^[1-9][0-9]*$/u.test(jobs)) return false;
  const parsed = Number(jobs);
  return (
    Number.isSafeInteger(parsed) &&
    parsed >= schema.build.cargoJobs.minimum &&
    parsed <= schema.build.cargoJobs.maximum
  );
}

function assertBuildValues(env, build, label) {
  const { schema, NATIVE_CRATE_NAME } = env;
  if (
    typeof build.producer !== "string" ||
    build.producer !== schema.build.producer ||
    typeof build.profile !== "string" ||
    !schema.build.profiles.includes(build.profile) ||
    typeof build.sourceDateEpoch !== "string" ||
    build.sourceDateEpoch === "" ||
    build.incremental !== false ||
    typeof build.target !== "string" ||
    build.target === "" ||
    typeof build.cargoPackage !== "string" ||
    build.cargoPackage !== schema.crate ||
    build.cargoPackage !== NATIVE_CRATE_NAME ||
    !Array.isArray(build.cargoArgs) ||
    build.cargoArgs.length === 0 ||
    build.cargoArgs.some((argument) => typeof argument !== "string" || argument === "") ||
    !validCargoBuildArguments(env, build.cargoArgs, build.target)
  ) {
    throw new Error(`native provenance ${label} values are invalid`);
  }
}

function assertDarwinProducer(env, build, darwinArch, label) {
  const { schema, SHA256_PATTERN, canonicalJson, assertExactKeys, assertDigestRecord } = env;
  const configuration = schema.build.darwinApple;
  const linker = assertExactKeys(
    build.linker,
    schema.fields.darwinProducer,
    `${label} Darwin producer`,
  );
  const xcode = assertExactKeys(
    linker.xcode,
    schema.fields.darwinProducerXcode,
    `${label} Darwin Xcode identity`,
  );
  const sdk = assertExactKeys(
    linker.sdk,
    schema.fields.darwinProducerSdk,
    `${label} Darwin SDK identity`,
  );
  if (
    configuration === undefined ||
    linker.kind !== "apple-clang" ||
    linker.targetArch !== darwinArch ||
    (xcode.kind !== "xcode" && xcode.kind !== "command-line-tools") ||
    typeof xcode.version !== "string" ||
    !/^\d+(?:\.\d+){1,3}$/u.test(xcode.version) ||
    typeof xcode.build !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(xcode.build) ||
    sdk.name !== configuration.sdk ||
    typeof sdk.version !== "string" ||
    !/^\d+(?:\.\d+){1,3}$/u.test(sdk.version) ||
    typeof sdk.build !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(sdk.build) ||
    !Array.isArray(linker.signatures) ||
    linker.signatures.length !== configuration.signatureFiles.length ||
    linker.signatures.some((signature) => {
      const record = assertExactKeys(
        signature,
        schema.fields.darwinProducerSignature,
        `${label} Darwin producer signature`,
      );
      return (
        typeof record.path !== "string" ||
        typeof record.identifier !== "string" ||
        record.identifier === "" ||
        typeof record.teamIdentifier !== "string" ||
        record.teamIdentifier === "" ||
        typeof record.cdhash !== "string" ||
        !/^[a-f0-9]+$/u.test(record.cdhash) ||
        typeof record.authority !== "string" ||
        record.authority === ""
      );
    }) ||
    canonicalJson(linker.signatures.map(({ path }) => path)) !==
      canonicalJson(configuration.signatureFiles) ||
    !Array.isArray(linker.files)
  ) {
    throw new Error(`native provenance ${label} Darwin producer identity is invalid`);
  }
  const files = linker.files.map((file) =>
    assertDigestRecord(file, `${label} Darwin producer file`),
  );
  if (
    canonicalJson(files.map(({ path }) => path)) !== canonicalJson(configuration.requiredFiles) ||
    !SHA256_PATTERN.test(linker.sha256 ?? "") ||
    linker.sha256 !== darwinProducerDigest(files)
  ) {
    throw new Error(`native provenance ${label} Darwin producer files are invalid`);
  }
}

function assertWindowsProducer(env, build, windowsTarget, label) {
  const { schema, SHA256_PATTERN, canonicalJson, assertExactKeys, assertDigestRecord } = env;
  const linker = assertExactKeys(
    build.linker,
    schema.fields.windowsProducer,
    `${label} Windows producer`,
  );
  if (
    linker.kind !== "windows-msvc" ||
    linker.targetArch !== windowsTarget.arch ||
    typeof linker.toolsetVersion !== "string" ||
    !/^\d+(?:\.\d+){2,3}$/u.test(linker.toolsetVersion) ||
    typeof linker.sdkVersion !== "string" ||
    !/^\d+(?:\.\d+){2,3}$/u.test(linker.sdkVersion) ||
    !Array.isArray(linker.signatures) ||
    linker.signatures.length !== schema.build.windowsMsvc.driverFiles.length ||
    linker.signatures.some((signature) => {
      const record = assertExactKeys(
        signature,
        schema.fields.windowsProducerSignature,
        `${label} Windows producer signature`,
      );
      return (
        typeof record.path !== "string" ||
        typeof record.subject !== "string" ||
        record.subject === "" ||
        !SHA256_PATTERN.test(record.signerSha256 ?? "") ||
        !schema.build.windowsMsvc.codeSigning.rootSha256.includes(record.rootSha256)
      );
    }) ||
    canonicalJson(linker.signatures.map(({ path }) => path)) !==
      canonicalJson(
        schema.build.windowsMsvc.driverFiles.map((name) => `bin/${name}`).toSorted(compareOrdinal),
      ) ||
    !Array.isArray(linker.files)
  ) {
    throw new Error(`native provenance ${label} Windows producer identity is invalid`);
  }
  const expectedPaths = windowsProducerPaths(schema.build.windowsMsvc);
  const actualPaths = linker.files.map(
    (file) => assertDigestRecord(file, `${label} Windows producer file`).path,
  );
  if (
    canonicalJson(actualPaths) !== canonicalJson(expectedPaths) ||
    !SHA256_PATTERN.test(linker.sha256 ?? "") ||
    linker.sha256 !== windowsProducerDigest(linker.files)
  ) {
    throw new Error(`native provenance ${label} Windows producer files are invalid`);
  }
}

function assertLinkerIdentity(env, build, label) {
  const { schema, canonicalJson } = env;
  const windowsTarget = schema.build.windowsMsvc?.targets?.[build.target];
  const darwinArch = darwinTargetArch(build.target);
  if (darwinArch !== null) {
    assertDarwinProducer(env, build, darwinArch, label);
  } else if (windowsTarget === undefined) {
    const expectedLinker =
      schema.build.cargo.gnuTargetConfigurations?.[build.target] ??
      schema.build.cargo.targetConfigurations?.[build.target] ??
      null;
    if (canonicalJson(build.linker) !== canonicalJson(expectedLinker)) {
      throw new Error(`native provenance ${label} linker identity is invalid`);
    }
  } else {
    assertWindowsProducer(env, build, windowsTarget, label);
  }
}

function assertProducerToolchain(env, build, label) {
  const { schema, SHA256_PATTERN, canonicalJson, assertExactKeys } = env;
  const toolchain = assertExactKeys(
    build.toolchain,
    schema.fields.producerToolchain,
    `${label} producer toolchain`,
  );
  const expectedToolchain = schema.producerToolchains?.[build.target];
  if (
    typeof toolchain.channel !== "string" ||
    toolchain.channel === "" ||
    typeof toolchain.host !== "string" ||
    toolchain.host === "" ||
    toolchain.target !== build.target ||
    !SHA256_PATTERN.test(toolchain.cargoSha256 ?? "") ||
    !SHA256_PATTERN.test(toolchain.rustcSha256 ?? "") ||
    toolchain.sysroot !== `${toolchain.channel}-${toolchain.host}` ||
    !SHA256_PATTERN.test(toolchain.toolchainTreeSha256 ?? "") ||
    !SHA256_PATTERN.test(toolchain.targetRustStdTreeSha256 ?? "") ||
    canonicalJson(toolchain) !== canonicalJson(expectedToolchain)
  ) {
    throw new Error(`native provenance ${label} producer toolchain is invalid`);
  }
}

export function createBuildInputValidator(context) {
  const env = {
    schema: context.provenanceSchema ?? DEFAULT_SCHEMA,
    NATIVE_CRATE_NAME: context.nativeCrateName,
    SHA256_PATTERN: context.sha256Pattern,
    canonicalJson: context.canonicalJson,
    assertExactKeys: context.assertExactKeys,
    assertDigestRecord: context.assertDigestRecord,
  };
  return function assertNativeBuildInputsShape(value, label) {
    const { schema, canonicalJson, assertExactKeys } = env;
    const build = assertExactKeys(value, schema.fields.buildInputs, label);
    assertBuildValues(env, build, label);
    const cargo = assertExactKeys(build.cargo, Object.keys(schema.build.cargo), `${label} cargo`);
    if (canonicalJson(cargo) !== canonicalJson(schema.build.cargo)) {
      throw new Error(`native provenance ${label} cargo source is invalid`);
    }
    assertLinkerIdentity(env, build, label);
    assertProducerToolchain(env, build, label);
    return build;
  };
}
