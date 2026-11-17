//! A bounded bridge from child ANSI output to an isolated cell surface.
//!
//! The bridge owns only parser and model state. It never writes to a terminal,
//! forwards a child escape sequence, or owns the child process. A process
//! owner may pass [`ChildVtInput`] to its stdin boundary, while presentation
//! code copies a validated frame or region into its own surface.

use std::fmt;

use sytui_protocol::{CellSurfaceError, CellSurfaceErrorKind};

use crate::{
    ChildVtCellFrame, ChildVtDiagnostic, ChildVtError, ChildVtFeed, ChildVtLimits, ChildVtModel,
    ChildVtModelError, ChildVtModelLimits, ChildVtOperation, ChildVtParser, ChildVtParserState,
    DEFAULT_CHILD_VT_MAX_CELLS, DEFAULT_CHILD_VT_MAX_INPUT_BYTES, MAX_CHILD_VT_CELLS,
};

/// Maximum bytes accepted by the bridge's caller-owned child-input handoff.
pub const MAX_CHILD_VT_SURFACE_INPUT_BYTES: usize = 4 * 1024 * 1024;
/// Default bytes accepted by one caller-owned child-input handoff.
pub const DEFAULT_CHILD_VT_SURFACE_INPUT_BYTES: usize = DEFAULT_CHILD_VT_MAX_INPUT_BYTES;
/// Maximum cells copied by one isolated region.
pub const MAX_CHILD_VT_SURFACE_REGION_CELLS: usize = MAX_CHILD_VT_CELLS;
/// Default cells copied by one isolated region.
pub const DEFAULT_CHILD_VT_SURFACE_REGION_CELLS: usize = DEFAULT_CHILD_VT_MAX_CELLS;
/// Revision of the bridge-specific error contract.
pub const CHILD_VT_SURFACE_ERROR_CONTRACT_REVISION: &str = "0.1";
/// Alias for [`CHILD_VT_SURFACE_ERROR_CONTRACT_REVISION`].
pub const CHILD_VT_SURFACE_ERROR_REVISION: &str = CHILD_VT_SURFACE_ERROR_CONTRACT_REVISION;

/// State of one child cell-surface bridge.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum ChildVtSurfaceState {
    /// Child output, input admission, and resize are available.
    #[default]
    Running,
    /// The child stream has ended; its final frame remains readable.
    Exited,
    /// The bridge has released its active model state.
    Closed,
}

/// Operation named by an invalid child-surface lifecycle transition.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtSurfaceOperation {
    /// Feed child output bytes.
    Feed,
    /// Finish an output stream.
    Finish,
    /// Resize the isolated child model.
    Resize,
    /// Admit bytes for the caller-owned child input boundary.
    Input,
    /// Copy a visible frame region.
    Region,
}

/// Stable error category for the child-surface bridge contract.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtSurfaceErrorKind {
    /// Bridge limits or dimensions are not admitted.
    InvalidConfiguration,
    /// Child parser configuration or state was rejected.
    Parser,
    /// Child model admission rejected a typed operation.
    Model,
    /// The bridge lifecycle does not allow the requested operation.
    InvalidState,
    /// Caller-owned child input exceeded its handoff budget.
    InputLimitExceeded,
    /// A requested visible region is outside the child frame.
    InvalidRegion,
    /// A requested visible region exceeded its copy budget.
    RegionLimitExceeded,
    /// Checked bridge arithmetic overflowed.
    ArithmeticOverflow,
}

impl ChildVtSurfaceErrorKind {
    /// Return the stable bridge error code.
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::InvalidConfiguration => "child_vt_surface.invalid_configuration",
            Self::Parser => "child_vt_surface.parser",
            Self::Model => "child_vt_surface.model",
            Self::InvalidState => "child_vt_surface.invalid_state",
            Self::InputLimitExceeded => "child_vt_surface.input_limit_exceeded",
            Self::InvalidRegion => "child_vt_surface.invalid_region",
            Self::RegionLimitExceeded => "child_vt_surface.region_limit_exceeded",
            Self::ArithmeticOverflow => "child_vt_surface.arithmetic_overflow",
        }
    }

    /// Return the version of the bridge error contract defining this code.
    #[must_use]
    pub const fn revision(self) -> &'static str {
        CHILD_VT_SURFACE_ERROR_CONTRACT_REVISION
    }
}

