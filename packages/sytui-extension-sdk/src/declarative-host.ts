import {
  contractSuccess,
  isContractIdentifier,
  normalizeJsonValue,
  type ContractResult,
  type JsonValue,
  type ResourceProfile,
} from "@sytui/spec";
import {
  isValidExtensionApiRange,
  isValidExtensionApiVersion,
  satisfiesExtensionApi,
  SYTUI_EXTENSION_API_VERSION,
} from "./extension-api.ts";
import type {
  DeclarativeLoaderOptions,
  DeclarativeManifest,
  DeclarativePackageSource,
  DeclarativePackageLimits,
  DeclarativePackageResources,
  DeclarativeCapabilityGrant,
  DeclarativeCapabilityResolution,
  DeclarativeProvenanceRecord,
} from "./declarative-types.ts";
import { parseSource } from "./declarative-parse.ts";
import {
  CONTRACT_SEMANTIC_HASH,
  DEFAULT_DECLARATIVE_PACKAGE_LIMITS,
  LOADER_OPTION_KEYS,
  MAX_CAPABILITIES,
  PACKAGE_LIMIT_FIELDS,
  RESOURCE_FIELDS,
} from "./declarative-limits.ts";
import { failure, fieldPath, malformed } from "./declarative-errors.ts";
import {
  appendPath,
  firstKeyMismatchPath,
  firstUnexpectedKeyPath,
} from "./declarative-parse-support.ts";
import {
  asObject,
  countSceneDepth,
  countSceneNodes,
  hasExactKeys,
  hasOnlyKeys,
  isRevisionInRange,
  optionalDigest,
  optionalIdentifierArray,
  optionalText,
  readString,
  safeValue,
} from "./declarative-values.ts";

function manifestPath(...segments: readonly (string | number)[]): string {
  return fieldPath("manifest", ...segments);
}

function optionsPath(...segments: readonly (string | number)[]): string {
  return fieldPath("options", ...segments);
}

function sourcePath(...segments: readonly (string | number)[]): string {
  return fieldPath("source", ...segments);
}

