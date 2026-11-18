use std::{collections::BTreeMap, fmt};

use crate::{GridTrackBox, LayoutRect, MAX_GRID_TRACKS, MAX_LAYOUT_DIMENSION};

/// Maximum items admitted by one grid placement solve.
pub const MAX_GRID_PLACEMENT_ITEMS: usize = MAX_GRID_TRACKS;
/// Maximum explicit or implicit tracks on either placement axis.
pub const MAX_GRID_PLACEMENT_TRACKS: usize = MAX_GRID_TRACKS;
/// Maximum span admitted by one placement declaration.
pub const MAX_GRID_PLACEMENT_SPAN: usize = MAX_GRID_TRACKS;
/// Maximum tracks added implicitly by one placement solve.
pub const MAX_GRID_IMPLICIT_TRACKS: usize = MAX_GRID_TRACKS;
/// Maximum named areas retained by one named-area template.
pub const MAX_GRID_NAMED_AREAS: usize = MAX_GRID_TRACKS;
/// Maximum UTF-8 bytes in one named-area token.
pub(super) const MAX_GRID_NAMED_AREA_TOKEN_BYTES: usize = 128;
/// Maximum UTF-8 bytes retained across one named-area template.
pub(super) const MAX_GRID_NAMED_AREA_TOTAL_BYTES: usize = 64 * 1024;

/// Auto-placement direction and density.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum GridAutoFlow {
    /// Fill rows from left to right, advancing to the next row.
    #[default]
    Row,
    /// Fill columns from top to bottom, advancing to the next column.
    Column,
    /// Row flow that retries from the first cell for every item.
    RowDense,
    /// Column flow that retries from the first cell for every item.
    ColumnDense,
}

impl GridAutoFlow {
    /// Return the row-flow mode, ignoring density.
    #[must_use]
    pub const fn is_row(self) -> bool {
        matches!(self, Self::Row | Self::RowDense)
    }

    /// Return whether this mode performs a dense scan.
    #[must_use]
    pub const fn is_dense(self) -> bool {
        matches!(self, Self::RowDense | Self::ColumnDense)
    }

    /// Compatibility spelling for [`Self::is_row`].
    #[must_use]
    pub const fn axis_is_row(self) -> bool {
        self.is_row()
    }
}

/// One 1-based grid line or bounded span declaration.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum GridPlacementLine {
    /// Let auto-flow choose this side of the placement.
    #[default]
    Auto,
    /// An explicit 1-based grid line.
    Line(u32),
    /// A positive number of tracks relative to the opposite line or scan.
    Span(u32),
}

impl GridPlacementLine {
    /// Construct an automatic line.
    #[must_use]
    pub const fn auto() -> Self {
        Self::Auto
    }

    /// Construct a 1-based explicit line.
    #[must_use]
    pub const fn line(line: u32) -> Self {
        Self::Line(line)
    }

    /// Construct a positive span declaration.
    #[must_use]
    pub const fn span(span: u32) -> Self {
        Self::Span(span)
    }

    /// Compatibility spelling for [`Self::line`].
    #[must_use]
    pub const fn explicit(line: u32) -> Self {
        Self::line(line)
    }
}

/// Compatibility spelling for a line declaration.
pub type GridLine = GridPlacementLine;
/// Compatibility spelling for a placement value.
pub type GridPlacementValue = GridPlacementLine;

/// Four-sided placement declaration for one grid item.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct GridPlacementSpec {
    /// Row start line or span.
    pub row_start: GridPlacementLine,
    /// Row end line or span.
    pub row_end: GridPlacementLine,
    /// Column start line or span.
    pub column_start: GridPlacementLine,
    /// Column end line or span.
    pub column_end: GridPlacementLine,
    /// Optional named-area reference.
    pub area: Option<String>,
}

impl GridPlacementSpec {
    /// Construct an all-auto placement declaration.
    #[must_use]
    pub fn auto() -> Self {
        Self {
            row_start: GridPlacementLine::Auto,
            row_end: GridPlacementLine::Auto,
            column_start: GridPlacementLine::Auto,
            column_end: GridPlacementLine::Auto,
            area: None,
        }
    }

