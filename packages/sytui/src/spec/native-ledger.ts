import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  safeContractValue,
  type ContractResult,
} from "./errors.ts";
import { normalizeJsonValue, serializeCanonicalJson, type JsonValue } from "./json.ts";
import { isSha256Digest, sha256Text } from "./manifest.ts";
import {
  NATIVE_WIRE_COMPATIBILITY_VECTORS,
  NATIVE_WIRE_CONTRACT_ID,
  NATIVE_WIRE_EVENT_TAGS,
  NATIVE_WIRE_FUZZ_SEEDS,
  NATIVE_WIRE_LIMITS,
  NATIVE_WIRE_MANIFEST_DIGEST,
  NATIVE_WIRE_EVENT_MAGIC_HEX,
  NATIVE_WIRE_MUTATION_TAGS,
  NATIVE_WIRE_MUTATION_MAGIC_HEX,
  NATIVE_WIRE_PROTOCOL_REVISION,
  NATIVE_WIRE_REVISION,
  NATIVE_WIRE_SPEC_REVISION,
} from "./generated/native-wire.ts";

/** The native mutation/event boundary has its own revision identity. */
export const SYTUI_NATIVE_SLICE_CONTRACT_ID = NATIVE_WIRE_CONTRACT_ID;
export const SYTUI_NATIVE_SLICE_REVISION = NATIVE_WIRE_REVISION;
export const SYTUI_NATIVE_SLICE_SPEC_REVISION = NATIVE_WIRE_SPEC_REVISION;
type NativeSliceRevision =
  | "0.1"
  | "0.2"
  | "0.3"
  | "0.4"
  | "0.5"
  | "0.6"
  | "0.7"
  | "0.8"
  | "0.9"
  | "0.10"
  | "0.11"
  | "0.12"
  | "0.13"
  | "0.14"
  | "0.15"
  | "0.16"
  | "0.17"
  | "0.18"
  | "0.19"
  | "0.20"
  | "0.21";
type NativeSliceSpecRevision = "0.8" | "0.9" | "0.10" | "0.11" | "0.12" | "0.13" | "0.14" | "0.15";
export const SYTUI_NATIVE_SLICE_PROTOCOL_REVISION = NATIVE_WIRE_PROTOCOL_REVISION;

interface NativeSliceProtocolRevision extends Readonly<Record<string, JsonValue>> {
  readonly major: 0;
  readonly minor: 1 | 2 | 3 | 4 | 5 | 6 | 7;
}

interface NativeSliceMutationTags extends Readonly<Record<string, JsonValue>> {
  readonly createRoot: 1;
  readonly createView: 2;
  readonly createText: 3;
  readonly setText: 4;
  readonly append: 5;
  readonly callbackToken: 6;
  readonly commit: 7;
  readonly remove: 8;
  readonly delete: 9;
  readonly insertBefore: 10;
  readonly setProperty: 11;
  readonly removeProperty: 12;
  readonly setStyle: 13;
  readonly removeStyle: 14;
  readonly insertText: 15;
  readonly deleteText: 16;
  readonly setStyleParameter: 17;
  readonly setStyleClasses: 18;
  readonly setCustomPaint: 19;
  readonly setStyleAuthoring: 20;
  readonly setStyleAuthoringTheme: 21;
  readonly registerPrograms: 22;
  readonly attachPrograms: 23;
  readonly retirePrograms: 24;
  readonly setThemeScope: 25;
  readonly removeThemeScope: 26;
}

interface NativeSliceEventTags extends Readonly<Record<string, JsonValue>> {
  readonly key: 1;
  readonly pointer: 2;
  readonly resize: 3;
  readonly focus: 4;
  readonly command: 5;
  readonly diagnostic: 6;
  readonly lifecycle: 7;
}

