//! Native measurement and clipping for extension-owned custom surfaces.
//!
//! The semantic descriptor is deliberately independent from the JavaScript
//! surface API.  Native code owns grapheme segmentation, widths, wrapping and
//! the visual evidence returned to the host.

use std::{collections::BTreeMap, fmt};

use crate::{UnicodeClusterKind, UnicodeProfile, unicode_profile};
use sytui_protocol::{CellSurfaceError, CellSurfaceErrorKind};

pub use sytui_protocol::CellSurfaceErrorKind as CustomSurfaceErrorKind;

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
const MAX_OWNER_LENGTH: usize = 128;
const ANSI16_COLOR_NAMES: [&str; 16] = [
    "black",
    "red",
    "green",
    "yellow",
    "blue",
    "magenta",
    "cyan",
    "white",
    "bright-black",
    "bright-red",
    "bright-green",
    "bright-yellow",
    "bright-blue",
    "bright-magenta",
    "bright-cyan",
    "bright-white",
];
const COLOR_LITERAL_PREFIXES: [&str; 8] =
    ["ansi16:", "ansi16-", "ansi256:", "ansi256-", "truecolor:", "truecolor-", "rgb:", "rgb-"];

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
    /// Semantic owner.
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
    /// Semantic owner.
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
    provenance: NativeCustomSurfaceProvenance,
    semantic_text_bytes: usize,
    semantic_text_units: usize,
    metadata_bytes: usize,
    native_malformed_text_clusters: usize,
    native_clipped: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct NativeCustomSurfaceProvenance;

const NATIVE_CUSTOM_SURFACE_PROVENANCE: NativeCustomSurfaceProvenance =
    NativeCustomSurfaceProvenance;

/// Native custom-surface admission failure.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CustomSurfaceError {
    /// The request or semantic content violates a boundary invariant.
    InvalidInput(String),
    /// The request exceeds a configured resource bound.
    LimitExceeded(String),
    /// A boundary invariant with a stable protocol category was violated.
    Structured { kind: CellSurfaceErrorKind, message: String },
}

impl CustomSurfaceError {
    fn structured(kind: CellSurfaceErrorKind, message: impl Into<String>) -> Self {
        Self::Structured { kind, message: message.into() }
    }

    /// Return the stable protocol category for this admission failure.
    pub const fn kind(&self) -> CellSurfaceErrorKind {
        match self {
            Self::InvalidInput(_) => CellSurfaceErrorKind::InvalidShape,
            Self::LimitExceeded(_) => CellSurfaceErrorKind::LimitExceeded,
            Self::Structured { kind, .. } => *kind,
        }
    }

    /// Return the stable protocol code for this admission failure.
    pub const fn code(&self) -> &'static str {
        self.kind().code()
    }

    /// Return the human-readable diagnostic without its compatibility prefix.
    pub fn message(&self) -> &str {
        match self {
            Self::InvalidInput(message)
            | Self::LimitExceeded(message)
            | Self::Structured { message, .. } => message,
        }
    }

    /// Return the language-neutral protocol representation of this failure.
    pub const fn protocol_error(&self) -> CellSurfaceError {
        CellSurfaceError::new(self.kind())
    }
}

impl fmt::Display for CustomSurfaceError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidInput(message) => write!(formatter, "invalid custom surface: {message}"),
            Self::LimitExceeded(message) => {
                write!(formatter, "custom surface limit exceeded: {message}")
            }
            Self::Structured { kind, message } if *kind == CellSurfaceErrorKind::LimitExceeded => {
                write!(formatter, "custom surface limit exceeded: {message}")
            }
            Self::Structured { message, .. } => {
                write!(formatter, "invalid custom surface: {message}")
            }
        }
    }
}

impl std::error::Error for CustomSurfaceError {}

/// Validate native provenance and private aggregate evidence before a cell
/// surface is retained by another engine subsystem.
pub(crate) fn validate_render_output(
    output: &CustomSurfaceRenderOutput,
) -> Result<(), CustomSurfaceError> {
    if output.provenance != NATIVE_CUSTOM_SURFACE_PROVENANCE {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidShape,
            "custom cell output lacks native provenance",
        ));
    }
    if output.native_malformed_text_clusters != output.malformed_text_clusters
        || output.native_clipped != output.clipped
    {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidContinuation,
            "custom cell output aggregate evidence is stale",
        ));
    }
    if output.semantic_text_bytes > MAX_CUSTOM_SURFACE_TEXT_BYTES
        || output.semantic_text_units > MAX_CUSTOM_SURFACE_TEXT_UNITS
        || output.metadata_bytes > MAX_CUSTOM_SURFACE_METADATA_BYTES
    {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            "custom cell output private aggregate exceeds the native limit",
        ));
    }
    if output.native_malformed_text_clusters > output.semantic_text_units {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidContinuation,
            "custom cell malformed text count exceeds its UTF-16 aggregate",
        ));
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct CustomSurfaceUsage {
    text_bytes: usize,
    text_units: usize,
    metadata_bytes: usize,
}

#[derive(Clone, Debug)]
struct NativeState {
    occupied: BTreeMap<i32, BTreeMap<i32, i32>>,
    output_spans: usize,
    text_bytes: usize,
    text_units: usize,
    retained_metadata_bytes: usize,
    malformed_text_clusters: usize,
    clipped: bool,
    spans: Vec<CustomSurfaceSpan>,
}

impl NativeState {
    fn new(profile: &str) -> Self {
        Self {
            occupied: BTreeMap::new(),
            output_spans: 0,
            text_bytes: 0,
            text_units: 0,
            retained_metadata_bytes: profile.len(),
            malformed_text_clusters: 0,
            clipped: false,
            spans: Vec::new(),
        }
    }

    fn add_text(
        &mut self,
        text: &str,
        limits: CustomSurfaceLimits,
    ) -> Result<(), CustomSurfaceError> {
        self.text_units =
            self.text_units.checked_add(text.encode_utf16().count()).ok_or_else(|| {
                CustomSurfaceError::structured(
                    CellSurfaceErrorKind::ArithmeticOverflow,
                    "text unit budget overflowed",
                )
            })?;
        if self.text_units > limits.max_text_units {
            return Err(CustomSurfaceError::structured(
                CellSurfaceErrorKind::LimitExceeded,
                format!("text units {} > {}", self.text_units, limits.max_text_units),
            ));
        }
        self.text_bytes = self.text_bytes.checked_add(text.len()).ok_or_else(|| {
            CustomSurfaceError::structured(
                CellSurfaceErrorKind::ArithmeticOverflow,
                "text byte budget overflowed",
            )
        })?;
        if self.text_bytes > limits.max_text_bytes {
            return Err(CustomSurfaceError::structured(
                CellSurfaceErrorKind::LimitExceeded,
                format!("text bytes {} > {}", self.text_bytes, limits.max_text_bytes),
            ));
        }
        Ok(())
    }