export function validateHostPolicy(
  manifest: DeclarativeManifest,
  source: DeclarativePackageSource,
  resources: DeclarativePackageResources,
  packageBytes: number,
  options: DeclarativeLoaderOptions,
): ContractResult<DeclarativeCapabilityResolution> {
  const sourceBinding = validateSourceBinding(source, options.expectedSource);
  if (!sourceBinding.ok) return sourceBinding;
  if (!isContractIdentifier(options.platform) || !isContractIdentifier(options.profile)) {
    return malformed(
      "bounded host platform and profile identifiers",
      "invalid host policy",
      optionsPath(!isContractIdentifier(options.platform) ? "platform" : "profile"),
    );
  }
  const extensionApiResult = validateExtensionApi(manifest, options);
  if (!extensionApiResult.ok) return extensionApiResult;
  if (!manifest.platforms.includes("universal") && !manifest.platforms.includes(options.platform)) {
    return failure(
      "SYTUI_PROFILE_UNSUPPORTED",
      "contract-mismatch",
      `platform ${options.platform} or universal package support`,
      manifest.platforms.join(","),
      "select a package published for the current platform",
      "after-correction",
      manifestPath("platforms"),
    );
  }
  if (manifest.resourceProfile.profileId !== options.profile) {
    return failure(
      "SYTUI_PROFILE_UNSUPPORTED",
      "contract-mismatch",
      `resource profile ${options.profile}`,
      manifest.resourceProfile.profileId,
      "select a package with the exact host resource profile",
      "after-correction",
      manifestPath("resourceProfile", "profileId"),
    );
  }
  const range = options.contractRange ?? options.supportedContractRange;
  if (range === undefined) {
    return malformed(
      "an explicit supported contract range in declarative loader options",
      "missing contract range",
      optionsPath("contractRange"),
    );
  }
  if (!isRevisionInRange(manifest.contractRevision, range)) {
    return failure(
      "SYTUI_CONTRACT_REVISION_UNSUPPORTED",
      "contract-mismatch",
      `contract revision in ${range}`,
      manifest.contractRevision,
      "publish against a contract revision supported by this host",
      "after-correction",
      manifestPath("contractRevision"),
    );
  }
  if (
    manifest.semanticHash !== CONTRACT_SEMANTIC_HASH ||
    (options.expectedSemanticHash !== undefined &&
      options.expectedSemanticHash !== CONTRACT_SEMANTIC_HASH)
  ) {
    return failure(
      "SYTUI_HASH_MISMATCH",
      "contract-mismatch",
      CONTRACT_SEMANTIC_HASH,
      options.expectedSemanticHash ?? manifest.semanticHash,
      "publish against the trusted SyTUI semantic contract",
      "never",
      manifest.semanticHash !== CONTRACT_SEMANTIC_HASH
        ? manifestPath("semanticHash")
        : optionsPath("expectedSemanticHash"),
    );
  }
  const limits = mergeLimits(options.resourceLimits);
  if (!validLimits(limits)) {
    return malformed(
      "non-negative safe integer host resource limits",
      "invalid resource limits",
      optionsPath("resourceLimits"),
    );
  }
  const limitFailure = validateLimits(manifest.resourceProfile, resources, packageBytes, limits);
  if (!limitFailure.ok) return limitFailure;
  const authorityResult = validateDeclarativeAuthority(manifest.resourceProfile);
  if (!authorityResult.ok) return authorityResult;
  if (source.kind === "local" && options.devMode !== true) {
    return failure(
      "SYTUI_MANIFEST_MALFORMED",
      "invalid-input",
      "an explicit dev mode for mutable local package paths",
      "local source",
      "enable devMode only for local development packages; publish immutable artifacts for normal loading",
      "after-correction",
      sourcePath("kind"),
    );
  }
  const provenance = validateRegistryProvenance(manifest, source, options);
  if (!provenance.ok) return provenance;
  return resolveCapabilities(manifest, options.capabilities ?? [], optionsPath("capabilities"));
}

function validateSourceBinding(
  source: DeclarativePackageSource,
  expectedSource: DeclarativePackageSource,
): ContractResult<null> {
  const mismatch =
    source.kind !== expectedSource.kind ||
    (source.kind === "registry" &&
      (expectedSource.kind !== "registry" || source.reference !== expectedSource.reference)) ||
    (source.kind === "local" &&
      (expectedSource.kind !== "local" || source.path !== expectedSource.path));
  if (mismatch) {
    const path =
      source.kind !== expectedSource.kind
        ? "kind"
        : source.kind === "registry"
          ? "reference"
          : source.kind === "local"
            ? "path"
            : "kind";
    return failure(
      "SYTUI_HASH_MISMATCH",
      "contract-mismatch",
      "the package source to match the host-owned acquisition identity",
      "source identity mismatch",
      "load the package through the source selected by the host and preserve its acquisition identity",
      "never",
      sourcePath(path),
    );
  }
  return contractSuccess(null);
}

