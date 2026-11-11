import { normalizeRichInitialValue } from "./style-registry-rich.ts";
import { contractErrorContext, contractFailure, type ContractResult } from "../spec/index.ts";

import {
  CURRENT_STYLE_EXTENSION_REVISION,
  CURRENT_STYLE_CATALOG_REVISION,
  CURRENT_STYLE_REGISTRY_REVISION,
  DEFAULT_STYLE_REGISTRY_NAMESPACE,
  MAX_STYLE_EXTENSION_BYTES,
  MAX_STYLE_EXTENSION_RANGES,
  MAX_STYLE_EXTENSION_UTILITIES,
  MAX_STYLE_EXTENSION_VARIANTS,
  STYLE_EXTENSION_CONTRACT_ID,
  STYLE_REGISTRY_CONTRACT_ID,
  MAX_STYLE_REGISTRY_BYTES,
  MAX_STYLE_REGISTRY_ENTRIES,
  type StyleExtensionRange,
  type StyleInitialValue,
  type StyleLengthValue,
  type StylePropertyMetadata,
  type StylePropertyReferenceMetadata,
  type StyleRegistryRegistrationInput,
  type StyleRegistryProvenance,
  type StyleRegistrySnapshot,
  type StyleRegistryValueType,
  type StyleSemanticColor,
  type StyleUtilityMetadata,
  type StyleVariantMetadata,
  type StyleVariantSource,
} from "./style-registry.ts";

const freeze = Object.freeze;
const MAX_BYTE_COUNT = 4_096;
const DECIMAL_PATTERN = /^(?:0|-?[1-9]\d*)$/u;
const UNSIGNED_DECIMAL_PATTERN = /^(?:0|[1-9]\d*)$/u;
const DIGEST_PATTERN = /^[a-f0-9]{16}$/u;
const REVISION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

export function normalizeSnapshot(
  value: unknown,
  input: StyleRegistryRegistrationInput,
): StyleRegistrySnapshot {
  const source = record(value, "native style registry snapshot");
  const registryContractId = stringField(source, "registryContractId", "registry_contract_id");
  const extensionContractId = stringField(source, "extensionContractId", "extension_contract_id");
  if (registryContractId !== STYLE_REGISTRY_CONTRACT_ID) {
    throw new TypeError("native style registry contract identity was not canonical");
  }
  if (extensionContractId !== STYLE_EXTENSION_CONTRACT_ID) {
    throw new TypeError("native style extension contract identity was not canonical");
  }
  const namespace = stringField(source, "namespace");
  const registryRevision = revisionField(source, "registryRevision", "registry_revision");
  const extensionRevision = revisionField(source, "extensionRevision", "extension_revision");
  const catalogRevision = revisionField(source, "catalogRevision", "catalog_revision");
  if (registryRevision !== CURRENT_STYLE_REGISTRY_REVISION) {
    throw new TypeError("native style registry revision was not current");
  }
  if (extensionRevision !== CURRENT_STYLE_EXTENSION_REVISION) {
    throw new TypeError("native style extension revision was not current");
  }
  if (catalogRevision !== CURRENT_STYLE_CATALOG_REVISION) {
    throw new TypeError("native style catalog revision was not current");
  }
  const registryIdentity = digestField(source, "registryIdentity", "registry_identity");
  const extensionIdentity = digestField(source, "extensionIdentity", "extension_identity");
  preflightSnapshot(source);
  const registryBytes = bytesField(
    source,
    "registryBytes",
    "registry_bytes",
    MAX_STYLE_REGISTRY_BYTES,
  );
  const extensionBytes = bytesField(
    source,
    "extensionBytes",
    "extension_bytes",
    MAX_STYLE_EXTENSION_BYTES,
  );
  const extensionRanges = arrayField(
    source,
    "extensionRanges",
    "extension_ranges",
    MAX_STYLE_EXTENSION_RANGES,
  ).map(normalizeRange);
  const properties = arrayField(source, "properties", undefined, MAX_STYLE_REGISTRY_ENTRIES).map(
    normalizeProperty,
  );
  const utilities = arrayField(source, "utilities", undefined, MAX_STYLE_EXTENSION_UTILITIES).map(
    normalizeUtility,
  );
  const variants = arrayField(source, "variants", undefined, MAX_STYLE_EXTENSION_VARIANTS).map(
    normalizeVariant,
  );
  if (
    extensionRanges.some((range) => range.namespace !== namespace) ||
    properties.some((property) => property.namespace !== namespace)
  ) {
    throw new TypeError("native style registry metadata used a different namespace");
  }
  if (namespace !== (input.namespace ?? DEFAULT_STYLE_REGISTRY_NAMESPACE)) {
    throw new TypeError("native style registry namespace disagreed with its request");
  }
  const provenanceValue = sourceValue(source, "provenance");
  const provenance =
    provenanceValue === undefined || provenanceValue === null
      ? freeze({
          catalogRevision,
          extensionContractId: STYLE_EXTENSION_CONTRACT_ID,
          extensionRevision,
          namespace,
          registryContractId: STYLE_REGISTRY_CONTRACT_ID,
          registryRevision,
        })
      : normalizeProvenance(provenanceValue);
  if (
    provenance.registryContractId !== registryContractId ||
    provenance.extensionContractId !== extensionContractId ||
    provenance.namespace !== namespace ||
    provenance.registryRevision !== registryRevision ||
    provenance.extensionRevision !== extensionRevision ||
    provenance.catalogRevision !== catalogRevision
  ) {
    throw new TypeError("native style registry provenance disagreed with its snapshot");
  }
  return freeze({
    catalogRevision,
    extensionBytes,
    extensionIdentity,
    extensionRanges: freeze(extensionRanges),
    namespace,
    properties: freeze(properties),
    provenance,
    registryBytes,
    registryIdentity,
    registryRevision,
    utilities: freeze(utilities),
    variants: freeze(variants),
    extensionRevision,
    extensionContractId: STYLE_EXTENSION_CONTRACT_ID,
    registryContractId: STYLE_REGISTRY_CONTRACT_ID,
  });
}