    fn reserve(&mut self, row: i32, column: i32, width: u32) -> Result<(), CustomSurfaceError> {
        let width = i32::try_from(width).map_err(|_| {
            CustomSurfaceError::structured(
                CellSurfaceErrorKind::InvalidBounds,
                "visual width exceeds coordinate range",
            )
        })?;
        let end = column.checked_add(width).ok_or_else(|| {
            CustomSurfaceError::structured(
                CellSurfaceErrorKind::ArithmeticOverflow,
                "visual span coordinate overflowed",
            )
        })?;
        let intervals = self.occupied.entry(row).or_default();
        let overlaps_previous = intervals
            .range(..=column)
            .next_back()
            .is_some_and(|(_, occupied_end)| *occupied_end > column);
        let overlaps_next = intervals
            .range(column..)
            .next()
            .is_some_and(|(occupied_start, _)| *occupied_start < end);
        if overlaps_previous || overlaps_next {
            return Err(CustomSurfaceError::structured(
                CellSurfaceErrorKind::InvalidBounds,
                format!("overlapping visual span at {column},{row}"),
            ));
        }
        intervals.insert(column, end);
        Ok(())
    }

    fn push_span(
        &mut self,
        span: CustomSurfaceSpan,
        limits: CustomSurfaceLimits,
    ) -> Result<(), CustomSurfaceError> {
        self.output_spans = self.output_spans.checked_add(1).ok_or_else(|| {
            CustomSurfaceError::structured(
                CellSurfaceErrorKind::ArithmeticOverflow,
                "output span count overflowed",
            )
        })?;
        if self.output_spans > limits.max_output_spans {
            return Err(CustomSurfaceError::structured(
                CellSurfaceErrorKind::LimitExceeded,
                format!("output spans {} > {}", self.output_spans, limits.max_output_spans),
            ));
        }
        // Output text is a separate bounded representation. In particular,
        // a tab is one semantic unit but expands to several visual spaces.
        self.add_text(&span.text, limits)?;
        self.spans.push(span);
        Ok(())
    }

    fn add_retained_metadata(
        &mut self,
        style: Option<&CustomSurfaceStyle>,
        semantic_owner: Option<&String>,
        hit_owner: Option<&String>,
    ) -> Result<(), CustomSurfaceError> {
        for owner in [semantic_owner, hit_owner].into_iter().flatten() {
            self.retained_metadata_bytes =
                checked_metadata_add(self.retained_metadata_bytes, owner.len())?;
        }
        if let Some(style) = style {
            for color in
                [style.foreground.as_ref(), style.background.as_ref()].into_iter().flatten()
            {
                self.retained_metadata_bytes =
                    checked_metadata_add(self.retained_metadata_bytes, color.len())?;
            }
            for attribute in &style.attributes {
                self.retained_metadata_bytes =
                    checked_metadata_add(self.retained_metadata_bytes, attribute.len())?;
            }
        }
        Ok(())
    }
}

/// Measure, wrap and clip one custom surface in the native Unicode engine.
///
/// # Errors
///
/// Returns a [`CustomSurfaceError`] with a stable
/// [`CellSurfaceErrorKind`] when the request or semantic content violates a
/// native admission invariant.
pub fn render_custom_surface(
    input: CustomSurfaceRenderInput,
) -> Result<CustomSurfaceRenderOutput, CustomSurfaceError> {
    let usage = validate_request(&input)?;
    let profile = unicode_profile(&input.profile).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidShape,
            "unsupported Unicode profile",
        )
    })?;

    let mut state = NativeState::new(&input.profile);
    state.add_text(&input.profile, input.limits)?;
    let mut cells = Vec::new();
    let mut runs = Vec::new();
    for cell in &input.cells {
        render_cell(cell, &input, profile, &mut state, &mut cells)?;
    }
    for run in &input.runs {
        render_run(run, &input, profile, &mut state, &mut runs)?;
    }
    let spans = std::mem::take(&mut state.spans);
    let mut output = CustomSurfaceRenderOutput {
        cells,
        runs,
        clipped: state.clipped,
        malformed_text_clusters: state.malformed_text_clusters,
        frame_hash: 0,
        spans,
        profile: input.profile,
        columns: input.columns,
        rows: input.rows,
        clip: input.clip,
        origin: input.origin,
        provenance: NATIVE_CUSTOM_SURFACE_PROVENANCE,
        semantic_text_bytes: usage.text_bytes,
        semantic_text_units: usage.text_units,
        metadata_bytes: usage.metadata_bytes,
        native_malformed_text_clusters: state.malformed_text_clusters,
        native_clipped: state.clipped,
    };
    output.frame_hash = fingerprint_render_output(&output);
    Ok(output)
}

fn validate_request(
    input: &CustomSurfaceRenderInput,
) -> Result<CustomSurfaceUsage, CustomSurfaceError> {
    validate_dimension(input.columns, "columns")?;
    validate_dimension(input.rows, "rows")?;
    validate_coordinate(input.origin.column, "origin column")?;
    validate_coordinate(input.origin.row, "origin row")?;
    validate_rect(input.clip, input.columns, input.rows)?;
    if input.limits.max_cells == 0
        || input.limits.max_output_spans == 0
        || input.limits.max_runs == 0
        || input.limits.max_text_bytes == 0
        || input.limits.max_text_units == 0
    {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidLimit,
            "custom surface limits must be non-zero",
        ));
    }
    validate_limit(input.limits.max_cells, MAX_CUSTOM_SURFACE_CELLS, "custom surface cell limit")?;
    validate_limit(input.limits.max_runs, MAX_CUSTOM_SURFACE_RUNS, "custom surface run limit")?;
    validate_limit(
        input.limits.max_output_spans,
        MAX_CUSTOM_SURFACE_OUTPUT_SPANS,
        "custom surface output span limit",
    )?;
    validate_limit(
        input.limits.max_text_bytes,
        MAX_CUSTOM_SURFACE_TEXT_BYTES,
        "custom surface text byte limit",
    )?;
    validate_limit(
        input.limits.max_text_units,
        MAX_CUSTOM_SURFACE_TEXT_UNITS,
        "custom surface text unit limit",
    )?;
    validate_semantic_content(input)
}

