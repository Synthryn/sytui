import { compileStyle, type StyleCompileInput } from "@sytui/core";

import { oracleForSuccess } from "./tailwind-compatibility-oracles.ts";
import { richWitnessUtilities } from "./tailwind-compatibility-rich-oracles.ts";
import {
  deriveCanonicalNamespaceValues,
  inventoryMaterializationReason,
  isManifest,
  isRecord,
  legacyPlaceholderClassFor,
} from "./tailwind-compatibility-validation.ts";

export const TAILWIND_COMPATIBILITY_CORPUS_REVISION = "0.1" as const;

export type TailwindCompatibilityClassification =
  | "exact-cell"
  | "exact-rich"
  | "approximated-cell-fallback"
  | "semantic-only"
  | "conditional-native"
  | "unsupported";

export type TailwindCompatibilityRoute =
  | "cell"
  | "cell-fallback"
  | "paintir"
  | "semantic"
  | "diagnostic";

export type TailwindCompatibilityProbeKind =
  | "entry"
  | "namespace"
  | "variant"
  | "alias"
  | "property";

export type TailwindCompatibilityMaterializationStrategy =
  | "canonical"
  | "pattern-replacement"
  | "namespace-synthetic"
  | "namespace-unresolved"
  | "variant-composition";

export type TailwindCompatibilityFailureKind =
  | "inventory-materialization"
  | "inventory-unresolved"
  | "product-mismatch";

export type TailwindCompatibilityProfile = "cell" | "rich";

export type TailwindCompatibilitySemanticMode = "inactive" | "state-only" | "mouse-only" | "active";

export type TailwindCompatibilityPaddingEdge =
  | "top"
  | "right"
  | "bottom"
  | "left"
  | "inline"
  | "block";

export interface TailwindCompatibilityRouteRecord {
  readonly cell: TailwindCompatibilityRoute;
  readonly rich: TailwindCompatibilityRoute;
  readonly reason: string;
}

export interface TailwindCompatibilityDiagnosticRecord {
  readonly code: string;
  readonly reason: string;
  readonly remedy: string;
}

export interface TailwindCompatibilityTokenMapping {
  readonly tokenIndex: number;
  readonly property: string;
  readonly classification: TailwindCompatibilityClassification;
  readonly route: TailwindCompatibilityRouteRecord;
  readonly diagnostic: TailwindCompatibilityDiagnosticRecord;
}

export interface TailwindCompatibilityMappedRecord {
  readonly label?: string;
  readonly namespace?: string;
  readonly name?: string;
  readonly token?: string;
  readonly tokens?: readonly string[];
  readonly source?: string;
  readonly kind?: string;
  readonly property?: string | null;
  readonly propertyResolution?: "heterogeneous";
  readonly tokenMappings?: readonly TailwindCompatibilityTokenMapping[];
  readonly classification: TailwindCompatibilityClassification;
  readonly route: TailwindCompatibilityRouteRecord;
  readonly diagnostic: TailwindCompatibilityDiagnosticRecord;
}

export interface TailwindCompatibilityManifest {
  readonly revision?: string;
  readonly entries: readonly TailwindCompatibilityMappedRecord[];
  readonly utilityNamespaces: readonly TailwindCompatibilityMappedRecord[];
  readonly variants: readonly TailwindCompatibilityMappedRecord[];
  readonly styleProperties: readonly TailwindCompatibilityMappedRecord[];
  readonly legacyAliases?: readonly TailwindCompatibilityMappedRecord[];
}

export interface TailwindCompatibilityProbe {
  readonly id: string;
  readonly kind: Exclude<TailwindCompatibilityProbeKind, "property">;
  readonly source: string;
  readonly label: string;
  readonly namespace: string | null;
  readonly property: string | null;
  readonly token: string;
  readonly inventoryToken: string;
  readonly tokenIndex: number;
  readonly classification: TailwindCompatibilityClassification;
  readonly route: TailwindCompatibilityRouteRecord;
  readonly diagnostic: TailwindCompatibilityDiagnosticRecord;
  readonly materialization: Readonly<{
    readonly strategy: TailwindCompatibilityMaterializationStrategy;
    readonly invalidReason: string | null;
    readonly unresolvedReason: string | null;
  }>;
}