function preflightSnapshot(source: Readonly<Record<string, unknown>>): void {
  const registryBytes = sourceValue(source, "registryBytes", "registry_bytes");
  const extensionBytes = sourceValue(source, "extensionBytes", "extension_bytes");
  preflightBytes(registryBytes, MAX_STYLE_REGISTRY_BYTES, "native style registry bytes");
  preflightBytes(extensionBytes, MAX_STYLE_EXTENSION_BYTES, "native style extension bytes");
  preflightArray(source, "extensionRanges", "extension_ranges", MAX_STYLE_EXTENSION_RANGES);
  preflightArray(source, "properties", undefined, MAX_STYLE_REGISTRY_ENTRIES);
  preflightArray(source, "utilities", undefined, MAX_STYLE_EXTENSION_UTILITIES);
  preflightArray(source, "variants", undefined, MAX_STYLE_EXTENSION_VARIANTS);
}

function preflightArray(
  source: Readonly<Record<string, unknown>>,
  key: string,
  alternate: string | undefined,
  maximum: number,
): void {
  const value = sourceValue(source, key, alternate);
  if (!Array.isArray(value)) throw new TypeError(`native style ${key} was not an array`);
  if (value.length > maximum) throw new RangeError(`native style ${key} exceeds its limit`);
}

function preflightBytes(value: unknown, maximum: number, label: string): void {
  if (!(value instanceof Uint8Array)) throw new TypeError(`${label} were not bytes`);
  if (value.byteLength > maximum) throw new RangeError(`${label} exceed their limit`);
}

function normalizeProvenance(value: unknown): StyleRegistryProvenance {
  const source = record(value, "native style registry provenance");
  const registryContractId = stringField(source, "registryContractId", "registry_contract_id");
  const extensionContractId = stringField(source, "extensionContractId", "extension_contract_id");
  if (registryContractId !== STYLE_REGISTRY_CONTRACT_ID) {
    throw new TypeError("native style registry provenance was not canonical");
  }
  if (extensionContractId !== STYLE_EXTENSION_CONTRACT_ID) {
    throw new TypeError("native style extension provenance was not canonical");
  }
  return freeze({
    catalogRevision: revisionField(source, "catalogRevision", "catalog_revision"),
    extensionContractId: STYLE_EXTENSION_CONTRACT_ID,
    extensionRevision: revisionField(source, "extensionRevision", "extension_revision"),
    namespace: stringField(source, "namespace"),
    registryContractId: STYLE_REGISTRY_CONTRACT_ID,
    registryRevision: revisionField(source, "registryRevision", "registry_revision"),
  });
}

