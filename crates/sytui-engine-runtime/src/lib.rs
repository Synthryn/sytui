//! Runtime commit scheduler and headless engine for the retained UI engine

mod headless;
mod runtime;

#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_core::*;
use sytui_engine_core::{EngineError, InvalidationRevision};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_frame::*;
use sytui_engine_frame::{CommittedFrame, FramePipelineError, FramePipelineOptions};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_layout::*;
use sytui_engine_layout::{LayoutError, LayoutViewport};
use sytui_engine_tree::Engine;
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_tree::*;

pub use headless::{HeadlessEngine, HeadlessError, HeadlessFrame};
pub use runtime::{
    DEFAULT_RUNTIME_COLUMNS, DEFAULT_RUNTIME_ROWS, DomainHandle, MAX_RUNTIME_EVENT_MEMORY_BYTES,
    MAX_RUNTIME_OUTPUT_BYTES, Runtime, RuntimeCommitReceipt, RuntimeError, RuntimeErrorKind,
    RuntimeEvent, RuntimeFrame, RuntimeId, RuntimeIdentifierKind, RuntimeOutputChunk,
    RuntimeResult, RuntimeSessionOptions, SessionHandle,
};
