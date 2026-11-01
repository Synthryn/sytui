import {
  encodeSliceMutationBatch,
  SLICE_PROTOCOL_REVISION,
  type SliceMutation,
  type SliceMutationBatch,
  type SliceStyleParameterId,
  type SliceStyleParameterValue,
} from "./mutation-slice.ts";
import {
  validateStyleParameterId,
  validateStyleParameterValue,
  snapshotSemanticColor,
  type SliceStyleParameterSemanticColor,
} from "./style-parameter-slice.ts";
import { SliceMutationError } from "./mutation-slice-error.ts";

const MAX_INT64 = (1n << 63n) - 1n;
const MIN_INT64 = -(1n << 63n);
const MAX_U64 = (1n << 64n) - 1n;
const MAX_FIXED_LENGTH = 32_768;
const MAX_PERCENT_LENGTH = 100_000;
const MAX_FLEX_WEIGHT = 1_000_000;
const MAX_VALUE_BYTES = 4_096;
const MAX_ENUM_VALUES = 128;
const textEncoder = new TextEncoder();

/** The value families admitted by the native style-parameter contract. */
export type StyleParameterKind = SliceStyleParameterValue["kind"];

/** The value shape accepted by one kind-only parameter declaration. */
export type StyleParameterValue<Kind extends StyleParameterKind = StyleParameterKind> = Extract<
  SliceStyleParameterValue,
  { readonly kind: Kind }
>;

