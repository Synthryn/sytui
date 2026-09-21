import {
  COMPONENT_CATALOGUE_METADATA_CONTRACT_ID,
  COMPONENT_CATALOGUE_METADATA_DIGEST_SCOPE,
  COMPONENT_CATALOGUE_METADATA_HASH_ALGORITHM,
} from "@sytui/spec";
import { sha256Hex } from "./sha256.ts";
import { CATALOGUE_TRUSTED_HASHES } from "./trusted.ts";
import { canonicalCurrentJson, canonicalLegacyJson } from "./registry-verifier-canonical.ts";
import {
  addBytes,
  createSnapshotBudget,
  readArray,
  readString,
} from "./registry-verifier-bounded-json.ts";
import {
  readLegacySpecComponents,
  readManifestRecord,
  readRuntimeComponents,
  readSpecComponents,
} from "./registry-verifier-manifest.ts";
import {
  CURRENT_CATALOGUE_REVISION,
  LEGACY_CATALOGUE_REVISION,
  UTF8_ENCODER,
  type LegacySpecComponentValue,
  type SnapshotBudget,
  type SpecComponentValue,
} from "./registry-verifier-types.ts";

/** Verify a runtime or persisted catalogue manifest without trusting unknown input. */
export function verifyCatalogueHashValue(value: unknown): boolean {
  try {
    const budget = createSnapshotBudget();
    const manifest = readManifestRecord(value, budget);
    if (manifest === undefined) return false;
    return manifest.kind === "runtime"
      ? verifyRuntimeManifest(manifest.value, budget)
      : verifySpecManifest(manifest.value, budget);
  } catch {
    return false;
  }
}

function verifyRuntimeManifest(
  value: Readonly<Record<string, unknown>>,
  budget: SnapshotBudget,
): boolean {
  const revision = readString(value.revision, budget, false);
  if (revision !== CURRENT_CATALOGUE_REVISION) return false;
  const hash = readString(value.hash, budget, false);
  if (hash === undefined || !isHash(hash)) return false;
  const rawComponents = readArray(value.components, budget);
  if (rawComponents === undefined || rawComponents.length === 0) return false;

  const components: SpecComponentValue[] = [];
  if (!readRuntimeComponents(rawComponents, components, budget)) return false;
  const canonical = canonicalCurrentJson(revision, components);
  return verifyTrustedDigest(revision, hash, canonical, budget);
}

function verifySpecManifest(
  value: Readonly<Record<string, unknown>>,
  budget: SnapshotBudget,
): boolean {
  const revision = readString(value.revision, budget, false);
  if (revision === undefined || !isSupportedRevision(revision)) return false;
  const contractId = readString(value.contractId, budget, false);
  const hashAlgorithm = readString(value.hashAlgorithm, budget, false);
  const digestScope = readString(value.digestScope, budget, false);
  const hash = readString(value.hash, budget, false);
  if (
    contractId !== COMPONENT_CATALOGUE_METADATA_CONTRACT_ID ||
    hashAlgorithm !== COMPONENT_CATALOGUE_METADATA_HASH_ALGORITHM ||
    digestScope !== COMPONENT_CATALOGUE_METADATA_DIGEST_SCOPE ||
    hash === undefined ||
    !isHash(hash)
  ) {
    return false;
  }
  const rawComponents = readArray(value.components, budget);
  if (rawComponents === undefined || rawComponents.length === 0) return false;

  if (revision === LEGACY_CATALOGUE_REVISION) {
    const components: LegacySpecComponentValue[] = [];
    if (!readLegacySpecComponents(rawComponents, components, budget)) return false;
    const canonical = canonicalLegacyJson(revision, components);
    return verifyTrustedDigest(revision, hash, canonical, budget);
  }

  const components: SpecComponentValue[] = [];
  if (!readSpecComponents(rawComponents, components, budget)) return false;
  const canonical = canonicalCurrentJson(revision, components);
  return verifyTrustedDigest(revision, hash, canonical, budget);
}

function verifyTrustedDigest(
  revision: string,
  hash: string,
  canonical: string,
  budget: SnapshotBudget,
): boolean {
  const trustedHash = Object.prototype.hasOwnProperty.call(CATALOGUE_TRUSTED_HASHES, revision)
    ? CATALOGUE_TRUSTED_HASHES[revision]
    : undefined;
  if (trustedHash === undefined || hash !== trustedHash) return false;
  if (!addBytes(budget, UTF8_ENCODER.encode(canonical).byteLength)) return false;
  return sha256Hex(canonical) === hash;
}

function isSupportedRevision(value: string): boolean {
  return value === LEGACY_CATALOGUE_REVISION || value === CURRENT_CATALOGUE_REVISION;
}

function isHash(value: string): boolean {
  return /^[0-9a-f]{64}$/u.test(value);
}
