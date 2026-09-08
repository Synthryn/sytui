import { compileStyle, type StyleCompileInput } from "@sytui/core";

export const TAILWIND_COMPATIBILITY_CORPUS_REVISION = "0.1" as const;

export type TailwindCompatibilityClassification =
  | "exact-cell"
  | "exact-rich"
  | "approximated-cell-fallback"
  | "semantic-only"
  | "unsupported";

export type TailwindCompatibilityRoute =
  | "cell"
  | "cell-fallback"
  | "paintir"
  | "semantic"
  | "diagnostic";

export type TailwindCompatibilityProbeKind = "entry" | "namespace" | "variant" | "property";

export type TailwindCompatibilityProfile = "cell" | "rich";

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

export interface TailwindCompatibilityMappedRecord {
  readonly label?: string;
  readonly namespace?: string;
  readonly name?: string;
  readonly token?: string;
  readonly tokens?: readonly string[];
  readonly source?: string;
  readonly kind?: string;
  readonly property?: string | null;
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
  readonly classification: TailwindCompatibilityClassification;
  readonly route: TailwindCompatibilityRouteRecord;
  readonly diagnostic: TailwindCompatibilityDiagnosticRecord;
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
  readonly namespaces: number;
  readonly variants: number;
  readonly propertyMappings: number;
  readonly legacyAliases: number;
}

export interface TailwindCompatibilityCorpus {
  readonly revision: typeof TAILWIND_COMPATIBILITY_CORPUS_REVISION;
  readonly counts: TailwindCompatibilityCorpusCounts;
  readonly entries: readonly TailwindCompatibilityProbe[];
  readonly namespaces: readonly TailwindCompatibilityProbe[];
  readonly variants: readonly TailwindCompatibilityProbe[];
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
  readonly observed: "success" | "fallback" | "semantic" | "diagnostic" | "mismatch";
  readonly code: string | null;
  readonly fallbackEvidence: boolean;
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
  readonly count: number;
  readonly ids: readonly string[];
  readonly samples: readonly string[];
}

export interface TailwindCompatibilityReport {
  readonly corpus: TailwindCompatibilityCorpus;
  readonly observations: readonly TailwindCompatibilityObservation[];
  readonly mismatches: readonly TailwindCompatibilityObservation[];
  readonly mismatchGroups: readonly TailwindCompatibilityMismatchGroup[];
  readonly topRootCauses: readonly TailwindCompatibilityMismatchGroup[];
  readonly passed: number;
  readonly failed: number;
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
  const entries = manifest.entries.map((record, index) => createProbe(record, "entry", index));
  const namespaces = manifest.utilityNamespaces.map((record, index) =>
    createProbe(record, "namespace", index),
  );
  const variants = manifest.variants.map((record, index) => createProbe(record, "variant", index));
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
      route: copyRoute(record.route),
      diagnostic: copyDiagnostic(record.diagnostic),
    });
  });
  const legacyAliases = Object.freeze(
    (manifest.legacyAliases ?? []).map((record) =>
      Object.freeze({
        ...record,
        route: copyRoute(record.route),
        diagnostic: copyDiagnostic(record.diagnostic),
      }),
    ),
  );
  return Object.freeze({
    revision: TAILWIND_COMPATIBILITY_CORPUS_REVISION,
    counts: Object.freeze({
      entries: entries.length,
      namespaces: namespaces.length,
      variants: variants.length,
      propertyMappings: propertyMappings.length,
      legacyAliases: legacyAliases.length,
    }),
    entries: Object.freeze(entries),
    namespaces: Object.freeze(namespaces),
    variants: Object.freeze(variants),
    propertyMappings: Object.freeze(propertyMappings),
    legacyAliases,
  });
}

/** Execute every executable corpus probe against both supported style profiles. */
export function runTailwindCompatibilityCorpus(
  corpus: TailwindCompatibilityCorpus,
): TailwindCompatibilityReport {
  const observations = [...corpus.entries, ...corpus.namespaces, ...corpus.variants].flatMap(
    (probe) => [observeProbe(probe, "cell"), observeProbe(probe, "rich")],
  );
  const passed = observations.filter((observation) => observation.passed).length;
  const mismatches = observations.filter((observation) => !observation.passed);
  const mismatchGroups = groupMismatches(mismatches);
  const topRootCauses = Object.freeze(
    [...mismatchGroups].toSorted(
      (left, right) => right.count - left.count || left.key.localeCompare(right.key),
    ),
  );
  return Object.freeze({
    corpus,
    observations: Object.freeze(observations),
    mismatches: Object.freeze(mismatches),
    mismatchGroups,
    topRootCauses,
    passed,
    failed: observations.length - passed,
  });
}