fn validate_semantic_content(
    input: &CustomSurfaceRenderInput,
) -> Result<CustomSurfaceUsage, CustomSurfaceError> {
    if input.cells.len() > input.limits.max_cells {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            format!("cells {} > {}", input.cells.len(), input.limits.max_cells),
        ));
    }
    if input.runs.len() > input.limits.max_runs {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            format!("runs {} > {}", input.runs.len(), input.limits.max_runs),
        ));
    }
    let semantic_entries = input.cells.len().checked_add(input.runs.len()).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "semantic entry count overflowed",
        )
    })?;
    if semantic_entries > input.limits.max_output_spans {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            format!("semantic entries {} > {}", semantic_entries, input.limits.max_output_spans),
        ));
    }

    let mut text_units = input.profile.encode_utf16().count();
    let mut text_bytes = input.profile.len();
    let mut metadata_bytes = input.profile.len();
    if text_units > input.limits.max_text_units || text_bytes > input.limits.max_text_bytes {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            "profile exceeds the native text limit",
        ));
    }
    if metadata_bytes > MAX_CUSTOM_SURFACE_METADATA_BYTES {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            "profile exceeds the native metadata limit",
        ));
    }
    for cell in &input.cells {
        validate_coordinate(cell.column, "cell column")?;
        validate_coordinate(cell.row, "cell row")?;
        validate_text_budget(
            &cell.text,
            &cell.text_utf16,
            &mut text_units,
            &mut text_bytes,
            input.limits,
        )?;
        validate_metadata(
            cell.style.as_ref(),
            cell.semantic_owner.as_ref(),
            cell.hit_owner.as_ref(),
        )?;
        add_metadata_budget(
            &mut metadata_bytes,
            cell.style.as_ref(),
            cell.semantic_owner.as_ref(),
            cell.hit_owner.as_ref(),
        )?;
    }
    for run in &input.runs {
        validate_coordinate(run.column, "run column")?;
        validate_coordinate(run.row, "run row")?;
        validate_text_budget(
            &run.text,
            &run.text_utf16,
            &mut text_units,
            &mut text_bytes,
            input.limits,
        )?;
        validate_metadata(run.style.as_ref(), run.semantic_owner.as_ref(), run.hit_owner.as_ref())?;
        add_metadata_budget(
            &mut metadata_bytes,
            run.style.as_ref(),
            run.semantic_owner.as_ref(),
            run.hit_owner.as_ref(),
        )?;
    }
    Ok(CustomSurfaceUsage { text_bytes, text_units, metadata_bytes })
}

fn validate_text_budget(
    text: &str,
    raw_utf16: &[u16],
    text_units: &mut usize,
    text_bytes: &mut usize,
    limits: CustomSurfaceLimits,
) -> Result<(), CustomSurfaceError> {
    *text_units = text_units.checked_add(raw_utf16.len()).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "text unit budget overflowed",
        )
    })?;
    if *text_units > limits.max_text_units {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            format!("text units {} > {}", *text_units, limits.max_text_units),
        ));
    }
    *text_bytes = text_bytes.checked_add(text.len()).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "text byte budget overflowed",
        )
    })?;
    if *text_bytes > limits.max_text_bytes {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            format!("text bytes {} > {}", *text_bytes, limits.max_text_bytes),
        ));
    }
    if !matches_canonical_utf16(text, raw_utf16) {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidContinuation,
            "semantic text does not match its raw UTF-16 encoding",
        ));
    }
    Ok(())
}

fn add_metadata_budget(
    total: &mut usize,
    style: Option<&CustomSurfaceStyle>,
    semantic_owner: Option<&String>,
    hit_owner: Option<&String>,
) -> Result<(), CustomSurfaceError> {
    for owner in [semantic_owner, hit_owner].into_iter().flatten() {
        *total = checked_metadata_add(*total, owner.len())?;
    }
    if let Some(style) = style {
        for color in [style.foreground.as_ref(), style.background.as_ref()].into_iter().flatten() {
            *total = checked_metadata_add(*total, color.len())?;
        }
        for attribute in &style.attributes {
            *total = checked_metadata_add(*total, attribute.len())?;
        }
    }
    Ok(())
}

fn checked_metadata_add(total: usize, amount: usize) -> Result<usize, CustomSurfaceError> {
    let total = total.checked_add(amount).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "metadata budget overflowed",
        )
    })?;
    if total > MAX_CUSTOM_SURFACE_METADATA_BYTES {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            "metadata exceeds the native limit",
        ));
    }
    Ok(total)
}

fn validate_limit(value: usize, maximum: usize, label: &str) -> Result<(), CustomSurfaceError> {
    if value > maximum {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidLimit,
            format!("{label} {value} > {maximum}"),
        ));
    }
    Ok(())
}

fn validate_dimension(value: u32, label: &str) -> Result<(), CustomSurfaceError> {
    if value > MAX_CUSTOM_SURFACE_DIMENSION as u32 {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidShape,
            format!("{label} must be in 1..={MAX_CUSTOM_SURFACE_DIMENSION}"),
        ));
    }
    Ok(())
}

fn validate_coordinate(value: i32, label: &str) -> Result<(), CustomSurfaceError> {
    if value.unsigned_abs() > MAX_CUSTOM_SURFACE_DIMENSION as u32 {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidBounds,
            format!("{label} is outside the native coordinate bound"),
        ));
    }
    Ok(())
}