function normalizeRange(value: unknown): StyleExtensionRange {
  const source = record(value, "native style extension range");
  return freeze({
    end: numberField(source, "end"),
    namespace: stringField(source, "namespace"),
    start: numberField(source, "start"),
  });
}

function normalizeProperty(value: unknown): StylePropertyMetadata {
  const source = record(value, "native style property");
  return freeze({
    access: enumField(source, "access", ["authorable", "context-only"] as const),
    dependency: enumField(source, "dependency", [
      "none",
      "state",
      "viewport",
      "container",
      "capability",
      "route",
      "reduced-motion",
    ] as const),
    family: enumField(source, "family", [
      "sizing",
      "flow",
      "grid",
      "spacing",
      "overflow",
      "typography",
      "terminal-cell",
      "border",
      "cursor",
      "paint",
      "interaction",
      "responsive",
      "capability",
      "route",
      "motion",
    ] as const),
    fallback: enumField(source, "fallback", [
      "composited-media",
      "media",
      "enhanced-cell",
      "cell",
      "unsupported",
    ] as const),
    generation: enumField(source, "generation", [
      "static",
      "frame",
      "viewport",
      "container",
      "capability-profile",
      "route-session",
    ] as const),
    id: numberField(source, "id"),
    inheritance: enumField(source, "inheritance", ["inherited", "not-inherited"] as const),
    initialValue: normalizeInitialValue(sourceValue(source, "initialValue", "initial_value")),
    invalidation: enumField(source, "invalidation", [
      "none",
      "layout",
      "text",
      "paint",
      "layout-text",
      "layout-paint",
      "text-paint",
      "semantics-hit-test",
      "paint-semantics-hit-test",
      "layout-text-paint",
      "layout-text-paint-semantics-hit-test",
    ] as const),
    name: stringField(source, "name"),
    namespace: stringField(source, "namespace"),
    support: enumField(source, "support", ["accepted", "unsupported"] as const),
    supportReason: nullableString(sourceValue(source, "supportReason", "support_reason")),
    valueType: normalizeValueType(sourceValue(source, "valueType", "value_type")),
    unknownPolicy: enumField(source, "unknownPolicy", ["inactive", "not-applicable"] as const),
  });
}

function normalizeValueType(value: unknown): StyleRegistryValueType {
  const source = record(value, "native style value type");
  const kind = stringField(source, "kind");
  switch (kind) {
    case "boolean":
    case "color":
    case "semantic-color":
    case "gradient":
    case "shadow":
      return freeze({ kind });
    case "integer":
      return freeze({
        kind,
        max: decimalField(source, "max"),
        min: decimalField(source, "min"),
      });
    case "fixed-point":
      return freeze({
        kind,
        maxRaw: decimalField(source, "maxRaw", "max_raw"),
        minRaw: decimalField(source, "minRaw", "min_raw"),
        scale: numberField(source, "scale"),
      });
    case "fraction":
      return freeze({
        kind,
        maxDenominator: unsignedDecimalField(source, "maxDenominator", "max_denominator"),
        maxNumerator: decimalField(source, "maxNumerator", "max_numerator"),
        minNumerator: decimalField(source, "minNumerator", "min_numerator"),
      });
    case "length":
      return freeze({
        kind,
        maxFixed: numberField(source, "maxFixed", "max_fixed"),
        maxFlexWeight: numberField(source, "maxFlexWeight", "max_flex_weight"),
        maxPercent: numberField(source, "maxPercent", "max_percent"),
      });
    case "text":
    case "bytes":
      return freeze({ kind, maxBytes: numberField(source, "maxBytes", "max_bytes") });
    case "enum":
      return freeze({ kind, values: freeze(stringArray(sourceValue(source, "values"))) });
    default:
      throw new TypeError(`native style value type ${kind} was unsupported`);
  }
}