export interface TailwindCompatibilityPropertyMapping {
  readonly id: string;
  readonly kind: "property";
  readonly source: string;
  readonly label: string;
  readonly property: string;
  readonly classification: TailwindCompatibilityClassification;
  readonly route: TailwindCompatibilityRouteRecord;
  readonly diagnostic: TailwindCompatibilityDiagnosticRecord;
}

export interface TailwindCompatibilityCorpusCounts {
  readonly entries: number;
  readonly entryTokens: number;
  readonly namespaces: number;
  readonly variants: number;
  readonly propertyMappings: number;
  readonly legacyAliases: number;
}

export interface TailwindCompatibilityCorpus {
  readonly revision: typeof TAILWIND_COMPATIBILITY_CORPUS_REVISION;
  readonly mappingRevision: string | null;
  readonly counts: TailwindCompatibilityCorpusCounts;
  readonly entries: readonly TailwindCompatibilityProbe[];
  readonly namespaces: readonly TailwindCompatibilityProbe[];
  readonly variants: readonly TailwindCompatibilityProbe[];
  readonly aliasProbes: readonly TailwindCompatibilityProbe[];
  readonly propertyMappings: readonly TailwindCompatibilityPropertyMapping[];
  readonly legacyAliases: readonly TailwindCompatibilityMappedRecord[];
}

export interface TailwindCompatibilityObservation {
  readonly id: string;
  readonly kind: Exclude<TailwindCompatibilityProbeKind, "property">;
  readonly profile: TailwindCompatibilityProfile;
  readonly namespace: string | null;
  readonly property: string | null;
  readonly token: string;
  readonly expected: TailwindCompatibilityRoute;
  readonly expectedDiagnosticCode: string;
  readonly observed:
    | "success"
    | "fallback"
    | "semantic"
    | "diagnostic"
    | "invalid-materialization"
    | "unresolved-materialization"
    | "mismatch";
  readonly code: string | null;
  readonly fallbackEvidence: boolean;
  readonly failureKind: TailwindCompatibilityFailureKind | null;
  readonly materializationReason: string | null;
  readonly oracle: TailwindCompatibilityOracleEvidence;
  readonly passed: boolean;
}

export interface TailwindCompatibilityMismatchGroup {
  readonly key: string;
  readonly kind: Exclude<TailwindCompatibilityProbeKind, "property">;
  readonly namespace: string | null;
  readonly property: string | null;
  readonly expected: TailwindCompatibilityRoute;
  readonly profiles: readonly TailwindCompatibilityProfile[];
  readonly expectedDiagnosticCode: string;
  readonly observedCode: string;
  readonly failureKind: TailwindCompatibilityFailureKind;
  readonly followUp: string;
  readonly count: number;
  readonly ids: readonly string[];
  readonly samples: readonly string[];
}

export interface TailwindCompatibilityReport {
  readonly corpus: TailwindCompatibilityCorpus;
  readonly observations: readonly TailwindCompatibilityObservation[];
  readonly failures: readonly TailwindCompatibilityObservation[];
  readonly mismatches: readonly TailwindCompatibilityObservation[];
  readonly invalidMaterializations: readonly TailwindCompatibilityObservation[];
  readonly unresolvedMaterializations: readonly TailwindCompatibilityObservation[];
  readonly mismatchGroups: readonly TailwindCompatibilityMismatchGroup[];
  readonly invalidMaterializationGroups: readonly TailwindCompatibilityMismatchGroup[];
  readonly unresolvedMaterializationGroups: readonly TailwindCompatibilityMismatchGroup[];
  readonly topRootCauses: readonly TailwindCompatibilityMismatchGroup[];
  readonly topInvalidMaterializationCauses: readonly TailwindCompatibilityMismatchGroup[];
  readonly topUnresolvedMaterializationCauses: readonly TailwindCompatibilityMismatchGroup[];
  readonly passed: number;
  readonly failed: number;
  readonly productFailed: number;
  readonly invalid: number;
  readonly unresolved: number;
}

