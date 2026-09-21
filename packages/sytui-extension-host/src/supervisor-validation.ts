import { SYTUI_CORE_REVISION, isContractIdentifier, isSha256Digest } from "@sytui/spec";

import {
  componentFailure,
  componentSuccess,
  MAX_COMPONENT_ARTIFACT_BYTES,
  type ComponentHostAdmission,
  type ComponentHostResult,
} from "./contracts.ts";
import {
  detachJsonValue,
  hasExactDataKeys,
  immutableArray,
  immutableRecord,
  isDetachedArray,
  type JsonPreflightLimits,
} from "./detached-record.ts";
import { canonicalManifestDigest } from "./canonical-manifest.ts";
import { decodeCanonicalBase64, sha256Hex } from "./trusted-bytes.ts";
import type { TrustedArtifact } from "./supervisor-state.ts";

const REFLECT_APPLY = Reflect.apply;
const STRING_CHAR_CODE_AT = String.prototype["charCodeAt"];

const TRUSTED_ARTIFACT_KEYS = [
  "artifactBytes",
  "artifactDigest",
  "manifestDigest",
  "semanticHash",
  "contractId",
  "contractRevision",
  "platform",
  "provenanceDigest",
  "publisher",
  "imports",
];
const PUBLISHER_KEYS = ["name", "source"];
const MAX_TRUSTED_IMPORTS = 32;
const MAX_TRUSTED_ARTIFACT_BASE64_LENGTH = 4 * Math.ceil(MAX_COMPONENT_ARTIFACT_BYTES / 3);
const TRUSTED_ARTIFACT_LIMITS: JsonPreflightLimits = Object.freeze({
  maxDepth: 8,
  maxContainerEntries: MAX_TRUSTED_IMPORTS + 32,
  maxNodes: MAX_TRUSTED_IMPORTS + 64,
  maxKeys: MAX_TRUSTED_IMPORTS + 96,
  maxStringCodeUnits: MAX_TRUSTED_ARTIFACT_BASE64_LENGTH + 16 * 1_024,
  maxStringBytes: MAX_TRUSTED_ARTIFACT_BASE64_LENGTH + 24 * 1_024,
  maxWork: 2 * MAX_TRUSTED_ARTIFACT_BASE64_LENGTH + 128 * 1_024,
});

export function parseTrustedArtifact(value: unknown): TrustedArtifact | null | undefined {
  if (value === undefined) return undefined;
  const normalized = detachJsonValue(value, TRUSTED_ARTIFACT_LIMITS);
  if (!normalized.ok || !isObject(normalized.value)) return null;
  const object = normalized.value;
  if (!hasExactDataKeys(object, TRUSTED_ARTIFACT_KEYS)) return null;
  const artifactBytes = readString(object, "artifactBytes");
  const artifactDigest = readString(object, "artifactDigest");
  const manifestDigest = readString(object, "manifestDigest");
  const semanticHash = readString(object, "semanticHash");
  const contractId = readString(object, "contractId");
  const contractRevision = readString(object, "contractRevision");
  const platform = readString(object, "platform");
  const provenanceDigest = readString(object, "provenanceDigest");
  const publisher = parsePublisher(object["publisher"]);
  const imports = parseImports(object["imports"]);
  const artifactData =
    artifactBytes === null
      ? null
      : decodeCanonicalBase64(artifactBytes, MAX_COMPONENT_ARTIFACT_BYTES);
  if (
    artifactBytes === null ||
    artifactBytes.length === 0 ||
    artifactBytes.length > MAX_TRUSTED_ARTIFACT_BASE64_LENGTH ||
    artifactBytes.length % 4 !== 0 ||
    artifactData === null ||
    artifactDigest === null ||
    !isSha256Digest(artifactDigest) ||
    manifestDigest === null ||
    !isSha256Digest(manifestDigest) ||
    semanticHash === null ||
    !isSha256Digest(semanticHash) ||
    contractId !== "sytui.core" ||
    contractRevision === null ||
    contractRevision !== SYTUI_CORE_REVISION ||
    platform === null ||
    !isContractIdentifier(platform) ||
    provenanceDigest === null ||
    !isSha256Digest(provenanceDigest) ||
    publisher === null ||
    imports === null
  ) {
    return null;
  }
  const artifactByteDigest = sha256Hex(artifactData);
  return immutableRecord<TrustedArtifact>([
    ["artifactBytes", artifactBytes],
    ["artifactDigest", artifactDigest],
    ["manifestDigest", manifestDigest],
    ["semanticHash", semanticHash],
    ["contractId", "sytui.core"],
    ["contractRevision", contractRevision],
    ["platform", platform],
    ["provenanceDigest", provenanceDigest],
    ["publisher", publisher],
    ["imports", imports],
    ["artifactByteDigest", artifactByteDigest],
  ]);
}