impl fmt::Display for ChildVtSurfaceErrorKind {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.code())
    }
}

impl fmt::Display for ChildVtSurfaceOperation {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Feed => "feed",
            Self::Finish => "finish",
            Self::Resize => "resize",
            Self::Input => "input",
            Self::Region => "region",
        })
    }
}

/// A bounded rectangle in child-surface coordinates.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ChildVtSurfaceRect {
    /// Zero-based left edge.
    pub column: usize,
    /// Zero-based top edge.
    pub row: usize,
    /// Number of copied columns.
    pub width: usize,
    /// Number of copied rows.
    pub height: usize,
}

impl ChildVtSurfaceRect {
    /// Construct a child-surface region rectangle.
    #[must_use]
    pub const fn new(column: usize, row: usize, width: usize, height: usize) -> Self {
        Self { column, row, width, height }
    }

    /// Return the checked number of cells in this rectangle.
    #[must_use]
    pub fn cell_count(self) -> Option<usize> {
        self.width.checked_mul(self.height)
    }
}

/// Limits shared by the parser, isolated model, input handoff, and region copy.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ChildVtSurfaceLimits {
    /// Limits applied while parsing child output.
    pub parser: ChildVtLimits,
    /// Limits applied while retaining child cells and styles.
    pub model: ChildVtModelLimits,
    /// Maximum bytes copied into one child-input handoff.
    pub max_input_bytes: usize,
    /// Maximum cells copied by one region request.
    pub max_region_cells: usize,
}

impl ChildVtSurfaceLimits {
    /// Conservative limits for an embedded child surface.
    pub const DEFAULT: Self = Self {
        parser: ChildVtLimits::DEFAULT,
        model: ChildVtModelLimits::DEFAULT,
        max_input_bytes: DEFAULT_CHILD_VT_SURFACE_INPUT_BYTES,
        max_region_cells: DEFAULT_CHILD_VT_SURFACE_REGION_CELLS,
    };

    /// Construct and validate explicit bridge limits.
    ///
    /// # Errors
    ///
    /// Returns an error when a parser, model, input, or region limit is not
    /// admitted by the bounded bridge contract.
    pub fn new(
        parser: ChildVtLimits,
        model: ChildVtModelLimits,
        max_input_bytes: usize,
        max_region_cells: usize,
    ) -> Result<Self, ChildVtSurfaceError> {
        let limits = Self { parser, model, max_input_bytes, max_region_cells };
        limits.validate()?;
        Ok(limits)
    }

    /// Validate all limits against the parser, model, and bridge hard bounds.
    ///
    /// # Errors
    ///
    /// Returns [`ChildVtSurfaceError::InvalidConfiguration`] or a wrapped
    /// parser/model limit error when one bound is not admitted.
    pub fn validate(self) -> Result<(), ChildVtSurfaceError> {
        self.parser.validate().map_err(ChildVtSurfaceError::Parser)?;
        self.model.validate().map_err(ChildVtSurfaceError::Model)?;
        if self.max_input_bytes == 0 || self.max_input_bytes > MAX_CHILD_VT_SURFACE_INPUT_BYTES {
            return Err(ChildVtSurfaceError::InvalidConfiguration);
        }
        if self.max_region_cells == 0 || self.max_region_cells > MAX_CHILD_VT_SURFACE_REGION_CELLS {
            return Err(ChildVtSurfaceError::InvalidConfiguration);
        }
        Ok(())
    }
}

impl Default for ChildVtSurfaceLimits {
    fn default() -> Self {
        Self::DEFAULT
    }
}

/// One caller-owned input record ready for a child process boundary.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildVtInput {
    bytes: Vec<u8>,
}

