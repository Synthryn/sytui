import type {
  TailwindCompatibilityClassification,
  TailwindCompatibilityDiagnosticRecord,
  TailwindCompatibilityMappedRecord,
  TailwindCompatibilityManifest,
  TailwindCompatibilityRoute,
  TailwindCompatibilityRouteRecord,
} from "./tailwind-compatibility.ts";

function compareOrdinal(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isManifest(value: unknown): value is TailwindCompatibilityManifest {
  return (
    isRecord(value) &&
    !Object.hasOwn(value, "propertyResolution") &&
    (value.revision === undefined || typeof value.revision === "string") &&
    isMappedRecordArray(value.entries, "entry") &&
    isMappedRecordArray(value.utilityNamespaces, "namespace") &&
    isMappedRecordArray(value.variants, "variant") &&
    isMappedRecordArray(value.styleProperties, "property") &&
    (value.legacyAliases === undefined || isMappedRecordArray(value.legacyAliases, "alias"))
  );
}

export function deriveCanonicalNamespaceValues(
  entries: readonly TailwindCompatibilityMappedRecord[],
  namespaces: readonly TailwindCompatibilityMappedRecord[],
): ReadonlyMap<string, string> {
  const values = new Map<string, string>();
  for (const namespaceRecord of namespaces) {
    const namespace = namespaceRecord.namespace;
    if (typeof namespace !== "string" || values.has(namespace)) continue;
    const candidate = entries
      .flatMap((entry) => entry.tokens ?? [])
      .map((token) => token.replace(/^\./u, ""))
      .filter(
        (token) =>
          token === namespace ||
          token.startsWith(`${namespace}-`) ||
          token.startsWith(`${namespace}:`),
      )
      .filter((token) => !/[<*>]/u.test(token) && !token.includes("::"))
      .toSorted((left, right) => left.localeCompare(right))[0];
    if (candidate !== undefined) values.set(namespace, candidate);
  }
  return values;
}

type MappedRecordFamily = "entry" | "namespace" | "variant" | "property" | "alias";

const ENTRY_TOKEN_PROJECTIONS: Readonly<
  Record<
    number,
    Readonly<{
      label: string;
      tokens: readonly string[];
      tokenIndex: number;
      property: string | null;
      baseProperty: string | null;
      propertyResolution?: "heterogeneous";
      tokenClassification?: "unsupported";
    }>
  >
> = Object.freeze({
  407: Object.freeze({
    label: ".items-stretch / .items-*",
    tokens: Object.freeze([".items-stretch", ".items-*"]),
    tokenIndex: 0,
    property: "align-items",
    baseProperty: "flex-direction",
  }),
  409: Object.freeze({
    label: ".justify-start / .justify-*",
    tokens: Object.freeze([".justify-start", ".justify-*"]),
    tokenIndex: 0,
    property: "justify-content",
    baseProperty: "flex-direction",
  }),
  537: Object.freeze({
    label: ".list-disc / .list-*",
    tokens: Object.freeze([".list-disc", ".list-*"]),
    tokenIndex: 0,
    property: "list-style-type",
    baseProperty: null,
    propertyResolution: "heterogeneous",
    tokenClassification: "unsupported",
  }),
});
const ENTRY_RECORD_FENCES: Readonly<
  Record<
    number,
    Readonly<{
      label: string;
      tokens: readonly string[];
      property: string;
      classification: TailwindCompatibilityClassification;
    }>
  >
> = Object.freeze({
  1177: Object.freeze({
    label: ".whitespace-normal / .whitespace-*",
    tokens: Object.freeze([".whitespace-normal", ".whitespace-*"]),
    property: "white-space",
    classification: "unsupported",
  }),
});
const EXACT_CELL_ROUTE = Object.freeze({
  cell: "cell",
  rich: "cell",
  reason: "StyleIR lowers this namespace to deterministic terminal-cell semantics.",
});
const EXACT_CELL_DIAGNOSTIC = Object.freeze({
  code: "SYTUI_STYLE_MAPPING_EXACT_CELL",
  reason: "The namespace has a deterministic cell representation.",
  remedy: "Use the mapped StyleIR value; no capability upgrade is required.",
});
const UNSUPPORTED_BASE_ROUTE = Object.freeze({
  cell: "diagnostic",
  rich: "diagnostic",
  reason: "No current StyleIR or PaintIR route exists; preserve a user-visible diagnostic.",
});
const UNSUPPORTED_BASE_DIAGNOSTIC = Object.freeze({
  code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
  reason: "The namespace has no safe terminal or PaintIR representation.",
  remedy:
    "Replace the property with a supported terminal utility or handle the diagnostic explicitly.",
});

const REQUIRED_RECORD_FIELDS: Readonly<Record<MappedRecordFamily, readonly string[]>> = {
  entry: ["label", "kind", "tokens"],
  namespace: ["namespace", "kind", "source"],
  variant: ["name", "token", "kind"],
  property: ["namespace", "property", "source"],
  alias: ["label"],
};

function isMappedRecordArray(
  value: unknown,
  family: MappedRecordFamily,
): value is readonly TailwindCompatibilityMappedRecord[] {
  return (
    Array.isArray(value) && value.every((record, index) => isMappedRecord(record, family, index))
  );
}

function isMappedRecord(
  value: unknown,
  family: MappedRecordFamily,
  index: number,
): value is TailwindCompatibilityMappedRecord {
  return (
    isRecord(value) &&
    REQUIRED_RECORD_FIELDS[family].every((field) =>
      field === "tokens" ? isNonEmptyTokenList(value[field]) : isNonEmptyString(value[field]),
    ) &&
    isOptionalNonEmptyString(value.label) &&
    isOptionalNonEmptyString(value.namespace) &&
    isOptionalNonEmptyString(value.name) &&
    isOptionalNonEmptyString(value.token) &&
    isOptionalNonEmptyString(value.kind) &&
    isOptionalNonEmptyString(value.source) &&
    isClassification(value.classification) &&
    isRouteRecord(value.route) &&
    isDiagnosticRecord(value.diagnostic) &&
    (value.tokens === undefined || isNonEmptyTokenList(value.tokens)) &&
    (value.property === undefined || value.property === null || isNonEmptyString(value.property)) &&
    (value.propertyResolution === undefined || value.propertyResolution === "heterogeneous") &&
    isTokenMappingProjection(value, family, index)
  );
}

function isTokenMappingProjection(
  value: Readonly<Record<string, unknown>>,
  family: MappedRecordFamily,
  index: number,
): boolean {
  const projection = family === "entry" ? ENTRY_TOKEN_PROJECTIONS[index] : undefined;
  if (projection === undefined) {
    return (
      !Object.hasOwn(value, "tokenMappings") &&
      !Object.hasOwn(value, "propertyResolution") &&
      isExactEntryRecordFence(value, family, index)
    );
  }
  if (value.label !== projection.label || !hasExactTokenArray(value.tokens, projection.tokens)) {
    return false;
  }
  const propertyResolutionMatches =
    projection.propertyResolution === undefined
      ? !Object.hasOwn(value, "propertyResolution")
      : value.propertyResolution === projection.propertyResolution;
  const tokenMappings: readonly unknown[] = Array.isArray(value.tokenMappings)
    ? value.tokenMappings
    : [];
  return (
    propertyResolutionMatches &&
    isFailClosedEntryMapping(value, projection) &&
    tokenMappings.length === 1 &&
    (projection.tokenClassification === "unsupported"
      ? isUnsupportedTokenMapping(tokenMappings[0], projection)
      : isExactCellTokenMapping(tokenMappings[0], projection))
  );
}

function isExactEntryRecordFence(
  value: Readonly<Record<string, unknown>>,
  family: MappedRecordFamily,
  index: number,
): boolean {
  const fence = family === "entry" ? ENTRY_RECORD_FENCES[index] : undefined;
  return (
    fence === undefined ||
    (value.label === fence.label &&
      hasExactTokenArray(value.tokens, fence.tokens) &&
      value.property === fence.property &&
      value.classification === fence.classification &&
      isStrictRouteRecord(value.route) &&
      value.route.cell === UNSUPPORTED_BASE_ROUTE.cell &&
      value.route.rich === UNSUPPORTED_BASE_ROUTE.rich &&
      value.route.reason === UNSUPPORTED_BASE_ROUTE.reason &&
      isStrictDiagnosticRecord(value.diagnostic) &&
      value.diagnostic.code === UNSUPPORTED_BASE_DIAGNOSTIC.code &&
      value.diagnostic.reason === UNSUPPORTED_BASE_DIAGNOSTIC.reason &&
      value.diagnostic.remedy === UNSUPPORTED_BASE_DIAGNOSTIC.remedy)
  );
}

function hasExactTokenArray(value: unknown, expected: readonly string[]): boolean {
  if (!Array.isArray(value)) return false;
  const tokens: readonly unknown[] = value;
  return (
    tokens.length === expected.length && expected.every((token, index) => tokens[index] === token)
  );
}

function isFailClosedEntryMapping(
  value: Readonly<Record<string, unknown>>,
  projection: (typeof ENTRY_TOKEN_PROJECTIONS)[number],
): boolean {
  return (
    value.property === projection.baseProperty &&
    value.classification === "unsupported" &&
    isRouteRecord(value.route) &&
    value.route.cell === UNSUPPORTED_BASE_ROUTE.cell &&
    value.route.rich === UNSUPPORTED_BASE_ROUTE.rich &&
    value.route.reason === UNSUPPORTED_BASE_ROUTE.reason &&
    isDiagnosticRecord(value.diagnostic) &&
    value.diagnostic.code === UNSUPPORTED_BASE_DIAGNOSTIC.code &&
    value.diagnostic.reason === UNSUPPORTED_BASE_DIAGNOSTIC.reason &&
    value.diagnostic.remedy === UNSUPPORTED_BASE_DIAGNOSTIC.remedy
  );
}

function isExactCellTokenMapping(
  value: unknown,
  projection: (typeof ENTRY_TOKEN_PROJECTIONS)[number],
): boolean {
  if (!isRecord(value)) return false;
  return (
    hasExactKeys(value, ["classification", "diagnostic", "property", "route", "tokenIndex"]) &&
    value.tokenIndex === projection.tokenIndex &&
    typeof value.tokenIndex === "number" &&
    Number.isSafeInteger(value.tokenIndex) &&
    !/[<>*]/u.test(projection.tokens[projection.tokenIndex] ?? "") &&
    value.property === projection.property &&
    value.classification === "exact-cell" &&
    isStrictRouteRecord(value.route) &&
    value.route.cell === EXACT_CELL_ROUTE.cell &&
    value.route.rich === EXACT_CELL_ROUTE.rich &&
    value.route.reason === EXACT_CELL_ROUTE.reason &&
    isStrictDiagnosticRecord(value.diagnostic) &&
    value.diagnostic.code === EXACT_CELL_DIAGNOSTIC.code &&
    value.diagnostic.reason === EXACT_CELL_DIAGNOSTIC.reason &&
    value.diagnostic.remedy === EXACT_CELL_DIAGNOSTIC.remedy
  );
}

function isUnsupportedTokenMapping(
  value: unknown,
  projection: (typeof ENTRY_TOKEN_PROJECTIONS)[number],
): boolean {
  if (!isRecord(value)) return false;
  return (
    hasExactKeys(value, ["classification", "diagnostic", "property", "route", "tokenIndex"]) &&
    value.tokenIndex === projection.tokenIndex &&
    typeof value.tokenIndex === "number" &&
    Number.isSafeInteger(value.tokenIndex) &&
    !/[<>*]/u.test(projection.tokens[projection.tokenIndex] ?? "") &&
    value.property === projection.property &&
    value.classification === "unsupported" &&
    isStrictRouteRecord(value.route) &&
    value.route.cell === UNSUPPORTED_BASE_ROUTE.cell &&
    value.route.rich === UNSUPPORTED_BASE_ROUTE.rich &&
    value.route.reason === UNSUPPORTED_BASE_ROUTE.reason &&
    isStrictDiagnosticRecord(value.diagnostic) &&
    value.diagnostic.code === UNSUPPORTED_BASE_DIAGNOSTIC.code &&
    value.diagnostic.reason === UNSUPPORTED_BASE_DIAGNOSTIC.reason &&
    value.diagnostic.remedy === UNSUPPORTED_BASE_DIAGNOSTIC.remedy
  );
}

function hasExactKeys(value: unknown, expected: readonly string[]): boolean {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value).toSorted(compareOrdinal);
  const keys = [...expected].toSorted(compareOrdinal);
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function isOptionalNonEmptyString(value: unknown): value is string | undefined {
  return value === undefined || isNonEmptyString(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isNonEmptyTokenList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((token) => typeof token === "string" && token.length > 0)
  );
}

function isClassification(value: unknown): value is TailwindCompatibilityClassification {
  return (
    value === "exact-cell" ||
    value === "exact-rich" ||
    value === "approximated-cell-fallback" ||
    value === "semantic-only" ||
    value === "conditional-native" ||
    value === "unsupported"
  );
}

function isRouteRecord(value: unknown): value is TailwindCompatibilityRouteRecord {
  return (
    isRecord(value) &&
    isRoute(value.cell) &&
    isRoute(value.rich) &&
    typeof value.reason === "string"
  );
}

function isRoute(value: unknown): value is TailwindCompatibilityRoute {
  return (
    value === "cell" ||
    value === "cell-fallback" ||
    value === "paintir" ||
    value === "semantic" ||
    value === "diagnostic"
  );
}

function isDiagnosticRecord(value: unknown): value is TailwindCompatibilityDiagnosticRecord {
  return (
    isRecord(value) &&
    typeof value.code === "string" &&
    typeof value.reason === "string" &&
    typeof value.remedy === "string"
  );
}

function isStrictRouteRecord(value: unknown): value is TailwindCompatibilityRouteRecord {
  return isRouteRecord(value) && hasExactKeys(value, ["cell", "reason", "rich"]);
}

function isStrictDiagnosticRecord(value: unknown): value is TailwindCompatibilityDiagnosticRecord {
  return isDiagnosticRecord(value) && hasExactKeys(value, ["code", "reason", "remedy"]);
}