interface NativeSliceLimits extends Readonly<Record<string, JsonValue>> {
  readonly maxBatchBytes: 3_145_728;
  readonly maxRecords: 4_096;
  readonly maxTextBytes: 65_536;
  readonly maxMediaBytes: 1_048_576;
  readonly maxMediaBatchBytes: 2_097_152;
  readonly maxEventBytes: 262_144;
  readonly maxDiagnosticBytes: 16_384;
  readonly maxPendingCommits: 256;
}

interface NativeSliceVector extends Readonly<Record<string, JsonValue>> {
  readonly id:
    | "mutation-commit"
    | "event-resize"
    | "mutation-style-parameter"
    | "mutation-style-classes"
    | "mutation-custom-paint"
    | "event-key-super-hyper"
    | "mutation-gradient"
    | "mutation-gradient-none"
    | "mutation-shadow"
    | "mutation-shadow-none"
    | "mutation-parameter-ansi16"
    | "mutation-parameter-ansi256"
    | "mutation-style-authoring"
    | "mutation-style-authoring-none"
    | "mutation-style-authoring-theme"
    | "mutation-style-authoring-theme-none";
  readonly hex: string;
}

export interface NativeSliceManifest extends Readonly<Record<string, JsonValue>> {
  readonly contractId: typeof SYTUI_NATIVE_SLICE_CONTRACT_ID;
  readonly revision: NativeSliceRevision;
  readonly hashAlgorithm: "sha256";
  readonly specRevision: NativeSliceSpecRevision;
  readonly protocolRevision: NativeSliceProtocolRevision;
  readonly mutationMagic: "5359544d";
  readonly eventMagic: "53595445";
  readonly mutationTags: NativeSliceMutationTags;
  readonly eventTags: NativeSliceEventTags;
  readonly limits: NativeSliceLimits;
  readonly inputDeadlineContract: JsonValue;
  readonly presentationContract: JsonValue;
  readonly richStyleContract: JsonValue;
  readonly authoringContract: JsonValue;
  readonly programContract: JsonValue;
  readonly deltaContract: JsonValue;
  readonly vectors: readonly NativeSliceVector[];
  readonly fuzzSeeds: readonly [
    "mutation-commit",
    "event-resize",
    "operation-sequence-0",
    "wake-close-0",
    "style-parameter-update",
    "custom-paint-update",
  ];
  readonly manifestDigest: string;
}

interface NativeSliceRevisionLedgerEntry {
  readonly contractId: typeof SYTUI_NATIVE_SLICE_CONTRACT_ID;
  readonly revision: NativeSliceRevision;
  readonly specRevision: NativeSliceSpecRevision;
  readonly protocolRevision: NativeSliceProtocolRevision;
  readonly manifestDigest: string;
}

export interface NativeSliceRevisionLedger {
  readonly ledgerRevision: typeof SYTUI_NATIVE_SLICE_REVISION;
  readonly hashAlgorithm: "sha256";
  readonly entries: readonly NativeSliceRevisionLedgerEntry[];
}