/** Complete bounds and vocabulary returned by the native style registry. */
export type StyleParameterSchema =
  | Readonly<{ readonly kind: "bool" }>
  | Readonly<{ readonly kind: "integer"; readonly min: bigint; readonly max: bigint }>
  | Readonly<{
      readonly kind: "fixed-point";
      readonly scale: number;
      readonly minRaw: bigint;
      readonly maxRaw: bigint;
    }>
  | Readonly<{
      readonly kind: "fraction";
      readonly maxDenominator: bigint;
      readonly minNumerator: bigint;
      readonly maxNumerator: bigint;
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

/** A native identity paired with its authoritative value schema. */
export interface StyleParameterDescriptor<
  Schema extends StyleParameterSchema = StyleParameterSchema,
> {
  readonly parameter: SliceStyleParameterId;
  readonly schema: Schema;
}

/** Values admitted by a complete native schema, including RGBA semantic colors. */
export type StyleParameterValueForSchema<Schema extends StyleParameterSchema> = Schema extends {
  readonly kind: "semantic-color";
}
  ? StyleParameterValue<"semantic-color" | "color">
  : Schema extends { readonly kind: infer Kind }
    ? Kind extends StyleParameterKind
      ? StyleParameterValue<Kind>
      : never
    : never;

/** A handle minted from a native parameter descriptor. */
export interface StyleParameterHandle<Schema extends StyleParameterSchema = StyleParameterSchema> {
  readonly descriptor: StyleParameterDescriptor<Schema>;
  readonly parameter: SliceStyleParameterId;
  readonly schema: Schema;
  readonly kind: Schema["kind"];
  readonly set: (value: StyleParameterValueForSchema<Schema>) => StyleParameterMutation<Schema>;
}

/** One typed update before it is lowered to a canonical slice operation. */
export interface StyleParameterMutation<
  Schema extends StyleParameterSchema = StyleParameterSchema,
> {
  readonly kind: "set-style-parameter";
  readonly parameter: StyleParameterDescriptor<Schema>;
  readonly value: StyleParameterValueForSchema<Schema>;
}

/** The semantic batch and bytes ready for the native mutation boundary. */
export interface StyleParameterBatchResult {
  readonly batch: SliceMutationBatch;
  readonly encoded: Uint8Array;
}

type StyleParameterMutationInput = {
  readonly kind: "set-style-parameter";
  readonly parameter: StyleParameterDescriptor;
  readonly value: SliceStyleParameterValue;
};

/**
 * Bind a native parameter descriptor to a typed handle.
 *
 * Descriptors are native-owned metadata. The handle snapshots the identity and
 * complete schema, while the native program remains the final authority.
 */
export function createStyleParameterHandle<Schema extends StyleParameterSchema>(
  descriptor: StyleParameterDescriptor<Schema>,
): StyleParameterHandle<Schema> {
  validateDescriptor(descriptor);
  const snapshot = cloneDescriptor(descriptor);
  const handle: StyleParameterHandle<Schema> = Object.freeze({
    descriptor: snapshot,
    parameter: snapshot.parameter,
    schema: snapshot.schema,
    kind: snapshot.schema.kind,
    set(value: StyleParameterValueForSchema<Schema>): StyleParameterMutation<Schema> {
      return styleParameterMutation(handle, value);
    },
  });
  return handle;
}

/** Create one validated, independently owned mutation. */
export function styleParameterMutation<Schema extends StyleParameterSchema>(
  parameter: StyleParameterHandle<Schema>,
  value: StyleParameterValueForSchema<Schema>,
): StyleParameterMutation<Schema> {
  validateHandle(parameter);
  validateValue(parameter.schema, value);
  return Object.freeze({
    kind: "set-style-parameter" as const,
    parameter: parameter.descriptor,
    value: cloneValue(value),
  });
}

/**
 * Encode typed parameter updates as one canonical semantic mutation batch.
 * Every identity, schema, and nested value is copied before encoding.
 */
export function setStyleParameters(
  mutations: readonly StyleParameterMutationInput[],
  transaction: bigint,
): StyleParameterBatchResult {
  const seen = new Set<string>();
  const operations: SliceMutation[] = [];
  for (const mutation of mutations) {
    validateMutation(mutation);
    const parameter = cloneDescriptor(mutation.parameter);
    const key = parameterKey(parameter.parameter);
    if (seen.has(key)) {
      throw new SliceMutationError(
        "invalid-operation",
        "style parameter batch must not update one parameter more than once",
      );
    }
    seen.add(key);
    operations.push(
      Object.freeze({
        kind: "set-style-parameter",
        parameter: parameter.parameter,
        value: cloneValue(mutation.value),
      }),
    );
  }
  operations.push(Object.freeze({ kind: "commit" as const, transaction }));
  const batch: SliceMutationBatch = Object.freeze({
    revision: SLICE_PROTOCOL_REVISION,
    operations: Object.freeze(operations),
  });
  const encoded = encodeSliceMutationBatch(batch);
  return Object.freeze({ batch, encoded });
}

function validateMutation(mutation: StyleParameterMutationInput): void {
  if (mutation === null || typeof mutation !== "object") {
    throw new SliceMutationError("invalid-operation", "style parameter mutation is malformed");
  }
  if (mutation.kind !== "set-style-parameter") {
    throw new SliceMutationError("invalid-operation", "style parameter mutation kind is unknown");
  }
  validateDescriptor(mutation.parameter);
  validateValue(mutation.parameter.schema, mutation.value);
}

function validateHandle(handle: {
  readonly descriptor: StyleParameterDescriptor;
  readonly parameter: SliceStyleParameterId;
  readonly schema: StyleParameterSchema;
}): void {
  if (handle === null || typeof handle !== "object") {
    throw new SliceMutationError("invalid-identifier", "style parameter handle is malformed");
  }
  validateDescriptor(handle.descriptor);
  if (!isStyleParameterSchema(handle.schema)) {
    throw new SliceMutationError("invalid-value", "style parameter handle schema is malformed");
  }
  validateSchema(handle.schema);
  if (parameterKey(handle.parameter) !== parameterKey(handle.descriptor.parameter)) {
    throw new SliceMutationError("invalid-identifier", "style parameter handle identity is stale");
  }
  if (handle.schema.kind !== handle.descriptor.schema.kind) {
    throw new SliceMutationError("invalid-value", "style parameter handle schema is stale");
  }
}

function validateDescriptor(descriptor: StyleParameterDescriptor): void {
  if (descriptor === null || typeof descriptor !== "object") {
    throw new SliceMutationError("invalid-identifier", "style parameter descriptor is malformed");
  }
  validateParameterId(descriptor.parameter);
  if (!isStyleParameterSchema(descriptor.schema)) {
    throw new SliceMutationError("invalid-value", "style parameter schema is malformed");
  }
  validateSchema(descriptor.schema);
}

function validateParameterId(parameter: unknown): asserts parameter is SliceStyleParameterId {
  if (!isStyleParameterId(parameter)) {
    throw new SliceMutationError("invalid-identifier", "style parameter identity is malformed");
  }
  validateStyleParameterId(parameter);
}

function isStyleParameterId(value: unknown): value is SliceStyleParameterId {
  if (value === null || typeof value !== "object") return false;
  return (
    typeof Reflect.get(value, "program") === "bigint" &&
    typeof Reflect.get(value, "slotOwner") === "bigint" &&
    typeof Reflect.get(value, "slotGeneration") === "number" &&
    typeof Reflect.get(value, "slotIndex") === "number"
  );
}

function isStyleParameterKind(kind: unknown): kind is StyleParameterKind {
  switch (kind) {
    case "bool":
    case "integer":
    case "fixed-point":
    case "fraction":
    case "length":
    case "color":
    case "semantic-color":
    case "text":
    case "bytes":
    case "enum":
      return true;
    default:
      return false;
  }
}

function isStyleParameterSchema(value: unknown): value is StyleParameterSchema {
  if (value === null || typeof value !== "object") return false;
  return isStyleParameterKind(Reflect.get(value, "kind"));
}

function validateSchema(schema: StyleParameterSchema): void {
  switch (schema.kind) {
    case "bool":
    case "color":
    case "semantic-color":
      return;
    case "integer":
      validateIntegerBounds(schema.min, schema.max, "integer");
      return;
    case "fixed-point":
      validateIntegerBounds(schema.minRaw, schema.maxRaw, "fixed-point");
      validateNumberBound(schema.scale, 0, 255, "fixed-point scale");
      return;
    case "fraction":
      validateIntegerBounds(schema.minNumerator, schema.maxNumerator, "fraction numerator");
      if (
        typeof schema.maxDenominator !== "bigint" ||
        schema.maxDenominator < 1n ||
        schema.maxDenominator > MAX_U64
      ) {
        throw new SliceMutationError("invalid-value", "fraction denominator schema is malformed");
      }
      return;
    case "length":
      validateNumberBound(schema.maxFixed, 0, MAX_FIXED_LENGTH, "fixed length bound");
      validateNumberBound(schema.maxPercent, 0, MAX_PERCENT_LENGTH, "percentage length bound");
      validateNumberBound(schema.maxFlexWeight, 0, MAX_FLEX_WEIGHT, "flex length bound");
      return;
    case "text":
    case "bytes":
      validateNumberBound(schema.maxBytes, 1, MAX_VALUE_BYTES, `${schema.kind} byte bound`);
      return;
    case "enum":
      validateEnumSchema(schema.values);
      return;
    default:
      throw new SliceMutationError("invalid-value", "style parameter schema kind is unknown");
  }
}

function validateIntegerBounds(min: bigint, max: bigint, label: string): void {
  if (
    typeof min !== "bigint" ||
    typeof max !== "bigint" ||
    min < MIN_INT64 ||
    max > MAX_INT64 ||
    min > max
  ) {
    throw new SliceMutationError("invalid-value", `${label} schema bounds are malformed`);
  }
}

function validateNumberBound(value: number, minimum: number, maximum: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new SliceMutationError("invalid-value", `${label} schema bound is malformed`);
  }
}

