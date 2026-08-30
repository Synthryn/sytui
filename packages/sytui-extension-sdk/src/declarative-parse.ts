import {
  contractSuccess,
  isContractIdentifier,
  isSha256Digest,
  validateContractValue,
  type ContractResult,
  type JsonObject,
  type JsonValue,
  type ResourceProfile,
} from "@sytui/spec";
import { isValidExtensionApiRange } from "./extension-api.ts";
import type { DeclarativeManifest, DeclarativePackageSource } from "./declarative-types.ts";
import {
  CONTRACT_ID,
  CONTRACT_REVISION,
  MANIFEST_REVISION,
  MAX_PLATFORMS,
  VERSION_PATTERN,
} from "./declarative-limits.ts";
import { failure, malformed } from "./declarative-errors.ts";
import {
  asObject,
  hasExactKeys,
  isLicenseExpression,
  isText,
  isUint64,
  parseNullableDigest,
  readString,
  safeValue,
} from "./declarative-values.ts";
import {
  appendPath,
  firstDefinedPath,
  firstKeyMismatchPath,
  type ParseResult,
} from "./declarative-parse-support.ts";
import {
  parseCapabilitiesAt,
  parseIdentifierArrayAt,
  parsePublisherAt,
  parseResourceProfileAt,
} from "./declarative-manifest-fields.ts";
import { parseResources } from "./declarative-resource-parse.ts";

export { parseResources };

const MANIFEST_KEYS = Object.freeze([
  "artifactDigest",
  "artifactVersion",
  "capabilityRequests",
  "contractId",
  "contractRevision",
  "contributionId",
  "displayName",
  "extensionApi",
  "extensionClass",
  "licenseExpression",
  "manifestRevision",
  "packageId",
  "platforms",
  "provenanceDigest",
  "publisher",
  "resourceProfile",
  "semanticHash",
  "stateSchemaRevision",
] as const);

interface ManifestFields {
  readonly manifestRevision: string | null;
  readonly packageId: string | null;
  readonly artifactVersion: string | null;
  readonly artifactDigest: string | null;
  readonly contractId: string | null;
  readonly contractRevision: string | null;
  readonly semanticHash: string | null;
  readonly contributionId: string | null;
  readonly displayName: string | null;
  readonly stateSchemaRevision: string | null;
  readonly licenseExpression: string | null;
  readonly capabilitiesResult: ParseResult<DeclarativeManifest["capabilityRequests"]>;
  readonly resourceProfileResult: ParseResult<ResourceProfile>;
  readonly platformsResult: ParseResult<readonly string[]>;
  readonly publisherResult: ParseResult<DeclarativeManifest["publisher"]>;
  readonly provenanceDigest: string | null | undefined;
}

interface CompleteManifestFields {
  readonly manifestRevision: string;
  readonly packageId: string;
  readonly artifactVersion: string;
  readonly artifactDigest: string;
  readonly contractId: string;
  readonly contractRevision: string;
  readonly semanticHash: string;
  readonly contributionId: string;
  readonly displayName: string;
  readonly stateSchemaRevision: string;
  readonly licenseExpression: string;
  readonly capabilities: DeclarativeManifest["capabilityRequests"];
  readonly resourceProfile: ResourceProfile;
  readonly platforms: readonly string[];
  readonly publisher: DeclarativeManifest["publisher"];
  readonly provenanceDigest: string | null;
}

