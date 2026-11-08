import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { assertTailwindCompatibilityContract } from "./tailwind-compatibility-contract.mjs";
import { assertTailwindPropertyOrderContract } from "./generate-tailwind-property-order.mjs";

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const REVISION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const EXTENSION_IDENTIFIER_PATTERN = /^[A-Za-z_$][\w$]*$/u;
const MAX_EXTENSION_SOURCE_BYTES = 64 * 1024;
const CORE_SPEC_MANIFEST = "spec/sytui/manifest.json";
const CORE_SPEC_LEDGER = "spec/sytui/revision-ledger.json";
const NATIVE_SPEC_MANIFEST = "spec/sytui/native-slice-manifest.json";
const NATIVE_SPEC_LEDGER = "spec/sytui/native-revision-ledger.json";
const CHILD_VT_SURFACE_SPEC_MANIFEST = "spec/sytui/child-vt-surface-manifest.json";
const CHILD_VT_SURFACE_CONTRACT_ID = "sytui.child.vt.surface";
const CHILD_VT_SURFACE_REVISION = "0.1";
const CHILD_VT_SURFACE_REVISION_HISTORY = Object.freeze([
  Object.freeze({
    contractId: CHILD_VT_SURFACE_CONTRACT_ID,
    revision: CHILD_VT_SURFACE_REVISION,
    manifest: CHILD_VT_SURFACE_SPEC_MANIFEST,
    manifestDigest: "3f152316acef167ef7acd114174eff1b69df358e27347b2b5bb2a3c34c8ce724",
  }),
]);
const EXTENSION_API_SOURCE = "packages/sytui-extension-sdk/src/extension-api.ts";
const RELEASE_EXTENSION_API = Object.freeze({
  version: "0.4",
  range: ">=0.4 <0.5",
});
const CORE_REVISION_HISTORY = Object.freeze([
  Object.freeze({
    revision: "0.1",
    manifest: "spec/sytui/manifest-0.1.json",
    manifestDigest: "504ed6de350899c39dde810f39db692282908657e16ed00867cb5a8beafc1055",
  }),
  Object.freeze({
    revision: "0.2",
    manifest: "spec/sytui/manifest-0.2.json",
    manifestDigest: "6492c7d6abcf11ed3b6d61c8276e69dd7be0d35092e6d458a1f4190737268031",
  }),
  Object.freeze({
    revision: "0.3",
    manifest: "spec/sytui/manifest-0.3.json",
    manifestDigest: "54b3a5d705fa58c3fcaef44e1cfefa41b4f0c28506f6fd3041b3232d7c42bf91",
  }),
  Object.freeze({
    revision: "0.4",
    manifest: "spec/sytui/manifest-0.4.json",
    manifestDigest: "87741508fa9f2e3ed4c759bafc1366e3afe6e5235ba8f262ef3c1f33c38f8781",
  }),
  Object.freeze({
    revision: "0.5",
    manifest: "spec/sytui/manifest-0.5.json",
    manifestDigest: "0ca647f42afe31414b122876c37c8d1cc849905957baa7eb980d2d4211c74acb",
  }),
  Object.freeze({
    revision: "0.6",
    manifest: "spec/sytui/manifest-0.6.json",
    manifestDigest: "279b09fcb891039cc4c74096941242fe97f88673d81a8b4c3557982b4021bb89",
  }),
  Object.freeze({
    revision: "0.7",
    manifest: "spec/sytui/manifest-0.7.json",
    manifestDigest: "32159b17ba8efb0337794f9305eb4f83b0c4fa4393b3aa87eb8dc0eab987c7b0",
  }),
  Object.freeze({
    revision: "0.8",
    manifest: "spec/sytui/manifest-0.8.json",
    manifestDigest: "ce03953d55e5a3e270c256e9cba84a335c4c6f4f43ea8bac6b1b233d7af4ce01",
  }),
  Object.freeze({
    revision: "0.9",
    manifest: "spec/sytui/manifest-0.9.json",
    manifestDigest: "e2865871bb376847b249d207da7b29bdadbd1c8c13a68a9d1b3aacb7e2e8125a",
  }),
  Object.freeze({
    revision: "0.10",
    manifest: "spec/sytui/manifest-0.10.json",
    manifestDigest: "6d96460cf3d999def037c9830a843b5bec93a5f5c3d0eb963ccc08f07aea0767",
  }),
  Object.freeze({
    revision: "0.11",
    manifest: "spec/sytui/manifest-0.11.json",
    manifestDigest: "465ed3d9077c40e4af5e7af336927b901b75d8b873ad7f9ca4b7528f43245287",
  }),
  Object.freeze({
    revision: "0.12",
    manifest: "spec/sytui/manifest-0.12.json",
    manifestDigest: "180d3d02870cfebcb4144eb1a42aa0df2ad52f53be1475f6f6c847ba4382cbe9",
  }),
  Object.freeze({
    revision: "0.13",
    manifest: CORE_SPEC_MANIFEST,
    manifestDigest: "e9615dc63f892e6c0d784b329dd3f0cfeacf438b76d2fda4dc878848db786702",
  }),
]);
const NATIVE_REVISION_HISTORY = Object.freeze([
  Object.freeze({
    contractId: "sytui.native.slice",
    revision: "0.1",
    specRevision: "0.8",
    protocolRevision: Object.freeze({ major: 0, minor: 1 }),
    manifest: "spec/sytui/native-slice-manifest-0.1.json",
    manifestDigest: "8751681cfbd07190a659426a880f5fc7c3094357804525837fdba821e4f87ef7",
  }),
  Object.freeze({
    contractId: "sytui.native.slice",
    revision: "0.2",
    specRevision: "0.9",
    protocolRevision: Object.freeze({ major: 0, minor: 1 }),
    manifest: "spec/sytui/native-slice-manifest-0.2.json",
    manifestDigest: "18ecdf9d116e47e03ae58dabbab3e29e894dfd17d960c0cabf1de1767382b579",
  }),
  Object.freeze({
    contractId: "sytui.native.slice",
    revision: "0.3",
    specRevision: "0.10",
    protocolRevision: Object.freeze({ major: 0, minor: 2 }),
    manifest: "spec/sytui/native-slice-manifest-0.3.json",
    manifestDigest: "12e41ad650a09f7bb10c1c5ec3070993469910b96589d3fadfd894e0ed73a0ce",
  }),
  Object.freeze({
    contractId: "sytui.native.slice",
    revision: "0.4",
    specRevision: "0.10",
    protocolRevision: Object.freeze({ major: 0, minor: 3 }),
    manifest: "spec/sytui/native-slice-manifest-0.4.json",
    manifestDigest: "8ad4d0d47d0d8e6956725e3cbf29c2f97fc40fd5ce2e96734670759d7e4d6f6d",
  }),
  Object.freeze({
    contractId: "sytui.native.slice",
    revision: "0.5",
    specRevision: "0.10",
    protocolRevision: Object.freeze({ major: 0, minor: 4 }),
    manifest: "spec/sytui/native-slice-manifest-0.5.json",
    manifestDigest: "366a8830abf40b43ce534a0a7ca3fe150344df2df4f0a501898c6ff6584ef809",
  }),
  Object.freeze({
    contractId: "sytui.native.slice",
    revision: "0.6",
    specRevision: "0.11",
    protocolRevision: Object.freeze({ major: 0, minor: 5 }),
    manifest: "spec/sytui/native-slice-manifest-0.6.json",
    manifestDigest: "2d73cc7216904a0b2197353e8a8395e3c1d68b226babad05be9d8132d2fe3d45",
  }),
  Object.freeze({
    contractId: "sytui.native.slice",
    revision: "0.7",
    specRevision: "0.12",
    protocolRevision: Object.freeze({ major: 0, minor: 5 }),
    manifest: "spec/sytui/native-slice-manifest-0.7.json",
    manifestDigest: "efbe5da6738de092851c1850fe6f16eaa7405964e034bab619621e3a0df75de4",
  }),
  Object.freeze({
    contractId: "sytui.native.slice",
    revision: "0.8",
    specRevision: "0.12",
    protocolRevision: Object.freeze({ major: 0, minor: 5 }),
    manifest: "spec/sytui/native-slice-manifest-0.8.json",
    manifestDigest: "0a7fdea5e2a601513cbdd2d14d7a444daece95f379e9b1219e96560d0a3f3a07",
  }),
  Object.freeze({
    contractId: "sytui.native.slice",
    revision: "0.9",
    specRevision: "0.12",
    protocolRevision: Object.freeze({ major: 0, minor: 5 }),
    manifest: "spec/sytui/native-slice-manifest-0.9.json",
    manifestDigest: "93c2d670ba27bbc9c4c204829c5b0519cc81fc86a6ec4f3a19b57268bbefcd48",
  }),
  Object.freeze({
    contractId: "sytui.native.slice",
    revision: "0.10",
    specRevision: "0.12",
    protocolRevision: Object.freeze({ major: 0, minor: 5 }),
    manifest: "spec/sytui/native-slice-manifest-0.10.json",
    manifestDigest: "ca4ae40e493ab6f836dd46fa01333fe429873e40245ac8c425be8680169d04a3",
  }),
  Object.freeze({
    contractId: "sytui.native.slice",
    revision: "0.11",
    specRevision: "0.12",
    protocolRevision: Object.freeze({ major: 0, minor: 5 }),
    manifest: "spec/sytui/native-slice-manifest-0.11.json",
    manifestDigest: "f2ebe1e8a2d895895ecaa14262a518d77232d9ea17a2ffb8dd04fff70fed74d6",
  }),
  Object.freeze({
    contractId: "sytui.native.slice",
    revision: "0.12",
    specRevision: "0.12",
    protocolRevision: Object.freeze({ major: 0, minor: 6 }),
    manifest: "spec/sytui/native-slice-manifest-0.12.json",
    manifestDigest: "9c0426b88f3356a15c35e562904c6ad136bee3e3d8c4496521dce3209d0a3fef",
  }),
  Object.freeze({
    contractId: "sytui.native.slice",
    revision: "0.13",
    specRevision: "0.12",
    protocolRevision: Object.freeze({ major: 0, minor: 7 }),
    manifest: "spec/sytui/native-slice-manifest-0.13.json",
    manifestDigest: "9c0cae42694d4e7a69db3060ec247e9027aea802851b722f963388c5ce492b55",
  }),
  Object.freeze({
    contractId: "sytui.native.slice",
    revision: "0.14",
    specRevision: "0.12",
    protocolRevision: Object.freeze({ major: 0, minor: 7 }),
    manifest: "spec/sytui/native-slice-manifest-0.14.json",
    manifestDigest: "5116fb247859d5f2efcd84de9a6862957185619ac59df4ac2f244f785fcbb433",
  }),
  Object.freeze({
    contractId: "sytui.native.slice",
    revision: "0.15",
    specRevision: "0.13",
    protocolRevision: Object.freeze({ major: 0, minor: 7 }),
    manifest: NATIVE_SPEC_MANIFEST,
    manifestDigest: "bd7b63fc2e155213ff849a9117209da269ebaec1c221e84f335d9b4113eaf646",
  }),
]);
const CORE_MANIFEST_KEYS = Object.freeze([
  "artifactDigests",
  "compatibilityAxes",
  "contractId",
  "hashAlgorithm",
  "manifestDigest",
  "optionalFeatures",
  "requiredFeatures",
  "revision",
  "revisions",
  "schemaHashes",
  "semanticHash",
  "vectorSetDigest",
]);
const NATIVE_MANIFEST_KEYS = Object.freeze([
  "contractId",
  "revision",
  "hashAlgorithm",
  "specRevision",
  "protocolRevision",
  "mutationMagic",
  "eventMagic",
  "mutationTags",
  "eventTags",
  "limits",
  "inputDeadlineContract",
  "presentationContract",
  "richStyleContract",
  "authoringContract",
  "vectors",
  "fuzzSeeds",
  "manifestDigest",
]);
const CORE_LEDGER_ENTRY_KEYS = Object.freeze(["contractId", "revision", "manifestDigest"]);
const NATIVE_LEDGER_ENTRY_KEYS = Object.freeze([
  "contractId",
  "revision",
  "specRevision",
  "protocolRevision",
  "manifestDigest",
]);
const CHILD_VT_SURFACE_MANIFEST_KEYS = Object.freeze([
  "cellSurfaceProjection",
  "contractId",
  "errorCodes",
  "hashAlgorithm",
  "limits",
  "revision",
  "manifestDigest",
]);
const CHILD_VT_SURFACE_PROJECTION_KEYS = Object.freeze(["arithmeticOverflow", "invalidRegion"]);
const CHILD_VT_SURFACE_ERROR_KEYS = Object.freeze(["code", "kind"]);
const CHILD_VT_SURFACE_LIMIT_KEYS = Object.freeze([
  "defaultInputBytes",
  "defaultRegionCells",
  "maxInputBytes",
  "maxRegionCells",
]);
const CHILD_VT_SURFACE_ERROR_CODE_PATTERN = /^child_vt_surface\.[a-z0-9_]+$/u;
const CHILD_VT_SURFACE_ERROR_KIND_PATTERN = /^[a-z][A-Za-z0-9]*$/u;
const CHILD_VT_SURFACE_ERROR_COUNT = 8;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJson(path, label, root) {
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (error) {
    throw new Error(`release ${label} is missing: ${relative(root, path)}`, { cause: error });
  }
  if (metadata.isSymbolicLink() || !metadata.isFile() || metadata.size === 0) {
    throw new Error(`release ${label} is not a regular file: ${relative(root, path)}`);
  }
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`release ${label} is not valid JSON: ${relative(root, path)}`, {
      cause: error,
    });
  }
}