function validateEnumSchema(values: readonly string[]): void {
  if (!isReadonlyArray(values) || values.length === 0 || values.length > MAX_ENUM_VALUES) {
    throw new SliceMutationError("invalid-value", "enum schema vocabulary is malformed");
  }
  let bytes = 0;
  let previous: string | undefined;
  for (const value of values) {
    if (value.length === 0 || hasControl(value)) {
      throw new SliceMutationError("invalid-value", "enum schema member is malformed");
    }
    if (previous !== undefined && previous >= value) {
      throw new SliceMutationError("invalid-value", "enum schema vocabulary must be sorted");
    }
    bytes += textEncoder.encode(value).byteLength;
    previous = value;
  }
  if (bytes > MAX_VALUE_BYTES) {
    throw new SliceMutationError("batch-limit", "enum schema vocabulary exceeds its byte bound");
  }
}

function isReadonlyArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function validateValue(schema: StyleParameterSchema, value: SliceStyleParameterValue): void {
  if (value === null || typeof value !== "object") {
    throw new SliceMutationError("invalid-value", "style parameter value is malformed");
  }
  const matchesKind =
    value.kind === schema.kind || (schema.kind === "semantic-color" && value.kind === "color");
  if (!matchesKind) {
    throw new SliceMutationError(
      "invalid-value",
      `style parameter value must use the ${schema.kind} family declared by its descriptor`,
    );
  }
  validateStyleParameterValue(value);
  switch (schema.kind) {
    case "integer":
      validateIntegerValue(schema, value);
      return;
    case "fixed-point":
      validateFixedPointValue(schema, value);
      return;
    case "fraction":
      validateFractionValue(schema, value);
      return;
    case "length":
      validateLengthValueValue(schema, value);
      return;
    case "semantic-color":
      validateSemanticColorValue(value);
      return;
    case "text":
      validateTextValue(schema, value);
      return;
    case "bytes":
      validateBytesValue(schema, value);
      return;
    case "enum":
      validateEnumValue(schema, value);
      return;
    case "bool":
    case "color":
      return;
  }
}

