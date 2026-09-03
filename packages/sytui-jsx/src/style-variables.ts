import {
  encodeSliceMutationBatch,
  SLICE_PROTOCOL_REVISION,
  type SliceMutation,
  type SliceMutationBatch,
  type SliceStyleParameterId,
  type SliceStyleParameterValue,
} from "./mutation-slice.ts";
import { validateStyleParameterId, validateStyleParameterValue } from "./style-parameter-slice.ts";
import { SliceMutationError } from "./mutation-slice-error.ts";

/** The value families admitted by the native style-parameter contract. */
export type StyleParameterKind = SliceStyleParameterValue["kind"];

/** The value shape accepted by one typed parameter handle. */
export type StyleParameterValue<Kind extends StyleParameterKind = StyleParameterKind> = Extract<
  SliceStyleParameterValue,
  { readonly kind: Kind }
>;

/** A native style-parameter identity with a checked value family. */
export interface StyleParameterHandle<Kind extends StyleParameterKind = StyleParameterKind> {
  readonly parameter: SliceStyleParameterId;
  readonly kind: Kind;
  readonly set: (value: StyleParameterValue<Kind>) => StyleParameterMutation<Kind>;
}

/** One typed update before it is lowered to a canonical slice operation. */
export interface StyleParameterMutation<Kind extends StyleParameterKind = StyleParameterKind> {
  readonly kind: "set-style-parameter";
  readonly parameter: {
    readonly parameter: SliceStyleParameterId;
    readonly kind: Kind;
  };
  readonly value: StyleParameterValue<Kind>;
}

/** The semantic batch and bytes ready for the native mutation boundary. */
export interface StyleParameterBatchResult {
  readonly batch: SliceMutationBatch;
  readonly encoded: Uint8Array;
}

type StyleParameterMutationInput = {
  readonly kind: "set-style-parameter";
  readonly parameter: {
    readonly parameter: SliceStyleParameterId;
    readonly kind: StyleParameterKind;
  };
  readonly value: SliceStyleParameterValue;
};

/**
 * Bind a native parameter identity to its declared value family.
 *
 * The native program remains authoritative for declaration bounds. This
 * handle only rejects a family mismatch before bytes are submitted.
 */
export function createStyleParameterHandle<Kind extends StyleParameterKind>(
  parameter: SliceStyleParameterId,
  kind: Kind,
): StyleParameterHandle<Kind> {
  validateParameterId(parameter);
  validateStyleParameterKind(kind);
  const identity = Object.freeze({ ...parameter });
  const handle: StyleParameterHandle<Kind> = Object.freeze({
    parameter: identity,
    kind,
    set(value: StyleParameterValue<Kind>): StyleParameterMutation<Kind> {
      return styleParameterMutation(handle, value);
    },
  });
  return handle;
}

/** Create one typed mutation without submitting or rebuilding its class list. */
export function styleParameterMutation<Kind extends StyleParameterKind>(
  parameter: StyleParameterHandle<Kind>,
  value: StyleParameterValue<Kind>,
): StyleParameterMutation<Kind> {
  validateHandle(parameter);
  validateValue(parameter.kind, value);
  return Object.freeze({ kind: "set-style-parameter" as const, parameter, value });
}

/**
 * Encode typed parameter updates as one canonical semantic mutation batch.
 * Updates are validated before encoding, so a caller can submit `encoded`
 * directly without constructing or reparsing a class string.
 */
export function setStyleParameters(
  mutations: readonly StyleParameterMutationInput[],
  transaction: bigint,
): StyleParameterBatchResult {
  const seen = new Set<string>();
  const operations: SliceMutation[] = [];
  for (const mutation of mutations) {
    validateMutation(mutation);
    const key = parameterKey(mutation.parameter.parameter);
    if (seen.has(key)) {
      throw new SliceMutationError(
        "invalid-operation",
        "style parameter batch must not update one parameter more than once",
      );
    }
    seen.add(key);
    operations.push({
      kind: "set-style-parameter",
      parameter: mutation.parameter.parameter,
      value: mutation.value,
    });
  }
  operations.push({ kind: "commit", transaction });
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
  validateHandle(mutation.parameter);
  validateValue(mutation.parameter.kind, mutation.value);
}

function validateHandle(handle: {
  readonly parameter: SliceStyleParameterId;
  readonly kind: unknown;
}): void {
  if (handle === null || typeof handle !== "object") {
    throw new SliceMutationError("invalid-identifier", "style parameter handle is malformed");
  }
  validateStyleParameterKind(handle.kind);
  validateParameterId(handle.parameter);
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

function validateValue(kind: StyleParameterKind, value: StyleParameterValue): void {
  if (value === null || typeof value !== "object" || value.kind !== kind) {
    throw new SliceMutationError(
      "invalid-value",
      `style parameter value must use the ${kind} family declared by its handle`,
    );
  }
  validateStyleParameterValue(value);
}

function validateStyleParameterKind(kind: unknown): asserts kind is StyleParameterKind {
  if (!isStyleParameterKind(kind)) {
    throw new SliceMutationError("invalid-value", "style parameter value family is unknown");
  }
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

function parameterKey(parameter: SliceStyleParameterId): string {
  return [parameter.program, parameter.slotOwner, parameter.slotGeneration, parameter.slotIndex]
    .map(String)
    .join(":");
}
