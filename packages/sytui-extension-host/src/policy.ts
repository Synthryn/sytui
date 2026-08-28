import {
  SYTUI_CORE_REVISION,
  isContractIdentifier,
  isSha256Digest,
  normalizeJsonValue,
  serializeCanonicalJson,
  type JsonObject,
  type JsonValue,
  type ResourceProfile,
} from "@sytui/spec";
import {
  isValidExtensionApiRange,
  isValidExtensionApiVersion,
  satisfiesExtensionApi,
  SYTUI_EXTENSION_API_VERSION,
} from "@sytui/extension-sdk";
import {
  isLegacyCompatibilityActive,
  parseLegacyExtensionApiCompatibility,
} from "./legacy-compatibility.ts";

import {
  componentFailure,
  componentSuccess,
  MAX_COMPONENT_CAPABILITIES,
  MAX_COMPONENT_IMPORTS,
  type ComponentCapabilityRequest,
  type ComponentHostAdmissionOptions,
  type ComponentHostAdmission,
  type ComponentHostPolicy,
  type ComponentHostResult,
  type ComponentImportRule,
  type ComponentManifest,
  type ComponentRunnerBudget,
} from "./contracts.ts";
import {
  detachJsonValue,
  hasExactDataKeys,
  immutableArray,
  immutableRecord,
  isDetachedArray,
  readDataProperty,
  MISSING_DATA_PROPERTY,
  type JsonPreflightLimits,
} from "./detached-record.ts";
import { containsString, resolveGrant } from "./grant-policy.ts";
import { encodeUtf8 } from "./trusted-bytes.ts";
import { rememberAdmissionOptions, snapshotAdmissionOptions } from "./admission-options.ts";

export { admissionOptionsValue } from "./admission-options.ts";

const MANIFEST_KEYS = [
  "artifactDigest",
  "artifactVersion",
  "capabilityRequests",
  "contractId",
  "contractRevision",
  "contributionId",
  "displayName",
  "extensionClass",
  "imports",
  "installationId",
  "instanceId",
  "licenseExpression",
  "manifestRevision",
  "packageId",
  "platforms",
  "provenanceDigest",
  "publisher",
  "resourceProfile",
  "semanticHash",
  "stateSchemaRevision",
];
const POLICY_KEYS = [
  "applicationCapabilities",
  "importAllowlist",
  "resourceLimits",
  "supportedCapabilities",
  "userCapabilities",
];
const POLICY_OPTIONAL_KEYS = ["trustedArtifact"];
const RESOURCE_KEYS = [
  "eventsPerSecond",
  "executionMicros",
  "hostCallMicros",
  "memoryBytes",
  "messageBytes",
  "outputBytes",
  "pendingTasks",
  "persistentStateBytes",
  "profileId",
  "restartsPerMinute",
  "revision",
  "sceneDepth",
  "sceneNodes",
  "stackBytes",
  "terminalOperations",
  "writeBoundaries",
];
const NUMERIC_RESOURCE_KEYS = [
  "memoryBytes",
  "stackBytes",
  "executionMicros",
  "hostCallMicros",
  "messageBytes",
  "sceneNodes",
  "sceneDepth",
  "pendingTasks",
  "eventsPerSecond",
  "outputBytes",
  "terminalOperations",
  "writeBoundaries",
  "persistentStateBytes",
  "restartsPerMinute",
] as const;
const REQUIRED_POSITIVE_RESOURCE_KEYS = [
  "memoryBytes",
  "stackBytes",
  "executionMicros",
  "hostCallMicros",
  "messageBytes",
  "sceneNodes",
  "sceneDepth",
  "eventsPerSecond",
  "outputBytes",
] as const;
const MAX_IDENTIFIER_LENGTH = 128;

const MANIFEST_PREFLIGHT_LIMITS: JsonPreflightLimits = Object.freeze({
  maxDepth: 16,
  maxContainerEntries: 256,
  maxNodes: 1_024,
  maxKeys: 512,
  maxStringCodeUnits: 128 * 1_024,
  maxStringBytes: 256 * 1_024,
  maxWork: 1_024 * 1_024,
});
const POLICY_PREFLIGHT_LIMITS: JsonPreflightLimits = Object.freeze({
  maxDepth: 16,
  maxContainerEntries: 1_024,
  maxNodes: 4_096,
  maxKeys: 2_048,
  maxStringCodeUnits: 2 * 1_024 * 1_024,
  maxStringBytes: 2 * 1_024 * 1_024,
  maxWork: 8 * 1_024 * 1_024,
});