    /// Construct a four-line declaration.
    #[must_use]
    pub const fn lines(
        row_start: GridPlacementLine,
        row_end: GridPlacementLine,
        column_start: GridPlacementLine,
        column_end: GridPlacementLine,
    ) -> Self {
        Self { row_start, row_end, column_start, column_end, area: None }
    }

    /// Construct a named-area declaration.
    #[must_use]
    pub fn area(name: impl Into<String>) -> Self {
        let mut placement = Self::auto();
        placement.area = Some(name.into());
        placement
    }

    /// Attach a named-area reference.
    #[must_use]
    pub fn with_area(mut self, name: impl Into<String>) -> Self {
        self.area = Some(name.into());
        self
    }
}

impl Default for GridPlacementSpec {
    fn default() -> Self {
        Self::auto()
    }
}

/// One source item to place in a resolved grid.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct GridPlacementItem {
    /// Stable source identity consumed by focus and hit-test callers.
    pub id: u64,
    /// Row start line or span.
    pub row_start: GridPlacementLine,
    /// Row end line or span.
    pub row_end: GridPlacementLine,
    /// Column start line or span.
    pub column_start: GridPlacementLine,
    /// Column end line or span.
    pub column_end: GridPlacementLine,
    /// Optional named-area reference.
    pub area: Option<String>,
}

impl GridPlacementItem {
    /// Construct an all-auto item.
    #[must_use]
    pub fn new(id: u64) -> Self {
        Self::from_spec(id, GridPlacementSpec::auto())
    }

    /// Construct an item from a four-line declaration.
    #[must_use]
    pub fn from_spec(id: u64, spec: GridPlacementSpec) -> Self {
        Self {
            id,
            row_start: spec.row_start,
            row_end: spec.row_end,
            column_start: spec.column_start,
            column_end: spec.column_end,
            area: spec.area,
        }
    }

    /// Construct an item with explicit four-line placement.
    #[must_use]
    pub const fn lines(
        id: u64,
        row_start: GridPlacementLine,
        row_end: GridPlacementLine,
        column_start: GridPlacementLine,
        column_end: GridPlacementLine,
    ) -> Self {
        Self { id, row_start, row_end, column_start, column_end, area: None }
    }

    /// Construct an item assigned to a named area.
    #[must_use]
    pub fn area(id: u64, name: impl Into<String>) -> Self {
        Self::from_spec(id, GridPlacementSpec::area(name))
    }

    /// Compatibility spelling for [`Self::area`].
    #[must_use]
    pub fn named_area(id: u64, name: impl Into<String>) -> Self {
        Self::area(id, name)
    }

    /// Return this item's source identity.
    #[must_use]
    pub const fn source_id(&self) -> u64 {
        self.id
    }

    /// Replace the row declaration.
    #[must_use]
    pub const fn with_rows(mut self, start: GridPlacementLine, end: GridPlacementLine) -> Self {
        self.row_start = start;
        self.row_end = end;
        self
    }

    /// Replace the column declaration.
    #[must_use]
    pub const fn with_columns(mut self, start: GridPlacementLine, end: GridPlacementLine) -> Self {
        self.column_start = start;
        self.column_end = end;
        self
    }

    /// Attach a named-area reference.
    #[must_use]
    pub fn with_area(mut self, name: impl Into<String>) -> Self {
        self.area = Some(name.into());
        self
    }
}

impl Default for GridPlacementItem {
    fn default() -> Self {
        Self::new(0)
    }
}

/// Compatibility spelling for a source grid item.
pub type GridItem = GridPlacementItem;
/// Compatibility spelling for a placement declaration.
pub type GridPlacement = GridPlacementSpec;

/// One validated rectangular named area.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct GridNamedArea {
    /// Area name as authored in the template.
    pub name: String,
    /// Inclusive 1-based row line containing the area.
    pub row_start: u32,
    /// Exclusive 1-based row line containing the area.
    pub row_end: u32,
    /// Inclusive 1-based column line containing the area.
    pub column_start: u32,
    /// Exclusive 1-based column line containing the area.
    pub column_end: u32,
}