function normalizeInitialValue(value: unknown): StyleInitialValue {
  const source = record(value, "native style initial value");
  const kind = stringField(source, "kind");
  switch (kind) {
    case "gradient":
    case "shadow":
      return normalizeRichInitialValue(kind, source, normalizeSemanticColor);
    case "boolean":
      return freeze({ kind, value: booleanValue(sourceValue(source, "value", "boolean")) });
    case "integer":
      return freeze({ kind, value: decimalValue(sourceValue(source, "value", "integer")) });
    case "fixed-point":
      return freeze({
        kind,
        raw: decimalValue(sourceValue(source, "raw")),
        scale: numberField(source, "scale"),
      });
    case "fraction":
      return freeze({
        denominator: unsignedDecimalValue(sourceValue(source, "denominator")),
        kind,
        numerator: decimalValue(sourceValue(source, "numerator")),
      });
    case "length":
      return freeze({ kind, value: normalizeLength(sourceValue(source, "value", "length")) });
    case "color":
      return freeze({ kind, value: normalizeColor(sourceValue(source, "value", "color")) });
    case "semantic-color":
      return freeze({
        kind,
        value: normalizeSemanticColor(
          sourceValue(source, "value") ??
            sourceValue(source, "semanticColor", "semantic_color") ??
            sourceValue(source, "color"),
        ),
      });
    case "text":
      return freeze({ kind, value: stringValue(sourceValue(source, "value", "text")) });
    case "bytes":
      return freeze({ kind, value: freeze(byteArray(sourceValue(source, "value", "bytes"))) });
    case "enum":
      return freeze({ kind, value: stringValue(sourceValue(source, "value", "enumeration")) });
    default:
      throw new TypeError(`native style initial value ${kind} was unsupported`);
  }
}

function normalizeLength(value: unknown): StyleLengthValue {
  const source = record(value, "native style length");
  const kind = stringField(source, "kind");
  switch (kind) {
    case "fixed":
    case "percent":
      return freeze({ kind, value: numberField(source, "value") });
    case "auto":
      return freeze({ kind });
    case "flex":
      return freeze({
        grow: numberField(source, "grow"),
        kind,
        shrink: numberField(source, "shrink"),
      });
    default:
      throw new TypeError(`native style length ${kind} was unsupported`);
  }
}

function normalizeColor(value: unknown): Readonly<{
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly alpha: number;
}> {
  const source = record(value, "native style color");
  return freeze({
    alpha: numberField(source, "alpha"),
    blue: numberField(source, "blue"),
    green: numberField(source, "green"),
    red: numberField(source, "red"),
  });
}

function normalizeSemanticColor(value: unknown): StyleSemanticColor {
  if (typeof value === "string") {
    if (value !== "terminal-default") throw new TypeError("native semantic color was unsupported");
    return value;
  }
  const source = record(value, "native style semantic color");
  const kindValue = sourceValue(source, "kind");
  if (kindValue === undefined && sourceValue(source, "red") !== undefined) {
    return freeze({ ...normalizeColor(source), kind: "rgba" });
  }
  const kind = stringField(source, "kind");
  if (kind === "terminal-default") return "terminal-default";
  if (kind === "ansi16" || kind === "ansi256") {
    const index = numberField(source, "index");
    if (!Number.isInteger(index) || index < 0 || index > (kind === "ansi16" ? 15 : 255))
      throw new TypeError("native semantic color index was out of range");
    return freeze({ kind, index });
  }
  if (kind === "token") return freeze({ kind, name: stringField(source, "name") });
  if (kind === "rgba") return freeze({ ...normalizeColor(source), kind });
  throw new TypeError(`native semantic color ${kind} was unsupported`);
}

function normalizeUtility(value: unknown): StyleUtilityMetadata {
  const source = record(value, "native style utility");
  return freeze({
    expansion: nullableString(sourceValue(source, "expansion")),
    name: stringField(source, "name"),
    property: normalizePropertyReference(sourceValue(source, "property")),
    value: nullableString(sourceValue(source, "value")),
    values: freeze(stringArray(sourceValue(source, "values"))),
  });
}

function normalizePropertyReference(value: unknown): StylePropertyReferenceMetadata | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "number")
    return freeze({ id: numberValue(value, "style property reference") });
  if (typeof value === "string") return freeze({ name: value });
  const source = record(value, "native style property reference");
  const id = sourceValue(source, "id");
  if (id !== undefined && id !== null)
    return freeze({ id: numberValue(id, "style property reference") });
  return freeze({ name: stringField(source, "name") });
}

