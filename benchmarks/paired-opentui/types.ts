export const PAIRED_OPENTUI_HARNESS_REVISION = "0.1" as const;
export const PAIRED_OPENTUI_SCENARIO_REVISION = "0.1" as const;
export const OPENTUI_PINNED_REVISION = "revision871119e" as const;
export const OPENTUI_SOURCE_URL = "https://github.com/anomalyco/opentui" as const;

export type PairedEngine = "sytui" | "opentui";
export type PairedRunOrder = "ab" | "ba";
export type PairedRunPhase = "preflight" | "warmup" | "measure";
export type PairedScenarioId = "stack-layout" | "wrapped-text" | "focus-input";

export type PairedJsonValue =
  | null
  | boolean
  | number
  | string
  | readonly PairedJsonValue[]
  | { readonly [key: string]: PairedJsonValue };

export interface PairedViewport {
  readonly columns: number;
  readonly rows: number;
}

export type PairedScenarioStep =
  | Readonly<{ readonly kind: "render" }>
  | Readonly<{
      readonly kind: "key";
      readonly key: "Enter" | "Tab" | "ArrowDown" | "ArrowUp";
    }>
  | Readonly<{ readonly kind: "text"; readonly value: string }>;

export interface PairedExpectedLayoutNode {
  readonly id: string;
  readonly role: "root" | "region" | "paragraph" | "button" | "input";
  readonly label: string;
}

export interface PairedExpectedText {
  readonly id: string;
  readonly value: string;
}

export interface PairedExpectedInput {
  readonly key: "Enter" | "Tab" | "ArrowDown" | "ArrowUp";
  readonly targetId: string;
  readonly focusId: string | null;
  readonly accepted: boolean;
}

export interface PairedScenarioExpectation {
  readonly layout: readonly PairedExpectedLayoutNode[];
  readonly text: readonly PairedExpectedText[];
  readonly renderIncludes: readonly string[];
  readonly minimumNonEmptyRenderLines: number;
  readonly input: readonly PairedExpectedInput[];
}

export interface PairedScenario {
  readonly id: PairedScenarioId;
  readonly description: string;
  readonly viewport: PairedViewport;
  readonly fixture: PairedJsonValue;
  readonly steps: readonly PairedScenarioStep[];
  readonly expected: PairedScenarioExpectation;
}

export interface PairedRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface PairedLayoutNode {
  readonly id: string;
  readonly role: PairedExpectedLayoutNode["role"];
  readonly label: string;
  readonly rect: PairedRect;
}

export interface PairedTextNode {
  readonly id: string;
  readonly value: string;
}

export interface PairedRenderSnapshot {
  readonly columns: number;
  readonly rows: number;
  readonly lines: readonly string[];
}

export interface PairedInputObservation {
  readonly key: PairedExpectedInput["key"];
  readonly targetId: string;
  readonly focusId: string | null;
  readonly accepted: boolean;
}

export interface PairedObservation {
  readonly scenarioId: PairedScenarioId;
  readonly viewport: PairedViewport;
  readonly layout: readonly PairedLayoutNode[];
  readonly text: readonly PairedTextNode[];
  readonly render: PairedRenderSnapshot;
  readonly input: readonly PairedInputObservation[];
}

export interface PairedAdapterManifest {
  readonly adapterId: string;
  readonly engine: PairedEngine;
  readonly adapterRevision: string;
  readonly sourceRevision: string;
  readonly sourceHash: string;
  readonly lockHash: string;
  readonly artifactHash: string;
}

export interface PairedAdapterContext {
  readonly phase: PairedRunPhase;
  readonly seed: number;
  readonly pairIndex: number;
  readonly sampleIndex: number;
  readonly order: PairedRunOrder;
}

export interface PairedBenchmarkAdapter {
  readonly manifest: PairedAdapterManifest;
  readonly run: (
    scenario: PairedScenario,
    context: PairedAdapterContext,
  ) => PairedObservation | Promise<PairedObservation>;
}

export interface PairedRuntimeEvidence {
  readonly node: string;
  readonly platform: string;
  readonly architecture: string;
  readonly hash: string;
}

export interface PairedEnvironmentEvidence {
  readonly cwd: string;
  readonly cpu: string;
  readonly hash: string;
}

export interface PairedProvenance {
  readonly runtime: PairedRuntimeEvidence;
  readonly environment: PairedEnvironmentEvidence;
  readonly adapters: Readonly<Record<PairedEngine, PairedAdapterManifest>>;
  readonly hashes: Readonly<{
    readonly runtime: string;
    readonly environment: string;
    readonly source: Readonly<Record<PairedEngine, string>>;
    readonly lock: Readonly<Record<PairedEngine, string>>;
    readonly artifact: Readonly<Record<PairedEngine, string>>;
  }>;
}

export interface PairedTimingSummary {
  readonly count: number;
  readonly minMicros: number;
  readonly maxMicros: number;
  readonly meanMicros: number;
  readonly p50Micros: number;
  readonly p95Micros: number;
  readonly samplesMicros: readonly number[];
}

export interface PairedBootstrapInterval {
  readonly confidence: 0.95;
  readonly resamples: number;
  readonly seed: number;
  readonly deltaDefinition: "sytui-minus-opentui";
  readonly lowerMicros: number;
  readonly upperMicros: number;
}

export interface PairedGapQuality {
  readonly pairCount: number;
  readonly completePairs: number;
  readonly orderCounts: Readonly<{ readonly ab: number; readonly ba: number }>;
  readonly balancedOrders: boolean;
  readonly semanticAgreement: boolean;
  readonly medianRelativeGap: number;
  readonly p95RelativeGap: number;
  readonly maxRelativeGap: number;
}

export interface PairedSampleEvidence {
  readonly sampleIndex: number;
  readonly order: PairedRunOrder;
  readonly durationsMicros: Readonly<Record<PairedEngine, number>>;
  readonly semanticHashes: Readonly<Record<PairedEngine, string>>;
  readonly deltaMicros: number;
}

export interface PairedScenarioReport {
  readonly scenario: PairedScenario;
  readonly preflightSemanticHashes: Readonly<Record<PairedEngine, string>>;
  readonly samples: readonly PairedSampleEvidence[];
  readonly timing: Readonly<Record<PairedEngine, PairedTimingSummary>>;
  readonly delta: PairedTimingSummary;
  readonly bootstrap: PairedBootstrapInterval;
  readonly pairGapQuality: PairedGapQuality;
}

export interface PairedBenchmarkReport {
  readonly format: "sytui.paired-opentui-benchmark";
  readonly harnessRevision: typeof PAIRED_OPENTUI_HARNESS_REVISION;
  readonly scenarioRevision: typeof PAIRED_OPENTUI_SCENARIO_REVISION;
  readonly opentui: Readonly<{
    readonly source: typeof OPENTUI_SOURCE_URL;
    readonly pinnedRevision: typeof OPENTUI_PINNED_REVISION;
  }>;
  readonly seed: number;
  readonly samples: number;
  readonly warmup: number;
  readonly bootstrapResamples: number;
  readonly claim: "descriptive-only";
  readonly provenance: PairedProvenance;
  readonly scenarios: readonly PairedScenarioReport[];
}
