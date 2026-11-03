//! Headless mutation-to-frame bridge for tests and non-terminal consumers.

use std::fmt;

use sytui_protocol::{MutationBatch, ProtocolError};

use crate::{
    CommittedFrame, Engine, EngineError, FramePipelineError, FramePipelineOptions, LayoutError,
    LayoutViewport,
};

/// A frame produced by [`HeadlessEngine`].
pub type HeadlessFrame = CommittedFrame;

/// Errors returned at the headless protocol/engine boundary.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum HeadlessError {
    /// Mutation bytes failed protocol decoding.
    Protocol(ProtocolError),
    /// A decoded mutation batch was rejected by the retained engine.
    Engine(EngineError),
    /// The retained tree could not be laid out for the selected viewport.
    Layout(LayoutError),
    /// A frame could not be assembled atomically.
    Frame(FramePipelineError),
}

impl fmt::Display for HeadlessError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Protocol(error) => error.fmt(formatter),
            Self::Engine(error) => error.fmt(formatter),
            Self::Layout(error) => error.fmt(formatter),
            Self::Frame(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for HeadlessError {}

impl From<ProtocolError> for HeadlessError {
    fn from(error: ProtocolError) -> Self {
        Self::Protocol(error)
    }
}

impl From<EngineError> for HeadlessError {
    fn from(error: EngineError) -> Self {
        Self::Engine(error)
    }
}

impl From<FramePipelineError> for HeadlessError {
    fn from(error: FramePipelineError) -> Self {
        Self::Frame(error)
    }
}

/// A deterministic retained engine with no Node-API or terminal dependency.
#[derive(Clone, Debug)]
pub struct HeadlessEngine {
    engine: Engine,
    options: FramePipelineOptions,
    rows: u16,
}

impl HeadlessEngine {
    /// Construct a headless engine for one terminal viewport.
    #[must_use]
    pub fn new(columns: u16, rows: u16) -> Self {
        Self { engine: Engine::new(), options: FramePipelineOptions::new(columns), rows }
    }

    /// Construct a headless engine with explicit frame options and viewport height.
    #[must_use]
    pub fn with_options(options: FramePipelineOptions, rows: u16) -> Self {
        Self { engine: Engine::new(), options, rows }
    }

    /// Return the underlying retained engine for read-only inspection.
    #[must_use]
    pub const fn engine(&self) -> &Engine {
        &self.engine
    }

    /// Return the selected frame options.
    #[must_use]
    pub const fn options(&self) -> &FramePipelineOptions {
        &self.options
    }

    /// Replace frame options and viewport height before the next frame build.
    pub fn set_options(&mut self, options: FramePipelineOptions, rows: u16) {
        self.options = options;
        self.rows = rows;
    }

    /// Apply one validated mutation batch without rendering it yet.
    ///
    /// # Errors
    ///
    /// Returns an error when the batch cannot be applied to the retained engine.
    pub fn apply_batch(&mut self, batch: &MutationBatch) -> Result<(), HeadlessError> {
        self.engine.apply_batch(batch).map_err(HeadlessError::Engine)
    }

    /// Decode and apply one protocol mutation batch without terminal access.
    ///
    /// # Errors
    ///
    /// Returns an error when `bytes` is malformed or the batch cannot be applied.
    pub fn apply_bytes(&mut self, bytes: &[u8]) -> Result<(), HeadlessError> {
        let batch = MutationBatch::decode(bytes)?;
        self.apply_batch(&batch)
    }

    /// Lay out the retained tree for the viewport, then build its cell/diff/ANSI outcome.
    ///
    /// # Errors
    ///
    /// Returns an error when the retained state cannot be laid out or produce a frame.
    pub fn frame(&mut self) -> Result<HeadlessFrame, HeadlessError> {
        let viewport =
            LayoutViewport { columns: u32::from(self.options.columns), rows: u32::from(self.rows) };
        self.engine.layout(viewport).map_err(HeadlessError::Layout)?;
        self.engine.commit_frame_with_options(self.options.clone()).map_err(HeadlessError::Frame)
    }

    /// Return the current accepted native revision.
    #[must_use]
    pub const fn revision(&self) -> crate::InvalidationRevision {
        self.engine.revision()
    }
}