function normalizeVariant(value: unknown): StyleVariantMetadata {
  const source = record(value, "native style variant");
  const dependency = enumField(source, "dependency", [
    "none",
    "state",
    "viewport",
    "container",
    "capability",
    "route",
    "reduced-motion",
  ] as const);
  return freeze({
    dependency,
    generation: enumField(source, "generation", [
      "static",
      "frame",
      "viewport",
      "container",
      "capability-profile",
      "route-session",
    ] as const),
    name: stringField(source, "name"),
    property: nullableString(sourceValue(source, "property")),
    requiredCapability: enumField(source, "requiredCapability", [
      "none",
      "truecolor",
      "mouse",
      "pixel-geometry",
      "synchronized-output",
      "media",
      "composited-media",
      "interactive-graphics",
      "remote-session",
    ] as const),
    source: normalizeVariantSource(sourceValue(source, "source")),
    supported: booleanValue(sourceValue(source, "supported")),
    unknownPolicy: enumField(source, "unknownPolicy", ["inactive", "not-applicable"] as const),
  });
}

function normalizeVariantSource(value: unknown): StyleVariantSource {
  const source = record(value, "native style variant source");
  const kind = stringField(source, "kind");
  switch (kind) {
    case "catalog":
      return freeze({ kind, prefix: stringField(source, "catalog", "prefix") });
    case "context":
      return freeze({
        kind,
        property: numberField(source, "property"),
        value: normalizeInitialValue(sourceValue(source, "value")),
      });
    case "capability":
      return freeze({
        capability: enumField(source, "capability", [
          "none",
          "truecolor",
          "mouse",
          "pixel-geometry",
          "synchronized-output",
          "media",
          "composited-media",
          "interactive-graphics",
          "remote-session",
        ] as const),
        kind,
      });
    case "selector":
      return freeze({ kind, selector: stringField(source, "selector") });
    default:
      throw new TypeError(`native style variant source ${kind} was unsupported`);
  }
}

function record(value: unknown, label: string): Readonly<Record<string, unknown>> {
  if (!isPlainRecord(value)) throw new TypeError(`${label} was not a plain object`);
  return value;
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Reflect.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function sourceValue(
  source: Readonly<Record<string, unknown>>,
  key: string,
  alternate?: string,
): unknown {
  for (const [entryKey, entryValue] of Object.entries(source)) {
    if (entryKey === key) return entryValue;
  }
  if (alternate !== undefined) {
    for (const [entryKey, entryValue] of Object.entries(source)) {
      if (entryKey === alternate) return entryValue;
    }
  }
  return undefined;
}

function stringField(
  source: Readonly<Record<string, unknown>>,
  key: string,
  alternate?: string,
): string {
  const value = sourceValue(source, key, alternate);
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`native style ${key} was malformed`);
  }
  return value;
}

function nullableString(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new TypeError("native style optional string was malformed");
  return value;
}

function revisionField(
  source: Readonly<Record<string, unknown>>,
  key: string,
  alternate: string,
): string {
  const value = stringField(source, key, alternate);
  if (!REVISION_PATTERN.test(value)) throw new TypeError("native style revision was malformed");
  return value;
}

function digestField(
  source: Readonly<Record<string, unknown>>,
  key: string,
  alternate: string,
): string {
  const value = stringField(source, key, alternate);
  if (!DIGEST_PATTERN.test(value)) throw new TypeError(`native style ${key} was malformed`);
  return value;
}

function decimalField(
  source: Readonly<Record<string, unknown>>,
  key: string,
  alternate?: string,
): string {
  const value = stringField(source, key, alternate);
  return decimalValue(value);
}

function unsignedDecimalField(
  source: Readonly<Record<string, unknown>>,
  key: string,
  alternate?: string,
): string {
  const value = stringField(source, key, alternate);
  return unsignedDecimalValue(value);
}

function decimalValue(value: unknown): string {
  if (typeof value !== "string" || !DECIMAL_PATTERN.test(value)) {
    throw new TypeError("native style signed value was not a decimal string");
  }
  return value;
}

function unsignedDecimalValue(value: unknown): string {
  if (typeof value !== "string" || !UNSIGNED_DECIMAL_PATTERN.test(value)) {
    throw new TypeError("native style unsigned value was not a decimal string");
  }
  return value;
}

function numberField(
  source: Readonly<Record<string, unknown>>,
  key: string,
  alternate?: string,
): number {
  return numberValue(sourceValue(source, key, alternate), `native style ${key}`);
}