impl ChildVtInput {
    /// Return the admitted input bytes without transferring ownership.
    #[must_use]
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Return the number of admitted input bytes.
    #[must_use]
    pub fn len(&self) -> usize {
        self.bytes.len()
    }

    /// Return whether no input bytes were admitted.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    /// Transfer the admitted bytes to the caller-owned process boundary.
    #[must_use]
    pub fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }
}

impl AsRef<[u8]> for ChildVtInput {
    fn as_ref(&self) -> &[u8] {
        self.bytes()
    }
}

/// The result of one output feed or stream finish.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildVtSurfaceUpdate {
    /// Typed child operations and bounded parser diagnostics.
    pub feed: ChildVtFeed,
    /// Immutable active-screen snapshot after applying the feed.
    pub frame: ChildVtCellFrame,
}

impl ChildVtSurfaceUpdate {
    /// Return typed operations in input order.
    #[must_use]
    pub fn operations(&self) -> &[ChildVtOperation] {
        self.feed.operations()
    }

    /// Return parser diagnostics in input order.
    #[must_use]
    pub fn diagnostics(&self) -> &[ChildVtDiagnostic] {
        self.feed.diagnostics()
    }

    /// Return the immutable frame produced by this update.
    #[must_use]
    pub const fn frame(&self) -> &ChildVtCellFrame {
        &self.frame
    }
}

/// Errors returned by the ANSI-to-cell-surface bridge.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ChildVtSurfaceError {
    /// The bridge limits are invalid or exceed implementation caps.
    InvalidConfiguration,
    /// Parser limits could not be admitted.
    Parser(ChildVtError),
    /// The isolated model rejected an operation or dimension.
    Model(ChildVtModelError),
    /// An operation was attempted after stream exit or cleanup.
    InvalidState {
        /// Lifecycle operation that was attempted.
        operation: ChildVtSurfaceOperation,
        /// Current bridge state.
        state: ChildVtSurfaceState,
    },
    /// Input bytes exceeded the caller-owned handoff bound.
    InputLimitExceeded { actual: usize, maximum: usize },
    /// A region was empty, outside the child frame, or overflowed.
    InvalidRegion(ChildVtSurfaceRect),
    /// A region exceeded the configured copy bound.
    RegionLimitExceeded { actual: usize, maximum: usize },
    /// Checked region arithmetic overflowed.
    ArithmeticOverflow,
}

impl ChildVtSurfaceError {
    /// Return the stable bridge error category for this failure.
    #[must_use]
    pub const fn kind(&self) -> ChildVtSurfaceErrorKind {
        match self {
            Self::InvalidConfiguration => ChildVtSurfaceErrorKind::InvalidConfiguration,
            Self::Parser(_) => ChildVtSurfaceErrorKind::Parser,
            Self::Model(_) => ChildVtSurfaceErrorKind::Model,
            Self::InvalidState { .. } => ChildVtSurfaceErrorKind::InvalidState,
            Self::InputLimitExceeded { .. } => ChildVtSurfaceErrorKind::InputLimitExceeded,
            Self::InvalidRegion(_) => ChildVtSurfaceErrorKind::InvalidRegion,
            Self::RegionLimitExceeded { .. } => ChildVtSurfaceErrorKind::RegionLimitExceeded,
            Self::ArithmeticOverflow => ChildVtSurfaceErrorKind::ArithmeticOverflow,
        }
    }