fn validate_rect(
    rect: CustomSurfaceRect,
    columns: u32,
    rows: u32,
) -> Result<(), CustomSurfaceError> {
    validate_coordinate(rect.column, "clip column")?;
    validate_coordinate(rect.row, "clip row")?;
    if rect.column < 0 || rect.row < 0 {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidBounds,
            "clip origin must be inside the viewport",
        ));
    }
    if rect.width > MAX_CUSTOM_SURFACE_DIMENSION as u32
        || rect.height > MAX_CUSTOM_SURFACE_DIMENSION as u32
    {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidBounds,
            "clip dimensions exceed the native bound",
        ));
    }
    let clip_width = i32::try_from(rect.width).map_err(|_| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "clip width exceeds coordinate range",
        )
    })?;
    let clip_height = i32::try_from(rect.height).map_err(|_| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "clip height exceeds coordinate range",
        )
    })?;
    let clip_end_column = rect.column.checked_add(clip_width).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "clip column overflowed",
        )
    })?;
    let clip_end_row = rect.row.checked_add(clip_height).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "clip row overflowed",
        )
    })?;
    let columns = i32::try_from(columns).map_err(|_| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "viewport columns exceed coordinate range",
        )
    })?;
    let rows = i32::try_from(rows).map_err(|_| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "viewport rows exceed coordinate range",
        )
    })?;
    if clip_end_column > columns || clip_end_row > rows {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidBounds,
            "clip must remain inside the viewport",
        ));
    }
    Ok(())
}

fn absolute_coordinate(
    origin: CustomSurfacePoint,
    column: i32,
    row: i32,
) -> Result<(i32, i32), CustomSurfaceError> {
    let column = origin.column.checked_add(column).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "surface column overflowed",
        )
    })?;
    let row = origin.row.checked_add(row).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "surface row overflowed",
        )
    })?;
    validate_coordinate(column, "surface column")?;
    validate_coordinate(row, "surface row")?;
    Ok((column, row))
}

fn visible(clip: CustomSurfaceRect, column: i32, row: i32, width: u32) -> bool {
    let Some(end_column) = column.checked_add(i32::try_from(width).unwrap_or(i32::MAX)) else {
        return false;
    };
    let clip_end_column = clip.column.checked_add(i32::try_from(clip.width).unwrap_or(i32::MAX));
    let clip_end_row = clip.row.checked_add(i32::try_from(clip.height).unwrap_or(i32::MAX));
    row >= clip.row
        && clip_end_row.is_some_and(|end| row < end)
        && column >= clip.column
        && clip_end_column.is_some_and(|end| end_column <= end)
}

fn render_cell(
    cell: &CustomSurfaceCellInput,
    input: &CustomSurfaceRenderInput,
    profile: UnicodeProfile,
    state: &mut NativeState,
    output: &mut Vec<CustomSurfaceCellOutput>,
) -> Result<(), CustomSurfaceError> {
    validate_coordinate(cell.column, "cell column")?;
    validate_coordinate(cell.row, "cell row")?;
    validate_metadata(cell.style.as_ref(), cell.semantic_owner.as_ref(), cell.hit_owner.as_ref())?;
    let decoded = decode_surface_text(&cell.text, &cell.text_utf16)?;
    state.add_text(&decoded.text, input.limits)?;
    state.malformed_text_clusters =
        state.malformed_text_clusters.saturating_add(decoded.malformed_count);
    let segmented = crate::try_segment_utf8(decoded.text.as_bytes(), profile).map_err(|_| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            "cell text exceeds native Unicode limits",
        )
    })?;
    state.malformed_text_clusters =
        state.malformed_text_clusters.saturating_add(segmented.malformed_count());
    let cluster = segmented.clusters().first().ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidShape,
            "cell text must contain one grapheme",
        )
    })?;
    if segmented.clusters().len() != 1
        || cluster.kind == UnicodeClusterKind::HardBreak
        || cluster.width == 0
        || cluster.width > 2
    {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidShape,
            "cell text must contain one bounded non-breaking grapheme",
        ));
    }
    let width = u32::try_from(cluster.width).map_err(|_| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidBounds,
            "cell width exceeds native range",
        )
    })?;
    let (column, row) = absolute_coordinate(input.origin, cell.column, cell.row)?;
    if !visible(input.clip, column, row, width) {
        state.clipped = true;
        return Ok(());
    }
    state.reserve(row, column, width)?;
    state.push_span(
        CustomSurfaceSpan { column, row, text: cluster.text.clone(), width },
        input.limits,
    )?;
    state.add_retained_metadata(
        cell.style.as_ref(),
        cell.semantic_owner.as_ref(),
        cell.hit_owner.as_ref(),
    )?;
    output.push(CustomSurfaceCellOutput {
        column,
        row,
        text: cluster.text.clone(),
        width,
        style: cell.style.clone(),
        semantic_owner: cell.semantic_owner.clone(),
        hit_owner: cell.hit_owner.clone(),
    });
    Ok(())
}

fn render_run(
    run: &CustomSurfaceRunInput,
    input: &CustomSurfaceRenderInput,
    profile: UnicodeProfile,
    state: &mut NativeState,
    output: &mut Vec<CustomSurfaceRunOutput>,
) -> Result<(), CustomSurfaceError> {
    validate_coordinate(run.column, "run column")?;
    validate_coordinate(run.row, "run row")?;
    validate_metadata(run.style.as_ref(), run.semantic_owner.as_ref(), run.hit_owner.as_ref())?;
    let decoded = decode_surface_text(&run.text, &run.text_utf16)?;
    state.add_text(&decoded.text, input.limits)?;
    state.malformed_text_clusters =
        state.malformed_text_clusters.saturating_add(decoded.malformed_count);
    let segmented = crate::try_segment_utf8(decoded.text.as_bytes(), profile).map_err(|_| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            "run text exceeds native Unicode limits",
        )
    })?;
    state.malformed_text_clusters =
        state.malformed_text_clusters.saturating_add(segmented.malformed_count());
    let (base_column, base_row) = absolute_coordinate(input.origin, run.column, run.row)?;
    let initial_column = usize::try_from(base_column.max(0)).unwrap_or(0);
    let mut column = base_column;
    let mut row = base_row;
    let wrap_column = wrap_start(base_column, input.columns);
    let mut current: Option<PendingRun> = None;
    for cluster in segmented.clusters() {
        if cluster.kind == UnicodeClusterKind::HardBreak {
            flush_run(&mut current, state, output, input.limits)?;
            row = row.saturating_add(1);
            column = wrap_column;
            let clip_end_row =
                input.clip.row.checked_add(i32::try_from(input.clip.height).unwrap_or(i32::MAX));
            if row < input.clip.row || clip_end_row.is_none_or(|end| row >= end) {
                state.clipped = true;
            }
            continue;
        }
        let width = cluster_width(cluster, column, profile, initial_column);
        if width == 0 {
            continue;
        }
        if run.wrap && (column < 0 || exceeds_columns(column, width, input.columns)) {
            flush_run(&mut current, state, output, input.limits)?;
            row = row.saturating_add(1);
            column = wrap_column;
        }
        let width = u32::try_from(width).map_err(|_| {
            CustomSurfaceError::structured(
                CellSurfaceErrorKind::InvalidBounds,
                "run width exceeds native range",
            )
        })?;
        if visible(input.clip, column, row, width) {
            state.reserve(row, column, width)?;
            let adjacent = current.as_ref().is_some_and(|pending| {
                pending.row == row
                    && pending
                        .column
                        .saturating_add(i32::try_from(pending.width).unwrap_or(i32::MAX))
                        == column
            });
            if adjacent {
                if let Some(pending) = current.as_mut() {
                    pending.text.push_str(&cluster_text(cluster, width, column, profile));
                    pending.width = pending.width.saturating_add(width);
                }
            } else {
                flush_run(&mut current, state, output, input.limits)?;
                state.add_retained_metadata(
                    run.style.as_ref(),
                    run.semantic_owner.as_ref(),
                    run.hit_owner.as_ref(),
                )?;
                current = Some(PendingRun {
                    column,
                    row,
                    text: cluster_text(cluster, width, column, profile),
                    width,
                    style: run.style.clone(),
                    semantic_owner: run.semantic_owner.clone(),
                    hit_owner: run.hit_owner.clone(),
                });
            }
        } else {
            flush_run(&mut current, state, output, input.limits)?;
            state.clipped = true;
        }
        column = column.saturating_add(i32::try_from(width).unwrap_or(i32::MAX));
    }
    flush_run(&mut current, state, output, input.limits)
}

