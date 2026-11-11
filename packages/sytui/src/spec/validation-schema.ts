import { serializeCanonicalJson, type JsonValue } from "./json.ts";
import { isStableJson } from "./json-stable.ts";
import { UINT64_CANONICAL_PATTERN } from "./schema-builders.ts";
import type { JsonSchemaDocument, JsonSchemaNode } from "./schema-documents.ts";
import {
  appendUnknownValidationPath,
  appendValidationPath,
  asJsonObject,
  codePointLength,
  isJsonArray,
  MAX_SCHEMA_DEPTH,
  UINT64_MAX,
  issue as baseIssue,
  lengthIssue,
  matchesType,
  rangeIssue,
  type ValidationIssue,
} from "./validation-shared.ts";

const canonicalUint64Pattern = new RegExp(UINT64_CANONICAL_PATTERN, "u");

function uint64RangeIssue(
  name: string,
  value: JsonValue,
  path: SchemaPath,
): ValidationIssue | null {
  if (
    name !== "Uint64" ||
    typeof value !== "string" ||
    !canonicalUint64Pattern.test(value) ||
    BigInt(value) <= UINT64_MAX
  ) {
    return null;
  }
  return pathIssue(
    "SYTUI_ID_OUT_OF_RANGE",
    path,
    "an unsigned 64-bit decimal string",
    "use a value from 0 through 18446744073709551615",
  );
}

/**
 * Issue paths are only needed when a check fails, so descent records the
 * parent link and key instead of building a string for every visited value.
 */
interface PathLink {
  readonly parent: SchemaPath;
  readonly segment: string | number;
}
type SchemaPath = string | PathLink;

function pathIssue(
  code: Parameters<typeof baseIssue>[0],
  path: SchemaPath,
  expected: string,
  remedy: string,
): ValidationIssue {
  return baseIssue(code, materializePath(path), expected, remedy);
}

function materializePath(path: SchemaPath): string {
  if (typeof path === "string") return path;
  const parent = materializePath(path.parent);
  return typeof path.segment === "number"
    ? `${parent}[${path.segment}]`
    : appendValidationPath(parent, path.segment);
}

// Schema patterns come from a closed set of versioned documents; compile each once.
const patternCache = new Map<string, RegExp>();

function matchesPattern(pattern: string, value: string): boolean {
  let compiled = patternCache.get(pattern);
  if (compiled === undefined) {
    compiled = new RegExp(pattern, "u");
    patternCache.set(pattern, compiled);
  }
  return compiled.test(value);
}

// Literal-valued properties of an object variant, computed once per schema node.
const discriminators = new WeakMap<JsonSchemaNode, readonly (readonly [string, unknown])[]>();

function literalProperties(candidate: JsonSchemaNode): readonly (readonly [string, unknown])[] {
  let known = discriminators.get(candidate);
  if (known === undefined) {
    known = Object.entries(candidate.properties ?? {}).flatMap(([key, property]) =>
      property.const === undefined ? [] : [[key, property.const] as const],
    );
    discriminators.set(candidate, known);
  }
  return known;
}

/**
 * A oneOf object variant whose literal property disagrees with the value cannot
 * match: validating its properties would fail on that literal. Skipping it avoids
 * building the issue the oneOf caller discards.
 */
function discriminatorRejects(candidate: JsonSchemaNode, value: JsonValue): boolean {
  if (candidate.$ref !== undefined || candidate.properties === undefined) return false;
  const objectValue = asJsonObject(value);
  if (objectValue === null) return false;
  for (const [key, literal] of literalProperties(candidate)) {
    const actual = Object.hasOwn(objectValue, key) ? objectValue[key] : undefined;
    if (actual !== undefined && actual !== literal) return true;
  }
  return false;
}

export function validateSchemaNode(
  schema: JsonSchemaNode,
  value: JsonValue,
  documentValue: JsonSchemaDocument,
  path: string,
  depth: number,
): ValidationIssue | null {
  return validateNode(schema, value, documentValue, path, depth);
}

interface ValidatedAgainst {
  readonly documentValue: JsonSchemaDocument;
  depth: number;
}

// Successful verdicts for registered immutable graphs. The outcome of a check
// depends only on the value, the schema node, the document its references
// resolve in, and the nesting depth already used. A graph that passed starting
// at some depth also passes when started at any shallower depth. Failures are
// never recorded, so every rejection is still computed with its own issue path.
const validatedGraphs = new WeakMap<object, Map<JsonSchemaNode, ValidatedAgainst>>();

function validateNode(
  schema: JsonSchemaNode,
  value: JsonValue,
  documentValue: JsonSchemaDocument,
  path: SchemaPath,
  depth: number,
): ValidationIssue | null {
  if (!isStableJson(value)) return validateNodeUncached(schema, value, documentValue, path, depth);
  const remembered = validatedGraphs.get(value)?.get(schema);
  if (
    remembered !== undefined &&
    remembered.documentValue === documentValue &&
    depth <= remembered.depth
  ) {
    return null;
  }
  const result = validateNodeUncached(schema, value, documentValue, path, depth);
  if (result === null) rememberValidated(value, schema, documentValue, depth);
  return result;
}

function rememberValidated(
  value: object,
  schema: JsonSchemaNode,
  documentValue: JsonSchemaDocument,
  depth: number,
): void {
  let bySchema = validatedGraphs.get(value);
  if (bySchema === undefined) {
    bySchema = new Map();
    validatedGraphs.set(value, bySchema);
  }
  const known = bySchema.get(schema);
  if (known?.documentValue === documentValue) known.depth = Math.max(known.depth, depth);
  else bySchema.set(schema, { documentValue, depth });
}