export type TailwindCompatibilityOracleKind =
  | "cell-ir"
  | "cell-fallback"
  | "semantic"
  | "paintir"
  | "diagnostic"
  | "materialization";

export interface TailwindCompatibilityOracleEvidence {
  readonly kind: TailwindCompatibilityOracleKind;
  readonly observed: boolean;
  readonly property: string | null;
  readonly edge: TailwindCompatibilityPaddingEdge | null;
  readonly expectedValue: string | null;
  readonly observedValue: string | null;
  readonly noOp: boolean;
  readonly witness: string;
}

/** Convert one inventory token or namespace into a concrete compiler probe. */
export function materializeTailwindCompatibilityToken(value: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("Tailwind compatibility source token must be a non-empty string");
  }
  const token = value
    .replace(/^\./u, "")
    .replaceAll("*", "1")
    .replace(/-#(?=$|[-/])/gu, "-1");
  if (
    token.length === 0 ||
    token.includes("*") ||
    token.includes("<") ||
    token.includes(">") ||
    /(?:^|[-/])#(?=$|[-/])/u.test(token)
  ) {
    throw new Error(`Tailwind compatibility token still contains a pattern placeholder: ${value}`);
  }
  return token;
}

/**
 * Build a stable executable corpus from the committed compatibility mapping.
 * The mapping owns classification and route semantics; this module only
 * materializes concrete probe strings and never reimplements utility parsing.
 */
export function createTailwindCompatibilityCorpus(manifest: unknown): TailwindCompatibilityCorpus {
  if (!isManifest(manifest)) {
    throw new Error("Tailwind compatibility manifest is malformed");
  }
  const canonicalNamespaceValues = deriveCanonicalNamespaceValues(
    manifest.entries,
    manifest.utilityNamespaces,
  );
  const entries = manifest.entries.flatMap((record, index) =>
    (record.tokens ?? []).map((_, tokenIndex) =>
      createProbe(record, "entry", index, tokenIndex, canonicalNamespaceValues),
    ),
  );
  const namespaceEntryProjections = new Map<
    string,
    Map<string | null, TailwindCompatibilityProbe | null>
  >();
  for (const entry of entries) {
    const properties =
      namespaceEntryProjections.get(entry.inventoryToken) ??
      new Map<string | null, TailwindCompatibilityProbe | null>();
    namespaceEntryProjections.set(entry.inventoryToken, properties);
    properties.set(entry.property, properties.has(entry.property) ? null : entry);
  }
  const namespaces = manifest.utilityNamespaces.map((record, index) => {
    const probe = createProbe(record, "namespace", index, 0, canonicalNamespaceValues);
    if (probe.materialization.strategy === "namespace-unresolved") return probe;
    const entry = namespaceEntryProjections.get(probe.token)?.get(probe.property);
    if (entry === undefined || entry === null) return probe;
    return Object.freeze({
      ...probe,
      property: entry.property,
      classification: entry.classification,
      route: entry.route,
      diagnostic: entry.diagnostic,
    });
  });
  const variants = manifest.variants.map((record, index) =>
    createProbe(record, "variant", index, 0, canonicalNamespaceValues),
  );
  const aliasProbes = (manifest.legacyAliases ?? []).map((record, index) =>
    createProbe(record, "alias", index, 0, canonicalNamespaceValues),
  );
  const propertyMappings = manifest.styleProperties.map((record, index) => {
    const property = record.property;
    if (typeof property !== "string" || property.length === 0) {
      throw new Error(`Tailwind compatibility property mapping ${index} has no property name`);
    }
    return Object.freeze({
      id: `property:${index}:${property}`,
      kind: "property" as const,
      source: record.source ?? "styleProperties",
      label: property,
      property,
      classification: record.classification,
      route: copyRecord(record.route),
      diagnostic: copyRecord(record.diagnostic),
    });
  });
  const legacyAliases = Object.freeze(
    (manifest.legacyAliases ?? []).map((record) =>
      Object.freeze({
        ...record,
        route: copyRecord(record.route),
        diagnostic: copyRecord(record.diagnostic),
      }),
    ),
  );
  return Object.freeze({
    revision: TAILWIND_COMPATIBILITY_CORPUS_REVISION,
    mappingRevision: manifest.revision ?? null,
    counts: Object.freeze({
      entries: manifest.entries.length,
      entryTokens: entries.length,
      namespaces: namespaces.length,
      variants: variants.length,
      propertyMappings: propertyMappings.length,
      legacyAliases: legacyAliases.length,
    }),
    entries: Object.freeze(entries),
    namespaces: Object.freeze(namespaces),
    variants: Object.freeze(variants),
    aliasProbes: Object.freeze(aliasProbes),
    propertyMappings: Object.freeze(propertyMappings),
    legacyAliases,
  });
}