export function verifyTrustedArtifact(
  manifest: ComponentHostAdmission["manifest"],
  artifact: TrustedArtifact,
  currentPlatform: string,
): ComponentHostResult<null> {
  if (
    artifact.artifactByteDigest !== artifact.artifactDigest ||
    manifest.artifactDigest !== artifact.artifactDigest
  ) {
    return trustFailure(
      manifest,
      "manifest, trusted artifact, and artifact bytes with one SHA-256 digest",
      "artifact digest mismatch",
    );
  }
  const canonicalManifest = canonicalManifestDigest(manifest);
  if (canonicalManifest === null) {
    return trustFailure(
      manifest,
      "a detached canonical manifest with a stable SHA-256 digest",
      "manifest canonicalization failed",
    );
  }
  if (artifact.manifestDigest !== canonicalManifest) {
    return trustFailure(
      manifest,
      "the trusted artifact manifestDigest to match the complete canonical admitted manifest",
      "trusted artifact manifest binding mismatch",
    );
  }
  if (
    manifest.semanticHash !== artifact.semanticHash ||
    manifest.contractId !== artifact.contractId ||
    manifest.contractRevision !== artifact.contractRevision ||
    artifact.platform !== currentPlatform ||
    manifest.provenanceDigest !== artifact.provenanceDigest ||
    manifest.publisher.name !== artifact.publisher.name ||
    manifest.publisher.source !== artifact.publisher.source ||
    !sameStringSet(manifest.imports, artifact.imports)
  ) {
    return trustFailure(
      manifest,
      "manifest identity, current platform, provenance, publisher, and imports matching the trusted artifact",
      "trusted artifact identity mismatch",
    );
  }
  return componentSuccess(null);
}

export function sameTrustedArtifact(left: TrustedArtifact, right: TrustedArtifact): boolean {
  return (
    left.artifactBytes === right.artifactBytes &&
    left.artifactDigest === right.artifactDigest &&
    left.manifestDigest === right.manifestDigest &&
    left.artifactByteDigest === right.artifactByteDigest &&
    left.semanticHash === right.semanticHash &&
    left.contractId === right.contractId &&
    left.contractRevision === right.contractRevision &&
    left.platform === right.platform &&
    left.provenanceDigest === right.provenanceDigest &&
    left.publisher.name === right.publisher.name &&
    left.publisher.source === right.publisher.source &&
    sameStringList(left.imports, right.imports)
  );
}

export function currentPlatformIdentifier(): string {
  if (process.platform === "win32") return "windows";
  return process.platform;
}

export function trustFailure(
  manifest: ComponentHostAdmission["manifest"],
  expected: string,
  received: string,
): ComponentHostResult<never> {
  return componentFailure(
    "SYTUI_COMPONENT_IMPORT_DENIED",
    "security-refusal",
    "component.admit",
    [expected],
    [received],
    "discard the artifact and select one trusted for this SyTUI host",
    { instanceId: manifest.instanceId },
    "never",
  );
}

export function containsString(values: readonly string[], candidate: string): boolean {
  for (let index = 0; index < values.length; index += 1) {
    if (values[index] === candidate) return true;
  }
  return false;
}

export function joinStrings(values: readonly string[], separator: string): string {
  let output = "";
  for (let index = 0; index < values.length; index += 1) {
    if (index > 0) output += separator;
    output += values[index] ?? "";
  }
  return output;
}

function parseImports(value: unknown): readonly string[] | null {
  if (typeof value !== "object" || value === null || !isDetachedArray(value)) return null;
  if (value.length > MAX_TRUSTED_IMPORTS) return null;
  const imports: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index];
    if (typeof entry !== "string" || !isImport(entry) || containsString(imports, entry))
      return null;
    imports[index] = entry;
  }
  return immutableArray(imports);
}

function parsePublisher(
  value: unknown,
): Readonly<{ readonly name: string; readonly source: string }> | null {
  const object = asObject(value);
  const name = object === null ? null : readString(object, "name");
  const source = object === null ? null : readString(object, "source");
  return object !== null &&
    hasExactDataKeys(object, PUBLISHER_KEYS) &&
    name !== null &&
    source !== null &&
    name.length > 0 &&
    name.length <= 256 &&
    source.length > 0 &&
    source.length <= 256 &&
    hasHttpsPrefix(source)
    ? immutableRecord([
        ["name", name],
        ["source", source],
      ])
    : null;
}

function isImport(value: string): boolean {
  return (
    value === "sytui:diagnostics/write" ||
    value === "sytui:task/timer" ||
    /^sytui:application\/[a-z][a-z0-9.-]{0,63}\/(?:command|snapshot)$/u.test(value)
  );
}

function hasHttpsPrefix(value: string): boolean {
  const prefix = "https://";
  if (value.length < prefix.length) return false;
  for (let index = 0; index < prefix.length; index += 1) {
    if (
      REFLECT_APPLY(STRING_CHAR_CODE_AT, value, [index]) !==
      REFLECT_APPLY(STRING_CHAR_CODE_AT, prefix, [index])
    ) {
      return false;
    }
  }
  return true;
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !isDetachedArray(value);
}

function asObject(value: unknown): Readonly<Record<string, unknown>> | null {
  return isObject(value) ? value : null;
}

function readString(object: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = object[key];
  return typeof value === "string" ? value : null;
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let leftIndex = 0; leftIndex < left.length; leftIndex += 1) {
    const leftValue = left[leftIndex];
    let found = false;
    for (let rightIndex = 0; rightIndex < right.length; rightIndex += 1) {
      if (leftValue === right[rightIndex]) {
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}