function numberValue(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${label} was not a non-negative safe integer`);
  }
  return value;
}

function booleanValue(value: unknown): boolean {
  if (typeof value !== "boolean") throw new TypeError("native style boolean was malformed");
  return value;
}

function enumField<Value extends string>(
  source: Readonly<Record<string, unknown>>,
  key: string,
  values: readonly Value[],
): Value {
  const value = sourceValue(source, key);
  if (typeof value !== "string") {
    throw new TypeError(`native style ${key} was unsupported`);
  }
  const match = values.find((candidate) => candidate === value);
  if (match === undefined) throw new TypeError(`native style ${key} was unsupported`);
  return match;
}

function arrayField(
  source: Readonly<Record<string, unknown>>,
  key: string,
  alternate?: string,
  maximum = Number.MAX_SAFE_INTEGER,
): readonly unknown[] {
  const value = sourceValue(source, key, alternate);
  if (!Array.isArray(value)) throw new TypeError(`native style ${key} was not an array`);
  if (value.length > maximum) throw new RangeError(`native style ${key} exceeds its limit`);
  return value;
}

function stringValue(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("native style string was malformed");
  return value;
}

function stringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) throw new TypeError("native style string collection was malformed");
  return value.map((item) => {
    if (typeof item !== "string")
      throw new TypeError("native style string collection was malformed");
    return item;
  });
}

function byteArray(value: unknown): number[] {
  const values = value instanceof Uint8Array ? [...value] : stringArrayOrNumbers(value);
  if (values.length > MAX_BYTE_COUNT)
    throw new RangeError("native style byte value exceeds its limit");
  return values.map((item) => {
    if (!Number.isSafeInteger(item) || item < 0 || item > 255) {
      throw new TypeError("native style byte value was malformed");
    }
    return item;
  });
}

function stringArrayOrNumbers(value: unknown): number[] {
  if (!Array.isArray(value)) throw new TypeError("native style byte value was malformed");
  return value.map((item) => {
    if (typeof item !== "number") throw new TypeError("native style byte value was malformed");
    return item;
  });
}

function bytesField(
  source: Readonly<Record<string, unknown>>,
  key: string,
  alternate: string,
  maximum: number,
): Uint8Array {
  const value = sourceValue(source, key, alternate);
  if (!(value instanceof Uint8Array)) throw new TypeError(`native style ${key} was not bytes`);
  if (value.byteLength > maximum) throw new RangeError(`native style ${key} exceeds its limit`);
  return new Uint8Array(value);
}

export function styleRegistryFailure(cause: unknown): ContractResult<never> {
  const message = cause instanceof Error ? cause.message : "style registry admission failed";
  const lower = message.toLowerCase();
  const limit = /limit|maximum|oversized|exceed|byte budget/u.test(lower);
  const revision = /revision|version|incompatible/u.test(lower);
  const code = revision
    ? "SYTUI_CONTRACT_REVISION_UNSUPPORTED"
    : limit
      ? "SYTUI_STYLE_LIMIT_EXCEEDED"
      : lower.includes("unknown property") || lower.includes("absent from")
        ? "SYTUI_STYLE_UNKNOWN_PROPERTY"
        : lower.includes("unsupported property")
          ? "SYTUI_STYLE_UNSUPPORTED_PROPERTY"
          : lower.includes("context-only")
            ? "SYTUI_STYLE_CONTEXT_ONLY_PROPERTY"
            : lower.includes("variant")
              ? "SYTUI_STYLE_INVALID_VARIANT"
              : lower.includes("cycle")
                ? "SYTUI_STYLE_CYCLE"
                : "SYTUI_STYLE_INVALID_VALUE";
  const result = contractFailure({
    class: revision ? "contract-mismatch" : limit ? "resource-limit" : "invalid-input",
    code,
    context: contractErrorContext({
      contractId: STYLE_REGISTRY_CONTRACT_ID,
      contractRevision: CURRENT_STYLE_REGISTRY_REVISION,
    }),
    expected: ["a typed StyleIR registry admission accepted by Rust"],
    operation: "boundary.parse",
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: revision
      ? "use a registry and extension revision supported by the native engine"
      : limit
        ? "reduce the style registry declaration or value collection and retry"
        : "repair the typed style registry declaration and retry",
  });
  if (result.ok) throw new Error("style registry failure unexpectedly succeeded");
  return result;
}