export const TRUSTED_NATIVE_SLICE_REVISION_LEDGER: NativeSliceRevisionLedger = Object.freeze({
  ledgerRevision: SYTUI_NATIVE_SLICE_REVISION,
  hashAlgorithm: "sha256",
  entries: Object.freeze([
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.1",
      specRevision: "0.8",
      protocolRevision: Object.freeze({ major: 0, minor: 1 }),
      manifestDigest: "8751681cfbd07190a659426a880f5fc7c3094357804525837fdba821e4f87ef7",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.2",
      specRevision: "0.9",
      protocolRevision: Object.freeze({ major: 0, minor: 1 }),
      manifestDigest: "18ecdf9d116e47e03ae58dabbab3e29e894dfd17d960c0cabf1de1767382b579",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.3",
      specRevision: "0.10",
      protocolRevision: Object.freeze({ major: 0, minor: 2 }),
      manifestDigest: "12e41ad650a09f7bb10c1c5ec3070993469910b96589d3fadfd894e0ed73a0ce",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.4",
      specRevision: "0.10",
      protocolRevision: Object.freeze({ major: 0, minor: 3 }),
      manifestDigest: "8ad4d0d47d0d8e6956725e3cbf29c2f97fc40fd5ce2e96734670759d7e4d6f6d",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.5",
      specRevision: "0.10",
      protocolRevision: Object.freeze({ major: 0, minor: 4 }),
      manifestDigest: "366a8830abf40b43ce534a0a7ca3fe150344df2df4f0a501898c6ff6584ef809",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.6",
      specRevision: "0.11",
      protocolRevision: Object.freeze({ major: 0, minor: 5 }),
      manifestDigest: "2d73cc7216904a0b2197353e8a8395e3c1d68b226babad05be9d8132d2fe3d45",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.7",
      specRevision: "0.12",
      protocolRevision: Object.freeze({ major: 0, minor: 5 }),
      manifestDigest: "efbe5da6738de092851c1850fe6f16eaa7405964e034bab619621e3a0df75de4",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.8",
      specRevision: "0.12",
      protocolRevision: Object.freeze({ major: 0, minor: 5 }),
      manifestDigest: "0a7fdea5e2a601513cbdd2d14d7a444daece95f379e9b1219e96560d0a3f3a07",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.9",
      specRevision: "0.12",
      protocolRevision: Object.freeze({ major: 0, minor: 5 }),
      manifestDigest: "93c2d670ba27bbc9c4c204829c5b0519cc81fc86a6ec4f3a19b57268bbefcd48",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.10",
      specRevision: "0.12",
      protocolRevision: Object.freeze({ major: 0, minor: 5 }),
      manifestDigest: "ca4ae40e493ab6f836dd46fa01333fe429873e40245ac8c425be8680169d04a3",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.11",
      specRevision: "0.12",
      protocolRevision: Object.freeze({ major: 0, minor: 5 }),
      manifestDigest: "f2ebe1e8a2d895895ecaa14262a518d77232d9ea17a2ffb8dd04fff70fed74d6",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.12",
      specRevision: "0.12",
      protocolRevision: Object.freeze({ major: 0, minor: 6 }),
      manifestDigest: "9c0426b88f3356a15c35e562904c6ad136bee3e3d8c4496521dce3209d0a3fef",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.13",
      specRevision: "0.12",
      protocolRevision: Object.freeze({ major: 0, minor: 7 }),
      manifestDigest: "9c0cae42694d4e7a69db3060ec247e9027aea802851b722f963388c5ce492b55",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.14",
      specRevision: "0.12",
      protocolRevision: Object.freeze({ major: 0, minor: 7 }),
      manifestDigest: "5116fb247859d5f2efcd84de9a6862957185619ac59df4ac2f244f785fcbb433",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.15",
      specRevision: "0.13",
      protocolRevision: Object.freeze({ major: 0, minor: 7 }),
      manifestDigest: "bd7b63fc2e155213ff849a9117209da269ebaec1c221e84f335d9b4113eaf646",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.16",
      specRevision: "0.13",
      protocolRevision: Object.freeze({ major: 0, minor: 7 }),
      manifestDigest: "c20fb98f46436e95677e0fd22c43a14e87d6c02adfe9c507042487bc4f69500a",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.17",
      specRevision: "0.13",
      protocolRevision: Object.freeze({ major: 0, minor: 7 }),
      manifestDigest: "52249210fd8ff3be165eb3d15fc6788f8232412addc4f3c36d2723ac20a619fa",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.18",
      specRevision: "0.14",
      protocolRevision: Object.freeze({ major: 0, minor: 7 }),
      manifestDigest: "4ee00e21a43143ca94f9253d04006fd0e8cf2eb87e03bee1da8a93b8d93843b7",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.19",
      specRevision: "0.15",
      protocolRevision: Object.freeze({ major: 0, minor: 7 }),
      manifestDigest: "31552b335a0b157690ec11d307e0562a1230938bbb667d3da15546e441ef49ab",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: "0.20",
      specRevision: "0.15",
      protocolRevision: Object.freeze({ major: 0, minor: 7 }),
      manifestDigest: "fd86e1abf311ec23313899a9e36a4229291a3f5f485fa66f1d4f05576056dcd5",
    }),
    Object.freeze({
      contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
      revision: SYTUI_NATIVE_SLICE_REVISION,
      specRevision: SYTUI_NATIVE_SLICE_SPEC_REVISION,
      protocolRevision: SYTUI_NATIVE_SLICE_PROTOCOL_REVISION,
      manifestDigest: "e10d3f68201d98ca7cb3a75656bbd55a00f32ab9174e58d9aadec11cd7bbd01b",
    }),
  ]),
});