function canonicalJson(value) {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).toSorted();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  throw new Error("release contract manifest contains a non-JSON value");
}

function manifestDigest(manifest) {
  if (!isRecord(manifest) || typeof manifest.manifestDigest !== "string") {
    throw new Error("release contract manifest digest is missing");
  }
  const { manifestDigest: _manifestDigest, ...payload } = manifest;
  return createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex");
}

function assertSha256Digest(value, label) {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    throw new Error(`release ${label} is not a sha256 digest`);
  }
}

function assertRevision(value, label) {
  if (typeof value !== "string" || !REVISION_PATTERN.test(value)) {
    throw new Error(`release ${label} revision is invalid`);
  }
}

function assertExactKeys(value, expected, label) {
  if (!isRecord(value)) throw new Error(`release ${label} is malformed`);
  const actual = Object.keys(value).toSorted((left, right) => left.localeCompare(right));
  const keys = [...expected].toSorted((left, right) => left.localeCompare(right));
  if (actual.length !== keys.length || actual.some((key, index) => key !== keys[index])) {
    throw new Error(`release ${label} has unexpected fields`);
  }
}

function assertCoreManifestShape(manifest) {
  assertExactKeys(manifest, CORE_MANIFEST_KEYS, "core manifest");
  if (
    manifest.contractId !== "sytui.core" ||
    manifest.revision !== CORE_REVISION_HISTORY.at(-1)?.revision ||
    manifest.hashAlgorithm !== "sha256"
  ) {
    throw new Error("release core manifest identity is stale");
  }
  assertSha256Digest(manifest.semanticHash, "core manifest semantic hash");
  assertSha256Digest(manifest.vectorSetDigest, "core manifest vector set digest");
  assertSha256Digest(manifest.manifestDigest, "core manifest digest");

  const schemaIds = [
    "sytui.core",
    "events",
    "CellFrame",
    "TerminalTransaction",
    "accessibility",
    "scenarios",
    "traces",
  ];
  assertExactKeys(manifest.schemaHashes, schemaIds, "core manifest schema hashes");
  for (const contractId of schemaIds) {
    assertSha256Digest(
      manifest.schemaHashes[contractId],
      `core manifest schema hash ${contractId}`,
    );
  }
  for (const field of ["artifactDigests"]) {
    assertExactKeys(
      manifest[field],
      ["canonicalValues", "compatibilityMatrix", "invalidFixtures"],
      `core manifest ${field}`,
    );
    for (const digest of Object.values(manifest[field])) {
      assertSha256Digest(digest, `core manifest ${field}`);
    }
  }
  assertExactKeys(
    manifest.compatibilityAxes,
    ["adapter", "capability", "feature", "package", "profile", "spec"],
    "core manifest compatibility axes",
  );
  if (!Array.isArray(manifest.requiredFeatures) || !Array.isArray(manifest.optionalFeatures)) {
    throw new Error("release core manifest features are malformed");
  }
  for (const features of [manifest.requiredFeatures, manifest.optionalFeatures]) {
    const identifiers = new Set();
    for (const feature of features) {
      assertExactKeys(feature, ["featureId", "revision"], "core manifest feature");
      if (
        typeof feature.featureId !== "string" ||
        identifiers.has(feature.featureId) ||
        typeof feature.revision !== "string"
      ) {
        throw new Error("release core manifest feature is malformed");
      }
      assertRevision(feature.revision, "core manifest feature");
      identifiers.add(feature.featureId);
    }
  }
  if (!Array.isArray(manifest.revisions) || manifest.revisions.length !== schemaIds.length) {
    throw new Error("release core manifest revisions are malformed");
  }
  for (let index = 0; index < manifest.revisions.length; index += 1) {
    const revision = manifest.revisions[index];
    const contractId = schemaIds[index];
    if (revision === undefined || contractId === undefined) {
      throw new Error("release core manifest revisions are malformed");
    }
    assertExactKeys(
      revision,
      ["contractId", "revision", "schemaHash", "semanticHash", "vectorSetDigest"],
      "core manifest revision",
    );
    if (revision.contractId !== contractId || typeof revision.revision !== "string") {
      throw new Error("release core manifest revisions are malformed");
    }
    assertRevision(revision.revision, "core manifest revision");
    assertSha256Digest(revision.schemaHash, "core manifest revision schema hash");
    assertSha256Digest(revision.semanticHash, "core manifest revision semantic hash");
    assertSha256Digest(revision.vectorSetDigest, "core manifest revision vector set digest");
    if (
      revision.schemaHash !== manifest.schemaHashes[contractId] ||
      revision.vectorSetDigest !== manifest.vectorSetDigest ||
      (contractId === "sytui.core" && revision.semanticHash !== manifest.semanticHash)
    ) {
      throw new Error("release core manifest revision hashes are stale");
    }
  }
}