    /// Return the stable bridge error code for this failure.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        self.kind().code()
    }

    /// Return the bridge error-contract revision for this failure.
    #[must_use]
    pub const fn revision(&self) -> &'static str {
        self.kind().revision()
    }

    /// Return a raw `CellSurface` category when this is genuine cell admission.
    ///
    /// Lifecycle, child-input, parser, and bridge copy-budget failures do not
    /// masquerade as raw cell-surface errors and return `None`.
    #[must_use]
    pub const fn cell_surface_kind(&self) -> Option<CellSurfaceErrorKind> {
        match self {
            Self::Model(error) => match error {
                ChildVtModelError::InvalidConfiguration => Some(CellSurfaceErrorKind::InvalidLimit),
                ChildVtModelError::InvalidDimensions { .. } => {
                    Some(CellSurfaceErrorKind::InvalidShape)
                }
                ChildVtModelError::StyleLimitExceeded { .. }
                | ChildVtModelError::StyleParametersExceeded { .. }
                | ChildVtModelError::CellLimitExceeded { .. }
                | ChildVtModelError::ByteLimitExceeded { .. }
                | ChildVtModelError::TextLimitExceeded { .. } => {
                    Some(CellSurfaceErrorKind::LimitExceeded)
                }
                ChildVtModelError::UnsupportedMode { .. }
                | ChildVtModelError::OperationLimitExceeded { .. }
                | ChildVtModelError::ModeLimitExceeded { .. } => None,
            },
            Self::InvalidRegion(_) => Some(CellSurfaceErrorKind::InvalidBounds),
            Self::ArithmeticOverflow => Some(CellSurfaceErrorKind::ArithmeticOverflow),
            Self::InvalidConfiguration
            | Self::Parser(_)
            | Self::InvalidState { .. }
            | Self::InputLimitExceeded { .. }
            | Self::RegionLimitExceeded { .. } => None,
        }
    }

    /// Return a raw `CellSurface` error only for genuine cell admission.
    #[must_use]
    pub const fn cell_surface_error(&self) -> Option<CellSurfaceError> {
        match self.cell_surface_kind() {
            Some(kind) => Some(CellSurfaceError::new(kind)),
            None => None,
        }
    }
}

impl fmt::Display for ChildVtSurfaceError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidConfiguration => {
                formatter.write_str("child VT surface limits are invalid")
            }
            Self::Parser(error) => error.fmt(formatter),
            Self::Model(error) => error.fmt(formatter),
            Self::InvalidState { operation, state } => {
                write!(formatter, "child VT surface {operation} is invalid in {state:?}")
            }
            Self::InputLimitExceeded { actual, maximum } => {
                write!(formatter, "child VT input exceeds {maximum} bytes (got {actual})")
            }
            Self::InvalidRegion(region) => write!(
                formatter,
                "invalid child VT region at ({},{}) with {}x{} bounds",
                region.column, region.row, region.width, region.height
            ),
            Self::RegionLimitExceeded { actual, maximum } => {
                write!(formatter, "child VT region exceeds {maximum} cells (got {actual})")
            }
            Self::ArithmeticOverflow => {
                formatter.write_str("child VT surface arithmetic overflowed")
            }
        }
    }
}

impl std::error::Error for ChildVtSurfaceError {}

impl From<ChildVtError> for ChildVtSurfaceError {
    fn from(error: ChildVtError) -> Self {
        Self::Parser(error)
    }
}

impl From<ChildVtModelError> for ChildVtSurfaceError {
    fn from(error: ChildVtModelError) -> Self {
        Self::Model(error)
    }
}

/// An incremental ANSI child-output bridge backed by an isolated cell model.
#[derive(Clone, Debug)]
pub struct ChildVtSurface {
    limits: ChildVtSurfaceLimits,
    parser: ChildVtParser,
    model: ChildVtModel,
    state: ChildVtSurfaceState,
}

impl ChildVtSurface {
    /// Construct a running bridge with default parser, model, and copy limits.
    ///
    /// # Errors
    ///
    /// Returns an error when the requested dimensions or default limits are
    /// outside the bounded child-surface contract.
    pub fn new(columns: usize, rows: usize) -> Result<Self, ChildVtSurfaceError> {
        Self::with_limits(columns, rows, ChildVtSurfaceLimits::DEFAULT)
    }

    /// Construct a running bridge with explicit bounded limits.
    ///
    /// # Errors
    ///
    /// Returns an error when the limits or requested dimensions are invalid.
    pub fn with_limits(
        columns: usize,
        rows: usize,
        limits: ChildVtSurfaceLimits,
    ) -> Result<Self, ChildVtSurfaceError> {
        limits.validate()?;
        Ok(Self {
            parser: ChildVtParser::with_limits(limits.parser)?,
            model: ChildVtModel::with_limits(columns, rows, limits.model)?,
            limits,
            state: ChildVtSurfaceState::Running,
        })
    }

