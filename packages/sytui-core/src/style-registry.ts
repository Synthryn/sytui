import { contractSuccess, type ContractResult } from "@sytui/spec";

import { normalizeSnapshot, styleRegistryFailure } from "./style-registry-normalize.ts";

const freeze = Object.freeze;
const TEXT_ENCODER = new TextEncoder();
export const MAX_STYLE_REGISTRY_BYTES = 256 * 1024;
export const MAX_STYLE_EXTENSION_BYTES = 512 * 1024;
export const MAX_STYLE_REGISTRY_ENTRIES = 512;
export const MAX_STYLE_EXTENSION_RANGES = 64;
export const MAX_STYLE_EXTENSION_UTILITIES = 128;
export const MAX_STYLE_EXTENSION_VARIANTS = 64;
const MAX_STYLE_NESTING = 16;

/** Stable identity for canonical StyleRegistry metadata and bytes. */
export const STYLE_REGISTRY_CONTRACT_ID = "sytui.style-registry" as const;
/** Stable identity for declarative utility and variant bytes. */
export const STYLE_EXTENSION_CONTRACT_ID = "sytui.style-extensions" as const;
/** Current canonical `StyleRegistry` wire revision consumed by the engine. */
export const CURRENT_STYLE_REGISTRY_REVISION = "0.3" as const;
/** Current canonical StyleIR catalog revision used for admission metadata. */
export const CURRENT_STYLE_CATALOG_REVISION = "0.10" as const;
/** Current declarative utility/variant revision consumed by the engine. */
export const CURRENT_STYLE_EXTENSION_REVISION = "0.1" as const;
export const CURRENT_STYLE_EXTENSIONS_REVISION = CURRENT_STYLE_EXTENSION_REVISION;
export const STYLE_EXTENSIONS_CONTRACT_ID = STYLE_EXTENSION_CONTRACT_ID;

export const DEFAULT_STYLE_REGISTRY_NAMESPACE = "sytui.extensions";

export type StyleRegistryAccess = "authorable" | "context-only";
export type StyleRegistryDependency =
  | "none"
  | "state"
  | "viewport"
  | "container"
  | "capability"
  | "route"
  | "reduced-motion";
export type StyleRegistryUnknownPolicy = "inactive" | "not-applicable";
export type StyleRegistryGeneration =
  | "static"
  | "frame"
  | "viewport"
  | "container"
  | "capability-profile"
  | "route-session";
export type StyleRegistryInheritance = "inherited" | "not-inherited";
export type StyleRegistryFallback =
  | "composited-media"
  | "media"
  | "enhanced-cell"
  | "cell"
  | "unsupported";
export type StyleRegistryFamily =
  | "sizing"
  | "flow"
  | "grid"
  | "spacing"
  | "overflow"
  | "typography"
  | "terminal-cell"
  | "border"
  | "cursor"
  | "paint"
  | "interaction"
  | "responsive"
  | "capability"
  | "route"
  | "motion";
export type StyleRegistryInvalidation =
  | "none"
  | "layout"
  | "text"
  | "paint"
  | "layout-text"
  | "layout-paint"
  | "text-paint"
  | "semantics-hit-test"
  | "paint-semantics-hit-test"
  | "layout-text-paint"
  | "layout-text-paint-semantics-hit-test";
export type StyleRegistryCapability =
  | "none"
  | "truecolor"
  | "mouse"
  | "pixel-geometry"
  | "synchronized-output"
  | "media"
  | "composited-media"
  | "interactive-graphics"
  | "remote-session";