function assertNativeManifestShape(manifest, coreRevision) {
  assertExactKeys(manifest, NATIVE_MANIFEST_KEYS, "native manifest");
  if (
    manifest.contractId !== "sytui.native.slice" ||
    manifest.revision !== NATIVE_REVISION_HISTORY.at(-1)?.revision ||
    manifest.hashAlgorithm !== "sha256" ||
    manifest.specRevision !== coreRevision
  ) {
    throw new Error("release native manifest identity is stale");
  }
  assertSha256Digest(manifest.manifestDigest, "native manifest digest");
  assertExactKeys(manifest.protocolRevision, ["major", "minor"], "native protocol revision");
  const expectedProtocolRevision = NATIVE_REVISION_HISTORY.at(-1)?.protocolRevision;
  if (
    expectedProtocolRevision === undefined ||
    manifest.protocolRevision.major !== expectedProtocolRevision.major ||
    manifest.protocolRevision.minor !== expectedProtocolRevision.minor
  ) {
    throw new Error("release native protocol revision is stale");
  }
}

function assertManifestLedger(root, manifest, ledgerPath, label, history, entryKeys) {
  const ledger = readJson(join(root, ledgerPath), `${label} revision ledger`, root);
  assertExactKeys(
    ledger,
    ["ledgerRevision", "hashAlgorithm", "entries"],
    `${label} revision ledger`,
  );
  if (
    ledger.ledgerRevision !== history.at(-1)?.revision ||
    ledger.hashAlgorithm !== "sha256" ||
    !Array.isArray(ledger.entries) ||
    ledger.entries.length !== history.length
  ) {
    throw new Error(`release ${label} revision ledger is stale`);
  }
  assertRevision(ledger.ledgerRevision, `${label} revision ledger`);
  for (let index = 0; index < history.length; index += 1) {
    const expected = history[index];
    const entry = ledger.entries[index];
    if (expected === undefined || !isRecord(entry)) {
      throw new Error(`release ${label} revision ledger is malformed`);
    }
    assertExactKeys(entry, entryKeys, `${label} revision ledger entry`);
    if (
      entry.contractId !== (expected.contractId ?? manifest.contractId) ||
      entry.revision !== expected.revision ||
      entry.manifestDigest !== expected.manifestDigest ||
      (label === "native" &&
        (entry.specRevision !== expected.specRevision ||
          canonicalJson(entry.protocolRevision) !== canonicalJson(expected.protocolRevision)))
    ) {
      throw new Error(`release ${label} manifest is not in the trusted revision ledger`);
    }
    assertRevision(entry.revision, `${label} revision ledger entry`);
    assertSha256Digest(entry.manifestDigest, `${label} revision ledger entry`);
    if (label === "native") {
      assertRevision(entry.specRevision, `${label} revision ledger entry spec`);
      assertExactKeys(entry.protocolRevision, ["major", "minor"], `${label} protocol revision`);
    }
    const historical = readJson(
      join(root, expected.manifest),
      `${label} historical manifest`,
      root,
    );
    if (
      !isRecord(historical) ||
      historical.contractId !== entry.contractId ||
      historical.revision !== entry.revision ||
      historical.manifestDigest !== entry.manifestDigest ||
      manifestDigest(historical) !== entry.manifestDigest
    ) {
      throw new Error(`release ${label} manifest is not in the trusted revision ledger`);
    }
  }
  const specDirectory = join(root, "spec/sytui");
  const expectedFiles = new Set(history.map((entry) => entry.manifest.split("/").at(-1)));
  const filePrefix = label === "core" ? "manifest" : "native-slice-manifest";
  const actualFiles = readdirSync(specDirectory).filter(
    (name) => name.startsWith(filePrefix) && name.endsWith(".json"),
  );
  const current = history.at(-1);
  const currentAlias =
    current === undefined
      ? undefined
      : `${label === "core" ? "manifest" : "native-slice-manifest"}-${current.revision}.json`;
  const unexpectedFiles = actualFiles.filter((name) => !expectedFiles.has(name));
  if (
    actualFiles.length !== expectedFiles.size + unexpectedFiles.length ||
    unexpectedFiles.length > 1 ||
    unexpectedFiles.some((name) => name !== currentAlias)
  ) {
    throw new Error(`release ${label} revision ledger does not close manifest history`);
  }
  if (unexpectedFiles.length === 1 && currentAlias !== undefined) {
    const aliasPath = join(specDirectory, currentAlias);
    const aliasMetadata = lstatSync(aliasPath);
    if (aliasMetadata.isSymbolicLink() || !aliasMetadata.isFile() || aliasMetadata.size === 0) {
      throw new Error(`release ${label} current manifest alias is not a regular file`);
    }
    if (!readFileSync(aliasPath).equals(readFileSync(join(root, current.manifest)))) {
      throw new Error(`release ${label} current manifest alias is not byte-identical`);
    }
  }
  if (
    manifest.revision !== history.at(-1)?.revision ||
    manifest.manifestDigest !== history.at(-1)?.manifestDigest
  ) {
    throw new Error(`release ${label} manifest is not in the trusted revision ledger`);
  }
}