function validateRegistryProvenance(
  manifest: DeclarativeManifest,
  source: DeclarativePackageSource,
  options: DeclarativeLoaderOptions,
): ContractResult<null> {
  if (source.kind !== "registry") return contractSuccess(null);
  if (manifest.provenanceDigest === null) {
    return failure(
      "SYTUI_HASH_MISMATCH",
      "contract-mismatch",
      "a registry package provenance digest matching the host-trusted record",
      "missing provenance digest",
      "select a registry package whose immutable provenance record is trusted by this host",
      "never",
      manifestPath("provenanceDigest"),
    );
  }
  const expectedDigest = options.expectedProvenanceDigest;
  const expectedRecord = options.expectedProvenance;
  if (expectedRecord === undefined) {
    return failure(
      "SYTUI_HASH_MISMATCH",
      "contract-mismatch",
      "a host-trusted expected registry provenance identity record",
      expectedDigest === undefined
        ? "missing expected provenance"
        : "provenance digest without identity record",
      "configure the host registry identity record before loading this package",
      "never",
      optionsPath("expectedProvenance"),
    );
  }
  if (
    expectedDigest !== undefined &&
    expectedRecord !== undefined &&
    expectedDigest !== expectedRecord.provenanceDigest
  ) {
    return provenanceMismatch(optionsPath("expectedProvenanceDigest"));
  }
  if (expectedDigest !== undefined && manifest.provenanceDigest !== expectedDigest) {
    return provenanceMismatch(manifestPath("provenanceDigest"));
  }
  if (
    expectedRecord !== undefined &&
    (expectedRecord.packageId !== manifest.packageId ||
      expectedRecord.reference !== source.reference ||
      expectedRecord.artifactDigest !== manifest.artifactDigest ||
      expectedRecord.provenanceDigest !== manifest.provenanceDigest)
  ) {
    return provenanceMismatch(manifestPath("provenanceDigest"));
  }
  return contractSuccess(null);
}

function provenanceMismatch(path: string): ContractResult<never> {
  return failure(
    "SYTUI_HASH_MISMATCH",
    "contract-mismatch",
    "the registry package identity and provenance to match the host-trusted record",
    "provenance identity mismatch",
    "select the exact registry package and immutable provenance record expected by this host",
    "never",
    path,
  );
}

function isTerminalCapability(value: string): boolean {
  return /^(?:filesystem|host|network|process|pty|shell|terminal|tty|wasi)(?:[.:/_-]|$)/iu.test(
    value,
  );
}

function validateExtensionApi(
  manifest: DeclarativeManifest,
  options: DeclarativeLoaderOptions,
): ContractResult<null> {
  const extensionApi: unknown = manifest.extensionApi;
  if (extensionApi === undefined) {
    return failure(
      "SYTUI_EXTENSION_API_RANGE_MISSING",
      "contract-mismatch",
      "a declared extensionApi major.minor range",
      "missing extensionApi",
      "publish the declarative package with an extensionApi range before loading it",
      "never",
      manifestPath("extensionApi"),
    );
  }
  if (!isValidExtensionApiRange(extensionApi)) {
    return failure(
      "SYTUI_EXTENSION_API_RANGE_INVALID",
      "invalid-input",
      "a string extensionApi major.minor comparator range",
      safeValue(extensionApi),
      "set extensionApi to one or more supported major.minor comparators",
      "never",
      manifestPath("extensionApi"),
    );
  }
  const extensionApiVersion = options.extensionApiVersion ?? SYTUI_EXTENSION_API_VERSION;
  if (!isValidExtensionApiVersion(extensionApiVersion)) {
    return malformed(
      "a valid host extension API major.minor version",
      safeValue(extensionApiVersion),
      optionsPath("extensionApiVersion"),
    );
  }
  if (!satisfiesExtensionApi(extensionApiVersion, extensionApi)) {
    return failure(
      "SYTUI_EXTENSION_API_UNSUPPORTED",
      "contract-mismatch",
      `extensionApi ${extensionApiVersion} satisfies the declared range`,
      "incompatible extensionApi range",
      "publish the declarative package for this host API range or select a compatible SyTUI host build",
      "never",
      manifestPath("extensionApi"),
    );
  }
  return contractSuccess(null);
}

function validateDeclarativeAuthority(profile: ResourceProfile): ContractResult<null> {
  const authorityBudgets = [
    ["terminalOperations", profile.terminalOperations],
    ["writeBoundaries", profile.writeBoundaries],
    ["persistentStateBytes", profile.persistentStateBytes],
  ] as const;
  const nonZeroAuthority = authorityBudgets.find(([, value]) => value !== 0);
  if (nonZeroAuthority === undefined) return contractSuccess(null);
  return failure(
    "SYTUI_EXTENSION_TERMINAL_AUTHORITY_DENIED",
    "invalid-input",
    "zero terminalOperations, writeBoundaries, and persistentStateBytes for declarative packages",
    `${nonZeroAuthority[0]}:${nonZeroAuthority[1]}`,
    "publish a value-only declarative package with zero terminal and persistent-state budgets",
    "never",
    manifestPath("resourceProfile", nonZeroAuthority[0]),
  );
}