/** Execute every executable corpus probe against both supported style profiles. */
export function runTailwindCompatibilityCorpus(
  corpus: TailwindCompatibilityCorpus,
): TailwindCompatibilityReport {
  const probes = [
    ...corpus.entries,
    ...corpus.namespaces,
    ...corpus.variants,
    ...corpus.aliasProbes,
  ];
  const observations = probes.flatMap((probe) => [
    observeProbe(probe, "cell"),
    observeProbe(probe, "rich"),
  ]);
  const passed = observations.filter((observation) => observation.passed).length;
  const failures = observations.filter((observation) => !observation.passed);
  const mismatches = failures.filter(
    (observation) => observation.failureKind === "product-mismatch",
  );
  const invalidMaterializations = failures.filter(
    (observation) => observation.failureKind === "inventory-materialization",
  );
  const unresolvedMaterializations = failures.filter(
    (observation) => observation.failureKind === "inventory-unresolved",
  );
  const mismatchGroups = groupFailures(mismatches);
  const invalidMaterializationGroups = groupFailures(invalidMaterializations);
  const unresolvedMaterializationGroups = groupFailures(unresolvedMaterializations);
  const topRootCauses = Object.freeze(
    [...mismatchGroups].toSorted(
      (left, right) => right.count - left.count || left.key.localeCompare(right.key),
    ),
  );
  const topInvalidMaterializationCauses = Object.freeze(
    [...invalidMaterializationGroups].toSorted(
      (left, right) => right.count - left.count || left.key.localeCompare(right.key),
    ),
  );
  const topUnresolvedMaterializationCauses = Object.freeze(
    [...unresolvedMaterializationGroups].toSorted(
      (left, right) => right.count - left.count || left.key.localeCompare(right.key),
    ),
  );
  return Object.freeze({
    corpus,
    observations: Object.freeze(observations),
    failures: Object.freeze(failures),
    mismatches: Object.freeze(mismatches),
    invalidMaterializations: Object.freeze(invalidMaterializations),
    unresolvedMaterializations: Object.freeze(unresolvedMaterializations),
    mismatchGroups,
    invalidMaterializationGroups,
    unresolvedMaterializationGroups,
    topRootCauses,
    topInvalidMaterializationCauses,
    topUnresolvedMaterializationCauses,
    passed,
    failed: failures.length,
    productFailed: mismatches.length,
    invalid: invalidMaterializations.length,
    unresolved: unresolvedMaterializations.length,
  });
}