/** A schema copied from the native registry without numeric rounding. */
export type StyleRegistryValueType =
  | Readonly<{ readonly kind: "boolean" }>
  | Readonly<{ readonly kind: "integer"; readonly min: string; readonly max: string }>
  | Readonly<{
      readonly kind: "fixed-point";
      readonly scale: number;
      readonly minRaw: string;
      readonly maxRaw: string;
    }>
  | Readonly<{
      readonly kind: "fraction";
      readonly maxDenominator: string;
      readonly minNumerator: string;
      readonly maxNumerator: string;
    }>
  | Readonly<{
      readonly kind: "length";
      readonly maxFixed: number;
      readonly maxPercent: number;
      readonly maxFlexWeight: number;
    }>
  | Readonly<{ readonly kind: "color" }>
  | Readonly<{ readonly kind: "semantic-color" }>
  | Readonly<{ readonly kind: "text"; readonly maxBytes: number }>
  | Readonly<{ readonly kind: "bytes"; readonly maxBytes: number }>
  | Readonly<{ readonly kind: "enum"; readonly values: readonly string[] }>;

export type StyleValueType = StyleRegistryValueType;

export type StyleLengthValue =
  | Readonly<{ readonly kind: "fixed"; readonly value: number }>
  | Readonly<{ readonly kind: "percent"; readonly value: number }>
  | Readonly<{ readonly kind: "auto" }>
  | Readonly<{ readonly kind: "flex"; readonly grow: number; readonly shrink: number }>;

export type StyleSemanticColor =
  | "terminal-default"
  | Readonly<{ readonly kind: "token"; readonly name: string }>
  | Readonly<{
      readonly kind: "rgba";
      readonly red: number;
      readonly green: number;
      readonly blue: number;
      readonly alpha?: number;
    }>;

export type StyleInitialValue =
  | Readonly<{ readonly kind: "boolean"; readonly value: boolean }>
  | Readonly<{ readonly kind: "integer"; readonly value: string }>
  | Readonly<{ readonly kind: "fixed-point"; readonly raw: string; readonly scale: number }>
  | Readonly<{
      readonly kind: "fraction";
      readonly numerator: string;
      readonly denominator: string;
    }>
  | Readonly<{ readonly kind: "length"; readonly value: StyleLengthValue }>
  | Readonly<{
      readonly kind: "color";
      readonly value: Readonly<{
        readonly red: number;
        readonly green: number;
        readonly blue: number;
        readonly alpha?: number;
      }>;
    }>
  | Readonly<{ readonly kind: "semantic-color"; readonly value: StyleSemanticColor }>
  | Readonly<{ readonly kind: "text"; readonly value: string }>
  | Readonly<{ readonly kind: "bytes"; readonly value: readonly number[] | Uint8Array }>
  | Readonly<{ readonly kind: "enum"; readonly value: string }>;

export type StyleRegistryInitialValue = StyleInitialValue;

export type StylePropertySupport =
  | "accepted"
  | Readonly<{ readonly kind: "accepted" }>
  | Readonly<{ readonly kind: "unsupported"; readonly reason: string }>;

/** One extension-owned property declaration. */
export interface StylePropertyRegistration {
  readonly id: number;
  readonly namespace?: string;
  readonly name: string;
  readonly valueType: StyleRegistryValueType;
  readonly initialValue: StyleInitialValue;
  readonly inheritance?: StyleRegistryInheritance;
  readonly fallback?: StyleRegistryFallback;
  readonly access?: StyleRegistryAccess;
  readonly dependency?: StyleRegistryDependency;
  readonly unknownPolicy?: StyleRegistryUnknownPolicy;
  readonly generation?: StyleRegistryGeneration;
  readonly family?: StyleRegistryFamily;
  readonly invalidation?: StyleRegistryInvalidation;
  readonly support?: StylePropertySupport;
}

export type StyleRegistryPropertyInput = StylePropertyRegistration;

export interface StyleExtensionRange {
  readonly namespace?: string;
  readonly start: number;
  readonly end: number;
}

/**
 * A property identity accepted by native admission.
 *
 * The object forms reject two defined identities while preserving JavaScript's
 * optional-field semantics: an explicit `undefined` field is absent at the
 * native boundary, just like an omitted field.
 */
export type StylePropertyReference =
  | number
  | string
  | Readonly<{ readonly id: number; readonly name?: never }>
  | Readonly<{ readonly id?: never; readonly name: string }>;