const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_HAS_OWN = Object.hasOwn;
const REFLECT_APPLY = Reflect.apply;
const NUMBER_IS_SAFE_INTEGER = Number.isSafeInteger;
const STRING_CHAR_CODE_AT = String.prototype["charCodeAt"];
const POLICY_DETAILS = new WeakMap<object, JsonValue | undefined>();
const WEAK_MAP_GET = captureMethod<
  WeakMap<object, JsonValue | undefined>,
  [object],
  JsonValue | undefined
>(WeakMap.prototype, "get");
const WEAK_MAP_SET = captureMethod<
  WeakMap<object, JsonValue | undefined>,
  [object, JsonValue | undefined],
  WeakMap<object, JsonValue | undefined>
>(WeakMap.prototype, "set");

export function admitComponentHost(
  manifestValue: unknown,
  policyValue: unknown,
  options: ComponentHostAdmissionOptions = {},
): ComponentHostResult<ComponentHostAdmission> {
  const optionsSnapshot = snapshotAdmissionOptions(options);
  if (optionsSnapshot === null) return invalidOptions();
  const manifest = parseManifest(manifestValue);
  if (!manifest.ok) return manifest;
  const policy = parsePolicy(policyValue);
  if (!policy.ok) return policy;
  const compatibility = validateExtensionApi(manifest.value, policy.value, optionsSnapshot);
  if (!compatibility.ok) return compatibility;
  const resources = validateResourceGrant(
    manifest.value.resourceProfile,
    policy.value.resourceLimits,
  );
  if (!resources.ok) return resources;
  const grant = resolveGrant(manifest.value, policy.value);
  if (!grant.ok) return grant;
  const admission = immutableRecord<ComponentHostAdmission>([
    ["manifest", manifest.value],
    ["policy", policy.value],
    ["grant", grant.value],
  ]);
  rememberAdmissionOptions(admission, optionsSnapshot);
  return componentSuccess(admission);
}

export function trustedArtifactValue(policy: ComponentHostPolicy): JsonValue | undefined {
  return REFLECT_APPLY(WEAK_MAP_GET, POLICY_DETAILS, [policy]);
}

export function normalizeComponentJson(
  value: unknown,
  operation: string,
): ComponentHostResult<JsonValue> {
  const normalized = normalizeJsonValue(value);
  if (normalized.ok) return componentSuccess(normalized.value);
  return componentFailure(
    "SYTUI_COMPONENT_INVALID_INPUT",
    "invalid-input",
    operation,
    ["one acyclic closed JSON value"],
    [normalized.error.code],
    "send bounded value-only Component data without accessors or executable values",
  );
}

export function canonicalByteLength(value: JsonValue): number {
  return encodeUtf8(serializeCanonicalJson(value)).byteLength;
}

export function runnerBudget(profile: ResourceProfile): ComponentRunnerBudget {
  return {
    memoryBytes: profile.memoryBytes,
    stackBytes: profile.stackBytes,
    executionMicros: profile.executionMicros,
    hostCallMicros: profile.hostCallMicros,
    messageBytes: profile.messageBytes,
    sceneNodes: profile.sceneNodes,
    sceneDepth: profile.sceneDepth,
    pendingTasks: profile.pendingTasks,
    eventsPerSecond: profile.eventsPerSecond,
    outputBytes: profile.outputBytes,
  };
}

function normalizeAdmissionJson(
  value: unknown,
  operation: string,
  limits: JsonPreflightLimits,
): ComponentHostResult<JsonValue> {
  const normalized = detachJsonValue(value, limits);
  if (normalized.ok) return componentSuccess(normalized.value);
  return componentFailure(
    "SYTUI_COMPONENT_INVALID_INPUT",
    "invalid-input",
    operation,
    ["one acyclic closed JSON value"],
    ["malformed boundary value"],
    "send bounded value-only Component data without accessors or executable values",
  );
}

