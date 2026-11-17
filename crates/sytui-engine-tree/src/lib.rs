//! Retained tree, retained render, layout mapping, rich media, modal focus and the cell backend for the retained UI engine

mod frame_pipeline;
mod layout_mapping;
mod modal_focus;
mod node;
mod node_compact;
mod retained_render;
pub mod rich_media;
mod rich_media_diagnostics;
mod scroll_thumb;
#[cfg(test)]
mod style_programs_tests;
mod tree;

use sytui_engine_core::*;
use sytui_engine_css::style_css;
use sytui_engine_frame::*;
use sytui_engine_graphics::*;
use sytui_engine_inspection::*;
use sytui_engine_layout::*;
use sytui_engine_paint::*;
use sytui_engine_style::*;
use sytui_engine_style_runtime::*;
use sytui_engine_text::*;

pub use modal_focus::{
    ModalCapture, ModalEntry, ModalEscape, ModalFocusPolicy, ModalFocusScene, ModalGraph,
    ModalInvoker, ModalOperation, ModalPolicyError, ModalProvenance, ModalReturn, ModalScope,
    ModalWorkspace,
};
pub use node::{NodeKind, NodeSnapshot, NodeSnapshotRef};
pub use retained_render::RasterCacheStats;
pub use rich_media_diagnostics::RichMediaDiagnostic;
pub use scroll_thumb::ScrollThumbEdit;
pub use tree::{Engine, FrameBaseline, StyleClassCapture, StyleClassProducer, StyleMergeProducer};

// Sibling seam, not re-exported by `sytui-engine`.
pub use tree::EngineState;
pub use tree::engine_state_clone_count_for_test;
