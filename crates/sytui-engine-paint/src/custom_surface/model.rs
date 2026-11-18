//! Custom surface model: rectangles, cells, runs, limits, outputs and errors.

use std::fmt;

use sytui_protocol::{CellSurfaceError, CellSurfaceErrorKind};

/// Maximum coordinate and viewport dimension accepted by this seam.
pub const MAX_CUSTOM_SURFACE_DIMENSION: i32 = 32_768;
/// Maximum number of visual spans admitted for one custom surface render.
pub const MAX_CUSTOM_SURFACE_OUTPUT_SPANS: usize = 65_536;
/// Maximum number of semantic cells admitted for one custom surface render.
pub const MAX_CUSTOM_SURFACE_CELLS: usize = 65_536;
/// Maximum number of semantic runs admitted for one custom surface render.
pub const MAX_CUSTOM_SURFACE_RUNS: usize = 4_096;
/// Maximum UTF-8 bytes admitted across one custom surface render.
pub const MAX_CUSTOM_SURFACE_TEXT_BYTES: usize = 4_194_304;
/// Maximum UTF-16 units admitted across one custom surface render.
pub const MAX_CUSTOM_SURFACE_TEXT_UNITS: usize = 1_000_000;
/// Maximum UTF-8 bytes retained by custom-surface style and ownership metadata.
pub const MAX_CUSTOM_SURFACE_METADATA_BYTES: usize = 1_048_576;
/// Maximum number of style attributes carried by one visual span.
pub const MAX_CUSTOM_SURFACE_STYLE_ATTRIBUTES: usize = 5;
/// A bounded rectangle in surface coordinates.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CustomSurfaceRect {
    /// Left edge in viewport coordinates.
    pub column: i32,
    /// Top edge in viewport coordinates.
    pub row: i32,
    /// Horizontal extent in cells.
    pub width: u32,
    /// Vertical extent in cells.
    pub height: u32,
}

/// A surface-local point translated by the native renderer before clipping.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CustomSurfacePoint {
    /// Horizontal origin.
    pub column: i32,
    /// Vertical origin.
    pub row: i32,
}

/// Optional style metadata passed through native visual admission.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomSurfaceStyle {
    /// Terminal foreground reference, if supplied by the semantic surface.
    pub foreground: Option<String>,
    /// Terminal background reference, if supplied by the semantic surface.
    pub background: Option<String>,
    /// Style attribute names, already validated by the semantic boundary.
    pub attributes: Vec<String>,
}

/// One semantic cell supplied to the native renderer.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomSurfaceCellInput {
    /// Surface-local column.
    pub column: i32,
    /// Surface-local row.
    pub row: i32,
    /// Text expected to contain one non-breaking grapheme cluster.
    pub text: String,
    /// Original UTF-16 code units from the JavaScript boundary. This preserves
    /// lone-surrogate diagnostics before decoding.
    pub text_utf16: Vec<u16>,
    /// Optional style metadata.
    pub style: Option<CustomSurfaceStyle>,
    /// Optional semantic owner.
    pub semantic_owner: Option<String>,
    /// Optional pointer hit owner.
    pub hit_owner: Option<String>,
}

/// One semantic run supplied to the native renderer.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomSurfaceRunInput {
    /// Surface-local column.
    pub column: i32,
    /// Surface-local row.
    pub row: i32,
    /// Text to measure and optionally wrap.
    pub text: String,
    /// Original UTF-16 code units from the JavaScript boundary. This preserves
    /// lone-surrogate diagnostics before decoding.
    pub text_utf16: Vec<u16>,
    /// Whether the run continues on the next viewport line.
    pub wrap: bool,
    /// Optional style metadata.
    pub style: Option<CustomSurfaceStyle>,
    /// Optional semantic owner.
    pub semantic_owner: Option<String>,
    /// Optional pointer hit owner.
    pub hit_owner: Option<String>,
}

/// Resource limits copied from the semantic descriptor.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CustomSurfaceLimits {
    /// Maximum semantic cells.
    pub max_cells: usize,
    /// Maximum visual spans across cells and runs.
    pub max_output_spans: usize,
    /// Maximum semantic runs.
    pub max_runs: usize,
    /// Maximum UTF-8 bytes across semantic and visual text.
    pub max_text_bytes: usize,
    /// Maximum UTF-16 code units across semantic and visual text.
    pub max_text_units: usize,
}

/// A native custom-surface render request.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomSurfaceRenderInput {
    /// Viewport width.
    pub columns: u32,
    /// Viewport height.
    pub rows: u32,
    /// Effective clip after viewport intersection.
    pub clip: CustomSurfaceRect,
    /// Surface-local origin in the retained scene.
    pub origin: CustomSurfacePoint,
    /// Stable Unicode profile identifier.
    pub profile: String,
    /// Semantic cells.
    pub cells: Vec<CustomSurfaceCellInput>,
    /// Semantic runs.
    pub runs: Vec<CustomSurfaceRunInput>,
    /// Resource limits.
    pub limits: CustomSurfaceLimits,
}