function resolveCapabilities(
  manifest: DeclarativeManifest,
  capabilities: readonly string[],
  capabilitiesPath: string,
): ContractResult<DeclarativeCapabilityResolution> {
  if (capabilities.some((capability) => !isContractIdentifier(capability))) {
    return malformed(
      "bounded host capability identifiers",
      "invalid capabilities",
      capabilitiesPath,
    );
  }
  const grantedCapabilityScopes: DeclarativeCapabilityGrant[] = [];
  const grantedCapabilities: string[] = [];
  for (let index = 0; index < manifest.capabilityRequests.length; index += 1) {
    const request = manifest.capabilityRequests[index];
    if (request === undefined) continue;
    const requestPath = manifestPath("capabilityRequests", index);
    if (isTerminalCapability(request.capability)) {
      if (request.required) {
        return failure(
          "SYTUI_EXTENSION_CAPABILITY_DENIED",
          "unavailable-capability",
          "capabilities that do not grant terminal, process, or host authority",
          request.capability,
          "remove the terminal-authority capability; declarative packages are value-only",
          "never",
          appendPath(requestPath, "capability"),
        );
      }
      continue;
    }
    // Host policy names are usable only for the exact input scope admitted by
    // this value-only loader; package requests cannot widen that scope.
    const available = request.scope === "input" && capabilities.includes(request.capability);
    if (request.required && !available) {
      return failure(
        "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
        "unavailable-capability",
        request.capability,
        "unavailable",
        "enable the required capability or select a package with optional capability use",
        "after-correction",
        appendPath(requestPath, "capability"),
      );
    }
    if (available) {
      grantedCapabilityScopes.push(
        Object.freeze({ capability: request.capability, scope: "input" }),
      );
      if (!grantedCapabilities.includes(request.capability)) {
        grantedCapabilities.push(request.capability);
      }
    }
  }
  return contractSuccess(
    Object.freeze({
      grantedCapabilities: Object.freeze(grantedCapabilities),
      grantedCapabilityScopes: Object.freeze(grantedCapabilityScopes),
    }),
  );
}

export function validateLimits(
  profile: ResourceProfile,
  resources: DeclarativePackageResources,
  packageBytes: number,
  limits: DeclarativePackageLimits,
): ContractResult<null> {
  const counts: Readonly<Record<string, number>> = {
    packageBytes,
    themes: resources.themes.length,
    tokenSets: resources.tokenSets.length,
    tokenValues: resources.tokenSets.reduce(
      (count, tokenSet) =>
        count + Object.keys(tokenSet.values).length + Object.keys(tokenSet.aliases).length,
      0,
    ),
    keymaps: resources.keymaps.length,
    keyBindings: resources.keymaps.reduce((count, keymap) => count + keymap.bindings.length, 0),
    recipes: resources.recipes.length,
    recipeVariants: resources.recipes.reduce((count, recipe) => count + recipe.variants.length, 0),
    iconSets: resources.iconSets.length,
    icons: resources.iconSets.reduce((count, iconSet) => count + iconSet.icons.length, 0),
    sceneTemplates: resources.sceneTemplates.length,
    sceneNodes: resources.sceneTemplates.reduce(
      (count, template) => count + countSceneNodes(template.root),
      0,
    ),
  };
  for (const field of PACKAGE_LIMIT_FIELDS) {
    const count = counts[field];
    if (count === undefined || count > limits[field]) {
      return failure(
        "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
        "resource-limit",
        `${field} no greater than ${limits[field]}`,
        `${field}:${count ?? "unknown"}`,
        "reduce the declarative package to the host resource limit",
        "after-correction",
        packageLimitPath(field),
      );
    }
  }
  for (const field of RESOURCE_FIELDS) {
    if (profile[field] > limits[field]) {
      return failure(
        "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
        "resource-limit",
        `${field} no greater than ${limits[field]}`,
        `${field}:${profile[field]}`,
        "publish a package with a resource profile within the host limit",
        "after-correction",
        manifestPath("resourceProfile", field),
      );
    }
  }
  const maximumTemplateNodes = resources.sceneTemplates.reduce(
    (maximum, template) => Math.max(maximum, countSceneNodes(template.root)),
    0,
  );
  const maximumTemplateDepth = resources.sceneTemplates.reduce(
    (maximum, template) => Math.max(maximum, countSceneDepth(template.root)),
    0,
  );
  if (maximumTemplateNodes > profile.sceneNodes || maximumTemplateDepth > profile.sceneDepth) {
    return failure(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
      "resource-limit",
      `scene templates within declared profile ${profile.sceneNodes}:${profile.sceneDepth}`,
      `${maximumTemplateNodes}:${maximumTemplateDepth}`,
      "publish a resource profile that bounds every declarative scene template",
      "after-correction",
      manifestPath(
        "resourceProfile",
        maximumTemplateNodes > profile.sceneNodes ? "sceneNodes" : "sceneDepth",
      ),
    );
  }
  return contractSuccess(null);
}