export function parseManifest(
  value: JsonValue,
  rootPath = "",
): ContractResult<DeclarativeManifest> {
  const envelope = parseManifestEnvelope(value, rootPath);
  if (!envelope.ok) return envelope;
  const fields = readManifestFields(envelope.value, rootPath);
  const extensionApiResult = parseExtensionApi(envelope.value, rootPath);
  if (!extensionApiResult.ok) return extensionApiResult;
  const complete = completeManifestFields(fields, rootPath);
  if (!complete.ok) return complete;
  const identity = validateManifestIdentity(complete.value, rootPath);
  if (!identity.ok) return identity;
  const schemaResult = validateContractValue(
    "ExtensionManifest",
    withoutExtensionApi(envelope.value),
  );
  if (!schemaResult.ok) return schemaResult;
  const { capabilities, ...manifestFields } = complete.value;
  return contractSuccess(
    Object.freeze({
      ...manifestFields,
      manifestRevision: MANIFEST_REVISION,
      contractId: CONTRACT_ID,
      contractRevision: CONTRACT_REVISION,
      extensionApi: extensionApiResult.value,
      extensionClass: "declarative" as const,
      capabilityRequests: capabilities,
    }),
  );
}

function readManifestFields(object: JsonObject, rootPath: string): ManifestFields {
  return {
    manifestRevision: readString(object, "manifestRevision"),
    packageId: readString(object, "packageId"),
    artifactVersion: readString(object, "artifactVersion"),
    artifactDigest: readString(object, "artifactDigest"),
    contractId: readString(object, "contractId"),
    contractRevision: readString(object, "contractRevision"),
    semanticHash: readString(object, "semanticHash"),
    contributionId: readString(object, "contributionId"),
    displayName: readString(object, "displayName"),
    stateSchemaRevision: readString(object, "stateSchemaRevision"),
    licenseExpression: readString(object, "licenseExpression"),
    capabilitiesResult: parseCapabilitiesAt(
      object["capabilityRequests"],
      appendPath(rootPath, "capabilityRequests"),
    ),
    resourceProfileResult: parseResourceProfileAt(
      object["resourceProfile"],
      appendPath(rootPath, "resourceProfile"),
    ),
    platformsResult: parseIdentifierArrayAt(
      object["platforms"],
      MAX_PLATFORMS,
      appendPath(rootPath, "platforms"),
    ),
    publisherResult: parsePublisherAt(object["publisher"], appendPath(rootPath, "publisher")),
    provenanceDigest: parseNullableDigest(object["provenanceDigest"]),
  };
}

function completeManifestFields(
  fields: ManifestFields,
  rootPath: string,
): ContractResult<CompleteManifestFields> {
  const capabilities = fields.capabilitiesResult.value;
  const resourceProfile = fields.resourceProfileResult.value;
  const platforms = fields.platformsResult.value;
  const publisher = fields.publisherResult.value;
  if (
    fields.manifestRevision === null ||
    fields.packageId === null ||
    fields.artifactVersion === null ||
    fields.artifactDigest === null ||
    fields.contractId === null ||
    fields.contractRevision === null ||
    fields.semanticHash === null ||
    fields.contributionId === null ||
    fields.displayName === null ||
    fields.stateSchemaRevision === null ||
    fields.licenseExpression === null ||
    capabilities === null ||
    resourceProfile === null ||
    platforms === null ||
    publisher === null ||
    fields.provenanceDigest === undefined
  ) {
    return malformed(
      "a schema-validated declarative extension manifest",
      "invalid manifest field",
      firstDefinedPath([
        fields.capabilitiesResult.path,
        fields.resourceProfileResult.path,
        fields.platformsResult.path,
        fields.publisherResult.path,
        fields.manifestRevision === null ? appendPath(rootPath, "manifestRevision") : undefined,
        fields.packageId === null ? appendPath(rootPath, "packageId") : undefined,
        fields.artifactVersion === null ? appendPath(rootPath, "artifactVersion") : undefined,
        fields.artifactDigest === null ? appendPath(rootPath, "artifactDigest") : undefined,
        fields.contractId === null ? appendPath(rootPath, "contractId") : undefined,
        fields.contractRevision === null ? appendPath(rootPath, "contractRevision") : undefined,
        fields.semanticHash === null ? appendPath(rootPath, "semanticHash") : undefined,
        fields.contributionId === null ? appendPath(rootPath, "contributionId") : undefined,
        fields.displayName === null ? appendPath(rootPath, "displayName") : undefined,
        fields.stateSchemaRevision === null
          ? appendPath(rootPath, "stateSchemaRevision")
          : undefined,
        fields.licenseExpression === null ? appendPath(rootPath, "licenseExpression") : undefined,
        fields.provenanceDigest === undefined
          ? appendPath(rootPath, "provenanceDigest")
          : undefined,
      ]),
    );
  }
  return contractSuccess({
    manifestRevision: fields.manifestRevision,
    packageId: fields.packageId,
    artifactVersion: fields.artifactVersion,
    artifactDigest: fields.artifactDigest,
    contractId: fields.contractId,
    contractRevision: fields.contractRevision,
    semanticHash: fields.semanticHash,
    contributionId: fields.contributionId,
    displayName: fields.displayName,
    stateSchemaRevision: fields.stateSchemaRevision,
    licenseExpression: fields.licenseExpression,
    capabilities,
    resourceProfile,
    platforms,
    publisher,
    provenanceDigest: fields.provenanceDigest,
  });
}