/// One native visual span in the output evidence.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomSurfaceSpan {
    /// Viewport column.
    pub column: i32,
    /// Viewport row.
    pub row: i32,
    /// Display-ready grapheme text.
    pub text: String,
    /// Occupied terminal cells.
    pub width: u32,
}

/// Native-measured cell output.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomSurfaceCellOutput {
    /// Viewport column.
    pub column: i32,
    /// Viewport row.
    pub row: i32,
    /// Display-ready grapheme text.
    pub text: String,
    /// Occupied terminal cells.
    pub width: u32,
    /// Style metadata.
    pub style: Option<CustomSurfaceStyle>,
    /// Owner reported to the semantic tree.
    pub semantic_owner: Option<String>,
    /// Pointer hit owner.
    pub hit_owner: Option<String>,
}

/// Native-measured run output.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomSurfaceRunOutput {
    /// Viewport column.
    pub column: i32,
    /// Viewport row.
    pub row: i32,
    /// Display-ready grapheme text.
    pub text: String,
    /// Occupied terminal cells.
    pub width: u32,
    /// Style metadata.
    pub style: Option<CustomSurfaceStyle>,
    /// Owner reported to the semantic tree.
    pub semantic_owner: Option<String>,
    /// Pointer hit owner.
    pub hit_owner: Option<String>,
}

/// Native custom-surface output and its host-facing evidence.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomSurfaceRenderOutput {
    /// Measured visible cells.
    pub cells: Vec<CustomSurfaceCellOutput>,
    /// Measured visible runs.
    pub runs: Vec<CustomSurfaceRunOutput>,
    /// Whether semantic content was omitted by clipping or viewport bounds.
    pub clipped: bool,
    /// Malformed text units replaced by the native decoder.
    pub malformed_text_clusters: usize,
    /// Stable native fingerprint of the measured visual output.
    pub frame_hash: u64,
    /// Span evidence in output order.
    pub spans: Vec<CustomSurfaceSpan>,
    /// Canonical profile identifier.
    pub profile: String,
    /// Request viewport width.
    pub columns: u32,
    /// Request viewport height.
    pub rows: u32,
    /// Effective viewport clip used during native admission.
    pub clip: CustomSurfaceRect,
    /// Surface-local origin used to translate semantic coordinates.
    pub origin: CustomSurfacePoint,
    pub(super) provenance: NativeCustomSurfaceProvenance,
    pub(super) semantic_text_bytes: usize,
    pub(super) semantic_text_units: usize,
    pub(super) metadata_bytes: usize,
    pub(super) native_malformed_text_clusters: usize,
    pub(super) native_clipped: bool,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct NativeCustomSurfaceProvenance;

pub(super) const NATIVE_CUSTOM_SURFACE_PROVENANCE: NativeCustomSurfaceProvenance =
    NativeCustomSurfaceProvenance;
/// Native custom-surface admission failure.
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum CustomSurfaceError {
    /// The request or semantic content violates a boundary invariant.
    InvalidInput(String),
    /// The request exceeds a configured resource bound.
    LimitExceeded(String),
    /// A boundary invariant with a stable protocol category was violated.
    Structured {
        /// Protocol category of the violation.
        kind: CellSurfaceErrorKind,
        /// Human-readable description.
        message: String,
    },
}

impl CustomSurfaceError {
    pub(super) fn structured(kind: CellSurfaceErrorKind, message: impl Into<String>) -> Self {
        Self::Structured { kind, message: message.into() }
    }

    /// Return the stable protocol category for this admission failure.
    #[must_use]
    pub const fn kind(&self) -> CellSurfaceErrorKind {
        match self {
            Self::InvalidInput(_) => CellSurfaceErrorKind::InvalidShape,
            Self::LimitExceeded(_) => CellSurfaceErrorKind::LimitExceeded,
            Self::Structured { kind, .. } => *kind,
        }
    }

    /// Return the stable protocol code for this admission failure.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        self.kind().code()
    }

    /// Return the human-readable diagnostic without its compatibility prefix.
    #[must_use]
    pub fn message(&self) -> &str {
        match self {
            Self::InvalidInput(message)
            | Self::LimitExceeded(message)
            | Self::Structured { message, .. } => message,
        }
    }

    /// Return the language-neutral protocol representation of this failure.
    #[must_use]
    pub const fn protocol_error(&self) -> CellSurfaceError {
        CellSurfaceError::new(self.kind())
    }
}

impl fmt::Display for CustomSurfaceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidInput(message) => write!(f, "invalid custom surface: {message}"),
            Self::LimitExceeded(message) => {
                write!(f, "custom surface limit exceeded: {message}")
            }
            Self::Structured { kind, message } if *kind == CellSurfaceErrorKind::LimitExceeded => {
                write!(f, "custom surface limit exceeded: {message}")
            }
            Self::Structured { message, .. } => {
                write!(f, "invalid custom surface: {message}")
            }
        }
    }
}

impl std::error::Error for CustomSurfaceError {}