function packageLimitPath(field: (typeof PACKAGE_LIMIT_FIELDS)[number]): string {
  switch (field) {
    case "packageBytes":
      return "/";
    case "themes":
      return fieldPath("resources", "themes");
    case "tokenSets":
    case "tokenValues":
      return fieldPath("resources", "tokenSets");
    case "keymaps":
    case "keyBindings":
      return fieldPath("resources", "keymaps");
    case "recipes":
    case "recipeVariants":
      return fieldPath("resources", "recipes");
    case "iconSets":
    case "icons":
      return fieldPath("resources", "iconSets");
    case "sceneTemplates":
    case "sceneNodes":
      return fieldPath("resources", "sceneTemplates");
  }
}

export function parseLoaderOptions(value: unknown): ContractResult<DeclarativeLoaderOptions> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) return normalized;
  const object = asObject(normalized.value);
  if (object === null) {
    return malformed(
      "closed declarative loader options",
      safeValue(normalized.value),
      optionsPath(),
    );
  }
  if (!hasOnlyKeys(object, LOADER_OPTION_KEYS)) {
    return malformed(
      "closed declarative loader options",
      safeValue(object),
      firstUnexpectedKeyPath(object, LOADER_OPTION_KEYS, optionsPath()),
    );
  }
  const platform = readString(object, "platform");
  const profile = readString(object, "profile");
  const expectedSourceValue = object["expectedSource"];
  const expectedSource =
    expectedSourceValue === undefined
      ? undefined
      : parseSource(expectedSourceValue, optionsPath("expectedSource"));
  const contractRange = optionalText(object["contractRange"]);
  const supportedContractRange = optionalText(object["supportedContractRange"]);
  const provenance = parseProvenanceOptions(
    object,
    optionsPath("expectedProvenance"),
    optionsPath("expectedProvenanceDigest"),
  );
  const expectedSemanticHash = optionalDigest(object["expectedSemanticHash"]);
  const extensionApiVersion = optionalText(object["extensionApiVersion"]);
  const capabilities = optionalIdentifierArray(object["capabilities"], MAX_CAPABILITIES);
  const resourceLimits = parseResourceLimitOverrides(object["resourceLimits"]);
  const devMode = object["devMode"];
  const invalidPath = invalidLoaderOptionPath(
    platform,
    profile,
    contractRange,
    supportedContractRange,
    expectedSemanticHash,
    extensionApiVersion,
    capabilities,
    resourceLimits,
    devMode,
  );
  if (platform === null || profile === null) {
    return malformed(
      "bounded declarative loader options",
      "invalid host policy",
      invalidPath ?? optionsPath(platform === null ? "platform" : "profile"),
    );
  }
  if (
    contractRange === null ||
    supportedContractRange === null ||
    expectedSemanticHash === null ||
    extensionApiVersion === null ||
    capabilities === null ||
    resourceLimits === null
  ) {
    return malformed(
      "bounded declarative loader options",
      "invalid host policy",
      invalidPath ??
        (resourceLimits === null
          ? resourceLimitsFailurePath(object["resourceLimits"], optionsPath("resourceLimits"))
          : optionsPath("contractRange")),
    );
  }
  if (expectedSource === undefined) {
    return malformed(
      "a host-owned expected package source",
      "missing expected source",
      optionsPath("expectedSource"),
    );
  }
  if (!expectedSource.ok) return expectedSource;
  if (devMode !== undefined && typeof devMode !== "boolean") {
    return malformed("bounded declarative loader options", "invalid host policy", invalidPath);
  }
  if (invalidPath !== undefined) {
    return malformed("bounded declarative loader options", "invalid host policy", invalidPath);
  }
  if (!provenance.ok) return provenance;
  const parsedOptions: DeclarativeLoaderOptions = {
    platform,
    profile,
    expectedSource: expectedSource.value,
    ...(contractRange === undefined ? {} : { contractRange }),
    ...(supportedContractRange === undefined ? {} : { supportedContractRange }),
    ...provenance.value,
    ...(expectedSemanticHash === undefined ? {} : { expectedSemanticHash }),
    ...(extensionApiVersion === undefined ? {} : { extensionApiVersion }),
    ...(capabilities === undefined ? {} : { capabilities }),
    ...(resourceLimits === undefined ? {} : { resourceLimits }),
    ...(devMode === undefined ? {} : { devMode }),
  };
  return contractSuccess(Object.freeze(parsedOptions));
}