struct DecodedSurfaceText {
    text: String,
    malformed_count: usize,
}

fn decode_surface_text(
    fallback: &str,
    utf16: &[u16],
) -> Result<DecodedSurfaceText, CustomSurfaceError> {
    if !matches_canonical_utf16(fallback, utf16) {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidContinuation,
            "semantic text does not match its raw UTF-16 encoding",
        ));
    }
    let mut text = String::new();
    let mut malformed_count: usize = 0;
    let mut index = 0;
    while let Some(&unit) = utf16.get(index) {
        if (0xd800..=0xdbff).contains(&unit) {
            if let Some(&low) = utf16.get(index + 1) {
                if (0xdc00..=0xdfff).contains(&low) {
                    let code_point =
                        0x1_0000 + ((u32::from(unit) - 0xd800) << 10) + (u32::from(low) - 0xdc00);
                    let character = char::from_u32(code_point).ok_or_else(|| {
                        CustomSurfaceError::structured(
                            CellSurfaceErrorKind::InvalidContinuation,
                            "UTF-16 surrogate pair is outside the Unicode scalar range",
                        )
                    })?;
                    text.push(character);
                    index += 2;
                    continue;
                }
            }
            text.push('\u{fffd}');
            malformed_count = malformed_count.saturating_add(1);
            index += 1;
            continue;
        }
        if (0xdc00..=0xdfff).contains(&unit) {
            text.push('\u{fffd}');
            malformed_count = malformed_count.saturating_add(1);
            index += 1;
            continue;
        }
        let character = char::from_u32(u32::from(unit)).ok_or_else(|| {
            CustomSurfaceError::structured(
                CellSurfaceErrorKind::InvalidContinuation,
                "UTF-16 unit is outside the Unicode range",
            )
        })?;
        text.push(character);
        index += 1;
    }
    Ok(DecodedSurfaceText { text, malformed_count })
}

fn matches_canonical_utf16(text: &str, utf16: &[u16]) -> bool {
    let mut characters = text.chars();
    let mut index = 0;
    while let Some(&unit) = utf16.get(index) {
        let (character, consumed) = if (0xd800..=0xdbff).contains(&unit) {
            if let Some(&low) = utf16.get(index + 1) {
                if (0xdc00..=0xdfff).contains(&low) {
                    let code_point =
                        0x1_0000 + ((u32::from(unit) - 0xd800) << 10) + (u32::from(low) - 0xdc00);
                    let Some(character) = char::from_u32(code_point) else {
                        return false;
                    };
                    (character, 2)
                } else {
                    ('\u{fffd}', 1)
                }
            } else {
                ('\u{fffd}', 1)
            }
        } else if (0xdc00..=0xdfff).contains(&unit) {
            ('\u{fffd}', 1)
        } else {
            let Some(character) = char::from_u32(u32::from(unit)) else {
                return false;
            };
            (character, 1)
        };
        if characters.next() != Some(character) {
            return false;
        }
        index += consumed;
    }
    characters.next().is_none()
}

#[derive(Clone, Debug)]
struct PendingRun {
    column: i32,
    row: i32,
    text: String,
    width: u32,
    style: Option<CustomSurfaceStyle>,
    semantic_owner: Option<String>,
    hit_owner: Option<String>,
}

fn flush_run(
    current: &mut Option<PendingRun>,
    state: &mut NativeState,
    output: &mut Vec<CustomSurfaceRunOutput>,
    limits: CustomSurfaceLimits,
) -> Result<(), CustomSurfaceError> {
    let Some(pending) = current.take() else {
        return Ok(());
    };
    state.push_span(
        CustomSurfaceSpan {
            column: pending.column,
            row: pending.row,
            text: pending.text.clone(),
            width: pending.width,
        },
        limits,
    )?;
    output.push(CustomSurfaceRunOutput {
        column: pending.column,
        row: pending.row,
        text: pending.text,
        width: pending.width,
        style: pending.style,
        semantic_owner: pending.semantic_owner,
        hit_owner: pending.hit_owner,
    });
    Ok(())
}

fn cluster_width(
    cluster: &crate::UnicodeCluster,
    column: i32,
    profile: UnicodeProfile,
    initial_column: usize,
) -> usize {
    if cluster.kind == UnicodeClusterKind::Tab {
        let current = usize::try_from(column.max(0)).unwrap_or(initial_column);
        let tab_size = profile.tab_size.max(1);
        tab_size - (current % tab_size)
    } else {
        cluster.width
    }
}

fn cluster_text(
    cluster: &crate::UnicodeCluster,
    width: u32,
    _column: i32,
    _profile: UnicodeProfile,
) -> String {
    if cluster.kind == UnicodeClusterKind::Tab {
        " ".repeat(usize::try_from(width).unwrap_or(0))
    } else {
        cluster.text.clone()
    }
}

fn wrap_start(base_column: i32, columns: u32) -> i32 {
    let columns = i32::try_from(columns).unwrap_or(i32::MAX);
    if base_column >= 0 && base_column < columns { base_column } else { 0 }
}

