import type {
  NativeAppliedCommit,
  NativeFrameSnapshot,
  NativeInteractionGeometry,
} from "@sytui/host-node";
import type { AccessibilitySnapshot, SceneSnapshot, SemanticSnapshot } from "@sytui/spec";
import type { UIElement } from "@sytui/jsx";

export type LocalizationLayer = "semantic" | "native-applied";

export const LOCALIZATION_LAYERS: readonly LocalizationLayer[] = Object.freeze([
  "semantic",
  "native-applied",
]);

export type LocalizationStage = "semantic" | "native-applied";

/** Boundary at which a localization mutation is admitted. */
export type LocalizationMutationBoundary = "authored" | "semantic" | "native";

export type LocalizationEvidenceStatus = "observed" | "unavailable";

export interface LocalizationCase {
  readonly id: string;
  readonly layer: LocalizationLayer;
  readonly field: string;
  readonly defect: string;
  readonly claim: string;
  /** Whether this case has a runtime observation in the current harness. */
  readonly evidenceStatus: LocalizationEvidenceStatus;
}

export interface LocalizationEvidence {
  readonly semantic: Readonly<Record<string, string>>;
  readonly "native-applied": Readonly<Record<string, string>>;
}

/** Evidence captured from the native commit that produced the projection. */
export interface LocalizationNativeEvidence {
  readonly acknowledgement: NativeAppliedCommit["transaction"];
  readonly applied: NativeAppliedCommit;
  readonly ansiSpans: NonNullable<NativeAppliedCommit["ansiSpans"]>;
  readonly geometry: NativeInteractionGeometry;
  readonly frame: NativeFrameSnapshot;
  readonly outputByteLength: number;
}

export interface LocalizationPipelineOptions {
  readonly sessionGeneration?: bigint;
  readonly viewport?: Readonly<{ readonly columns: number; readonly rows: number }>;
}

export interface LocalizationPipelineSummary {
  readonly authoredKind: UIElement["kind"];
  readonly sceneRevision: string;
  readonly nativeTransaction: string;
  readonly nativeFrameHash: string;
  readonly nativeGeometryHash: string;
  readonly viewportColumns: number;
  readonly viewportRows: number;
  readonly outputByteLength: number;
}

export interface LocalizationPipelineArtifacts {
  readonly authored: UIElement;
  readonly scene: SceneSnapshot;
  readonly semantic: SemanticSnapshot;
  readonly accessibility: AccessibilitySnapshot;
  readonly native: LocalizationNativeEvidence;
  readonly evidence: LocalizationEvidence;
  readonly summary: LocalizationPipelineSummary;
}

export interface LocalizationObservation {
  readonly id: string;
  readonly mutationBoundary: LocalizationMutationBoundary | null;
  readonly firstDivergenceBoundary: LocalizationMutationBoundary | null;
  readonly intendedLayer: LocalizationLayer;
  readonly firstFailureLayer: LocalizationLayer | null;
  readonly firstFailureStage: LocalizationStage | null;
  readonly intendedStage: LocalizationStage;
  readonly changedLayers: readonly LocalizationLayer[];
  readonly unrelatedGoldenChurn: boolean;
  /** Whether the independent mutation changed the declared evidence field. */
  readonly fieldChanged: boolean;
  /** Evidence status is separate from mutation localization. */
  readonly evidenceStatus: LocalizationEvidenceStatus;
  readonly verified: boolean;
  /** True when the mutation stopped at its intended evidence layer. */
  readonly pass: boolean;
}

export interface LocalizationRun {
  readonly fixtureValid: boolean;
  readonly fixtureErrors: readonly string[];
  readonly total: number;
  readonly passed: number;
  readonly threshold: number;
  readonly baseline: LocalizationEvidence;
  readonly pipeline: LocalizationPipelineSummary | null;
  readonly observations: readonly LocalizationObservation[];
  readonly counts: Readonly<Record<LocalizationLayer, number>>;
  readonly supported: number;
  readonly unsupported: number;
  /** False when any fixture case lacks a runtime observation. */
  readonly verified: boolean;
  /** Mutation-localization gate; inspect verified before making support claims. */
  readonly pass: boolean;
  /** A deliberately leaking native mutation must be rejected by the gate. */
  readonly leakageNegativeControl: boolean;
}

export type LocalizationPipelineResult =
  | Readonly<{ readonly ok: true; readonly value: LocalizationPipelineArtifacts }>
  | Readonly<{
      readonly ok: false;
      readonly error: string;
      readonly stage: LocalizationStage;
    }>;

export const VIEWPORT = Object.freeze({ columns: 80, rows: 24 });
export const SESSION_GENERATION = 1n;
export const EMPTY_COUNTS = Object.freeze({ semantic: 0, "native-applied": 0 });