function validateManifestIdentity(
  fields: CompleteManifestFields,
  rootPath: string,
): ContractResult<null> {
  if (
    fields.manifestRevision !== MANIFEST_REVISION ||
    fields.contractId !== CONTRACT_ID ||
    fields.contractRevision !== CONTRACT_REVISION ||
    !isContractIdentifier(fields.packageId) ||
    !isContractIdentifier(fields.contributionId) ||
    !isArtifactVersion(fields.artifactVersion) ||
    !isSha256Digest(fields.artifactDigest) ||
    !isSha256Digest(fields.semanticHash) ||
    !isUint64(fields.stateSchemaRevision) ||
    !isBoundedLicenseExpression(fields.licenseExpression) ||
    fields.displayName.length === 0 ||
    fields.displayName.length > 256 ||
    !isText(fields.displayName) ||
    fields.platforms.length === 0 ||
    fields.platforms.some((platform) => !isContractIdentifier(platform))
  ) {
    return malformed(
      "valid declarative manifest identity, license, and digest fields",
      fields.packageId,
      firstDefinedPath([
        fields.manifestRevision !== MANIFEST_REVISION
          ? appendPath(rootPath, "manifestRevision")
          : undefined,
        fields.contractId !== CONTRACT_ID ? appendPath(rootPath, "contractId") : undefined,
        fields.contractRevision !== CONTRACT_REVISION
          ? appendPath(rootPath, "contractRevision")
          : undefined,
        !isContractIdentifier(fields.packageId) ? appendPath(rootPath, "packageId") : undefined,
        !isContractIdentifier(fields.contributionId)
          ? appendPath(rootPath, "contributionId")
          : undefined,
        !isArtifactVersion(fields.artifactVersion)
          ? appendPath(rootPath, "artifactVersion")
          : undefined,
        !isSha256Digest(fields.artifactDigest) ? appendPath(rootPath, "artifactDigest") : undefined,
        !isSha256Digest(fields.semanticHash) ? appendPath(rootPath, "semanticHash") : undefined,
        !isUint64(fields.stateSchemaRevision)
          ? appendPath(rootPath, "stateSchemaRevision")
          : undefined,
        !isBoundedLicenseExpression(fields.licenseExpression)
          ? appendPath(rootPath, "licenseExpression")
          : undefined,
        fields.displayName.length === 0 ||
        fields.displayName.length > 256 ||
        !isText(fields.displayName)
          ? appendPath(rootPath, "displayName")
          : undefined,
        fields.platforms.length === 0 ? appendPath(rootPath, "platforms") : undefined,
        fields.platforms.some((platform) => !isContractIdentifier(platform))
          ? appendPath(rootPath, "platforms")
          : undefined,
      ]),
    );
  }
  if (
    fields.resourceProfile.profileId.length === 0 ||
    !isContractIdentifier(fields.resourceProfile.profileId)
  ) {
    return malformed(
      "a bounded resource profile identifier",
      fields.resourceProfile.profileId,
      appendPath(appendPath(rootPath, "resourceProfile"), "profileId"),
    );
  }
  return contractSuccess(null);
}

