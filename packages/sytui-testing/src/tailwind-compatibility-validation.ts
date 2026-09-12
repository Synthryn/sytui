import type {
  TailwindCompatibilityClassification,
  TailwindCompatibilityDiagnosticRecord,
  TailwindCompatibilityMappedRecord,
  TailwindCompatibilityManifest,
  TailwindCompatibilityRoute,
  TailwindCompatibilityRouteRecord,
} from "./tailwind-compatibility.ts";

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isManifest(value: unknown): value is TailwindCompatibilityManifest {
  return (
    isRecord(value) &&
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
  return Array.isArray(value) && value.every((record) => isMappedRecord(record, family));
}

function isMappedRecord(
  value: unknown,
  family: MappedRecordFamily,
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
    (value.property === undefined || value.property === null || isNonEmptyString(value.property))
  );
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