function validateNodeUncached(
  schema: JsonSchemaNode,
  value: JsonValue,
  documentValue: JsonSchemaDocument,
  path: SchemaPath,
  depth: number,
): ValidationIssue | null {
  if (depth > MAX_SCHEMA_DEPTH) {
    return pathIssue(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
      path,
      "bounded schema depth",
      "reduce nested contract depth",
    );
  }
  if (schema.$ref !== undefined) {
    const prefix = "#/$defs/";
    if (!schema.$ref.startsWith(prefix)) {
      return pathIssue(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
        path,
        "a local closed-schema reference",
        "use a declared local schema definition",
      );
    }
    const name = schema.$ref.slice(prefix.length);
    const referenced = Object.hasOwn(documentValue.$defs, name)
      ? documentValue.$defs[name]
      : undefined;
    if (referenced === undefined) {
      return pathIssue(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
        path,
        "an existing schema definition",
        "restore the versioned schema artifact",
      );
    }
    const outOfRangeIssue = uint64RangeIssue(name, value, path);
    if (outOfRangeIssue !== null) return outOfRangeIssue;
    const referencedIssue = validateNode(referenced, value, documentValue, path, depth + 1);
    if (referencedIssue !== null) return referencedIssue;
    return null;
  }
  if (schema.oneOf !== undefined) {
    let matches = 0;
    for (const candidate of schema.oneOf) {
      if (discriminatorRejects(candidate, value)) continue;
      if (validateNode(candidate, value, documentValue, path, depth + 1) === null) matches += 1;
    }
    if (matches !== 1) {
      return pathIssue(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
        path,
        "exactly one closed schema variant",
        "select one declared discriminator and remove fields from other variants",
      );
    }
  }
  if (schema.const !== undefined && value !== schema.const) {
    return pathIssue(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
      path,
      `the required literal ${String(schema.const)}`,
      "use the exact contract discriminator",
    );
  }
  if (schema.enum !== undefined && !schema.enum.some((candidate) => candidate === value)) {
    return pathIssue(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
      path,
      "a declared closed-enum value",
      "use one of the values declared by the exact schema revision",
    );
  }
  if (schema.type !== undefined && !matchesType(schema.type, value)) {
    return pathIssue(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
      path,
      `JSON type ${schema.type}`,
      "send the field using its declared JSON representation",
    );
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && codePointLength(value) < schema.minLength) {
      return lengthIssue(materializePath(path), "string", schema.minLength, "minimum");
    }
    if (schema.maxLength !== undefined && codePointLength(value) > schema.maxLength) {
      return lengthIssue(materializePath(path), "string", schema.maxLength, "maximum");
    }
    if (schema.pattern !== undefined && !matchesPattern(schema.pattern, value)) {
      return pathIssue(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
        path,
        "a string matching the declared bounded grammar",
        "use the canonical string grammar from the schema",
      );
    }
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum)
      return rangeIssue(materializePath(path), schema.minimum, "minimum");
    if (schema.maximum !== undefined && value > schema.maximum)
      return rangeIssue(materializePath(path), schema.maximum, "maximum");
  }
  if (isJsonArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      return lengthIssue(materializePath(path), "array", schema.minItems, "minimum");
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      return lengthIssue(materializePath(path), "array", schema.maxItems, "maximum");
    }
    if (schema.uniqueItems === true) {
      const seen = new Set<string>();
      for (const candidate of value) {
        const identity = serializeCanonicalJson(candidate);
        if (seen.has(identity)) {
          return pathIssue(
            "SYTUI_SCHEMA_VALIDATION_FAILED",
            path,
            "unique array entries",
            "remove the duplicate array entry",
          );
        }
        seen.add(identity);
      }
    }
    if (schema.items !== undefined) {
      for (let index = 0; index < value.length; index += 1) {
        const candidate = value[index];
        if (candidate === undefined) continue;
        const candidateIssue = validateNode(
          schema.items,
          candidate,
          documentValue,
          { parent: path, segment: index },
          depth + 1,
        );
        if (candidateIssue !== null) return candidateIssue;
      }
    }
  }
  const objectValue = asJsonObject(value);
  if (objectValue !== null && schema.properties !== undefined) {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(objectValue, key)) {
        return pathIssue(
          "SYTUI_SCHEMA_VALIDATION_FAILED",
          { parent: path, segment: key },
          "a required closed-schema field",
          "provide every required field for this exact schema revision",
        );
      }
    }
    for (const key of Object.keys(objectValue)) {
      const propertySchema = Object.hasOwn(schema.properties, key)
        ? schema.properties[key]
        : undefined;
      if (propertySchema === undefined) {
        if (schema.additionalProperties === false) {
          return pathIssue(
            "SYTUI_SCHEMA_VALIDATION_FAILED",
            appendUnknownValidationPath(materializePath(path), key),
            "only declared closed-schema fields",
            "remove the unknown field or negotiate a schema revision that declares it",
          );
        }
        continue;
      }
      const propertyValue = objectValue[key];
      if (propertyValue === undefined) continue;
      const propertyIssue = validateNode(
        propertySchema,
        propertyValue,
        documentValue,
        { parent: path, segment: key },
        depth + 1,
      );
      if (propertyIssue !== null) return propertyIssue;
    }
  }
  return null;
}
