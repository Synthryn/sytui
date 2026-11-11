import { snapshotRegistration } from "./style-registry-input.ts";
import { contractSuccess, type ContractResult } from "../spec/index.ts";

import { normalizeSnapshot, styleRegistryFailure } from "./style-registry-normalize.ts";

const freeze = Object.freeze;
export const MAX_STYLE_REGISTRY_BYTES = 256 * 1024;
export const MAX_STYLE_EXTENSION_BYTES = 512 * 1024;
export const MAX_STYLE_REGISTRY_ENTRIES = 512;
export const MAX_STYLE_EXTENSION_RANGES = 64;
export const MAX_STYLE_EXTENSION_UTILITIES = 128;
export const MAX_STYLE_EXTENSION_VARIANTS = 64;
const MAX_STYLE_NESTING = 16;
const REGISTRATION_LIMITS = Object.freeze({
  registry: MAX_STYLE_REGISTRY_BYTES,
  extension: MAX_STYLE_EXTENSION_BYTES,
  properties: MAX_STYLE_REGISTRY_ENTRIES,
  ranges: MAX_STYLE_EXTENSION_RANGES,
  utilities: MAX_STYLE_EXTENSION_UTILITIES,
  variants: MAX_STYLE_EXTENSION_VARIANTS,
  nesting: MAX_STYLE_NESTING,
});

/** Stable identity for canonical StyleRegistry metadata and bytes. */
export const STYLE_REGISTRY_CONTRACT_ID = "sytui.style-registry" as const;
/** Stable identity for declarative utility and variant bytes. */
export const STYLE_EXTENSION_CONTRACT_ID = "sytui.style-extensions" as const;
/** Current canonical `StyleRegistry` wire revision consumed by the engine. */
export const CURRENT_STYLE_REGISTRY_REVISION = "0.5" as const;
/** Current canonical StyleIR catalog revision used for admission metadata. */
export const CURRENT_STYLE_CATALOG_REVISION = "0.20" as const;
/** Current declarative utility/variant revision consumed by the engine. */
export const CURRENT_STYLE_EXTENSION_REVISION = "0.3" as const;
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
  | Readonly<{ readonly kind: "gradient" | "shadow" }>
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
  | Readonly<{ readonly kind: "ansi16" | "ansi256"; readonly index: number }>
  | Readonly<{ readonly kind: "token"; readonly name: string }>
  | Readonly<{
      readonly kind: "rgba";
      readonly red: number;
      readonly green: number;
      readonly blue: number;
      readonly alpha?: number;
    }>;

export interface StyleInitialGradient {
  readonly stops: readonly Readonly<{
    readonly position: number;
    readonly color: StyleSemanticColor;
  }>[];
}
export interface StyleInitialShadow {
  readonly offset: Readonly<{ readonly x: number; readonly y: number }>;
  readonly blurRadius: number;
  readonly spread: number;
  readonly color: StyleSemanticColor;
}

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
  | Readonly<{ readonly kind: "gradient"; readonly value: StyleInitialGradient | null }>
  | Readonly<{ readonly kind: "shadow"; readonly value: StyleInitialShadow | null }>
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
      const captured = snapshotRegistration(registration, defaults, REGISTRATION_LIMITS);
      const input = nativeRegistrationInput(captured, defaults);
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
    ...(registration.variants === undefined ? {} : { variants: registration.variants }),
    ...(singularProperty === undefined ? {} : { property: singularProperty }),
    ...(registration.utility === undefined || registration.utility === null
      ? {}
      : { utility: cloneUtility(registration.utility) }),
    ...(registration.variant === undefined || registration.variant === null
      ? {}
      : { variant: registration.variant }),
  });
}

function nativePropertyInput(
  property: StylePropertyRegistration,
  namespace: string,
): StylePropertyRegistration {
  if (!isRecord(property) || Array.isArray(property)) {
    throw new TypeError("style registry property must be an object");
  }
  if (!isRecord(property.valueType) || !isRecord(property.initialValue)) {
    throw new TypeError("style registry property requires object schema and value records");
  }
  if (property.valueType.kind === "enum" && !Array.isArray(property.valueType.values)) {
    throw new TypeError("style registry enum vocabulary must be an array");
  }
  return freeze({
    ...property,
    ...(property.namespace === undefined ? { namespace } : {}),
    valueType: property.valueType,
    initialValue: property.initialValue,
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
    ...(utility.values === undefined ? {} : { values: utility.values }),
  });
}