function canonicalManifest(root, metadataRecord, expectedPath, label, expectedContractId) {
  if (!isRecord(metadataRecord)) throw new Error(`release ${label} metadata is malformed`);
  assertExactKeys(
    metadataRecord,
    label === "core"
      ? ["id", "revision", "manifest", "manifestDigest", "migrationKey"]
      : [
          "id",
          "revision",
          "specRevision",
          "protocolRevision",
          "manifest",
          "manifestDigest",
          "migrationKey",
        ],
    `${label} metadata contract`,
  );
  if (metadataRecord.id !== expectedContractId) {
    throw new Error(`release ${label} metadata identity is stale`);
  }
  if (metadataRecord.manifest !== expectedPath) {
    throw new Error(`release ${label} manifest path is not ${expectedPath}`);
  }
  assertSha256Digest(metadataRecord.manifestDigest, `${label} metadata manifest digest`);
  const manifest = readJson(join(root, expectedPath), `${label} manifest`, root);
  if (!isRecord(manifest)) throw new Error(`release ${label} manifest is malformed`);
  assertSha256Digest(manifest.manifestDigest, `${label} manifest digest`);
  if (manifest.manifestDigest !== metadataRecord.manifestDigest) {
    throw new Error(`release ${label} manifest digest is not in lockstep`);
  }
  if (manifestDigest(manifest) !== manifest.manifestDigest) {
    throw new Error(`release ${label} manifest digest is invalid`);
  }
  if (manifest.contractId !== expectedContractId || manifest.hashAlgorithm !== "sha256") {
    throw new Error(`release ${label} manifest identity is stale`);
  }
  assertRevision(manifest.revision, `${label} manifest`);
  if (label === "core") assertCoreManifestShape(manifest);
  assertManifestLedger(
    root,
    manifest,
    label === "core" ? CORE_SPEC_LEDGER : NATIVE_SPEC_LEDGER,
    label,
    label === "core" ? CORE_REVISION_HISTORY : NATIVE_REVISION_HISTORY,
    label === "core" ? CORE_LEDGER_ENTRY_KEYS : NATIVE_LEDGER_ENTRY_KEYS,
  );
  return manifest;
}