function createProbe(
  record: TailwindCompatibilityMappedRecord,
  kind: Exclude<TailwindCompatibilityProbeKind, "property">,
  index: number,
): TailwindCompatibilityProbe {
  const source = kind === "entry" ? record.tokens?.[0] : (record.namespace ?? record.token);
  const fallbackSource = kind === "variant" ? (record.token ?? record.name) : source;
  if (typeof fallbackSource !== "string" || fallbackSource.length === 0) {
    throw new Error(`Tailwind compatibility ${kind} ${index} has no materializable source token`);
  }
  const token =
    kind === "variant"
      ? materializeVariantToken(fallbackSource)
      : kind === "namespace"
        ? materializeNamespaceToken(fallbackSource, record.kind)
        : materializeTailwindCompatibilityToken(fallbackSource);
  const label = record.label ?? record.namespace ?? record.name ?? token;
  return Object.freeze({
    id: `${kind}:${index}:${label}`,
    kind,
    source: record.source ?? kind,
    label,
    namespace: record.namespace ?? (kind === "variant" ? (record.name ?? null) : null),
    property: record.property ?? null,
    token,
    classification: record.classification,
    route: copyRoute(record.route),
    diagnostic: copyDiagnostic(record.diagnostic),
  });
}

function materializeNamespaceToken(namespace: string, kind: string | undefined): string {
  const value = materializeTailwindCompatibilityToken(namespace);
  return kind === "functional" || kind === "spacing" ? `${value}-1` : value;
}

function materializeVariantToken(value: string): string {
  const raw = value.replace(/:$/u, "");
  const prefix = raw === "*" || raw === "**" ? raw : materializeTailwindCompatibilityToken(raw);
  return `${prefix}:bg-red-500`;
}

function copyRoute(value: TailwindCompatibilityRouteRecord): TailwindCompatibilityRouteRecord {
  return Object.freeze({ ...value });
}

function copyDiagnostic(
  value: TailwindCompatibilityDiagnosticRecord,
): TailwindCompatibilityDiagnosticRecord {
  return Object.freeze({ ...value });
}

function observeProbe(
  probe: TailwindCompatibilityProbe,
  profile: TailwindCompatibilityProfile,
): TailwindCompatibilityObservation {
  const result = compileStyle(styleInputFor(profile, probe));
  const expected = probe.route[profile];
  if (!result.ok) {
    const diagnostic = result.error.code === probe.diagnostic.code;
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
      passed: expected === "diagnostic" && diagnostic,
    });
  }
  const fallbackEvidence = hasFallbackEvidence(result.value.richPaint.cellFallback);
  const expectsFallback = expected === "cell-fallback" && profile === "cell";
  const observed = expectsFallback
    ? fallbackEvidence
      ? "fallback"
      : "mismatch"
    : expected === "semantic"
      ? "semantic"
      : "success";
  const passed =
    expected === "cell" ||
    (expectsFallback && fallbackEvidence) ||
    expected === "semantic" ||
    (expected === "paintir" && profile === "rich");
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
      expected === "diagnostic" || (expected === "cell-fallback" && profile === "rich")
        ? "mismatch"
        : observed,
    code: null,
    fallbackEvidence,
    passed,
  });
}

function groupMismatches(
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
          count: group.ids.length,
          ids: Object.freeze([...new Set(group.ids)].toSorted()),
          samples: Object.freeze([...new Set(group.samples)].toSorted()),
        }),
      )
      .toSorted((left, right) => left.key.localeCompare(right.key)),
  );
}

function styleInputFor(
  profile: TailwindCompatibilityProfile,
  probe: TailwindCompatibilityProbe,
): StyleCompileInput {
  const colorDepth = profile === "cell" ? "ansi256" : "truecolor";
  const input: StyleCompileInput = {
    utilities: probe.token,
    capabilities: { colorDepth, mouse: false, reducedMotion: false },
    environment: { colorDepth, colorScheme: "dark", viewportWidth: 1280 },
  };
  if (probe.classification !== "semantic-only") return input;
  return {
    ...input,
    capabilities: { colorDepth, mouse: true, reducedMotion: false },
    state: {
      active: true,
      checked: true,
      disabled: true,
      focus: true,
      focusVisible: true,
      focusWithin: true,
      hover: true,
      selected: true,
      aria: {
        busy: true,
        checked: true,
        disabled: true,
        expanded: true,
        hidden: true,
        pressed: true,
        readonly: true,
        required: true,
        selected: true,
      },
      data: { state: "expanded" },
      group: {},
      peer: {},
      has: [".item"],
    },
    environment: {
      ...input.environment,
      direction: "ltr",
      viewportWidth: 2_000,
      containerWidth: 2_000,
      container: { width: 2_000, name: "main" },
      supports: ["display:grid"],
    },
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

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isManifest(value: unknown): value is TailwindCompatibilityManifest {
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
