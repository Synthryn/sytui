import type { NativeInputTarget } from "./native-public-types.ts";

/**
 * Expected publication witness plus the selected node. Copy the witness from
 * the exact hit receipt or applied commit the node was found through.
 */
export interface NativeStyleInspectionQuery {
  readonly target: NativeInputTarget;
  readonly transaction: string;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
}

export type NativeStyleInspectionRefusal =
  | "closed"
  | "unselected"
  | "foreign-target"
  | "stale-target"
  | "unknown-target"
  | "output-unproven"
  | "unpublished"
  | "evicted"
  | "stale-witness";

export type NativeStyleInspectionComponentRefusal = "limit-exceeded" | "unavailable";

export interface NativeStyleInspectionWitness {
  readonly transaction: string;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
}

/** Redacted scalar: a kind code plus decimal text for numeric kinds only. */
export interface NativeStyleScalarSummary {
  readonly kind: string;
  readonly redacted: boolean;
  readonly scalar: string | null;
}

export interface NativeStyleProducerIdentity {
  readonly transaction: string;
  readonly engineRevision: string;
  readonly program: string;
}

export interface NativeStyleProgramSource {
  readonly kind: string;
  readonly declarationIndex: number;
}

export interface NativeStyleWinner {
  readonly layer: string;
  readonly order: number;
  readonly isDefault: boolean;
  readonly origin: string | null;
  readonly fallback: boolean;
  readonly tokenSource: boolean;
  readonly declarationIndex: number | null;
  readonly programSource: NativeStyleProgramSource | null;
}

export interface NativeStyleDegradation {
  readonly category: string;
  readonly rich: string;
  readonly cell: string;
  readonly capability: string;
  readonly reasonCode: string;
  readonly reasonText: string;
}

export interface NativeStylePropertyInspection {
  readonly property: number;
  readonly name: string;
  readonly family: string;
  readonly value: NativeStyleScalarSummary;
  readonly winner: NativeStyleWinner;
  readonly degradation: NativeStyleDegradation;
}

export interface NativeStyleInspectionDiagnostic {
  readonly code: string;
  readonly property: number | null;
}

export interface NativeStyleClassInspection {
  readonly revision: string;
  readonly catalogRevision: string;
  readonly registryRevision: string;
  readonly producer: NativeStyleProducerIdentity;
  readonly properties: readonly NativeStylePropertyInspection[];
  readonly diagnostics: readonly NativeStyleInspectionDiagnostic[];
  readonly truncated: boolean;
}

export interface NativeStyleAssignmentEntry {
  readonly target: string;
  readonly cause: string;
  readonly known: boolean;
  readonly value: NativeStyleScalarSummary;
  readonly contributors: readonly number[];
  readonly contributorCount: number;
}

export interface NativeStyleAssignmentInspection {
  readonly entries: readonly NativeStyleAssignmentEntry[];
  readonly truncated: boolean;
}

export interface NativeStyleMergeEntry {
  readonly name: string;
  readonly source: string;
  readonly valueKind: string;
}

export interface NativeStyleMergeInspection {
  readonly entries: readonly NativeStyleMergeEntry[];
  readonly truncated: boolean;
}

export interface NativeStyleVariantToken {
  readonly ordinal: number;
  readonly active: boolean;
  readonly code: string;
  readonly reasonCode: string | null;
  readonly predicateCount: number;
}

export interface NativeStyleVariantInspection {
  readonly tokens: readonly NativeStyleVariantToken[];
  readonly truncated: boolean;
}

/**
 * One current-node inspection read. `refused` carries only a refusal;
 * `available` carries its publication witness and, per component, either the
 * data or that component's refusal.
 */
export interface NativeStyleInspectionRead {
  readonly status: "available" | "refused";
  readonly refusal: NativeStyleInspectionRefusal | null;
  readonly witness: NativeStyleInspectionWitness | null;
  readonly target: NativeInputTarget;
  readonly classes: NativeStyleClassInspection | null;
  readonly classesRefusal: NativeStyleInspectionComponentRefusal | null;
  readonly assignments: NativeStyleAssignmentInspection | null;
  readonly assignmentsRefusal: NativeStyleInspectionComponentRefusal | null;
  readonly merge: NativeStyleMergeInspection | null;
  readonly mergeRefusal: NativeStyleInspectionComponentRefusal | null;
  readonly variants: NativeStyleVariantInspection | null;
  readonly variantsRefusal: NativeStyleInspectionComponentRefusal | null;
}