function parseManifest(value: unknown): ComponentHostResult<ComponentManifest> {
  const normalized = normalizeAdmissionJson(value, "component.manifest", MANIFEST_PREFLIGHT_LIMITS);
  if (!normalized.ok) return normalized;
  const object = asObject(normalized.value);
  if (object === null || !hasExactKeys(object, MANIFEST_KEYS, ["extensionApi"])) {
    return invalidManifest("a closed Component manifest", "malformed manifest fields");
  }
  const manifestRevision = readString(object, "manifestRevision");
  const packageId = readIdentifier(object, "packageId");
  const artifactVersion = readString(object, "artifactVersion");
  const artifactDigest = readString(object, "artifactDigest");
  const contractId = readString(object, "contractId");
  const contractRevision = readString(object, "contractRevision");
  const semanticHash = readString(object, "semanticHash");
  const extensionApi = optionalString(object, "extensionApi");
  const contributionId = readIdentifier(object, "contributionId");
  const installationId = readIdentifier(object, "installationId");
  const instanceId = readIdentifier(object, "instanceId");
  const displayName = readString(object, "displayName");
  const extensionClass = readString(object, "extensionClass");
  const stateSchemaRevision = readString(object, "stateSchemaRevision");
  const licenseExpression = readString(object, "licenseExpression");
  const imports = parseStringList(object["imports"], MAX_COMPONENT_IMPORTS, isImportIdentifier);
  const capabilityRequests = parseCapabilityRequests(object["capabilityRequests"]);
  const resourceProfile = parseResourceProfile(object["resourceProfile"]);
  const platforms = parseStringList(object["platforms"], 16, isContractIdentifier);
  const publisher = parsePublisher(object["publisher"]);
  const provenanceDigest =
    object["provenanceDigest"] === null
      ? null
      : typeof object["provenanceDigest"] === "string" && isSha256Digest(object["provenanceDigest"])
        ? object["provenanceDigest"]
        : undefined;
  const invalidManifestFields = hasTrue([
    manifestRevision !== "0.1",
    packageId === null,
    artifactVersion === null || !isArtifactVersion(artifactVersion),
    artifactDigest === null || !isSha256Digest(artifactDigest),
    contractId !== "sytui.core",
    contractRevision !== SYTUI_CORE_REVISION,
    semanticHash === null || !isSha256Digest(semanticHash),
    contributionId === null,
    installationId === null,
    instanceId === null,
    displayName === null ||
      displayName.length === 0 ||
      displayName.length > MAX_IDENTIFIER_LENGTH ||
      !isSafeText(displayName),
    extensionClass !== "component",
    stateSchemaRevision !== "0",
    imports === null,
    capabilityRequests === null,
    resourceProfile === null,
    platforms === null || platforms.length === 0,
    licenseExpression === null || !isLicenseExpression(licenseExpression),
    publisher === null,
    provenanceDigest === undefined,
  ]);
  if (invalidManifestFields) {
    return invalidManifest(
      "strict Component identity, contract, stateless lifecycle, imports, license, and profile",
      "invalid manifest value",
    );
  }
  if (extensionApi === null) {
    return invalidExtensionApi("invalid extensionApi value");
  }
  return componentSuccess(
    immutableRecord<ComponentManifest>([
      ["manifestRevision", "0.1" as const],
      ["packageId", requiredString(packageId)],
      ["artifactVersion", requiredString(artifactVersion)],
      ["artifactDigest", requiredString(artifactDigest)],
      ["contractId", "sytui.core" as const],
      ["contractRevision", SYTUI_CORE_REVISION],
      ["semanticHash", requiredString(semanticHash)],
      ...(extensionApi === undefined ? [] : [["extensionApi", extensionApi] as const]),
      ["contributionId", requiredString(contributionId)],
      ["installationId", requiredString(installationId)],
      ["instanceId", requiredString(instanceId)],
      ["displayName", requiredString(displayName)],
      ["extensionClass", "component" as const],
      ["imports", requiredValue(imports)],
      ["capabilityRequests", requiredValue(capabilityRequests)],
      ["resourceProfile", requiredValue(resourceProfile)],
      ["stateSchemaRevision", "0" as const],
      ["platforms", requiredValue(platforms)],
      ["licenseExpression", requiredString(licenseExpression)],
      ["publisher", requiredValue(publisher)],
      ["provenanceDigest", requiredDefined(provenanceDigest)],
    ]),
  );
}