const MANIFEST_KEYS = Object.freeze([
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
  "vectors",
  "fuzzSeeds",
  "inputDeadlineContract",
  "presentationContract",
  "richStyleContract",
  "authoringContract",
  "programContract",
  "deltaContract",
  "manifestDigest",
]);
const PROTOCOL_REVISION_KEYS = Object.freeze(["major", "minor"]);
const MUTATION_TAG_KEYS = Object.freeze([
  "createRoot",
  "createView",
  "createText",
  "setText",
  "append",
  "callbackToken",
  "commit",
  "remove",
  "delete",
  "insertBefore",
  "setProperty",
  "removeProperty",
  "setStyle",
  "removeStyle",
  "insertText",
  "deleteText",
  "setStyleParameter",
  "setStyleClasses",
  "setCustomPaint",
  "setStyleAuthoring",
  "setStyleAuthoringTheme",
  "registerPrograms",
  "attachPrograms",
  "retirePrograms",
  "setThemeScope",
  "removeThemeScope",
]);
const EVENT_TAG_KEYS = Object.freeze([
  "key",
  "pointer",
  "resize",
  "focus",
  "command",
  "diagnostic",
  "lifecycle",
]);
const LIMIT_KEYS = Object.freeze([
  "maxBatchBytes",
  "maxRecords",
  "maxTextBytes",
  "maxMediaBytes",
  "maxMediaBatchBytes",
  "maxEventBytes",
  "maxDiagnosticBytes",
  "maxPendingCommits",
]);
const VECTOR_KEYS = Object.freeze(["id", "hex"]);
const EXPECTED_MUTATION_TAGS: NativeSliceMutationTags = NATIVE_WIRE_MUTATION_TAGS;
const EXPECTED_EVENT_TAGS: NativeSliceEventTags = NATIVE_WIRE_EVENT_TAGS;
const EXPECTED_LIMITS: NativeSliceLimits = NATIVE_WIRE_LIMITS;
const EXPECTED_VECTORS: readonly NativeSliceVector[] = NATIVE_WIRE_COMPATIBILITY_VECTORS;
const EXPECTED_FUZZ_SEEDS: NativeSliceManifest["fuzzSeeds"] = NATIVE_WIRE_FUZZ_SEEDS;