function invalidLoaderOptionPath(
  platform: string | null,
  profile: string | null,
  contractRange: string | null | undefined,
  supportedContractRange: string | null | undefined,
  expectedSemanticHash: string | null | undefined,
  extensionApiVersion: string | null | undefined,
  capabilities: readonly string[] | null | undefined,
  resourceLimits:
    | Readonly<Partial<Record<keyof DeclarativePackageLimits, number>>>
    | null
    | undefined,
  devMode: JsonValue | undefined,
): string | undefined {
  if (platform === null || !isContractIdentifier(platform)) return optionsPath("platform");
  if (profile === null || !isContractIdentifier(profile)) return optionsPath("profile");
  if (contractRange === null) return optionsPath("contractRange");
  if (supportedContractRange === null) return optionsPath("supportedContractRange");
  if (contractRange !== undefined && supportedContractRange !== undefined)
    return optionsPath("contractRange");
  if (expectedSemanticHash === null) return optionsPath("expectedSemanticHash");
  if (
    extensionApiVersion === null ||
    (extensionApiVersion !== undefined && !isValidExtensionApiVersion(extensionApiVersion))
  )
    return optionsPath("extensionApiVersion");
  if (capabilities === null) return optionsPath("capabilities");
  if (resourceLimits === null) return undefined;
  if (devMode !== undefined && typeof devMode !== "boolean") return optionsPath("devMode");
  return undefined;
}

function parseProvenanceOptions(
  object: Readonly<Record<string, JsonValue>>,
  expectedProvenancePath: string,
  expectedProvenanceDigestPath: string,
): ContractResult<
  Readonly<{
    readonly expectedProvenance?: DeclarativeProvenanceRecord;
    readonly expectedProvenanceDigest?: string;
  }>
> {
  const expectedProvenance = parseExpectedProvenance(object["expectedProvenance"]);
  const expectedProvenanceDigest = optionalDigest(object["expectedProvenanceDigest"]);
  if (expectedProvenance === null || expectedProvenanceDigest === null) {
    return malformed(
      "bounded host registry provenance options",
      "invalid provenance",
      expectedProvenance === null
        ? expectedProvenanceFailurePath(object["expectedProvenance"], expectedProvenancePath)
        : expectedProvenanceDigestPath,
    );
  }
  return contractSuccess(
    Object.freeze({
      ...(expectedProvenance === undefined ? {} : { expectedProvenance }),
      ...(expectedProvenanceDigest === undefined ? {} : { expectedProvenanceDigest }),
    }),
  );
}