/** One utility name/pattern admitted by the native extension registry. */
export interface StyleUtilityRegistration {
  readonly name: string;
  readonly property?: StylePropertyReference;
  readonly value?: string;
  readonly fixedValue?: string;
  readonly expansion?: string;
  readonly values?: readonly string[];
}

export type StyleExtensionUtility = StyleUtilityRegistration;

export type StyleVariantSource =
  | Readonly<{ readonly kind: "catalog" | "alias"; readonly prefix: string }>
  | Readonly<{
      readonly kind: "context";
      readonly property: number;
      readonly value: StyleInitialValue;
    }>
  | Readonly<{ readonly kind: "capability"; readonly capability: StyleRegistryCapability }>
  | Readonly<{ readonly kind: "selector"; readonly selector: string }>;

/** One declarative predicate prefix admitted by the native registry. */
export interface StyleVariantRegistration {
  readonly name?: string;
  readonly prefix?: string;
  readonly source: StyleVariantSource;
}

export type StyleExtensionVariant = StyleVariantRegistration;

/** A complete or incremental native registry admission request. */
export interface StyleRegistryRegistrationInput {
  readonly namespace?: string;
  readonly revision?: string;
  readonly extensionRevision?: string;
  readonly extensionRanges?: readonly StyleExtensionRange[];
  readonly ranges?: readonly StyleExtensionRange[];
  readonly properties?: readonly StylePropertyRegistration[];
  readonly entries?: readonly StylePropertyRegistration[];
  readonly utilities?: readonly StyleUtilityRegistration[];
  readonly variants?: readonly StyleVariantRegistration[];
  readonly property?: StylePropertyRegistration;
  readonly utility?: StyleUtilityRegistration;
  readonly variant?: StyleVariantRegistration;
}

export type StyleRegistryInput = StyleRegistryRegistrationInput;

export interface StylePropertyMetadata {
  readonly id: number;
  readonly namespace: string;
  readonly name: string;
  readonly valueType: StyleRegistryValueType;
  readonly initialValue: StyleInitialValue;
  readonly inheritance: StyleRegistryInheritance;
  readonly fallback: StyleRegistryFallback;
  readonly access: StyleRegistryAccess;
  readonly dependency: StyleRegistryDependency;
  readonly unknownPolicy: StyleRegistryUnknownPolicy;
  readonly generation: StyleRegistryGeneration;
  readonly family: StyleRegistryFamily;
  readonly invalidation: StyleRegistryInvalidation;
  readonly support: "accepted" | "unsupported";
  readonly supportReason: string | null;
}

export type StyleRegistryPropertyMetadata = StylePropertyMetadata;

export type StylePropertyMetadataRecord = StylePropertyMetadata;

/** Normalized property metadata retains the same one-defined-identity shape. */
export type StylePropertyReferenceMetadata =
  | Readonly<{ readonly id: number; readonly name?: never }>
  | Readonly<{ readonly id?: never; readonly name: string }>;

export interface StyleUtilityMetadata {
  readonly name: string;
  readonly property: StylePropertyReferenceMetadata | null;
  readonly value: string | null;
  readonly expansion: string | null;
  readonly values: readonly string[];
}

export interface StyleVariantMetadata {
  readonly name: string;
  readonly source: StyleVariantSource;
  readonly property: string | null;
  readonly dependency: StyleRegistryDependency;
  readonly requiredCapability: StyleRegistryCapability;
  readonly unknownPolicy: StyleRegistryUnknownPolicy;
  readonly generation: StyleRegistryGeneration;
  readonly supported: boolean;
}

export interface StyleRegistryProvenance {
  readonly registryContractId: typeof STYLE_REGISTRY_CONTRACT_ID;
  readonly extensionContractId: typeof STYLE_EXTENSION_CONTRACT_ID;
  readonly namespace: string;
  readonly registryRevision: string;
  readonly extensionRevision: string;
  readonly catalogRevision: string;
}