fn exceeds_columns(column: i32, width: usize, columns: u32) -> bool {
    let Some(end) = column.checked_add(i32::try_from(width).unwrap_or(i32::MAX)) else {
        return true;
    };
    end > i32::try_from(columns).unwrap_or(i32::MAX)
}

pub(crate) fn validate_metadata(
    style: Option<&CustomSurfaceStyle>,
    semantic_owner: Option<&String>,
    hit_owner: Option<&String>,
) -> Result<(), CustomSurfaceError> {
    for owner in [semantic_owner, hit_owner].into_iter().flatten() {
        if owner.is_empty() || owner.len() > MAX_OWNER_LENGTH {
            return Err(CustomSurfaceError::structured(
                CellSurfaceErrorKind::InvalidShape,
                "owner is out of range",
            ));
        }
        if !owner.bytes().enumerate().all(|(index, byte)| {
            (index == 0 && (byte.is_ascii_alphanumeric() || byte == b'@'))
                || (index > 0
                    && (byte.is_ascii_alphanumeric()
                        || matches!(byte, b'@' | b'.' | b'_' | b':' | b'+' | b'/' | b'-')))
        }) {
            return Err(CustomSurfaceError::structured(
                CellSurfaceErrorKind::InvalidShape,
                "owner is not an identifier",
            ));
        }
    }
    if let Some(style) = style {
        if style.attributes.len() > MAX_CUSTOM_SURFACE_STYLE_ATTRIBUTES {
            return Err(CustomSurfaceError::structured(
                CellSurfaceErrorKind::LimitExceeded,
                "style attributes exceed the native bound",
            ));
        }
        let mut seen = [false; MAX_CUSTOM_SURFACE_STYLE_ATTRIBUTES];
        for attribute in &style.attributes {
            let Some(index) = style_attribute_index(attribute) else {
                return Err(CustomSurfaceError::structured(
                    CellSurfaceErrorKind::InvalidStyle,
                    "style attributes contain an unsupported name",
                ));
            };
            if seen[index] {
                return Err(CustomSurfaceError::structured(
                    CellSurfaceErrorKind::InvalidStyle,
                    "style attributes must be unique",
                ));
            }
            seen[index] = true;
        }
        for (color, label) in [
            (style.foreground.as_deref(), "foreground"),
            (style.background.as_deref(), "background"),
        ] {
            if let Some(color) = color {
                validate_color_reference(color, label)?;
            }
        }
    }
    Ok(())
}

fn style_attribute_index(attribute: &str) -> Option<usize> {
    match attribute {
        "bold" => Some(0),
        "dim" => Some(1),
        "inverse" => Some(2),
        "italic" => Some(3),
        "underline" => Some(4),
        _ => None,
    }
}

fn validate_color_reference(value: &str, label: &str) -> Result<(), CustomSurfaceError> {
    if value.is_empty() || value.len() > MAX_OWNER_LENGTH {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidStyle,
            format!("{label} is not a bounded color reference"),
        ));
    }
    let normalized = value.to_ascii_lowercase();
    if normalized == "default"
        || ANSI16_COLOR_NAMES.iter().any(|name| normalized == *name)
        || supported_color_literal(&normalized)
    {
        return Ok(());
    }
    if !looks_like_color_literal(&normalized) {
        return validate_identifier(value, label);
    }
    Err(CustomSurfaceError::structured(
        CellSurfaceErrorKind::InvalidStyle,
        format!("{label} is not a supported color reference"),
    ))
}

fn validate_identifier(value: &str, label: &str) -> Result<(), CustomSurfaceError> {
    if value.is_empty() || value.len() > MAX_OWNER_LENGTH {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidStyle,
            format!("{label} is out of range"),
        ));
    }
    for (index, byte) in value.bytes().enumerate() {
        let valid = if index == 0 {
            byte.is_ascii_alphanumeric() || byte == b'@'
        } else {
            byte.is_ascii_alphanumeric()
                || matches!(byte, b'@' | b'.' | b'_' | b':' | b'+' | b'/' | b'-')
        };
        if !valid {
            return Err(CustomSurfaceError::structured(
                CellSurfaceErrorKind::InvalidStyle,
                format!("{label} is not an identifier"),
            ));
        }
    }
    Ok(())
}

fn supported_color_literal(value: &str) -> bool {
    let ansi16 = color_literal_payload(value, "ansi16");
    if ansi16.is_some_and(|payload| ANSI16_COLOR_NAMES.contains(&payload)) {
        return true;
    }
    let ansi256 = color_literal_payload(value, "ansi256");
    if ansi256.is_some_and(|payload| {
        payload.len() <= 3
            && !payload.is_empty()
            && payload.bytes().all(|byte| byte.is_ascii_digit())
            && payload.parse::<u16>().is_ok_and(|index| index <= 255)
    }) {
        return true;
    }
    let truecolor =
        color_literal_payload(value, "truecolor").or_else(|| color_literal_payload(value, "rgb"));
    if truecolor.is_some_and(|payload| {
        payload.len() == 6 && payload.bytes().all(|byte| byte.is_ascii_hexdigit())
    }) {
        return true;
    }
    value.len() == 7
        && value.starts_with('#')
        && value[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn color_literal_payload<'a>(value: &'a str, kind: &str) -> Option<&'a str> {
    COLOR_LITERAL_PREFIXES
        .iter()
        .find_map(|prefix| {
            prefix.strip_suffix(':').and_then(|prefix_kind| {
                if prefix_kind == kind && value.starts_with(prefix) {
                    Some(&value[prefix.len()..])
                } else {
                    None
                }
            })
        })
        .or_else(|| {
            COLOR_LITERAL_PREFIXES.iter().find_map(|prefix| {
                let prefix_kind = prefix.strip_suffix('-')?;
                if prefix_kind == kind && value.starts_with(prefix) {
                    Some(&value[prefix.len()..])
                } else {
                    None
                }
            })
        })
}

fn looks_like_color_literal(value: &str) -> bool {
    value.starts_with('#') || COLOR_LITERAL_PREFIXES.iter().any(|prefix| value.starts_with(prefix))
}