    /// Construct a running bridge using limit-first argument order.
    ///
    /// # Errors
    ///
    /// Returns an error when the limits or requested dimensions are invalid.
    pub fn from_limits(
        limits: ChildVtSurfaceLimits,
        columns: usize,
        rows: usize,
    ) -> Result<Self, ChildVtSurfaceError> {
        Self::with_limits(columns, rows, limits)
    }

    /// Return the bridge limits.
    #[must_use]
    pub const fn limits(&self) -> ChildVtSurfaceLimits {
        self.limits
    }

    /// Return the bridge lifecycle state.
    #[must_use]
    pub const fn state(&self) -> ChildVtSurfaceState {
        self.state
    }

    /// Return the incremental parser state.
    #[must_use]
    pub const fn parser_state(&self) -> ChildVtParserState {
        self.parser.state()
    }

    /// Return the parser without transferring ownership.
    #[must_use]
    pub const fn parser(&self) -> &ChildVtParser {
        &self.parser
    }

    /// Return the isolated model without transferring ownership.
    #[must_use]
    pub const fn model(&self) -> &ChildVtModel {
        &self.model
    }

    /// Return an immutable snapshot of the active child screen.
    #[must_use]
    pub fn frame(&self) -> ChildVtCellFrame {
        self.model.frame()
    }

    /// Alias for [`Self::frame`].
    #[must_use]
    pub fn snapshot(&self) -> ChildVtCellFrame {
        self.frame()
    }

    /// Parse and apply one bounded child-output feed.
    ///
    /// # Errors
    ///
    /// Returns an error when the bridge is no longer running or the model
    /// cannot admit the typed operations.
    pub fn feed(&mut self, bytes: &[u8]) -> Result<ChildVtSurfaceUpdate, ChildVtSurfaceError> {
        self.require_running(ChildVtSurfaceOperation::Feed)?;
        let mut parser = self.parser.clone();
        let feed = parser.feed(bytes);
        self.model.apply_feed(&feed)?;
        self.parser = parser;
        Ok(ChildVtSurfaceUpdate { feed, frame: self.model.frame() })
    }

    /// Alias for [`Self::feed`].
    ///
    /// # Errors
    ///
    /// Returns the same lifecycle or model error as [`Self::feed`].
    pub fn apply_output(
        &mut self,
        bytes: &[u8],
    ) -> Result<ChildVtSurfaceUpdate, ChildVtSurfaceError> {
        self.feed(bytes)
    }

    /// Finish child output, apply any complete pending text, and retain the
    /// final frame for presentation after the process owner observes exit.
    ///
    /// # Errors
    ///
    /// Returns an error when the bridge is no longer running or the final
    /// typed operations exceed model limits.
    pub fn finish(&mut self) -> Result<ChildVtSurfaceUpdate, ChildVtSurfaceError> {
        self.require_running(ChildVtSurfaceOperation::Finish)?;
        let mut parser = self.parser.clone();
        let feed = parser.end_of_stream();
        self.model.apply_feed(&feed)?;
        self.parser = parser;
        self.state = ChildVtSurfaceState::Exited;
        Ok(ChildVtSurfaceUpdate { feed, frame: self.model.frame() })
    }

    /// Alias for [`Self::finish`].
    ///
    /// # Errors
    ///
    /// Returns the same lifecycle or model error as [`Self::finish`].
    pub fn exit(&mut self) -> Result<ChildVtSurfaceUpdate, ChildVtSurfaceError> {
        self.finish()
    }

    /// Resize both isolated child screens while retaining their top-left data.
    ///
    /// # Errors
    ///
    /// Returns an error when the bridge is not running or the dimensions
    /// exceed the model limits.
    pub fn resize(
        &mut self,
        columns: usize,
        rows: usize,
    ) -> Result<ChildVtCellFrame, ChildVtSurfaceError> {
        self.require_running(ChildVtSurfaceOperation::Resize)?;
        self.model.resize(columns, rows)?;
        Ok(self.model.frame())
    }