function parsePolicy(value: unknown): ComponentHostResult<ComponentHostPolicy> {
  const normalized = normalizeAdmissionJson(value, "component.policy", POLICY_PREFLIGHT_LIMITS);
  if (!normalized.ok) return normalized;
  const object = asObject(normalized.value);
  if (
    object === null ||
    !hasExactKeys(object, POLICY_KEYS, [
      "extensionApiVersion",
      "requireExtensionApi",
      "legacyExtensionApiCompatibility",
      ...POLICY_OPTIONAL_KEYS,
    ])
  ) {
    return invalidPolicy("a closed host policy", "malformed policy fields");
  }
  const importAllowlist = parseImportRules(object["importAllowlist"]);
  const supportedCapabilities = parseStringList(
    object["supportedCapabilities"],
    MAX_COMPONENT_CAPABILITIES,
    isComponentCapability,
  );
  const applicationCapabilities = parseStringList(
    object["applicationCapabilities"],
    MAX_COMPONENT_CAPABILITIES,
    isComponentCapability,
  );
  const userCapabilities = parseStringList(
    object["userCapabilities"],
    MAX_COMPONENT_CAPABILITIES,
    isComponentCapability,
  );
  const resourceLimits = parseResourceProfile(object["resourceLimits"]);
  const extensionApiVersion = optionalString(object, "extensionApiVersion");
  const requireExtensionApi = object["requireExtensionApi"];
  const legacyExtensionApiCompatibility = parseLegacyExtensionApiCompatibility(
    object["legacyExtensionApiCompatibility"],
  );
  const trustedArtifact = object["trustedArtifact"];
  if (
    importAllowlist === null ||
    supportedCapabilities === null ||
    applicationCapabilities === null ||
    userCapabilities === null ||
    resourceLimits === null ||
    extensionApiVersion === null ||
    (extensionApiVersion !== undefined && !isValidExtensionApiVersion(extensionApiVersion)) ||
    (requireExtensionApi !== undefined && typeof requireExtensionApi !== "boolean") ||
    legacyExtensionApiCompatibility === null
  ) {
    return invalidPolicy("bounded imports, capabilities, and resources", "invalid policy value");
  }
  const policy = immutableRecord<ComponentHostPolicy>([
    ["importAllowlist", importAllowlist],
    ["supportedCapabilities", supportedCapabilities],
    ["applicationCapabilities", applicationCapabilities],
    ["userCapabilities", userCapabilities],
    ["resourceLimits", resourceLimits],
    ...(extensionApiVersion === undefined
      ? []
      : [["extensionApiVersion", extensionApiVersion] as const]),
    ...(requireExtensionApi === undefined
      ? []
      : [["requireExtensionApi", requireExtensionApi] as const]),
    ...(legacyExtensionApiCompatibility === undefined
      ? []
      : [["legacyExtensionApiCompatibility", legacyExtensionApiCompatibility] as const]),
  ]);
  REFLECT_APPLY(WEAK_MAP_SET, POLICY_DETAILS, [policy, trustedArtifact]);
  return componentSuccess(policy);
}

function validateExtensionApi(
  manifest: ComponentManifest,
  policy: ComponentHostPolicy,
  options: ComponentHostAdmissionOptions,
): ComponentHostResult<null> {
  const range = manifest.extensionApi;
  if (range === undefined) {
    const legacy = policy.legacyExtensionApiCompatibility;
    if (legacy === undefined) {
      return componentFailure(
        "SYTUI_COMPONENT_API_RANGE_MISSING",
        "contract-mismatch",
        "component.compatibility",
        ["a declared extensionApi major.minor range"],
        ["missing extensionApi"],
        "publish the Component with an extensionApi range before loading it",
        { instanceId: manifest.instanceId },
        "after-correction",
      );
    }
    const nowEpochMs = options.nowEpochMs ?? options.clock?.now() ?? Date.now();
    if (!isLegacyCompatibilityActive(legacy, nowEpochMs)) {
      return componentFailure(
        "SYTUI_COMPONENT_API_RANGE_MISSING",
        "contract-mismatch",
        "component.compatibility",
        ["a declared extensionApi major.minor range"],
        ["expired legacy extensionApi compatibility"],
        "publish the Component with an extensionApi range before the legacy compatibility window expires",
        { instanceId: manifest.instanceId },
        "after-correction",
      );
    }
    return componentSuccess(null);
  }
  if (!isValidExtensionApiRange(range)) {
    return componentFailure(
      "SYTUI_COMPONENT_API_RANGE_INVALID",
      "invalid-input",
      "component.compatibility",
      ["a space-separated major.minor extensionApi range"],
      ["invalid extensionApi range"],
      "set extensionApi to one or more supported major.minor comparators",
      { instanceId: manifest.instanceId },
      "after-correction",
    );
  }
  const version = policy.extensionApiVersion ?? SYTUI_EXTENSION_API_VERSION;
  if (!satisfiesExtensionApi(version, range)) {
    return componentFailure(
      "SYTUI_COMPONENT_API_UNSUPPORTED",
      "contract-mismatch",
      "component.compatibility",
      [`extensionApi ${version} satisfies the declared range`],
      ["incompatible extensionApi range"],
      "publish the Component for this host API range or select a compatible SyTUI host build",
      { instanceId: manifest.instanceId },
      "after-correction",
    );
  }
  return componentSuccess(null);
}