export function assertChildVtSurfaceManifestContract(root, metadataRecord) {
  if (!isRecord(metadataRecord)) {
    throw new Error("release child VT surface metadata is malformed");
  }
  assertExactKeys(
    metadataRecord,
    ["id", "revision", "manifest", "manifestDigest", "migrationKey"],
    "child VT surface metadata contract",
  );
  const trusted = CHILD_VT_SURFACE_REVISION_HISTORY.at(-1);
  if (
    trusted === undefined ||
    metadataRecord.id !== CHILD_VT_SURFACE_CONTRACT_ID ||
    metadataRecord.revision !== trusted.revision ||
    metadataRecord.manifest !== trusted.manifest ||
    metadataRecord.manifestDigest !== trusted.manifestDigest ||
    metadataRecord.migrationKey !== "contract-major-minor"
  ) {
    throw new Error("release child VT surface metadata is not in the trusted revision history");
  }
  assertSha256Digest(metadataRecord.manifestDigest, "child VT surface metadata manifest digest");
  const manifest = readJson(
    join(root, CHILD_VT_SURFACE_SPEC_MANIFEST),
    "child VT surface manifest",
    root,
  );
  assertExactKeys(manifest, CHILD_VT_SURFACE_MANIFEST_KEYS, "child VT surface manifest");
  if (
    manifest.contractId !== CHILD_VT_SURFACE_CONTRACT_ID ||
    manifest.revision !== CHILD_VT_SURFACE_REVISION ||
    manifest.hashAlgorithm !== "sha256"
  ) {
    throw new Error("release child VT surface manifest identity is stale");
  }
  assertSha256Digest(manifest.manifestDigest, "child VT surface manifest digest");
  assertChildVtSurfaceManifestShape(manifest);
  if (manifest.manifestDigest !== metadataRecord.manifestDigest) {
    throw new Error("release child VT surface manifest digest is not in lockstep");
  }
  if (manifestDigest(manifest) !== manifest.manifestDigest) {
    throw new Error("release child VT surface manifest digest is invalid");
  }
  return manifest;
}

