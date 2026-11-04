/**
 * Expected publication witness for one frame inspection read. Copy it from the
 * exact applied commit the frame was published with.
 */
export interface NativeFrameInspectionQuery {
  readonly transaction: string;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
}

export type NativeFrameInspectionRefusal =
  | "closed"
  | "disabled"
  | "output-unproven"
  | "unpublished"
  | "evicted"
  | "stale-witness";

export interface NativeFrameInspectionWitness {
  readonly transaction: string;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
}

/** Layout work since the previous observed frame, in admitted nodes. */
export interface NativeFrameLayoutObservation {
  readonly solves: number;
  readonly noOpSolves: number;
  readonly visitedNodes: number;
  readonly solvedNodes: number;
  readonly reusedNodes: number;
  readonly mappedNodes: number;
  readonly resultCopyNodes: number;
  /** Placements in the layout the frame was built from. */
  readonly placements: number;
}

/** How the composed screen's cells were styled, counted per cell. */
export interface NativeFrameCompactObservation {
  readonly cells: number;
  readonly defaultCells: number;
  readonly compactCells: number;
  readonly compactForegroundCells: number;
  readonly compactBackgroundCells: number;
  /** Cells styled by a host style table entry instead of a compact style. */
  readonly tableCells: number;
}

/** What the frame encoder produced for the committed diff. */
export interface NativeFrameEncoderObservation {
  readonly diffOperations: number;
  readonly ansiBytes: number;
  readonly ansiSpans: number;
  readonly noop: boolean;
}

/**
 * Engine producer counts for one committed frame. `engineRevision` is the
 * engine's retained revision, not the native scene revision in the witness.
 */
export interface NativeFrameProducerInspection {
  readonly engineRevision: string;
  readonly columns: number;
  readonly rows: number;
  readonly layout: NativeFrameLayoutObservation;
  readonly compact: NativeFrameCompactObservation;
  readonly encoder: NativeFrameEncoderObservation;
}

/** A refusal (`frame` and `witness` null) or the record bound to the queried publication. */
export interface NativeFrameInspectionRead {
  readonly status: "available" | "refused";
  readonly refusal: NativeFrameInspectionRefusal | null;
  readonly witness: NativeFrameInspectionWitness | null;
  readonly frame: NativeFrameProducerInspection | null;
}