function invalidExtensionApi(received: string): ComponentHostResult<never> {
  return componentFailure(
    "SYTUI_COMPONENT_API_RANGE_INVALID",
    "invalid-input",
    "component.compatibility",
    ["a string extensionApi major.minor comparator range"],
    [received],
    "set extensionApi to one or more supported major.minor comparators",
  );
}

function parseResourceProfile(value: JsonValue | undefined): ResourceProfile | null {
  const object = asObject(value);
  if (object === null || !hasExactKeys(object, RESOURCE_KEYS)) return null;
  const profileId = readString(object, "profileId");
  if (profileId === null || !isContractIdentifier(profileId) || object["revision"] !== "0.1") {
    return null;
  }
  const values: Partial<Record<(typeof NUMERIC_RESOURCE_KEYS)[number], number>> = {};
  for (let index = 0; index < NUMERIC_RESOURCE_KEYS.length; index += 1) {
    const key = NUMERIC_RESOURCE_KEYS[index];
    const field = object[key];
    if (typeof field !== "number" || !NUMBER_IS_SAFE_INTEGER(field) || field < 0) return null;
    values[key] = field;
  }
  for (let index = 0; index < REQUIRED_POSITIVE_RESOURCE_KEYS.length; index += 1) {
    const key = REQUIRED_POSITIVE_RESOURCE_KEYS[index];
    if ((values[key] ?? 0) === 0) return null;
  }
  if (
    values.terminalOperations !== 0 ||
    values.writeBoundaries !== 0 ||
    values.persistentStateBytes !== 0
  ) {
    return null;
  }
  return immutableRecord<ResourceProfile>([
    ["profileId", profileId],
    ["revision", "0.1"],
    ["memoryBytes", requiredNumber(values.memoryBytes)],
    ["stackBytes", requiredNumber(values.stackBytes)],
    ["executionMicros", requiredNumber(values.executionMicros)],
    ["hostCallMicros", requiredNumber(values.hostCallMicros)],
    ["messageBytes", requiredNumber(values.messageBytes)],
    ["sceneNodes", requiredNumber(values.sceneNodes)],
    ["sceneDepth", requiredNumber(values.sceneDepth)],
    ["pendingTasks", requiredNumber(values.pendingTasks)],
    ["eventsPerSecond", requiredNumber(values.eventsPerSecond)],
    ["outputBytes", requiredNumber(values.outputBytes)],
    ["terminalOperations", 0],
    ["writeBoundaries", 0],
    ["persistentStateBytes", 0],
    ["restartsPerMinute", requiredNumber(values.restartsPerMinute)],
  ]);
}

function parseCapabilityRequests(
  value: JsonValue | undefined,
): readonly ComponentCapabilityRequest[] | null {
  if (!isJsonArray(value) || value.length > MAX_COMPONENT_CAPABILITIES) return null;
  const requests: ComponentCapabilityRequest[] = [];
  const identities: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index];
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["capability", "required", "scope"])) return null;
    const capability = readString(object, "capability");
    const scope = parseCapabilityRequestScope(readString(object, "scope"));
    if (
      capability === null ||
      !isContractIdentifier(capability) ||
      scope === null ||
      typeof object["required"] !== "boolean"
    ) {
      return null;
    }
    const identity = `${capability}\u0000${scope}`;
    if (containsString(identities, identity)) return null;
    identities[identities.length] = identity;
    requests[requests.length] = immutableRecord([
      ["capability", capability],
      ["required", object["required"]],
      ["scope", scope],
    ]);
  }
  return immutableArray(requests);
}