function assertChildVtSurfaceManifestShape(manifest) {
  assertExactKeys(
    manifest.cellSurfaceProjection,
    CHILD_VT_SURFACE_PROJECTION_KEYS,
    "child VT surface projection",
  );
  if (
    manifest.cellSurfaceProjection.arithmeticOverflow !== "cell_surface.arithmetic_overflow" ||
    manifest.cellSurfaceProjection.invalidRegion !== "cell_surface.invalid_bounds"
  ) {
    throw new Error("release child VT surface projection is not canonical");
  }
  if (
    !Array.isArray(manifest.errorCodes) ||
    manifest.errorCodes.length !== CHILD_VT_SURFACE_ERROR_COUNT
  ) {
    throw new Error("release child VT surface error codes are malformed");
  }
  const codes = new Set();
  const kinds = new Set();
  for (const entry of manifest.errorCodes) {
    assertExactKeys(entry, CHILD_VT_SURFACE_ERROR_KEYS, "child VT surface error code");
    if (
      typeof entry.code !== "string" ||
      !CHILD_VT_SURFACE_ERROR_CODE_PATTERN.test(entry.code) ||
      codes.has(entry.code) ||
      typeof entry.kind !== "string" ||
      !CHILD_VT_SURFACE_ERROR_KIND_PATTERN.test(entry.kind) ||
      kinds.has(entry.kind)
    ) {
      throw new Error("release child VT surface error codes are not unique");
    }
    codes.add(entry.code);
    kinds.add(entry.kind);
  }
  assertExactKeys(manifest.limits, CHILD_VT_SURFACE_LIMIT_KEYS, "child VT surface limits");
  for (const [name, value] of Object.entries(manifest.limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`release child VT surface limit is invalid: ${name}`);
    }
  }
}