function validateIntegerValue(
  schema: Extract<StyleParameterSchema, { readonly kind: "integer" }>,
  value: SliceStyleParameterValue,
): void {
  if (value.kind !== "integer" || value.value < schema.min || value.value > schema.max) {
    throw new SliceMutationError("invalid-value", "integer value is outside its schema bounds");
  }
}

function validateFixedPointValue(
  schema: Extract<StyleParameterSchema, { readonly kind: "fixed-point" }>,
  value: SliceStyleParameterValue,
): void {
  if (
    value.kind !== "fixed-point" ||
    value.scale !== schema.scale ||
    value.raw < schema.minRaw ||
    value.raw > schema.maxRaw
  ) {
    throw new SliceMutationError("invalid-value", "fixed-point value does not match its schema");
  }
}

function validateFractionValue(
  schema: Extract<StyleParameterSchema, { readonly kind: "fraction" }>,
  value: SliceStyleParameterValue,
): void {
  if (
    value.kind !== "fraction" ||
    value.denominator > schema.maxDenominator ||
    value.numerator < schema.minNumerator ||
    value.numerator > schema.maxNumerator
  ) {
    throw new SliceMutationError("invalid-value", "fraction value is outside its schema bounds");
  }
}

function validateLengthValueValue(
  schema: Extract<StyleParameterSchema, { readonly kind: "length" }>,
  value: SliceStyleParameterValue,
): void {
  if (value.kind !== "length") return;
  validateLengthValue(value.value, schema);
}

function validateSemanticColorValue(value: SliceStyleParameterValue): void {
  if (value.kind !== "semantic-color") return;
  const semanticColor: SliceStyleParameterSemanticColor = value.value;
  if (typeof semanticColor === "string") {
    if (semanticColor === "terminal-default" || isToken(semanticColor)) return;
    throw new SliceMutationError("invalid-value", "semantic color token is malformed");
  }
  if (
    semanticColor !== null &&
    typeof semanticColor === "object" &&
    (semanticColor.kind === "ansi16" || semanticColor.kind === "ansi256")
  ) {
    validateStyleParameterValue(value);
    return;
  }
  if (
    semanticColor === null ||
    typeof semanticColor !== "object" ||
    semanticColor.kind !== "token" ||
    semanticColor.name !== "terminal-default"
  ) {
    throw new SliceMutationError("invalid-value", "semantic color token is malformed");
  }
}