pub(crate) fn fingerprint_render_output(output: &CustomSurfaceRenderOutput) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    fingerprint_u64(&mut hash, u64::from(output.columns));
    fingerprint_u64(&mut hash, u64::from(output.rows));
    fingerprint_bytes(&mut hash, output.profile.as_bytes());
    fingerprint_rect(&mut hash, output.clip);
    fingerprint_u64(&mut hash, u64::from_ne_bytes(i64::from(output.origin.column).to_ne_bytes()));
    fingerprint_u64(&mut hash, u64::from_ne_bytes(i64::from(output.origin.row).to_ne_bytes()));
    fingerprint_u64(&mut hash, u64::from(output.clipped));
    fingerprint_u64(&mut hash, u64::try_from(output.malformed_text_clusters).unwrap_or(u64::MAX));
    fingerprint_u64(&mut hash, u64::try_from(output.semantic_text_bytes).unwrap_or(u64::MAX));
    fingerprint_u64(&mut hash, u64::try_from(output.semantic_text_units).unwrap_or(u64::MAX));
    fingerprint_u64(&mut hash, u64::try_from(output.metadata_bytes).unwrap_or(u64::MAX));
    fingerprint_u64(
        &mut hash,
        u64::try_from(output.native_malformed_text_clusters).unwrap_or(u64::MAX),
    );
    fingerprint_u64(&mut hash, u64::from(output.native_clipped));
    fingerprint_u64(&mut hash, u64::try_from(output.cells.len()).unwrap_or(u64::MAX));
    for cell in &output.cells {
        fingerprint_cell(
            &mut hash,
            cell.column,
            cell.row,
            &cell.text,
            cell.width,
            cell.style.as_ref(),
            [cell.semantic_owner.as_deref(), cell.hit_owner.as_deref()],
        );
    }
    fingerprint_u64(&mut hash, u64::try_from(output.runs.len()).unwrap_or(u64::MAX));
    for run in &output.runs {
        fingerprint_cell(
            &mut hash,
            run.column,
            run.row,
            &run.text,
            run.width,
            run.style.as_ref(),
            [run.semantic_owner.as_deref(), run.hit_owner.as_deref()],
        );
    }
    fingerprint_u64(&mut hash, u64::try_from(output.spans.len()).unwrap_or(u64::MAX));
    for span in &output.spans {
        fingerprint_u64(&mut hash, u64::from_le_bytes(i64::from(span.row).to_le_bytes()));
        fingerprint_u64(&mut hash, u64::from_le_bytes(i64::from(span.column).to_le_bytes()));
        fingerprint_u64(&mut hash, u64::from(span.width));
        fingerprint_bytes(&mut hash, span.text.as_bytes());
    }
    if hash == 0 { 1 } else { hash }
}

fn fingerprint_rect(hash: &mut u64, rect: CustomSurfaceRect) {
    fingerprint_u64(hash, u64::from_ne_bytes(i64::from(rect.column).to_ne_bytes()));
    fingerprint_u64(hash, u64::from_ne_bytes(i64::from(rect.row).to_ne_bytes()));
    fingerprint_u64(hash, u64::from(rect.width));
    fingerprint_u64(hash, u64::from(rect.height));
}

fn fingerprint_cell(
    hash: &mut u64,
    column: i32,
    row: i32,
    text: &str,
    width: u32,
    style: Option<&CustomSurfaceStyle>,
    owners: [Option<&str>; 2],
) {
    fingerprint_u64(hash, u64::from_ne_bytes(i64::from(column).to_ne_bytes()));
    fingerprint_u64(hash, u64::from_ne_bytes(i64::from(row).to_ne_bytes()));
    fingerprint_u64(hash, u64::from(width));
    fingerprint_bytes(hash, text.as_bytes());
    fingerprint_style(hash, style);
    fingerprint_option_text(hash, owners[0]);
    fingerprint_option_text(hash, owners[1]);
}

fn fingerprint_style(hash: &mut u64, style: Option<&CustomSurfaceStyle>) {
    let Some(style) = style else {
        fingerprint_u64(hash, 0);
        return;
    };
    fingerprint_u64(hash, 1);
    fingerprint_option_text(hash, style.foreground.as_deref());
    fingerprint_option_text(hash, style.background.as_deref());
    fingerprint_u64(hash, u64::try_from(style.attributes.len()).unwrap_or(u64::MAX));
    for attribute in &style.attributes {
        fingerprint_bytes(hash, attribute.as_bytes());
    }
}

fn fingerprint_option_text(hash: &mut u64, value: Option<&str>) {
    match value {
        Some(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_bytes(hash, value.as_bytes());
        }
        None => fingerprint_u64(hash, 0),
    }
}

fn fingerprint_u64(hash: &mut u64, value: u64) {
    for byte in value.to_le_bytes() {
        *hash ^= u64::from(byte);
        *hash = hash.wrapping_mul(1_099_511_628_211);
    }
}