export interface StyleRegistrySnapshot {
  readonly registryContractId: typeof STYLE_REGISTRY_CONTRACT_ID;
  readonly extensionContractId: typeof STYLE_EXTENSION_CONTRACT_ID;
  readonly namespace: string;
  readonly registryRevision: string;
  readonly extensionRevision: string;
  readonly catalogRevision: string;
  readonly registryIdentity: string;
  readonly extensionIdentity: string;
  readonly registryBytes: Uint8Array;
  readonly extensionBytes: Uint8Array;
  readonly extensionRanges: readonly StyleExtensionRange[];
  readonly properties: readonly StylePropertyMetadata[];
  readonly utilities: readonly StyleUtilityMetadata[];
  readonly variants: readonly StyleVariantMetadata[];
  readonly provenance: StyleRegistryProvenance;
}

export interface StyleRegistryOptions {
  readonly namespace?: string;
  readonly revision?: string;
  readonly extensionRevision?: string;
}

/** Narrow adapter implemented by the private Node-API host bridge. */
export interface StyleRegistryNativeRegistryAdapter {
  readonly register: (registration: StyleRegistryRegistrationInput) => unknown;
}

export type StyleRegistryNativeAdapter = StyleRegistryNativeRegistryAdapter;

export interface StyleRegistry {
  readonly register: (
    registration: StyleRegistryRegistrationInput,
  ) => ContractResult<StyleRegistrySnapshot>;
}

/** Adapt the private native registry into an immutable typed core facade. */
export function createStyleRegistry(
  adapter: StyleRegistryNativeRegistryAdapter,
  options: StyleRegistryOptions = {},
): StyleRegistry {
  if (!isRecord(adapter) || typeof adapter.register !== "function") {
    throw new TypeError("style registry adapter has an invalid shape");
  }
  const defaults = {
    namespace: options.namespace ?? DEFAULT_STYLE_REGISTRY_NAMESPACE,
    revision: options.revision ?? CURRENT_STYLE_REGISTRY_REVISION,
    extensionRevision: options.extensionRevision ?? CURRENT_STYLE_EXTENSION_REVISION,
  } as const;
  const register = (
    registration: StyleRegistryRegistrationInput,
  ): ContractResult<StyleRegistrySnapshot> => {
    try {
      preflightRegistration(registration, defaults);
      const input = nativeRegistrationInput(registration, defaults);
      const value = normalizeSnapshot(adapter.register(input), input);
      return contractSuccess(value);
    } catch (cause: unknown) {
      return styleRegistryFailure(cause);
    }
  };
  const registry: StyleRegistry = { register };
  return freeze(registry);
}

export const createStyleRegistryExtension = createStyleRegistry;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

interface RegistrationBudget {
  registry: number;
  extension: number;
}

function preflightRegistration(
  input: unknown,
  defaults: Readonly<{
    readonly namespace: string;
    readonly revision: string;
    readonly extensionRevision: string;
  }>,
): void {
  if (!isRecord(input)) throw new TypeError("style registry registration must be an object");
  const budget: RegistrationBudget = { extension: 0, registry: 0 };
  const source = input;
  preflightText(sourceValue(source, "namespace") ?? defaults.namespace, budget, "both");
  preflightText(sourceValue(source, "revision") ?? defaults.revision, budget, "both");
  preflightText(
    sourceValue(source, "extensionRevision") ?? defaults.extensionRevision,
    budget,
    "extension",
  );
  const properties = preflightCollection(
    sourceValue(source, "properties") ?? sourceValue(source, "entries"),
    MAX_STYLE_REGISTRY_ENTRIES,
    "style registry properties",
  );
  const ranges = preflightCollection(
    sourceValue(source, "extensionRanges") ?? sourceValue(source, "ranges"),
    MAX_STYLE_EXTENSION_RANGES,
    "style registry extension ranges",
  );
  const utilities = preflightCollection(
    sourceValue(source, "utilities"),
    MAX_STYLE_EXTENSION_UTILITIES,
    "style registry utilities",
  );
  const variants = preflightCollection(
    sourceValue(source, "variants"),
    MAX_STYLE_EXTENSION_VARIANTS,
    "style registry variants",
  );
  preflightValues(properties, budget, "registry");
  preflightValues(ranges, budget, "registry");
  preflightValues(utilities, budget, "extension");
  preflightValues(variants, budget, "extension");
  preflightValues([sourceValue(source, "property")], budget, "registry");
  preflightValues(
    [sourceValue(source, "utility"), sourceValue(source, "variant")],
    budget,
    "extension",
  );
  if (budget.registry > MAX_STYLE_REGISTRY_BYTES) {
    throw new RangeError("style registry declaration exceeds its byte budget");
  }
  if (budget.extension > MAX_STYLE_EXTENSION_BYTES) {
    throw new RangeError("style extension declaration exceeds its byte budget");
  }
}