impl GridNamedArea {
    /// Return the number of rows covered by this area.
    #[must_use]
    pub const fn row_span(&self) -> u32 {
        self.row_end.saturating_sub(self.row_start)
    }

    /// Return the number of columns covered by this area.
    #[must_use]
    pub const fn column_span(&self) -> u32 {
        self.column_end.saturating_sub(self.column_start)
    }
}

/// A validated matrix of named-area tokens.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GridNamedAreas {
    pub(super) cells: Vec<Vec<String>>,
    pub(super) areas: BTreeMap<String, GridNamedArea>,
}

/// Limits applied before placement occupancy or implicit-track work.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GridPlacementLimits {
    /// Maximum source items.
    pub max_items: usize,
    /// Maximum implicit tracks across both axes.
    pub max_implicit_tracks: usize,
    /// Maximum coordinate/extent admitted by the placement output.
    pub max_dimension: u32,
}

impl Default for GridPlacementLimits {
    fn default() -> Self {
        Self {
            max_items: MAX_GRID_PLACEMENT_ITEMS,
            max_implicit_tracks: MAX_GRID_IMPLICIT_TRACKS,
            max_dimension: MAX_LAYOUT_DIMENSION,
        }
    }
}

/// Stable classification for placement admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum GridPlacementErrorKind {
    /// A line, span, area, or overlap is invalid.
    InvalidInput,
    /// A bounded item, track, span, or coordinate count was exceeded.
    LimitExceeded,
    /// Checked coordinate arithmetic could not represent an intermediate.
    ArithmeticOverflow,
}

/// Error returned by grid placement admission or solving.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GridPlacementError {
    kind: GridPlacementErrorKind,
    message: String,
}

impl GridPlacementError {
    pub(super) fn invalid(message: impl Into<String>) -> Self {
        Self { kind: GridPlacementErrorKind::InvalidInput, message: message.into() }
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
        Self { kind: GridPlacementErrorKind::LimitExceeded, message: message.into() }
    }

    pub(super) fn overflow(message: impl Into<String>) -> Self {
        Self { kind: GridPlacementErrorKind::ArithmeticOverflow, message: message.into() }
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> GridPlacementErrorKind {
        self.kind
    }

    /// Return the actionable diagnostic text.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for GridPlacementError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for GridPlacementError {}

/// One placed source item and its ordinary cell rectangle.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GridPlacementBox {
    /// Stable source identity consumable by focus and hit-test layers.
    pub id: u64,
    /// Inclusive 0-based row track index.
    pub row_start: u32,
    /// Exclusive 0-based row track index.
    pub row_end: u32,
    /// Inclusive 0-based column track index.
    pub column_start: u32,
    /// Exclusive 0-based column track index.
    pub column_end: u32,
    /// Ordinary integer cell rectangle including spanned track gaps.
    pub rect: LayoutRect,
}

impl GridPlacementBox {
    /// Return the stable source identity.
    #[must_use]
    pub const fn source_id(self) -> u64 {
        self.id
    }

    /// Return the rectangle as an interaction rectangle.
    #[must_use]
    pub fn interaction_rect(self) -> crate::InteractionRect {
        crate::InteractionRect::new(
            i64::from(self.rect.x),
            i64::from(self.rect.y),
            self.rect.width,
            self.rect.height,
        )
    }

    /// Return the row span in tracks.
    #[must_use]
    pub const fn row_span(self) -> u32 {
        self.row_end.saturating_sub(self.row_start)
    }

    /// Return the column span in tracks.
    #[must_use]
    pub const fn column_span(self) -> u32 {
        self.column_end.saturating_sub(self.column_start)
    }
}

/// Complete result of one deterministic grid placement solve.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GridPlacementPlan {
    pub(super) boxes: Vec<GridPlacementBox>,
    pub(super) rows: Vec<GridTrackBox>,
    pub(super) columns: Vec<GridTrackBox>,
    pub(super) implicit_tracks: usize,
}

impl GridPlacementPlan {
    /// Return boxes in source order, regardless of reservation order.
    #[must_use]
    pub fn boxes(&self) -> &[GridPlacementBox] {
        &self.boxes
    }