function mappedRecordForProbe(
  record: TailwindCompatibilityMappedRecord,
  kind: Exclude<TailwindCompatibilityProbeKind, "property">,
  tokenIndex: number,
) {
  return kind === "entry"
    ? (record.tokenMappings?.find((mapping) => mapping.tokenIndex === tokenIndex) ?? record)
    : record;
}

function createProbe(
  record: TailwindCompatibilityMappedRecord,
  kind: Exclude<TailwindCompatibilityProbeKind, "property">,
  index: number,
  tokenIndex: number,
  canonicalNamespaceValues: ReadonlyMap<string, string>,
): TailwindCompatibilityProbe {
  const inventoryToken =
    kind === "entry"
      ? record.tokens?.[tokenIndex]
      : kind === "alias"
        ? record.label
        : (record.namespace ?? record.token);
  const namespace = kind === "namespace" ? (record.namespace ?? record.token) : null;
  const canonicalNamespaceValue =
    typeof namespace === "string" ? canonicalNamespaceValues.get(namespace) : undefined;
  const fallbackSource =
    kind === "variant"
      ? (record.token ?? record.name)
      : (canonicalNamespaceValue ?? inventoryToken);
  if (typeof fallbackSource !== "string" || fallbackSource.length === 0) {
    throw new Error(`Tailwind compatibility ${kind} ${index} has no materializable source token`);
  }
  const sourceToken = typeof inventoryToken === "string" ? inventoryToken : fallbackSource;
  const documentedWitness = documentedPatternWitnessFor(kind, record.kind, sourceToken);
  const legacyPlaceholderClass = legacyPlaceholderClassFor(record, kind, tokenIndex, sourceToken);
  const token =
    documentedWitness ??
    legacyPlaceholderClass ??
    (kind === "variant"
      ? materializeVariantToken(fallbackSource)
      : kind === "namespace"
        ? materializeNamespaceToken(
            namespace ?? fallbackSource,
            record.kind,
            canonicalNamespaceValue,
          )
        : materializeTailwindCompatibilityToken(fallbackSource));
  const label = record.label ?? record.namespace ?? record.name ?? token;
  const strategy = materializationStrategy(
    kind,
    fallbackSource,
    record.kind,
    canonicalNamespaceValue,
    documentedWitness !== undefined,
  );
  const mappedRecord = mappedRecordForProbe(record, kind, tokenIndex);
  const invalidReason = inventoryMaterializationReason(
    kind,
    sourceToken,
    token,
    legacyPlaceholderClass,
  );
  const unresolvedReason =
    strategy === "namespace-unresolved"
      ? `namespace ${namespace ?? fallbackSource} has no concrete canonical inventory value`
      : null;
  return Object.freeze({
    id: `${kind}:${index}:${tokenIndex}:${label}`,
    kind,
    source: record.source ?? kind,
    label,
    namespace: record.namespace ?? (kind === "variant" ? (record.name ?? null) : null),
    property: mappedRecord.property ?? null,
    token,
    inventoryToken: (inventoryToken ?? fallbackSource).replace(/^\./u, ""),
    tokenIndex,
    classification: mappedRecord.classification,
    route: copyRecord(mappedRecord.route),
    diagnostic: copyRecord(mappedRecord.diagnostic),
    materialization: Object.freeze({ strategy, invalidReason, unresolvedReason }),
  });
}

// Finite documented grammar witnesses only; unmatched patterns keep generic materialization.
const documentedPatternWitnesses: ReadonlyMap<string, string> = new Map<string, string>([
  ["ease-*", "ease-in"],
  ["transition-*", "transition-colors"],
  ["list-*", "list-decimal"],
  ["whitespace-*", "whitespace-pre"],
  ["overflow-*", "overflow-visible"],
]);

function documentedPatternWitnessFor(
  kind: Exclude<TailwindCompatibilityProbeKind, "property">,
  recordKind: string | undefined,
  sourceToken: string,
): string | undefined {
  if (kind !== "entry" || recordKind !== "pattern") return undefined;
  return documentedPatternWitnesses.get(sourceToken.replace(/^\./u, ""));
}