function isArtifactVersion(value: string): boolean {
  return value.length <= 128 && VERSION_PATTERN.test(value);
}

function isBoundedLicenseExpression(value: string): boolean {
  return value.length <= 256 && isLicenseExpression(value);
}

function parseExtensionApi(object: JsonObject, rootPath: string): ContractResult<string> {
  const value = object["extensionApi"];
  if (typeof value !== "string" || !isValidExtensionApiRange(value)) {
    return failure(
      "SYTUI_EXTENSION_API_RANGE_INVALID",
      "invalid-input",
      "a string extensionApi major.minor comparator range",
      safeValue(value),
      "set extensionApi to one or more supported major.minor comparators",
      "never",
      appendPath(rootPath, "extensionApi"),
    );
  }
  return contractSuccess(value);
}

function parseManifestEnvelope(value: JsonValue, rootPath: string): ContractResult<JsonObject> {
  const object = asObject(value);
  if (object === null)
    return malformed("a declarative extension manifest", safeValue(value), rootPath || "/");
  if (!Object.hasOwn(object, "extensionApi")) {
    return failure(
      "SYTUI_EXTENSION_API_RANGE_MISSING",
      "contract-mismatch",
      "a declared extensionApi major.minor range",
      "missing extensionApi",
      "publish the declarative package with an extensionApi range before loading it",
      "never",
      appendPath(rootPath, "extensionApi"),
    );
  }
  if (!hasExactKeys(object, MANIFEST_KEYS)) {
    return malformed(
      "a declarative extension manifest",
      safeValue(object),
      firstKeyMismatchPath(object, MANIFEST_KEYS, rootPath),
    );
  }
  if (object["extensionClass"] !== "declarative") {
    return malformed(
      "a declarative extension manifest",
      safeValue(object["extensionClass"]),
      appendPath(rootPath, "extensionClass"),
    );
  }
  return contractSuccess(object);
}

function withoutExtensionApi(object: JsonObject): JsonObject {
  const output: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(object)) {
    if (key !== "extensionApi") output[key] = value;
  }
  return output;
}

export function parseSource(
  value: JsonValue,
  rootPath = "",
): ContractResult<DeclarativePackageSource> {
  const object = asObject(value);
  if (object === null)
    return malformed("an explicit declarative package source", safeValue(value), rootPath || "/");
  const kind = readString(object, "kind");
  if (kind !== "bundled" && kind !== "registry" && kind !== "local") {
    return malformed(
      "bundled, registry, or explicit local package source",
      safeValue(kind),
      appendPath(rootPath, "kind"),
    );
  }
  const keys =
    kind === "bundled"
      ? (["kind"] as const)
      : (["kind", kind === "registry" ? "reference" : "path"] as const);
  if (!hasExactKeys(object, keys)) {
    return malformed(
      "bundled, registry, or explicit local package source",
      safeValue(object),
      firstKeyMismatchPath(object, keys, rootPath),
    );
  }
  if (kind === "bundled") return contractSuccess(Object.freeze({ kind }));
  if (kind === "registry") {
    const reference = readString(object, "reference");
    if (reference !== null && isContractIdentifier(reference)) {
      return contractSuccess(Object.freeze({ kind, reference }));
    }
    return malformed(
      "bundled, registry, or explicit local package source",
      safeValue(reference),
      appendPath(rootPath, "reference"),
    );
  }
  const path = readString(object, "path");
  if (path !== null && path.length > 0 && isText(path)) {
    return contractSuccess(Object.freeze({ kind, path }));
  }
  return malformed(
    "bundled, registry, or explicit local package source",
    safeValue(path),
    appendPath(rootPath, "path"),
  );
}