    /// Copy input bytes for a caller-owned process/PTY boundary.
    ///
    /// Input is intentionally not interpreted here: keyboard escape bytes are
    /// valid child input, and only child output is parsed for parent isolation.
    ///
    /// # Errors
    ///
    /// Returns an error when the bridge is not running or the input exceeds
    /// the configured handoff bound.
    pub fn admit_input(&self, bytes: &[u8]) -> Result<ChildVtInput, ChildVtSurfaceError> {
        self.require_running(ChildVtSurfaceOperation::Input)?;
        if bytes.len() > self.limits.max_input_bytes {
            return Err(ChildVtSurfaceError::InputLimitExceeded {
                actual: bytes.len(),
                maximum: self.limits.max_input_bytes,
            });
        }
        Ok(ChildVtInput { bytes: bytes.to_vec() })
    }

    /// Alias for [`Self::admit_input`].
    ///
    /// # Errors
    ///
    /// Returns the same lifecycle or input-limit error as
    /// [`Self::admit_input`].
    pub fn input(&self, bytes: &[u8]) -> Result<ChildVtInput, ChildVtSurfaceError> {
        self.admit_input(bytes)
    }

    /// Copy one bounded visible region for a parent presentation surface.
    ///
    /// # Errors
    ///
    /// Returns an error when the bridge is closed, the region is outside the
    /// frame, or its cell count exceeds the configured copy bound.
    pub fn copy_region(
        &self,
        region: ChildVtSurfaceRect,
    ) -> Result<ChildVtCellFrame, ChildVtSurfaceError> {
        if self.state == ChildVtSurfaceState::Closed {
            return Err(ChildVtSurfaceError::InvalidState {
                operation: ChildVtSurfaceOperation::Region,
                state: self.state,
            });
        }
        let right = region
            .column
            .checked_add(region.width)
            .ok_or(ChildVtSurfaceError::ArithmeticOverflow)?;
        let bottom =
            region.row.checked_add(region.height).ok_or(ChildVtSurfaceError::ArithmeticOverflow)?;
        let cells = region.cell_count().ok_or(ChildVtSurfaceError::ArithmeticOverflow)?;
        if cells > self.limits.max_region_cells {
            return Err(ChildVtSurfaceError::RegionLimitExceeded {
                actual: cells,
                maximum: self.limits.max_region_cells,
            });
        }
        if right > self.model.columns() || bottom > self.model.rows() {
            return Err(ChildVtSurfaceError::InvalidRegion(region));
        }
        self.model
            .frame()
            .copy_region(region.column, region.row, region.width, region.height)
            .ok()
            .ok_or_else(|| ChildVtSurfaceError::InvalidRegion(region))
    }

    /// Release parser/model content and make this bridge permanently closed.
    pub fn cleanup(&mut self) {
        if self.state == ChildVtSurfaceState::Closed {
            return;
        }
        self.parser.reset();
        self.model.reset();
        self.state = ChildVtSurfaceState::Closed;
    }

    /// Alias for [`Self::cleanup`].
    pub fn close(&mut self) {
        self.cleanup();
    }

    fn require_running(
        &self,
        operation: ChildVtSurfaceOperation,
    ) -> Result<(), ChildVtSurfaceError> {
        if self.state == ChildVtSurfaceState::Running {
            Ok(())
        } else {
            Err(ChildVtSurfaceError::InvalidState { operation, state: self.state })
        }
    }
}

/// Alias for callers that use the bridge terminology.
pub type AnsiCellSurfaceBridge = ChildVtSurface;
/// Alias for callers that use embedding terminology.
pub type ChildVtEmbedding = ChildVtSurface;
/// Alias for the detached frame returned by a child-surface bridge.
pub type ChildVtSurfaceFrame = ChildVtCellFrame;