function materializationStrategy(
  kind: Exclude<TailwindCompatibilityProbeKind, "property">,
  source: string,
  recordKind: string | undefined,
  canonicalNamespaceValue: string | undefined,
  hasDocumentedWitness: boolean,
): TailwindCompatibilityMaterializationStrategy {
  if (hasDocumentedWitness) return "canonical";
  if (kind === "namespace" && (recordKind === "functional" || recordKind === "spacing")) {
    return canonicalNamespaceValue === undefined ? "namespace-unresolved" : "canonical";
  }
  if (kind === "variant") return "variant-composition";
  if (kind === "entry" && /[*<>]/u.test(source)) return "pattern-replacement";
  return "canonical";
}

function materializeNamespaceToken(
  namespace: string,
  kind: string | undefined,
  canonicalValue: string | undefined,
): string {
  const value = materializeTailwindCompatibilityToken(namespace);
  if (canonicalValue !== undefined) return canonicalValue;
  return kind === "functional" || kind === "spacing" ? `${value}-1` : value;
}

function materializeVariantToken(value: string): string {
  const raw = value.replace(/:$/u, "");
  if (raw === "not") return "not-focus:bg-red-500";
  const prefix = raw === "*" || raw === "**" ? raw : materializeTailwindCompatibilityToken(raw);
  return `${prefix}:bg-red-500`;
}

function copyRecord<T extends object>(value: T): Readonly<T> {
  return Object.freeze({ ...value });
}

function observeProbe(
  probe: TailwindCompatibilityProbe,
  profile: TailwindCompatibilityProfile,
): TailwindCompatibilityObservation {
  const result = compileStyle(styleInputFor(profile, probe));
  const expected = probe.route[profile];
  const materializationIssue = materializationIssueFor(probe, result);
  if (materializationIssue !== null) {
    return Object.freeze({
      id: probe.id,
      kind: probe.kind,
      profile,
      namespace: probe.namespace,
      property: probe.property,
      token: probe.token,
      expected,
      expectedDiagnosticCode: probe.diagnostic.code,
      observed:
        materializationIssue.kind === "inventory-unresolved"
          ? "unresolved-materialization"
          : "invalid-materialization",
      code: result.ok ? null : result.error.code,
      fallbackEvidence: result.ok && hasFallbackEvidence(result.value.ir.paint.cellFallback),
      failureKind: materializationIssue.kind,
      materializationReason: materializationIssue.reason,
      oracle: {
        kind: "materialization" as const,
        observed: false,
        property: probe.property,
        edge: null,
        expectedValue: null,
        observedValue: null,
        noOp: false,
        witness: materializationIssue.reason,
      },
      passed: false,
    });
  }
  if (!result.ok) {
    const diagnostic = result.error.code === probe.diagnostic.code;
    const passed = expected === "diagnostic" && diagnostic;
    return Object.freeze({
      id: probe.id,
      kind: probe.kind,
      profile,
      namespace: probe.namespace,
      property: probe.property,
      token: probe.token,
      expected,
      expectedDiagnosticCode: probe.diagnostic.code,
      observed: diagnostic ? "diagnostic" : "mismatch",
      code: result.error.code,
      fallbackEvidence: false,
      failureKind: passed ? null : "product-mismatch",
      materializationReason: null,
      oracle: {
        kind: "diagnostic" as const,
        observed: passed,
        property: probe.property,
        edge: null,
        expectedValue: null,
        observedValue: null,
        noOp: false,
        witness: diagnostic
          ? `diagnostic:${result.error.code}`
          : `expected:${probe.diagnostic.code};observed:${result.error.code}`,
      },
      passed,
    });
  }
  const oracle = oracleForSuccess(probe, profile, expected, result.value, styleInputFor);
  const fallbackEvidence = hasFallbackEvidence(result.value.ir.paint.cellFallback);
  const observed =
    expected === "diagnostic"
      ? "mismatch"
      : oracle.observed
        ? expected === "cell-fallback"
          ? "fallback"
          : expected === "semantic"
            ? "semantic"
            : "success"
        : "mismatch";
  const passed = oracle.observed;
  return Object.freeze({
    id: probe.id,
    kind: probe.kind,
    profile,
    namespace: probe.namespace,
    property: probe.property,
    token: probe.token,
    expected,
    expectedDiagnosticCode: probe.diagnostic.code,
    observed,
    code: null,
    fallbackEvidence,
    failureKind: passed ? null : "product-mismatch",
    materializationReason: null,
    oracle,
    passed,
  });
}