function parseImportRules(value: JsonValue | undefined): readonly ComponentImportRule[] | null {
  if (!isJsonArray(value) || value.length > MAX_COMPONENT_IMPORTS) return null;
  const rules: ComponentImportRule[] = [];
  const imports: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index];
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["capability", "importId"])) return null;
    const importId = readString(object, "importId");
    const capability = readString(object, "capability");
    if (
      importId === null ||
      !isComponentImport(importId) ||
      capability === null ||
      !isContractIdentifier(capability) ||
      !importMatchesCapability(importId, capability) ||
      containsString(imports, importId)
    ) {
      return null;
    }
    imports[imports.length] = importId;
    rules[rules.length] = immutableRecord([
      ["importId", importId],
      ["capability", capability],
    ]);
  }
  return immutableArray(rules);
}

function parsePublisher(
  value: JsonValue | undefined,
): Readonly<{ readonly name: string; readonly source: string }> | null {
  const object = asObject(value);
  if (object === null || !hasExactKeys(object, ["name", "source"])) return null;
  const name = readString(object, "name");
  const source = readString(object, "source");
  if (
    name === null ||
    name.length === 0 ||
    name.length > MAX_IDENTIFIER_LENGTH ||
    !isSafeText(name) ||
    source === null ||
    source.length === 0 ||
    source.length > 256 ||
    !isSafeText(source)
  ) {
    return null;
  }
  return immutableRecord([
    ["name", name],
    ["source", source],
  ]);
}

function validateResourceGrant(
  requested: ResourceProfile,
  limits: ResourceProfile,
): ComponentHostResult<null> {
  if (requested.profileId !== limits.profileId) {
    return componentFailure(
      "SYTUI_COMPONENT_RESOURCE_LIMIT",
      "resource-limit",
      "component.admit",
      [`resource profile ${limits.profileId}`],
      [`resource profile ${requested.profileId}`],
      "select the exact bounded host profile",
    );
  }
  for (let index = 0; index < NUMERIC_RESOURCE_KEYS.length; index += 1) {
    const key = NUMERIC_RESOURCE_KEYS[index];
    if (requested[key] > limits[key]) {
      return componentFailure(
        "SYTUI_COMPONENT_RESOURCE_LIMIT",
        "resource-limit",
        "component.admit",
        [`${key} no greater than ${limits[key]}`],
        [`${key}:${requested[key]}`],
        "reduce the Component resource profile before startup",
      );
    }
  }
  return componentSuccess(null);
}

function parseStringList(
  value: JsonValue | undefined,
  limit: number,
  predicate: (entry: string) => boolean,
): readonly string[] | null {
  if (!isJsonArray(value) || value.length > limit) return null;
  const output: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index];
    if (typeof entry !== "string" || !predicate(entry) || containsString(output, entry))
      return null;
    output[output.length] = entry;
  }
  return immutableArray(output);
}

function isComponentImport(value: string): boolean {
  return (
    value === "sytui:diagnostics/write" ||
    value === "sytui:task/timer" ||
    /^sytui:application\/[a-z][a-z0-9.-]{0,63}\/(?:command|snapshot)$/u.test(value)
  );
}

function isComponentCapability(value: string): boolean {
  return (
    value === "diagnostics.structured" ||
    value === "task.timer" ||
    /^application\.[a-z][a-z0-9.-]{0,63}\.(?:command|snapshot)$/u.test(value)
  );
}

function parseCapabilityRequestScope(
  value: string | null,
): ComponentCapabilityRequest["scope"] | null {
  return value === "global" || value === "instance" ? value : null;
}

function isImportIdentifier(value: string): boolean {
  return /^[a-z][a-z0-9.-]{0,63}:[A-Za-z0-9./_-]{1,128}$/u.test(value);
}

function importMatchesCapability(importId: string, capability: string): boolean {
  if (importId === "sytui:diagnostics/write") return capability === "diagnostics.structured";
  if (importId === "sytui:task/timer") return capability === "task.timer";
  const applicationImport =
    /^sytui:application\/([a-z][a-z0-9.-]{0,63})\/(command|snapshot)$/u.exec(importId);
  return (
    applicationImport !== null &&
    capability === `application.${applicationImport[1]}.${applicationImport[2]}`
  );
}