fn fingerprint_bytes(hash: &mut u64, bytes: &[u8]) {
    fingerprint_u64(hash, u64::try_from(bytes.len()).unwrap_or(u64::MAX));
    for byte in bytes {
        *hash ^= u64::from(*byte);
        *hash = hash.wrapping_mul(1_099_511_628_211);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CJK_WIDE_UNICODE_PROFILE, DEFAULT_UNICODE_PROFILE};

    fn limits() -> CustomSurfaceLimits {
        CustomSurfaceLimits {
            max_cells: 32,
            max_output_spans: 64,
            max_runs: 32,
            max_text_bytes: 1024,
            max_text_units: 1024,
        }
    }

    fn utf16(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    fn input(profile: &str, columns: u32, rows: u32) -> CustomSurfaceRenderInput {
        CustomSurfaceRenderInput {
            columns,
            rows,
            clip: CustomSurfaceRect { column: 0, row: 0, width: columns, height: rows },
            origin: CustomSurfacePoint { column: 0, row: 0 },
            profile: profile.to_owned(),
            cells: Vec::new(),
            runs: Vec::new(),
            limits: limits(),
        }
    }

    #[test]
    fn native_renderer_measures_cjk_and_clips_at_twenty_columns() {
        let mut request = input(DEFAULT_UNICODE_PROFILE.id, 20, 1);
        request.runs.push(CustomSurfaceRunInput {
            column: 19,
            row: 0,
            text: String::from("·"),
            text_utf16: utf16("·"),
            wrap: false,
            style: None,
            semantic_owner: None,
            hit_owner: None,
        });
        let output = render_custom_surface(request).expect("native render");
        assert!(!output.clipped);
        assert_eq!(output.runs[0].width, 1);

        let mut request = input(CJK_WIDE_UNICODE_PROFILE.id, 20, 1);
        request.runs.push(CustomSurfaceRunInput {
            column: 19,
            row: 0,
            text: String::from("·"),
            text_utf16: utf16("·"),
            wrap: false,
            style: None,
            semantic_owner: None,
            hit_owner: None,
        });
        let output = render_custom_surface(request).expect("native render");
        assert!(output.clipped);
        assert!(output.runs.is_empty());
    }

    #[test]
    fn native_renderer_wraps_without_splitting_graphemes() {
        let mut request = input(DEFAULT_UNICODE_PROFILE.id, 2, 3);
        request.runs.push(CustomSurfaceRunInput {
            column: 0,
            row: 0,
            text: String::from("a界b"),
            text_utf16: utf16("a界b"),
            wrap: true,
            style: None,
            semantic_owner: None,
            hit_owner: None,
        });
        let output = render_custom_surface(request).expect("native render");
        assert_eq!(
            output
                .runs
                .iter()
                .map(|run| (run.row, run.text.as_str(), run.width))
                .collect::<Vec<_>>(),
            vec![(0, "a", 1), (1, "界", 2), (2, "b", 1)]
        );
    }

    #[test]
    fn native_renderer_rejects_cell_with_multiple_graphemes() {
        let mut request = input(DEFAULT_UNICODE_PROFILE.id, 20, 1);
        request.cells.push(CustomSurfaceCellInput {
            column: 0,
            row: 0,
            text: String::from("ab"),
            text_utf16: utf16("ab"),
            style: None,
            semantic_owner: None,
            hit_owner: None,
        });
        let error = render_custom_surface(request).expect_err("multi-grapheme cell");
        assert_eq!(error.kind(), CellSurfaceErrorKind::InvalidShape);
        assert_eq!(error.protocol_error().code(), "cell_surface.invalid_shape");
    }

    #[test]
    fn native_renderer_rejects_noncanonical_utf16_and_unsupported_colors() {
        let mut request = input(DEFAULT_UNICODE_PROFILE.id, 20, 1);
        request.runs.push(CustomSurfaceRunInput {
            column: 0,
            row: 0,
            text: String::from("x"),
            text_utf16: utf16("y"),
            wrap: false,
            style: None,
            semantic_owner: None,
            hit_owner: None,
        });
        let error = render_custom_surface(request).expect_err("contradictory UTF-16");
        assert_eq!(error.kind(), CellSurfaceErrorKind::InvalidContinuation);
        assert_eq!(error.protocol_error().code(), "cell_surface.invalid_continuation");

        let mut request = input(DEFAULT_UNICODE_PROFILE.id, 20, 1);
        request.runs.push(CustomSurfaceRunInput {
            column: 0,
            row: 0,
            text: String::from("x"),
            text_utf16: utf16("x"),
            wrap: false,
            style: Some(CustomSurfaceStyle {
                foreground: Some(String::from("ansi256:256")),
                background: None,
                attributes: Vec::new(),
            }),
            semantic_owner: None,
            hit_owner: None,
        });
        let error = render_custom_surface(request).expect_err("unsupported color");
        assert_eq!(error.kind(), CellSurfaceErrorKind::InvalidStyle);
        assert_eq!(error.protocol_error().code(), "cell_surface.invalid_style");
    }

    #[test]
    fn native_renderer_bounds_repeated_retained_metadata() {
        let rows = 8_200;
        let text = "x\n".repeat(usize::try_from(rows).unwrap_or(usize::MAX));
        let mut request = input(DEFAULT_UNICODE_PROFILE.id, 1, rows);
        request.limits.max_cells = 1;
        request.limits.max_runs = 1;
        request.limits.max_output_spans = 65_536;
        request.limits.max_text_bytes = 100_000;
        request.limits.max_text_units = 100_000;
        request.runs.push(CustomSurfaceRunInput {
            column: 0,
            row: 0,
            text: text.clone(),
            text_utf16: utf16(&text),
            wrap: false,
            style: None,
            semantic_owner: Some("a".repeat(MAX_OWNER_LENGTH)),
            hit_owner: None,
        });

        let error = render_custom_surface(request).expect_err("retained metadata bound");
        assert_eq!(error.kind(), CellSurfaceErrorKind::LimitExceeded);
        assert_eq!(error.protocol_error().code(), "cell_surface.limit_exceeded");
    }

    #[test]
    fn native_renderer_rejects_overlap_and_reports_malformed_utf8() {
        let mut request = input(DEFAULT_UNICODE_PROFILE.id, 20, 1);
        request.runs.extend([
            CustomSurfaceRunInput {
                column: 0,
                row: 0,
                text: String::from("ab"),
                text_utf16: utf16("ab"),
                wrap: false,
                style: None,
                semantic_owner: None,
                hit_owner: None,
            },
            CustomSurfaceRunInput {
                column: 1,
                row: 0,
                text: String::from("x"),
                text_utf16: utf16("x"),
                wrap: false,
                style: None,
                semantic_owner: None,
                hit_owner: None,
            },
        ]);
        let error = render_custom_surface(request).expect_err("overlap");
        assert_eq!(error.kind(), CellSurfaceErrorKind::InvalidBounds);
        assert_eq!(error.protocol_error().code(), "cell_surface.invalid_bounds");

        let malformed = crate::segment_utf8(&[0xc3, 0x28], DEFAULT_UNICODE_PROFILE);
        assert_eq!(malformed.malformed_count(), 1);
    }

    #[test]
    fn native_renderer_rejects_invalid_limits_with_a_stable_code() {
        let mut request = input(DEFAULT_UNICODE_PROFILE.id, 20, 1);
        request.limits.max_cells = 0;

        let error = render_custom_surface(request).expect_err("zero cell limit");
        assert_eq!(error.kind(), CellSurfaceErrorKind::InvalidLimit);
        assert_eq!(error.protocol_error().code(), "cell_surface.invalid_limit");
    }

    #[test]
    fn native_renderer_reports_coordinate_arithmetic_overflow() {
        let error = absolute_coordinate(CustomSurfacePoint { column: i32::MAX, row: 0 }, 1, 0)
            .expect_err("surface column overflow");

        assert_eq!(error.kind(), CellSurfaceErrorKind::ArithmeticOverflow);
        assert_eq!(error.protocol_error().code(), "cell_surface.arithmetic_overflow");
    }
}