function materializationIssueFor(
  probe: TailwindCompatibilityProbe,
  result: ReturnType<typeof compileStyle>,
): {
  readonly kind: Extract<
    TailwindCompatibilityFailureKind,
    "inventory-materialization" | "inventory-unresolved"
  >;
  readonly reason: string;
} | null {
  if (probe.materialization.invalidReason !== null) {
    return { kind: "inventory-materialization", reason: probe.materialization.invalidReason };
  }
  if (probe.materialization.unresolvedReason !== null) {
    return { kind: "inventory-unresolved", reason: probe.materialization.unresolvedReason };
  }
  if (probe.materialization.strategy === "pattern-replacement" && !result.ok) {
    return {
      kind: "inventory-unresolved",
      reason: `pattern replacement ${probe.inventoryToken} has no proven executable value; compiler returned ${result.error.code}`,
    };
  }
  return null;
}

function groupFailures(
  mismatches: readonly TailwindCompatibilityObservation[],
): readonly TailwindCompatibilityMismatchGroup[] {
  const groups = new Map<
    string,
    {
      readonly kind: Exclude<TailwindCompatibilityProbeKind, "property">;
      readonly namespace: string | null;
      readonly property: string | null;
      readonly expected: TailwindCompatibilityRoute;
      readonly expectedDiagnosticCode: string;
      readonly observedCode: string;
      readonly failureKind: TailwindCompatibilityFailureKind;
      readonly followUp: string;
      readonly ids: string[];
      readonly samples: string[];
      readonly profiles: Set<TailwindCompatibilityProfile>;
    }
  >();
  for (const mismatch of mismatches) {
    const observedCode = mismatch.code ?? "SYTUI_COMPATIBILITY_UNEXPECTED_SUCCESS";
    const key = [
      mismatch.kind,
      mismatch.namespace ?? "<none>",
      mismatch.property ?? "<none>",
      mismatch.expected,
      mismatch.expectedDiagnosticCode,
      observedCode,
    ].join("|");
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, {
        kind: mismatch.kind,
        namespace: mismatch.namespace,
        property: mismatch.property,
        expected: mismatch.expected,
        expectedDiagnosticCode: mismatch.expectedDiagnosticCode,
        observedCode,
        failureKind: mismatch.failureKind ?? "product-mismatch",
        followUp: followUpFor(mismatch),
        ids: [mismatch.id],
        samples: [mismatch.token],
        profiles: new Set([mismatch.profile]),
      });
    } else {
      group.ids.push(mismatch.id);
      if (group.samples.length < 3) group.samples.push(mismatch.token);
      group.profiles.add(mismatch.profile);
    }
  }
  return Object.freeze(
    [...groups.entries()]
      .map(([key, group]) =>
        Object.freeze({
          key,
          kind: group.kind,
          namespace: group.namespace,
          property: group.property,
          expected: group.expected,
          profiles: Object.freeze([...group.profiles].toSorted()),
          expectedDiagnosticCode: group.expectedDiagnosticCode,
          observedCode: group.observedCode,
          failureKind: group.failureKind,
          followUp: group.followUp,
          count: group.ids.length,
          ids: Object.freeze([...new Set(group.ids)].toSorted()),
          samples: Object.freeze([...new Set(group.samples)].toSorted()),
        }),
      )
      .toSorted((left, right) => left.key.localeCompare(right.key)),
  );
}