    /// Compatibility spelling for [`Self::boxes`].
    #[must_use]
    pub fn placements(&self) -> &[GridPlacementBox] {
        self.boxes()
    }

    /// Return the resolved row track boxes, including implicit tracks.
    #[must_use]
    pub fn rows(&self) -> &[GridTrackBox] {
        &self.rows
    }

    /// Return the resolved column track boxes, including implicit tracks.
    #[must_use]
    pub fn columns(&self) -> &[GridTrackBox] {
        &self.columns
    }

    /// Return the row tracks, using the explicit track terminology.
    #[must_use]
    pub fn row_tracks(&self) -> &[GridTrackBox] {
        self.rows()
    }

    /// Return the column tracks, using the explicit track terminology.
    #[must_use]
    pub fn column_tracks(&self) -> &[GridTrackBox] {
        self.columns()
    }

    /// Return the number of tracks added implicitly.
    #[must_use]
    pub const fn implicit_tracks(&self) -> usize {
        self.implicit_tracks
    }

    /// Return a stable FNV-1a geometry fingerprint.
    #[must_use]
    pub fn geometry_hash(&self) -> u64 {
        let mut hash = 14_695_981_039_346_656_037_u64;
        for placement in &self.boxes {
            for value in [
                placement.id,
                u64::from(placement.row_start),
                u64::from(placement.row_end),
                u64::from(placement.column_start),
                u64::from(placement.column_end),
                u64::try_from(placement.rect.x).unwrap_or_default(),
                u64::try_from(placement.rect.y).unwrap_or_default(),
                u64::from(placement.rect.width),
                u64::from(placement.rect.height),
            ] {
                hash ^= value;
                hash = hash.wrapping_mul(1_099_511_628_211);
            }
        }
        hash
    }
}

/// Bounded grid item placement planner.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GridPlacementPlanner {
    pub(super) limits: GridPlacementLimits,
}

/// Inputs accepted by the optional named-area argument.
pub trait GridNamedAreasInput<'a> {
    /// Borrow the optional validated area matrix.
    fn into_named_areas(self) -> Option<&'a GridNamedAreas>;
}

// The planner only needs a short-lived borrow.  These adapters keep the
// optional argument ergonomic for both `Some(&areas)` and `&areas`.
impl<'a> GridNamedAreasInput<'a> for &'a GridNamedAreas {
    fn into_named_areas(self) -> Option<&'a GridNamedAreas> {
        Some(self)
    }
}

impl<'a> GridNamedAreasInput<'a> for Option<&'a GridNamedAreas> {
    fn into_named_areas(self) -> Option<&'a GridNamedAreas> {
        self
    }
}
#[derive(Clone, Copy, Debug)]
pub(super) struct AxisSpec {
    pub(super) start: Option<usize>,
    pub(super) end: Option<usize>,
    pub(super) span: usize,
    pub(super) start_fixed: bool,
    pub(super) end_fixed: bool,
}

impl AxisSpec {
    pub(super) const fn auto(span: usize) -> Self {
        Self { start: None, end: None, span, start_fixed: false, end_fixed: false }
    }

    pub(super) const fn definite(
        start: usize,
        end: usize,
        span: usize,
        start_fixed: bool,
        end_fixed: bool,
    ) -> Self {
        Self { start: Some(start), end: Some(end), span, start_fixed, end_fixed }
    }

    pub(super) const fn is_definite(self) -> bool {
        self.start.is_some() && self.end.is_some()
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct ItemSpec {
    pub(super) row: AxisSpec,
    pub(super) column: AxisSpec,
}

impl ItemSpec {
    pub(super) const fn is_fully_definite(self) -> bool {
        self.row.is_definite() && self.column.is_definite()
    }

    pub(super) const fn major_is_definite(self, flow: GridAutoFlow) -> bool {
        if flow.is_row() { self.row.is_definite() } else { self.column.is_definite() }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Position {
    pub(super) row_start: usize,
    pub(super) row_end: usize,
    pub(super) column_start: usize,
    pub(super) column_end: usize,
}

#[derive(Clone, Copy, Debug, Default)]
pub(super) struct ScanCursor {
    pub(super) row: usize,
    pub(super) column: usize,
}