/** Verify the checked-in native boundary manifest against its trusted revision. */
export function verifyNativeSliceManifest(value: unknown): ContractResult<NativeSliceManifest> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) return normalized;
  const candidate = normalized.value;
  const context = nativeManifestErrorContext(candidate);
  if (!isJsonObject(candidate) || !hasExactKeys(candidate, MANIFEST_KEYS)) {
    return malformedNativeManifest("the closed native slice manifest", candidate, context);
  }

  if (
    candidate.contractId !== SYTUI_NATIVE_SLICE_CONTRACT_ID ||
    candidate.revision !== SYTUI_NATIVE_SLICE_REVISION ||
    candidate.hashAlgorithm !== "sha256" ||
    candidate.specRevision !== SYTUI_NATIVE_SLICE_SPEC_REVISION ||
    candidate.mutationMagic !== NATIVE_WIRE_MUTATION_MAGIC_HEX ||
    candidate.eventMagic !== NATIVE_WIRE_EVENT_MAGIC_HEX ||
    !isSha256Digest(candidate.manifestDigest)
  ) {
    return malformedNativeManifest(
      "the trusted native slice revision and digest",
      candidate,
      context,
    );
  }

  const protocolRevision = parseProtocolRevision(candidate.protocolRevision);
  const mutationTags = parseMutationTags(candidate.mutationTags);
  const eventTags = parseEventTags(candidate.eventTags);
  const limits = parseLimits(candidate.limits);
  const vectors = parseVectors(candidate.vectors);
  const fuzzSeeds = parseFuzzSeeds(candidate.fuzzSeeds);
  if (
    protocolRevision === null ||
    mutationTags === null ||
    eventTags === null ||
    limits === null ||
    vectors === null ||
    fuzzSeeds === null
  ) {
    return malformedNativeManifest("the exact native slice protocol fields", candidate, context);
  }

  const manifest: NativeSliceManifest = Object.freeze({
    contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
    revision: SYTUI_NATIVE_SLICE_REVISION,
    hashAlgorithm: "sha256",
    specRevision: SYTUI_NATIVE_SLICE_SPEC_REVISION,
    protocolRevision,
    mutationMagic: NATIVE_WIRE_MUTATION_MAGIC_HEX,
    eventMagic: NATIVE_WIRE_EVENT_MAGIC_HEX,
    mutationTags,
    eventTags,
    limits,
    inputDeadlineContract: candidate.inputDeadlineContract ?? null,
    presentationContract: candidate.presentationContract ?? null,
    richStyleContract: candidate.richStyleContract ?? null,
    authoringContract: candidate.authoringContract ?? null,
    programContract: candidate.programContract ?? null,
    deltaContract: candidate.deltaContract ?? null,
    vectors,
    fuzzSeeds,
    manifestDigest: candidate.manifestDigest,
  });
  return checkTrustedManifest(manifest, context);
}

/** Checks the manifest's digest and revision against the trusted native slice ledger. */
function checkTrustedManifest(
  manifest: NativeSliceManifest,
  context: ReturnType<typeof nativeManifestErrorContext>,
): ContractResult<NativeSliceManifest> {
  const payload: JsonValue = withoutDigest(manifest);
  const digest = sha256Text(serializeCanonicalJson(payload));
  if (digest !== manifest.manifestDigest) {
    return contractFailure({
      code: "SYTUI_HASH_MISMATCH",
      class: "contract-mismatch",
      operation: "manifest.verify",
      expected: [manifest.manifestDigest],
      received: [digest],
      remedy: "restore the immutable native slice manifest or publish a new major.minor revision",
      context,
    });
  }
  const baseline = TRUSTED_NATIVE_SLICE_REVISION_LEDGER.entries.find(
    (entry) => entry.contractId === manifest.contractId && entry.revision === manifest.revision,
  );
  if (
    baseline === undefined ||
    baseline.specRevision !== manifest.specRevision ||
    baseline.protocolRevision.major !== manifest.protocolRevision.major ||
    baseline.protocolRevision.minor !== manifest.protocolRevision.minor ||
    baseline.manifestDigest !== manifest.manifestDigest ||
    NATIVE_WIRE_MANIFEST_DIGEST !== manifest.manifestDigest
  ) {
    return contractFailure({
      code: "SYTUI_HASH_MISMATCH",
      class: "contract-mismatch",
      operation: "manifest.verify",
      expected: [baseline?.manifestDigest ?? "trusted native slice revision ledger entry"],
      received: [manifest.manifestDigest],
      remedy:
        "restore the accepted native slice content or publish a trusted new major.minor revision",
      retryability: "never",
      context,
    });
  }
  return contractSuccess(manifest);
}