function validateTextValue(
  schema: Extract<StyleParameterSchema, { readonly kind: "text" }>,
  value: SliceStyleParameterValue,
): void {
  if (
    value.kind !== "text" ||
    textEncoder.encode(value.value).byteLength > schema.maxBytes ||
    hasControl(value.value)
  ) {
    throw new SliceMutationError("invalid-value", "text value is outside its schema bounds");
  }
}

function validateBytesValue(
  schema: Extract<StyleParameterSchema, { readonly kind: "bytes" }>,
  value: SliceStyleParameterValue,
): void {
  if (value.kind !== "bytes" || value.value.byteLength > schema.maxBytes) {
    throw new SliceMutationError("invalid-value", "byte value is outside its schema bounds");
  }
}

function validateEnumValue(
  schema: Extract<StyleParameterSchema, { readonly kind: "enum" }>,
  value: SliceStyleParameterValue,
): void {
  if (value.kind !== "enum" || !schema.values.includes(value.value)) {
    throw new SliceMutationError("invalid-value", "enum member is not in its vocabulary");
  }
}

function validateLengthValue(
  value: Extract<SliceStyleParameterValue, { readonly kind: "length" }>["value"],
  schema: Extract<StyleParameterSchema, { readonly kind: "length" }>,
): void {
  if (value.kind === "fixed" && value.value > schema.maxFixed) {
    throw new SliceMutationError("invalid-value", "fixed length is outside its schema bounds");
  }
  if (value.kind === "percent" && value.value > schema.maxPercent) {
    throw new SliceMutationError("invalid-value", "percentage length is outside its schema bounds");
  }
  if (
    value.kind === "flex" &&
    (value.grow > schema.maxFlexWeight || value.shrink > schema.maxFlexWeight)
  ) {
    throw new SliceMutationError("invalid-value", "flex length is outside its schema bounds");
  }
}

function isToken(value: string): boolean {
  return (
    textEncoder.encode(value).byteLength > 0 &&
    textEncoder.encode(value).byteLength <= 128 &&
    !hasControl(value) &&
    !/\s/u.test(value)
  );
}

function hasControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function cloneDescriptor<Schema extends StyleParameterSchema>(
  descriptor: StyleParameterDescriptor<Schema>,
): StyleParameterDescriptor<Schema>;
function cloneDescriptor(descriptor: StyleParameterDescriptor): StyleParameterDescriptor;
function cloneDescriptor(descriptor: StyleParameterDescriptor): StyleParameterDescriptor {
  const schema = descriptor.schema;
  const clonedSchema: StyleParameterSchema =
    schema.kind === "enum"
      ? Object.freeze({ ...schema, values: Object.freeze([...schema.values]) })
      : Object.freeze({ ...schema });
  return Object.freeze({
    parameter: Object.freeze({ ...descriptor.parameter }),
    schema: clonedSchema,
  });
}

function cloneValue<Schema extends StyleParameterSchema>(
  value: StyleParameterValueForSchema<Schema>,
): StyleParameterValueForSchema<Schema>;
function cloneValue(value: SliceStyleParameterValue): SliceStyleParameterValue;
function cloneValue(value: SliceStyleParameterValue): SliceStyleParameterValue {
  if (value.kind === "length") {
    return Object.freeze({ kind: "length", value: Object.freeze({ ...value.value }) });
  }
  if (value.kind === "semantic-color") {
    const descriptor = Object.getOwnPropertyDescriptor(value, "value");
    if (descriptor === undefined || !("value" in descriptor))
      throw new SliceMutationError(
        "invalid-value",
        "semantic color payload must be an own data property",
      );
    return Object.freeze({
      kind: "semantic-color",
      value: snapshotSemanticColor(descriptor.value as unknown),
    });
  }
  if (value.kind === "bytes") {
    return Object.freeze({ kind: "bytes", value: new Uint8Array(value.value) });
  }
  return Object.freeze({ ...value });
}

function parameterKey(parameter: SliceStyleParameterId): string {
  return [parameter.program, parameter.slotOwner, parameter.slotGeneration, parameter.slotIndex]
    .map(String)
    .join(":");
}