function isArtifactVersion(value: string): boolean {
  return /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?$/u.test(
    value,
  );
}

function isLicenseExpression(value: string): boolean {
  return value.length <= MAX_IDENTIFIER_LENGTH && /^[A-Za-z0-9][A-Za-z0-9.+() -]*$/u.test(value);
}

function isSafeText(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = REFLECT_APPLY(STRING_CHAR_CODE_AT, value, [index]);
    if (codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f)) return false;
  }
  return true;
}

function readIdentifier(object: JsonObject, key: string): string | null {
  const value = readString(object, key);
  return value !== null && value.length <= MAX_IDENTIFIER_LENGTH && isContractIdentifier(value)
    ? value
    : null;
}

function readString(object: JsonObject, key: string): string | null {
  const value = object[key];
  return typeof value === "string" ? value : null;
}

function optionalString(object: JsonObject, key: string): string | null | undefined {
  const value = readDataProperty(object, key);
  return value === MISSING_DATA_PROPERTY ? undefined : typeof value === "string" ? value : null;
}

function asObject(value: JsonValue | undefined): JsonObject | null {
  return typeof value === "object" && value !== null && !isJsonArray(value) ? value : null;
}

function isJsonArray(value: JsonValue | undefined): value is readonly JsonValue[] {
  return typeof value === "object" && value !== null && isDetachedArray(value);
}

function hasExactKeys(
  object: JsonObject,
  expected: readonly string[],
  optional: readonly string[] = [],
): boolean {
  return hasExactDataKeys(object, expected, optional);
}

function hasTrue(values: readonly boolean[]): boolean {
  for (let index = 0; index < values.length; index += 1) {
    if (values[index]) return true;
  }
  return false;
}

function requiredNumber(value: number | undefined): number {
  if (value === undefined) throw new Error("validated resource field is missing");
  return value;
}

function requiredString(value: string | null): string {
  if (value === null) throw new Error("validated manifest string is missing");
  return value;
}

function requiredValue<Value>(value: Value | null | undefined): Value {
  if (value === null || value === undefined) throw new Error("validated manifest value is missing");
  return value;
}

function requiredDefined<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("validated manifest value is missing");
  return value;
}

function invalidManifest(expected: string, received: string): ComponentHostResult<never> {
  return componentFailure(
    "SYTUI_COMPONENT_INVALID_INPUT",
    "invalid-input",
    "component.manifest",
    [expected],
    [received],
    "repair the closed Component manifest before startup",
  );
}

function invalidPolicy(expected: string, received: string): ComponentHostResult<never> {
  return componentFailure(
    "SYTUI_COMPONENT_INVALID_INPUT",
    "invalid-input",
    "component.policy",
    [expected],
    [received],
    "repair the host-owned policy before startup",
  );
}

function invalidOptions(): ComponentHostResult<never> {
  return componentFailure(
    "SYTUI_COMPONENT_INVALID_INPUT",
    "invalid-input",
    "component.options",
    ["a closed host options record with a finite nowEpochMs or data-backed clock"],
    ["malformed host options"],
    "provide value-only admission options without accessors or executable state",
  );
}

type CapturedMethod<Receiver, Arguments extends readonly unknown[], Result> = (
  this: Receiver,
  ...arguments_: Arguments
) => Result;

function captureMethod<Receiver, Arguments extends readonly unknown[], Result>(
  prototype: object,
  key: PropertyKey,
): CapturedMethod<Receiver, Arguments, Result> {
  const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(prototype, key);
  if (descriptor === undefined || !OBJECT_HAS_OWN(descriptor, "value")) {
    throw new TypeError("required intrinsic method is unavailable");
  }
  const candidate: unknown = descriptor.value;
  if (!isCapturedMethod<Receiver, Arguments, Result>(candidate)) {
    throw new TypeError("required intrinsic method is unavailable");
  }
  return candidate;
}

function isCapturedMethod<Receiver, Arguments extends readonly unknown[], Result>(
  value: unknown,
): value is CapturedMethod<Receiver, Arguments, Result> {
  return typeof value === "function";
}