export function assertReleaseSpecContracts(root, metadata) {
  const core = canonicalManifest(root, metadata.contract, CORE_SPEC_MANIFEST, "core", "sytui.core");
  if (metadata.contract.revision !== core.revision) {
    throw new Error("release core manifest revision is not in lockstep");
  }

  const native = canonicalManifest(
    root,
    metadata.nativeContract,
    NATIVE_SPEC_MANIFEST,
    "native",
    "sytui.native.slice",
  );
  assertNativeManifestShape(native, core.revision);
  if (
    metadata.nativeContract.revision !== native.revision ||
    metadata.nativeContract.specRevision !== native.specRevision ||
    canonicalJson(metadata.nativeContract.protocolRevision) !==
      canonicalJson(native.protocolRevision)
  ) {
    throw new Error("release native manifest revision is not in lockstep");
  }
  if (native.specRevision !== core.revision) {
    throw new Error("release native manifest is bound to a different core revision");
  }
  const child = assertChildVtSurfaceManifestContract(root, metadata.childVtSurfaceContract);
  assertTailwindCompatibilityContract(root, metadata);
  assertTailwindPropertyOrderContract(root);
  return Object.freeze({ core, native, child });
}

function extensionApiDeclarations(source) {
  const declarations = new Map();
  const declarationPattern =
    /^\s*export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:(?:(["'])([^"'\\\r\n]+)\2)|([A-Za-z_$][\w$]*))\s*(?:as\s+const\s*)?;\s*$/gmu;
  for (const match of source.matchAll(declarationPattern)) {
    const name = match[1];
    const literal = match[3];
    const alias = match[4];
    if (name === undefined || declarations.has(name)) {
      throw new Error("release extension API declarations are duplicated or malformed");
    }
    if (literal === undefined && alias === undefined) {
      throw new Error("release extension API declarations are malformed");
    }
    declarations.set(name, Object.freeze({ literal, alias }));
  }
  return declarations;
}

function extensionApiConstant(declarations, name, resolving = new Set()) {
  if (!EXTENSION_IDENTIFIER_PATTERN.test(name) || resolving.has(name)) return undefined;
  const declaration = declarations.get(name);
  if (declaration === undefined) return undefined;
  if (declaration.literal !== undefined) return declaration.literal;
  if (declaration.alias === undefined) return undefined;
  resolving.add(name);
  const value = extensionApiConstant(declarations, declaration.alias, resolving);
  resolving.delete(name);
  return value;
}

export function assertExtensionApiContract(root) {
  const path = join(root, EXTENSION_API_SOURCE);
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (error) {
    throw new Error(`release extension API source is missing: ${EXTENSION_API_SOURCE}`, {
      cause: error,
    });
  }
  if (metadata.isSymbolicLink() || !metadata.isFile() || metadata.size === 0) {
    throw new Error(`release extension API source is not a regular file: ${EXTENSION_API_SOURCE}`);
  }
  if (metadata.size > MAX_EXTENSION_SOURCE_BYTES) {
    throw new Error(
      `release extension API source exceeds ${String(MAX_EXTENSION_SOURCE_BYTES)} bytes`,
    );
  }
  const source = readFileSync(path, "utf8");
  const declarations = extensionApiDeclarations(source);
  const values = Object.fromEntries(
    [
      "SYTUI_EXTENSION_API_VERSION",
      "SYTUI_EXTENSION_API_RANGE",
      "EXTENSION_API_VERSION",
      "EXTENSION_API_RANGE",
    ].map((name) => [name, extensionApiConstant(declarations, name)]),
  );
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) throw new Error(`release extension API constant is missing: ${name}`);
  }
  if (
    values.SYTUI_EXTENSION_API_VERSION !== RELEASE_EXTENSION_API.version ||
    values.EXTENSION_API_VERSION !== RELEASE_EXTENSION_API.version ||
    values.SYTUI_EXTENSION_API_RANGE !== RELEASE_EXTENSION_API.range ||
    values.EXTENSION_API_RANGE !== RELEASE_EXTENSION_API.range
  ) {
    throw new Error("release extension API version or range is not canonical");
  }
  const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
  const rangePattern = /^(>=|<=|>|<|=)?(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
  if (!versionPattern.test(values.SYTUI_EXTENSION_API_VERSION)) {
    throw new Error("release extension API version is invalid");
  }
  const terms = values.SYTUI_EXTENSION_API_RANGE.trim().split(/\s+/u);
  if (terms.length < 2 || terms.some((term) => !rangePattern.test(term))) {
    throw new Error("release extension API range is invalid");
  }
}