function preflightCollection(
  value: unknown,
  maximum: number,
  label: string,
): readonly unknown[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isUnknownArray(value)) throw new TypeError(`${label} must be an array`);
  if (value.length > maximum) throw new RangeError(`${label} exceeds its limit`);
  return value;
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function preflightValues(
  values: readonly unknown[] | undefined,
  budget: RegistrationBudget,
  target: "registry" | "extension" | "both",
): void {
  if (values === undefined) return;
  for (const value of values) preflightValue(value, budget, target, 0);
}

function preflightValue(
  value: unknown,
  budget: RegistrationBudget,
  target: "registry" | "extension" | "both",
  depth: number,
): void {
  if (
    value === undefined ||
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return;
  }
  if (depth > MAX_STYLE_NESTING)
    throw new RangeError("style registry declaration nesting exceeds its limit");
  if (typeof value === "string") {
    addBudget(budget, TEXT_ENCODER.encode(value).byteLength + 4, target);
    return;
  }
  if (value instanceof Uint8Array) {
    addBudget(budget, value.byteLength + 4, target);
    return;
  }
  if (Array.isArray(value)) {
    addBudget(budget, 16, target);
    for (const entry of value) preflightValue(entry, budget, target, depth + 1);
    return;
  }
  if (!isRecord(value))
    throw new TypeError("style registry declaration contains an unsupported value");
  addBudget(budget, 32, target);
  for (const entry of Object.values(value)) preflightValue(entry, budget, target, depth + 1);
}

function preflightText(
  value: unknown,
  budget: RegistrationBudget,
  target: "registry" | "extension" | "both",
): void {
  if (typeof value !== "string") throw new TypeError("style registry text field was malformed");
  preflightValue(value, budget, target, 0);
}

function addBudget(
  budget: RegistrationBudget,
  amount: number,
  target: "registry" | "extension" | "both",
): void {
  if (target === "registry" || target === "both") {
    budget.registry = boundedBudgetSum(
      budget.registry,
      amount,
      MAX_STYLE_REGISTRY_BYTES,
      "style registry declaration",
    );
  }
  if (target === "extension" || target === "both") {
    budget.extension = boundedBudgetSum(
      budget.extension,
      amount,
      MAX_STYLE_EXTENSION_BYTES,
      "style extension declaration",
    );
  }
}

function boundedBudgetSum(current: number, amount: number, maximum: number, label: string): number {
  if (amount > maximum - current) throw new RangeError(`${label} exceeds its byte budget`);
  return current + amount;
}

function sourceValue(source: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.entries(source).find(([entryKey]) => entryKey === key)?.[1];
}