function followUpFor(observation: TailwindCompatibilityObservation): string {
  const scope = observation.namespace ?? observation.property ?? observation.kind;
  return `tailwind-compatibility/${observation.failureKind ?? "product-mismatch"}/${observation.kind}/${scope}/${observation.expected}/${observation.code ?? "unexpected-success"}`;
}

function styleInputFor(
  profile: TailwindCompatibilityProfile,
  probe: TailwindCompatibilityProbe,
  semanticActive = true,
  semanticMode: TailwindCompatibilitySemanticMode = semanticActive ? "active" : "inactive",
): StyleCompileInput {
  const colorDepth = profile === "cell" ? "ansi256" : "truecolor";
  const semantic = semanticContextFor(probe, semanticActive, semanticMode);
  const input: StyleCompileInput = {
    utilities: richWitnessUtilities(probe),
    capabilities: {
      colorDepth,
      mouse: semantic.mouse,
      reducedMotion: semantic.reducedMotion,
    },
    environment: {
      colorDepth,
      colorScheme: "dark",
      viewportWidth: semantic.viewportWidth,
      containerWidth: semantic.containerWidth,
      container: { width: semantic.containerWidth, name: "main" },
    },
  };
  if (probe.classification !== "semantic-only") return input;
  return {
    ...input,
    state:
      semanticMode === "active" || semanticMode === "state-only"
        ? semanticStateFor(probe)
        : undefined,
    environment: {
      ...input.environment,
      direction: "ltr",
      viewportWidth: semantic.viewportWidth,
      containerWidth: semantic.containerWidth,
      container: { width: semantic.containerWidth, name: "main" },
      supports: ["display:grid"],
    },
  };
}

function semanticContextFor(
  probe: TailwindCompatibilityProbe,
  active: boolean,
  mode: TailwindCompatibilitySemanticMode,
): Readonly<{
  readonly mouse: boolean;
  readonly reducedMotion: boolean;
  readonly viewportWidth: number;
  readonly containerWidth: number;
}> {
  const namespace = probe.namespace ?? "";
  const responsive = probe.property === "viewport-width";
  const container = probe.property === "container-width";
  const motionReduce = namespace === "motion-reduce";
  const semanticActive = mode !== "inactive" && active;
  return {
    mouse: namespace === "hover" && semanticActive && (mode === "active" || mode === "mouse-only"),
    reducedMotion: motionReduce ? semanticActive : !semanticActive && namespace === "motion-safe",
    viewportWidth: responsive ? (semanticActive ? 2_000 : 1) : 1_280,
    containerWidth: container ? (semanticActive ? 2_000 : 1) : 1_280,
  };
}

function semanticStateFor(
  probe: TailwindCompatibilityProbe,
): NonNullable<StyleCompileInput["state"]> {
  const state = probe.namespace;
  return {
    ...(state === "active" ? { active: true } : {}),
    ...(state === "checked" ? { checked: true } : {}),
    ...(state === "disabled" ? { disabled: true } : {}),
    ...(state === "focus" ? { focus: true } : {}),
    ...(state === "focus-visible" ? { focusVisible: true } : {}),
    ...(state === "focus-within" ? { focusWithin: true } : {}),
    ...(state === "hover" ? { hover: true } : {}),
    ...(state === "selected" ? { selected: true } : {}),
  };
}

function hasFallbackEvidence(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const opacity = value.opacity;
  const gradient = value.gradient;
  const shadow = value.shadow;
  return (
    (isRecord(opacity) && opacity.kind === "preblend") ||
    (isRecord(gradient) && gradient.kind !== "none") ||
    (isRecord(shadow) && shadow.kind !== "none") ||
    (typeof value.radius === "number" && value.radius > 0)
  );
}