function parseExpectedProvenance(
  value: JsonValue | undefined,
): DeclarativeProvenanceRecord | undefined | null {
  if (value === undefined) return undefined;
  const object = asObject(value);
  if (
    object === null ||
    !hasExactKeys(object, ["artifactDigest", "packageId", "provenanceDigest", "reference"])
  ) {
    return null;
  }
  const packageId = readString(object, "packageId");
  const reference = readString(object, "reference");
  const artifactDigest = optionalDigest(object["artifactDigest"]);
  const provenanceDigest = optionalDigest(object["provenanceDigest"]);
  if (
    packageId === null ||
    !isContractIdentifier(packageId) ||
    reference === null ||
    !isContractIdentifier(reference) ||
    artifactDigest === undefined ||
    artifactDigest === null ||
    provenanceDigest === undefined ||
    provenanceDigest === null
  ) {
    return null;
  }
  return Object.freeze({ packageId, reference, artifactDigest, provenanceDigest });
}

function expectedProvenanceFailurePath(value: JsonValue | undefined, path: string): string {
  const object = asObject(value);
  if (object === null) return path;
  const keys = ["artifactDigest", "packageId", "provenanceDigest", "reference"] as const;
  if (!hasExactKeys(object, keys)) return firstKeyMismatchPath(object, keys, path);
  const packageId = readString(object, "packageId");
  const reference = readString(object, "reference");
  const artifactDigest = optionalDigest(object["artifactDigest"]);
  return appendPath(
    path,
    packageId === null || !isContractIdentifier(packageId)
      ? "packageId"
      : reference === null || !isContractIdentifier(reference)
        ? "reference"
        : artifactDigest === undefined || artifactDigest === null
          ? "artifactDigest"
          : "provenanceDigest",
  );
}

export function parseResourceLimitOverrides(
  value: JsonValue | undefined,
): Readonly<Partial<Record<keyof DeclarativePackageLimits, number>>> | undefined | null {
  if (value === undefined) return undefined;
  const object = asObject(value);
  if (object === null) return null;
  const output: Partial<Record<keyof DeclarativePackageLimits, number>> = {};
  for (const key of Object.keys(object)) {
    if (!isLimitField(key)) return null;
    const limit = object[key];
    if (typeof limit !== "number" || !isLimitValue(limit)) return null;
    output[key] = limit;
  }
  return Object.freeze(output);
}

function resourceLimitsFailurePath(value: JsonValue | undefined, path: string): string {
  const object = asObject(value);
  if (object === null) return path;
  const keys = [...PACKAGE_LIMIT_FIELDS, ...RESOURCE_FIELDS];
  const unexpected = firstUnexpectedKeyPath(object, keys, path);
  if (unexpected !== undefined) return unexpected;
  for (const key of Object.keys(object).toSorted()) {
    const limit = object[key];
    if (typeof limit !== "number" || !isLimitValue(limit)) return appendPath(path, key);
  }
  return path;
}

export function isLimitField(value: string): value is keyof DeclarativePackageLimits {
  return (
    PACKAGE_LIMIT_FIELDS.some((field) => field === value) ||
    RESOURCE_FIELDS.some((field) => field === value)
  );
}

export function mergeLimits(
  overrides: Partial<DeclarativePackageLimits> | undefined,
): DeclarativePackageLimits {
  return Object.freeze({ ...DEFAULT_DECLARATIVE_PACKAGE_LIMITS, ...overrides });
}

export function validLimits(limits: DeclarativePackageLimits): boolean {
  for (const field of PACKAGE_LIMIT_FIELDS) {
    if (!isLimitValue(limits[field])) return false;
  }
  for (const field of RESOURCE_FIELDS) {
    if (!isLimitValue(limits[field])) return false;
  }
  return true;
}

export function isLimitValue(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}