function nativeRegistrationInput(
  input: StyleRegistryRegistrationInput,
  defaults: Readonly<{
    readonly namespace: string;
    readonly revision: string;
    readonly extensionRevision: string;
  }>,
): StyleRegistryRegistrationInput {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("style registry registration must be an object");
  }
  const registration: StyleRegistryRegistrationInput = input;
  const namespace = registration.namespace ?? defaults.namespace;
  const properties = registration.properties ?? registration.entries;
  const normalizedProperties = properties?.map((property) =>
    nativePropertyInput(property, namespace),
  );
  const singularProperty =
    registration.property === undefined || registration.property === null
      ? undefined
      : nativePropertyInput(registration.property, namespace);
  const ranges = registration.extensionRanges ?? registration.ranges;
  const normalizedRanges = ranges?.map((range) => ({
    ...range,
    ...(range.namespace === undefined ? { namespace } : {}),
  }));
  return freeze({
    ...(registration.namespace === undefined
      ? { namespace }
      : { namespace: registration.namespace }),
    ...(registration.revision === undefined
      ? { revision: defaults.revision }
      : { revision: registration.revision }),
    ...(registration.extensionRevision === undefined
      ? { extensionRevision: defaults.extensionRevision }
      : { extensionRevision: registration.extensionRevision }),
    ...(normalizedRanges === undefined ? {} : { extensionRanges: freeze(normalizedRanges) }),
    ...(normalizedProperties === undefined ? {} : { properties: freeze(normalizedProperties) }),
    ...(registration.utilities === undefined
      ? {}
      : { utilities: freeze(registration.utilities.map(cloneUtility)) }),
    ...(registration.variants === undefined
      ? {}
      : { variants: freeze(registration.variants.map(cloneVariant)) }),
    ...(singularProperty === undefined ? {} : { property: singularProperty }),
    ...(registration.utility === undefined || registration.utility === null
      ? {}
      : { utility: cloneUtility(registration.utility) }),
    ...(registration.variant === undefined || registration.variant === null
      ? {}
      : { variant: cloneVariant(registration.variant) }),
  });
}

function nativePropertyInput(
  property: StylePropertyRegistration,
  namespace: string,
): StylePropertyRegistration {
  if (!isRecord(property) || Array.isArray(property)) {
    throw new TypeError("style registry property must be an object");
  }
  return freeze({
    ...property,
    ...(property.namespace === undefined ? { namespace } : {}),
    valueType: cloneValueType(property.valueType),
    initialValue: cloneInitialValue(property.initialValue),
  });
}

function cloneUtility(utility: StyleUtilityRegistration): StyleUtilityRegistration {
  if (!isRecord(utility) || Array.isArray(utility)) {
    throw new TypeError("style registry utility must be an object");
  }
  const value = utility.value ?? utility.fixedValue;
  return freeze({
    ...utility,
    ...(value === undefined ? {} : { value }),
    ...(utility.values === undefined ? {} : { values: freeze([...utility.values]) }),
  });
}

function cloneVariant(variant: StyleVariantRegistration): StyleVariantRegistration {
  if (!isRecord(variant) || Array.isArray(variant)) {
    throw new TypeError("style registry variant must be an object");
  }
  return freeze({ ...variant, source: cloneVariantSource(variant.source) });
}

function cloneVariantSource(source: StyleVariantSource): StyleVariantSource {
  if (!isRecord(source) || Array.isArray(source)) {
    throw new TypeError("style registry variant source must be an object");
  }
  if (source.kind === "context") {
    return freeze({ ...source, value: cloneInitialValue(source.value) });
  }
  return freeze({ ...source });
}

function cloneValueType(valueType: StyleRegistryValueType): StyleRegistryValueType {
  if (!isRecord(valueType) || Array.isArray(valueType)) {
    throw new TypeError("style registry value type must be an object");
  }
  return freeze({
    ...valueType,
    ...(valueType.kind === "enum" ? { values: freeze([...valueType.values]) } : {}),
  });
}

function cloneInitialValue(value: StyleInitialValue): StyleInitialValue {
  if (!isRecord(value) || Array.isArray(value)) {
    throw new TypeError("style registry initial value must be an object");
  }
  switch (value.kind) {
    case "boolean":
    case "integer":
    case "fixed-point":
    case "fraction":
    case "text":
    case "enum":
      return freeze({ ...value });
    case "length":
      return freeze({ ...value, value: freeze({ ...value.value }) });
    case "color":
      return freeze({ ...value, value: freeze({ ...value.value }) });
    case "semantic-color":
      return freeze({
        ...value,
        value: typeof value.value === "string" ? value.value : freeze({ ...value.value }),
      });
    case "bytes":
      return freeze({ ...value, value: freeze([...value.value]) });
  }
}
