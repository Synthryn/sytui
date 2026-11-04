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
    pub transaction: String,
    pub session_generation: String,
    pub scene_revision: String,
    pub root_epoch: String,
}

/// The publication a frame inspection record is bound to.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameInspectionWitness {
    pub transaction: String,
    pub session_generation: String,
    pub scene_revision: String,
    pub root_epoch: String,
}

/// Layout work since the previous observed frame, in admitted nodes.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameLayoutObservation {
    pub solves: u32,
    pub no_op_solves: u32,
    pub visited_nodes: u32,
    pub solved_nodes: u32,
    pub reused_nodes: u32,
    pub mapped_nodes: u32,
    pub result_copy_nodes: u32,
    pub placements: u32,
}

/// How the composed screen's cells were styled, counted per cell.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameCompactObservation {
    pub cells: u32,
    pub default_cells: u32,
    pub compact_cells: u32,
    pub compact_foreground_cells: u32,
    pub compact_background_cells: u32,
    pub table_cells: u32,
}

/// What the frame encoder produced for the committed diff.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameEncoderObservation {
    pub diff_operations: u32,
    pub ansi_bytes: u32,
    pub ansi_spans: u32,
    pub noop: bool,
}

/// Engine producer observations for one committed frame.
///
/// `engine_revision` is the engine's retained revision and is not the native
/// scene revision carried by the witness.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameProducerInspection {
    pub engine_revision: String,
    pub columns: u32,
    pub rows: u32,
    pub layout: NativeFrameLayoutObservation,
    pub compact: NativeFrameCompactObservation,
    pub encoder: NativeFrameEncoderObservation,
}

/// One frame inspection read: a refusal, or the bound record.
///
/// `status` is `"available"` or `"refused"`; a refusal carries only its code.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameInspectionRead {
    pub status: String,
    pub refusal: Option<String>,
    pub witness: Option<NativeFrameInspectionWitness>,
    pub frame: Option<NativeFrameProducerInspection>,
}
