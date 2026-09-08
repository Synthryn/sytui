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
    isMappedRecordArray(value.entries) &&
    isMappedRecordArray(value.utilityNamespaces) &&
    isMappedRecordArray(value.variants) &&
    isMappedRecordArray(value.styleProperties) &&
    (value.legacyAliases === undefined || isMappedRecordArray(value.legacyAliases))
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

function isMappedRecordArray(
  value: unknown,
): value is readonly TailwindCompatibilityMappedRecord[] {
  return Array.isArray(value) && value.every(isMappedRecord);
}

function isMappedRecord(value: unknown): value is TailwindCompatibilityMappedRecord {
  return (
    isRecord(value) &&
    isClassification(value.classification) &&
    isRouteRecord(value.route) &&
    isDiagnosticRecord(value.diagnostic) &&
    (value.source === undefined || typeof value.source === "string") &&
    (value.tokens === undefined ||
      (Array.isArray(value.tokens) && value.tokens.every((token) => typeof token === "string"))) &&
    (value.property === undefined || value.property === null || typeof value.property === "string")
  );
}

function isClassification(value: unknown): value is TailwindCompatibilityClassification {
  return (
    value === "exact-cell" ||
    value === "exact-rich" ||
    value === "approximated-cell-fallback" ||
    value === "semantic-only" ||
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