function parseProtocolRevision(value: JsonValue | undefined): NativeSliceProtocolRevision | null {
  return isJsonObject(value) &&
    hasExactKeys(value, PROTOCOL_REVISION_KEYS) &&
    value.major === SYTUI_NATIVE_SLICE_PROTOCOL_REVISION.major &&
    value.minor === SYTUI_NATIVE_SLICE_PROTOCOL_REVISION.minor
    ? SYTUI_NATIVE_SLICE_PROTOCOL_REVISION
    : null;
}

function parseMutationTags(value: JsonValue | undefined): NativeSliceMutationTags | null {
  return isJsonObject(value) &&
    hasExactKeys(value, MUTATION_TAG_KEYS) &&
    valuesMatch(value, EXPECTED_MUTATION_TAGS)
    ? EXPECTED_MUTATION_TAGS
    : null;
}

function parseEventTags(value: JsonValue | undefined): NativeSliceEventTags | null {
  return isJsonObject(value) &&
    hasExactKeys(value, EVENT_TAG_KEYS) &&
    valuesMatch(value, EXPECTED_EVENT_TAGS)
    ? EXPECTED_EVENT_TAGS
    : null;
}

function parseLimits(value: JsonValue | undefined): NativeSliceLimits | null {
  return isJsonObject(value) &&
    hasExactKeys(value, LIMIT_KEYS) &&
    valuesMatch(value, EXPECTED_LIMITS)
    ? EXPECTED_LIMITS
    : null;
}

function parseVectors(value: JsonValue | undefined): readonly NativeSliceVector[] | null {
  if (!isJsonArray(value) || value.length !== EXPECTED_VECTORS.length) return null;
  const vectors: NativeSliceVector[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const candidate = value[index];
    const expected = EXPECTED_VECTORS[index];
    if (
      expected === undefined ||
      !isJsonObject(candidate) ||
      !hasExactKeys(candidate, VECTOR_KEYS) ||
      candidate.id !== expected.id ||
      candidate.hex !== expected.hex
    ) {
      return null;
    }
    vectors.push(expected);
  }
  return Object.freeze(vectors);
}

function parseFuzzSeeds(value: JsonValue | undefined): NativeSliceManifest["fuzzSeeds"] | null {
  if (!isJsonArray(value) || value.length !== EXPECTED_FUZZ_SEEDS.length) return null;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== EXPECTED_FUZZ_SEEDS[index]) return null;
  }
  return EXPECTED_FUZZ_SEEDS;
}

function valuesMatch(
  value: Readonly<{ readonly [key: string]: JsonValue }>,
  expected: Readonly<{ readonly [key: string]: JsonValue }>,
): boolean {
  return Object.keys(expected).every((key) => value[key] === expected[key]);
}

function withoutDigest(manifest: NativeSliceManifest): JsonValue {
  const { manifestDigest: _manifestDigest, ...payload } = manifest;
  return payload;
}

function nativeManifestErrorContext(value: JsonValue) {
  if (!isJsonObject(value)) return contractErrorContext();
  return contractErrorContext({
    contractId: SYTUI_NATIVE_SLICE_CONTRACT_ID,
    contractRevision:
      value.revision === SYTUI_NATIVE_SLICE_REVISION ? SYTUI_NATIVE_SLICE_REVISION : null,
  });
}

function malformedNativeManifest(
  expected: string,
  received: JsonValue,
  context: ReturnType<typeof contractErrorContext>,
): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_MANIFEST_MALFORMED",
    class: "invalid-input",
    operation: "manifest.verify",
    expected: [expected],
    received: [safeContractValue(received)],
    remedy: "replace the manifest with a validated immutable native slice artifact",
    context,
  });
}

function isJsonObject(
  value: JsonValue | undefined,
): value is Readonly<{ readonly [key: string]: JsonValue }> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isJsonArray(value: JsonValue | undefined): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function hasExactKeys(
  value: Readonly<{ readonly [key: string]: JsonValue }>,
  expected: readonly string[],
): boolean {
  return (
    Object.keys(value).length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key))
  );
}
