//! Runtime commit scheduler and headless engine for the retained UI engine
#![deny(missing_docs)]

mod headless;
mod runtime;

use sytui_engine_core::{EngineError, InvalidationRevision};
use sytui_engine_frame::{CommittedFrame, FramePipelineError, FramePipelineOptions};
use sytui_engine_layout::{LayoutError, LayoutViewport};
use sytui_engine_tree::Engine;
#[cfg(test)]
use sytui_engine_tree::*;

pub use headless::{HeadlessEngine, HeadlessError, HeadlessFrame};
pub use runtime::{
    DEFAULT_RUNTIME_COLUMNS, DEFAULT_RUNTIME_ROWS, DomainHandle, MAX_RUNTIME_EVENT_MEMORY_BYTES,
    MAX_RUNTIME_OUTPUT_BYTES, Runtime, RuntimeCommitReceipt, RuntimeError, RuntimeErrorKind,
    RuntimeEvent, RuntimeFrame, RuntimeId, RuntimeIdentifierKind, RuntimeOutputChunk,
    RuntimeResult, RuntimeSessionOptions, SessionHandle,
};
