//! Wire records for opt-in frame-producer inspection.
//!
//! Every record is a fixed-size copy of engine producer counts: no text,
//! style values, paths, or frame bytes. Counts saturate at `u32::MAX`; decimal
//! strings carry unsigned 64-bit identities.

#[cfg(feature = "napi")]
use napi_derive::napi;

/// The exact publication a frame inspection read must be bound to.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameInspectionQuery {
    /// Commit transaction identifier, as decimal text.
    pub transaction: String,
    /// Session generation, as decimal text.
    pub session_generation: String,
    /// Scene revision, as decimal text.
    pub scene_revision: String,
    /// Root epoch, as decimal text.
    pub root_epoch: String,
}

/// The publication a frame inspection record is bound to.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameInspectionWitness {
    /// Commit transaction identifier, as decimal text.
    pub transaction: String,
    /// Session generation, as decimal text.
    pub session_generation: String,
    /// Scene revision, as decimal text.
    pub scene_revision: String,
    /// Root epoch, as decimal text.
    pub root_epoch: String,
}

/// Layout work since the previous observed frame, in admitted nodes.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameLayoutObservation {
    /// Layout solves run.
    pub solves: u32,
    /// Solves that found nothing to change.
    pub no_op_solves: u32,
    /// Nodes the solver walked.
    pub visited_nodes: u32,
    /// Nodes whose layout was computed afresh.
    pub solved_nodes: u32,
    /// Nodes reused from the previous solve.
    pub reused_nodes: u32,
    /// Nodes mapped from the retained tree.
    pub mapped_nodes: u32,
    /// Nodes copied into the result.
    pub result_copy_nodes: u32,
    /// Placements produced.
    pub placements: u32,
}

/// How the composed screen's cells were styled, counted per cell.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameCompactObservation {
    /// Cells in the screen.
    pub cells: u32,
    /// Cells with the default style.
    pub default_cells: u32,
    /// Cells with a compact style.
    pub compact_cells: u32,
    /// Cells whose foreground uses the compact form.
    pub compact_foreground_cells: u32,
    /// Cells whose background uses the compact form.
    pub compact_background_cells: u32,
    /// Cells that need a style table entry.
    pub table_cells: u32,
}

/// What the frame encoder produced for the committed diff.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameEncoderObservation {
    /// Diff operations in the committed diff.
    pub diff_operations: u32,
    /// Bytes of ANSI output.
    pub ansi_bytes: u32,
    /// Display-text spans in the ANSI output.
    pub ansi_spans: u32,
    /// Whether the diff changed nothing.
    pub noop: bool,
}

/// Engine producer observations for one committed frame.
///
/// `engine_revision` is the engine's retained revision and is not the native
/// scene revision carried by the witness.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameProducerInspection {
    /// Retained engine revision, as decimal text.
    pub engine_revision: String,
    /// Screen width in columns.
    pub columns: u32,
    /// Screen height in rows.
    pub rows: u32,
    /// Layout work since the previous observed frame.
    pub layout: NativeFrameLayoutObservation,
    /// How the cells were styled.
    pub compact: NativeFrameCompactObservation,
    /// What the encoder produced.
    pub encoder: NativeFrameEncoderObservation,
}

/// One frame inspection read: a refusal, or the bound record.
///
/// `status` is `"available"` or `"refused"`; a refusal carries only its code.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameInspectionRead {
    /// `available` or `refused`.
    pub status: String,
    /// Refusal code, for a refused read.
    pub refusal: Option<String>,
    /// Publication the read is bound to, for an available read.
    pub witness: Option<NativeFrameInspectionWitness>,
    /// Producer observations, for an available read.
    pub frame: Option<NativeFrameProducerInspection>,
}
