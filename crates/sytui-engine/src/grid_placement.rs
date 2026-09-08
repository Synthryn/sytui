//! Bounded, deterministic placement of items in resolved grid tracks.
//!
//! Track sizing is intentionally kept in [`crate::GridPlanner`] and
//! [`crate::GridIntrinsicPlanner`].  This module consumes their integer edge
//! boxes, reserves definite items, and then performs the small auto-placement
//! scan needed by the retained engine.  It does not parse CSS, resolve
//! context-dependent units, or own layout/container-query semantics.

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

use crate::{GridPlan, GridTrackBox, LayoutRect, MAX_GRID_TRACKS, MAX_LAYOUT_DIMENSION};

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
    cells: Vec<Vec<String>>,
    areas: BTreeMap<String, GridNamedArea>,
}

fn collect_named_area_rows<R, I, S>(rows: R) -> Result<Vec<Vec<String>>, GridPlacementError>
where
    R: IntoIterator<Item = I>,
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut cells = Vec::new();
    for row in rows {
        let mut iterator = row.into_iter();
        let (lower, upper) = iterator.size_hint();
        if lower > MAX_GRID_PLACEMENT_TRACKS
            || upper.is_some_and(|count| count > MAX_GRID_PLACEMENT_TRACKS)
        {
            return Err(GridPlacementError::limit(format!(
                "grid named-area columns exceed maximum {MAX_GRID_PLACEMENT_TRACKS}"
            )));
        }
        let mut row = Vec::with_capacity(lower.min(MAX_GRID_PLACEMENT_TRACKS));
        let mut exhausted = false;
        for _ in 0..MAX_GRID_PLACEMENT_TRACKS {
            let Some(cell) = iterator.next() else {
                exhausted = true;
                break;
            };
            let cell = cell.as_ref().to_owned();
            if cell.is_empty() {
                return Err(GridPlacementError::invalid("grid named-area names must not be empty"));
            }
            row.push(cell);
        }
        // An unknown upper bound needs one probe to distinguish exactly the
        // hard limit from an excess cell. The probe is never retained.
        if !exhausted && !matches!(iterator.size_hint().1, Some(0)) && iterator.next().is_some() {
            return Err(GridPlacementError::limit(format!(
                "grid named-area columns exceed maximum {MAX_GRID_PLACEMENT_TRACKS}"
            )));
        }
        if row.is_empty() {
            return Err(GridPlacementError::invalid("grid named-area rows must not be empty"));
        }
        if let Some(width) = cells.first().map(Vec::len) {
            if row.len() != width {
                return Err(GridPlacementError::invalid(
                    "grid named-area template must be rectangular",
                ));
            }
        }
        cells.push(row);
        if cells.len() > MAX_GRID_PLACEMENT_TRACKS {
            return Err(GridPlacementError::limit(format!(
                "grid named-area rows exceed maximum {MAX_GRID_PLACEMENT_TRACKS}"
            )));
        }
    }
    Ok(cells)
}

impl GridNamedAreas {
    /// Validate and retain a named-area matrix.
    ///
    /// Rows must be non-empty and rectangular.  `.` denotes an empty cell;
    /// every other token must form one complete rectangle.  Dimensions and
    /// area count are bounded before the retained matrix is built.
    ///
    /// # Errors
    ///
    /// Returns an error for an empty/ragged matrix, invalid names, a
    /// non-rectangular name, or a bounded dimension/count violation.
    pub fn new<R, I, S>(rows: R) -> Result<Self, GridPlacementError>
    where
        R: IntoIterator<Item = I>,
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let cells = collect_named_area_rows(rows)?;
        let width = cells.first().map_or(0, Vec::len);
        if cells.is_empty() {
            return Err(GridPlacementError::invalid("grid named-area template must not be empty"));
        }
        if width > MAX_GRID_PLACEMENT_TRACKS {
            return Err(GridPlacementError::limit(format!(
                "grid named-area columns exceed maximum {MAX_GRID_PLACEMENT_TRACKS}"
            )));
        }

        let mut bounds: BTreeMap<String, (usize, usize, usize, usize)> = BTreeMap::new();
        for (row_index, row) in cells.iter().enumerate() {
            for (column_index, name) in row.iter().enumerate() {
                if name == "." {
                    continue;
                }
                if name.is_empty() {
                    return Err(GridPlacementError::invalid(
                        "grid named-area names must not be empty",
                    ));
                }
                if !bounds.contains_key(name) && bounds.len() >= MAX_GRID_NAMED_AREAS {
                    return Err(GridPlacementError::limit(format!(
                        "grid named-area count exceeds maximum {MAX_GRID_NAMED_AREAS}"
                    )));
                }
                let bounds = bounds.entry(name.clone()).or_insert((
                    row_index,
                    row_index,
                    column_index,
                    column_index,
                ));
                bounds.0 = bounds.0.min(row_index);
                bounds.1 = bounds.1.max(row_index);
                bounds.2 = bounds.2.min(column_index);
                bounds.3 = bounds.3.max(column_index);
            }
        }

        let mut areas = BTreeMap::new();
        for (name, (row_min, row_max, column_min, column_max)) in bounds {
            for row in cells.iter().skip(row_min).take(row_max - row_min + 1) {
                for cell in row.iter().skip(column_min).take(column_max - column_min + 1) {
                    if cell != &name {
                        return Err(GridPlacementError::invalid(format!(
                            "grid named area {name:?} is not rectangular"
                        )));
                    }
                }
            }
            let row_start = u32::try_from(row_min + 1)
                .map_err(|_| GridPlacementError::overflow("grid named-area row line overflowed"))?;
            let row_end = u32::try_from(row_max + 2)
                .map_err(|_| GridPlacementError::overflow("grid named-area row line overflowed"))?;
            let column_start = u32::try_from(column_min + 1).map_err(|_| {
                GridPlacementError::overflow("grid named-area column line overflowed")
            })?;
            let column_end = u32::try_from(column_max + 2).map_err(|_| {
                GridPlacementError::overflow("grid named-area column line overflowed")
            })?;
            areas.insert(
                name.clone(),
                GridNamedArea { name, row_start, row_end, column_start, column_end },
            );
        }
        Ok(Self { cells, areas })
    }

    /// Compatibility spelling for [`Self::new`].
    ///
    /// # Errors
    ///
    /// Returns the same validation error as [`Self::new`].
    pub fn from_template<R, I, S>(rows: R) -> Result<Self, GridPlacementError>
    where
        R: IntoIterator<Item = I>,
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        Self::new(rows)
    }

    /// Return the retained token rows.
    #[must_use]
    pub fn rows(&self) -> &[Vec<String>] {
        &self.cells
    }

    /// Return the number of template rows.
    #[must_use]
    pub fn row_count(&self) -> usize {
        self.cells.len()
    }

    /// Return the number of template columns.
    #[must_use]
    pub fn column_count(&self) -> usize {
        self.cells.first().map_or(0, Vec::len)
    }

    /// Return a validated named area by name.
    #[must_use]
    pub fn area(&self, name: &str) -> Option<&GridNamedArea> {
        self.areas.get(name)
    }

    /// Return all validated areas in lexicographic name order.
    pub fn areas(&self) -> impl Iterator<Item = &GridNamedArea> {
        self.areas.values()
    }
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

impl GridPlacementLimits {
    /// Construct and validate placement limits.
    ///
    /// # Errors
    ///
    /// Returns an error when one supplied bound is outside the supported
    /// placement limits.
    pub fn new(
        max_items: usize,
        max_implicit_tracks: usize,
        max_dimension: u32,
    ) -> Result<Self, GridPlacementError> {
        let limits = Self { max_items, max_implicit_tracks, max_dimension };
        limits.validate()?;
        Ok(limits)
    }

    /// Validate placement limits without doing placement work.
    ///
    /// # Errors
    ///
    /// Returns an error when one configured bound is outside the supported
    /// placement limits.
    pub fn validate(self) -> Result<(), GridPlacementError> {
        if self.max_items == 0 || self.max_items > MAX_GRID_PLACEMENT_ITEMS {
            return Err(GridPlacementError::limit(format!(
                "grid placement item limit must be in 1..={MAX_GRID_PLACEMENT_ITEMS}"
            )));
        }
        if self.max_implicit_tracks > MAX_GRID_IMPLICIT_TRACKS {
            return Err(GridPlacementError::limit(format!(
                "grid implicit-track limit exceeds maximum {MAX_GRID_IMPLICIT_TRACKS}"
            )));
        }
        if self.max_dimension == 0 || self.max_dimension > MAX_LAYOUT_DIMENSION {
            return Err(GridPlacementError::limit(format!(
                "grid placement dimension limit must be in 1..={MAX_LAYOUT_DIMENSION}"
            )));
        }
        Ok(())
    }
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
    fn invalid(message: impl Into<String>) -> Self {
        Self { kind: GridPlacementErrorKind::InvalidInput, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self { kind: GridPlacementErrorKind::LimitExceeded, message: message.into() }
    }

    fn overflow(message: impl Into<String>) -> Self {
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
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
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
    boxes: Vec<GridPlacementBox>,
    rows: Vec<GridTrackBox>,
    columns: Vec<GridTrackBox>,
    implicit_tracks: usize,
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
    limits: GridPlacementLimits,
}

impl GridPlacementPlanner {
    /// Construct a planner with canonical bounds.
    #[must_use]
    pub const fn new() -> Self {
        Self {
            limits: GridPlacementLimits {
                max_items: MAX_GRID_PLACEMENT_ITEMS,
                max_implicit_tracks: MAX_GRID_IMPLICIT_TRACKS,
                max_dimension: MAX_LAYOUT_DIMENSION,
            },
        }
    }

    /// Construct a planner with caller-owned bounds.
    #[must_use]
    pub const fn with_limits(limits: GridPlacementLimits) -> Self {
        Self { limits }
    }

    /// Return the bounds used by this planner.
    #[must_use]
    pub const fn limits(self) -> GridPlacementLimits {
        self.limits
    }

    /// Place items against already-resolved row and column tracks.
    ///
    /// Definite items are reserved before any automatic scan.  The returned
    /// boxes remain in source order.  Implicit tracks are one-cell tracks and
    /// are added only as needed, subject to the configured bound.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid lines/spans, duplicate identities,
    /// collisions, unknown or malformed areas, out-of-range definite lines,
    /// or bounded implicit-track/coordinate failures.
    pub fn plan<'a, A>(
        &self,
        rows: &GridPlan,
        columns: &GridPlan,
        items: &[GridPlacementItem],
        flow: GridAutoFlow,
        named_areas: A,
    ) -> Result<GridPlacementPlan, GridPlacementError>
    where
        A: GridNamedAreasInput<'a>,
    {
        self.limits.validate()?;
        validate_tracks(rows, "row", self.limits.max_dimension)?;
        validate_tracks(columns, "column", self.limits.max_dimension)?;
        if items.len() > self.limits.max_items {
            return Err(GridPlacementError::limit(format!(
                "grid placement item list exceeds maximum {} items",
                self.limits.max_items
            )));
        }
        let named_areas = named_areas.into_named_areas();
        if let Some(areas) = named_areas {
            if areas.row_count() > rows.tracks().len()
                || areas.column_count() > columns.tracks().len()
            {
                return Err(GridPlacementError::invalid(
                    "grid named-area template is outside resolved grid tracks",
                ));
            }
        }

        let mut state = PlacementState::new(rows, columns, self.limits.max_dimension)?;
        let mut seen = BTreeSet::new();
        let mut specs = Vec::with_capacity(items.len());
        for item in items {
            validate_item(item, &mut seen)?;
            specs.push(resolve_item(item, named_areas, state.rows.len(), state.columns.len())?);
        }

        let mut positions = vec![None; items.len()];
        // Reserve both-axis definite placements first.  This makes source
        // order independent of whether an explicit item appears later.
        for index in 0..items.len() {
            if specs[index].is_fully_definite() {
                let position = place_definite(&mut state, specs[index], self.limits)?;
                positions[index] = Some(position);
            }
        }

        let mut cursor = ScanCursor::default();
        // Auto-placement's first pass is only for items definite on the major
        // flow axis.  Each major track owns its sparse cursor; a later item in
        // another row/column must not inherit that cursor.
        let mut major_cursors = BTreeMap::new();
        for index in 0..items.len() {
            if !specs[index].is_fully_definite() && specs[index].major_is_definite(flow) {
                let position = place_major_definite(
                    &mut state,
                    specs[index],
                    flow,
                    &mut major_cursors,
                    self.limits,
                )?;
                positions[index] = Some(position);
            }
        }
        // All remaining items, including all-auto, span-only, and
        // minor-axis-definite items, use one ordinary source-order cursor.
        for index in 0..items.len() {
            if positions[index].is_none() {
                let position =
                    place_auto(&mut state, specs[index], flow, &mut cursor, self.limits)?;
                positions[index] = Some(position);
            }
        }

        let mut boxes = Vec::with_capacity(items.len());
        for (item, position) in items.iter().zip(positions) {
            let position = position.ok_or_else(|| {
                GridPlacementError::invalid("grid placement did not produce an item box")
            })?;
            let rect = state.rect(position)?;
            boxes.push(GridPlacementBox {
                id: item.id,
                row_start: u32::try_from(position.row_start)
                    .map_err(|_| GridPlacementError::overflow("grid row index overflowed"))?,
                row_end: u32::try_from(position.row_end)
                    .map_err(|_| GridPlacementError::overflow("grid row index overflowed"))?,
                column_start: u32::try_from(position.column_start)
                    .map_err(|_| GridPlacementError::overflow("grid column index overflowed"))?,
                column_end: u32::try_from(position.column_end)
                    .map_err(|_| GridPlacementError::overflow("grid column index overflowed"))?,
                rect,
            });
        }
        Ok(GridPlacementPlan {
            boxes,
            rows: state.rows,
            columns: state.columns,
            implicit_tracks: state.implicit_tracks,
        })
    }

    /// Place items without named areas.
    ///
    /// # Errors
    ///
    /// Returns the same validation or placement error as [`Self::plan`].
    pub fn plan_without_areas(
        &self,
        rows: &GridPlan,
        columns: &GridPlan,
        items: &[GridPlacementItem],
        flow: GridAutoFlow,
    ) -> Result<GridPlacementPlan, GridPlacementError> {
        self.plan(rows, columns, items, flow, None::<&GridNamedAreas>)
    }

    /// Alias for [`Self::plan`].
    ///
    /// # Errors
    ///
    /// Returns the same validation or placement error as [`Self::plan`].
    pub fn solve<'a, A>(
        &self,
        rows: &GridPlan,
        columns: &GridPlan,
        items: &[GridPlacementItem],
        flow: GridAutoFlow,
        named_areas: A,
    ) -> Result<GridPlacementPlan, GridPlacementError>
    where
        A: GridNamedAreasInput<'a>,
    {
        self.plan(rows, columns, items, flow, named_areas)
    }
}

impl Default for GridPlacementPlanner {
    fn default() -> Self {
        Self::new()
    }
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

/// Resolve grid placement with canonical bounds.
///
/// # Errors
///
/// Returns a placement error when the supplied tracks, items, or named areas
/// are invalid or exceed a configured bound.
pub fn plan_grid_placement<'a, A>(
    rows: &GridPlan,
    columns: &GridPlan,
    items: &[GridPlacementItem],
    flow: GridAutoFlow,
    named_areas: A,
) -> Result<GridPlacementPlan, GridPlacementError>
where
    A: GridNamedAreasInput<'a>,
{
    GridPlacementPlanner::new().plan(rows, columns, items, flow, named_areas)
}

/// Compatibility spelling for [`plan_grid_placement`].
///
/// # Errors
///
/// Returns a placement error when the supplied tracks or items are invalid.
pub fn plan_grid_placements(
    rows: &GridPlan,
    columns: &GridPlan,
    items: &[GridPlacementItem],
    flow: GridAutoFlow,
) -> Result<GridPlacementPlan, GridPlacementError> {
    GridPlacementPlanner::new().plan_without_areas(rows, columns, items, flow)
}

#[derive(Clone, Copy, Debug)]
struct AxisSpec {
    start: Option<usize>,
    end: Option<usize>,
    span: usize,
    start_fixed: bool,
    end_fixed: bool,
}

impl AxisSpec {
    const fn auto(span: usize) -> Self {
        Self { start: None, end: None, span, start_fixed: false, end_fixed: false }
    }

    const fn definite(
        start: usize,
        end: usize,
        span: usize,
        start_fixed: bool,
        end_fixed: bool,
    ) -> Self {
        Self { start: Some(start), end: Some(end), span, start_fixed, end_fixed }
    }

    const fn is_definite(self) -> bool {
        self.start.is_some() && self.end.is_some()
    }
}

#[derive(Clone, Copy, Debug)]
struct ItemSpec {
    row: AxisSpec,
    column: AxisSpec,
}

impl ItemSpec {
    const fn is_fully_definite(self) -> bool {
        self.row.is_definite() && self.column.is_definite()
    }

    const fn major_is_definite(self, flow: GridAutoFlow) -> bool {
        if flow.is_row() { self.row.is_definite() } else { self.column.is_definite() }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Position {
    row_start: usize,
    row_end: usize,
    column_start: usize,
    column_end: usize,
}

#[derive(Clone, Copy, Debug, Default)]
struct ScanCursor {
    row: usize,
    column: usize,
}

struct PlacementState {
    rows: Vec<GridTrackBox>,
    columns: Vec<GridTrackBox>,
    row_gap: u32,
    column_gap: u32,
    max_dimension: u32,
    occupied: Vec<bool>,
    implicit_tracks: usize,
}

impl PlacementState {
    fn new(
        rows: &GridPlan,
        columns: &GridPlan,
        max_dimension: u32,
    ) -> Result<Self, GridPlacementError> {
        let row_count = rows.tracks().len();
        let column_count = columns.tracks().len();
        let cells = row_count.checked_mul(column_count).ok_or_else(|| {
            GridPlacementError::overflow("grid placement occupancy size overflowed")
        })?;
        Ok(Self {
            rows: rows.tracks().to_vec(),
            columns: columns.tracks().to_vec(),
            row_gap: rows.gap(),
            column_gap: columns.gap(),
            max_dimension,
            occupied: vec![false; cells],
            implicit_tracks: 0,
        })
    }

    fn index(&self, row: usize, column: usize) -> Result<usize, GridPlacementError> {
        row.checked_mul(self.columns.len())
            .and_then(|value| value.checked_add(column))
            .ok_or_else(|| GridPlacementError::overflow("grid placement cell index overflowed"))
    }

    fn is_free(&self, position: Position) -> Result<bool, GridPlacementError> {
        for row in position.row_start..position.row_end {
            for column in position.column_start..position.column_end {
                let index = self.index(row, column)?;
                if self.occupied[index] {
                    return Ok(false);
                }
            }
        }
        Ok(true)
    }

    fn reserve(&mut self, position: Position) -> Result<(), GridPlacementError> {
        if !self.is_free(position)? {
            return Err(GridPlacementError::invalid("grid placements overlap"));
        }
        for row in position.row_start..position.row_end {
            for column in position.column_start..position.column_end {
                let index = self.index(row, column)?;
                self.occupied[index] = true;
            }
        }
        Ok(())
    }

    fn add_row(&mut self, limits: GridPlacementLimits) -> Result<(), GridPlacementError> {
        self.admit_implicit(limits)?;
        if self.rows.len() >= MAX_GRID_PLACEMENT_TRACKS {
            return Err(GridPlacementError::limit(format!(
                "grid row tracks exceed maximum {MAX_GRID_PLACEMENT_TRACKS}"
            )));
        }
        let previous = self.rows.last().copied().ok_or_else(|| {
            GridPlacementError::invalid("grid placement requires at least one row track")
        })?;
        let start = previous
            .end
            .checked_add(self.row_gap)
            .ok_or_else(|| GridPlacementError::overflow("grid implicit row edge overflowed"))?;
        let end = start
            .checked_add(1)
            .ok_or_else(|| GridPlacementError::overflow("grid implicit row edge overflowed"))?;
        if end > self.max_dimension {
            return Err(GridPlacementError::limit(
                "grid implicit row exceeds placement dimension bound",
            ));
        }
        self.rows.push(GridTrackBox { start, end, size: 1 });
        let new_cells = self.columns.len();
        self.occupied.extend(std::iter::repeat_n(false, new_cells));
        Ok(())
    }

    fn add_column(&mut self, limits: GridPlacementLimits) -> Result<(), GridPlacementError> {
        self.admit_implicit(limits)?;
        if self.columns.len() >= MAX_GRID_PLACEMENT_TRACKS {
            return Err(GridPlacementError::limit(format!(
                "grid column tracks exceed maximum {MAX_GRID_PLACEMENT_TRACKS}"
            )));
        }
        let previous = self.columns.last().copied().ok_or_else(|| {
            GridPlacementError::invalid("grid placement requires at least one column track")
        })?;
        let start = previous
            .end
            .checked_add(self.column_gap)
            .ok_or_else(|| GridPlacementError::overflow("grid implicit column edge overflowed"))?;
        let end = start
            .checked_add(1)
            .ok_or_else(|| GridPlacementError::overflow("grid implicit column edge overflowed"))?;
        if end > self.max_dimension {
            return Err(GridPlacementError::limit(
                "grid implicit column exceeds placement dimension bound",
            ));
        }
        self.columns.push(GridTrackBox { start, end, size: 1 });
        let old_columns = self.columns.len() - 1;
        let mut next = Vec::with_capacity(self.rows.len().saturating_mul(self.columns.len()));
        for row in 0..self.rows.len() {
            let start = row.checked_mul(old_columns).ok_or_else(|| {
                GridPlacementError::overflow("grid placement occupancy size overflowed")
            })?;
            let end = start.checked_add(old_columns).ok_or_else(|| {
                GridPlacementError::overflow("grid placement occupancy size overflowed")
            })?;
            next.extend_from_slice(&self.occupied[start..end]);
            next.push(false);
        }
        self.occupied = next;
        Ok(())
    }

    fn admit_implicit(&mut self, limits: GridPlacementLimits) -> Result<(), GridPlacementError> {
        if self.implicit_tracks >= limits.max_implicit_tracks {
            return Err(GridPlacementError::limit(format!(
                "grid implicit tracks exceed maximum {}",
                limits.max_implicit_tracks
            )));
        }
        self.implicit_tracks = self
            .implicit_tracks
            .checked_add(1)
            .ok_or_else(|| GridPlacementError::overflow("grid implicit-track count overflowed"))?;
        Ok(())
    }

    fn rect(&self, position: Position) -> Result<LayoutRect, GridPlacementError> {
        let first_column = self.columns.get(position.column_start).ok_or_else(|| {
            GridPlacementError::invalid("grid placement column range is outside tracks")
        })?;
        let last_column =
            self.columns.get(position.column_end.saturating_sub(1)).ok_or_else(|| {
                GridPlacementError::invalid("grid placement column range is outside tracks")
            })?;
        let first_row = self.rows.get(position.row_start).ok_or_else(|| {
            GridPlacementError::invalid("grid placement row range is outside tracks")
        })?;
        let last_row = self.rows.get(position.row_end.saturating_sub(1)).ok_or_else(|| {
            GridPlacementError::invalid("grid placement row range is outside tracks")
        })?;
        let width = last_column
            .end
            .checked_sub(first_column.start)
            .ok_or_else(|| GridPlacementError::overflow("grid placement width underflowed"))?;
        let height = last_row
            .end
            .checked_sub(first_row.start)
            .ok_or_else(|| GridPlacementError::overflow("grid placement height underflowed"))?;
        if width > self.max_dimension || height > self.max_dimension {
            return Err(GridPlacementError::limit(
                "grid placement rectangle exceeds dimension bound",
            ));
        }
        Ok(LayoutRect {
            x: i32::try_from(first_column.start).map_err(|_| {
                GridPlacementError::overflow("grid placement x coordinate overflowed")
            })?,
            y: i32::try_from(first_row.start).map_err(|_| {
                GridPlacementError::overflow("grid placement y coordinate overflowed")
            })?,
            width,
            height,
        })
    }
}

fn validate_tracks(
    plan: &GridPlan,
    axis: &str,
    max_dimension: u32,
) -> Result<(), GridPlacementError> {
    if plan.tracks().is_empty() {
        return Err(GridPlacementError::invalid(format!(
            "grid {axis} track plan must not be empty"
        )));
    }
    if plan.tracks().len() > MAX_GRID_PLACEMENT_TRACKS {
        return Err(GridPlacementError::limit(format!(
            "grid {axis} track plan exceeds maximum {MAX_GRID_PLACEMENT_TRACKS} tracks"
        )));
    }
    if plan.gap() > max_dimension {
        return Err(GridPlacementError::limit(format!(
            "grid {axis} gap exceeds maximum {max_dimension}"
        )));
    }
    for track in plan.tracks() {
        if track.start > track.end || track.end - track.start != track.size {
            return Err(GridPlacementError::invalid(format!(
                "grid {axis} track box is not edge-conserving"
            )));
        }
        if track.end > max_dimension {
            return Err(GridPlacementError::limit(format!(
                "grid {axis} track extent exceeds maximum {max_dimension}"
            )));
        }
    }
    Ok(())
}

fn validate_item(
    item: &GridPlacementItem,
    seen: &mut BTreeSet<u64>,
) -> Result<(), GridPlacementError> {
    if item.id == 0 {
        return Err(GridPlacementError::invalid("grid placement source IDs must be non-zero"));
    }
    if !seen.insert(item.id) {
        return Err(GridPlacementError::invalid("grid placement source IDs must be unique"));
    }
    Ok(())
}

fn resolve_item(
    item: &GridPlacementItem,
    named_areas: Option<&GridNamedAreas>,
    row_count: usize,
    column_count: usize,
) -> Result<ItemSpec, GridPlacementError> {
    if let Some(name) = &item.area {
        if item.row_start != GridPlacementLine::Auto
            || item.row_end != GridPlacementLine::Auto
            || item.column_start != GridPlacementLine::Auto
            || item.column_end != GridPlacementLine::Auto
        {
            return Err(GridPlacementError::invalid(
                "grid named-area placement cannot also specify lines",
            ));
        }
        let area = named_areas.and_then(|areas| areas.area(name)).ok_or_else(|| {
            GridPlacementError::invalid(format!("unknown grid named area {name:?}"))
        })?;
        let row = AxisSpec::definite(
            usize::try_from(area.row_start - 1)
                .map_err(|_| GridPlacementError::overflow("grid named-area row overflowed"))?,
            usize::try_from(area.row_end - 1)
                .map_err(|_| GridPlacementError::overflow("grid named-area row overflowed"))?,
            usize::try_from(area.row_span())
                .map_err(|_| GridPlacementError::overflow("grid named-area span overflowed"))?,
            true,
            true,
        );
        let column = AxisSpec::definite(
            usize::try_from(area.column_start - 1)
                .map_err(|_| GridPlacementError::overflow("grid named-area column overflowed"))?,
            usize::try_from(area.column_end - 1)
                .map_err(|_| GridPlacementError::overflow("grid named-area column overflowed"))?,
            usize::try_from(area.column_span())
                .map_err(|_| GridPlacementError::overflow("grid named-area span overflowed"))?,
            true,
            true,
        );
        validate_axis_range(row, row_count, "row")?;
        validate_axis_range(column, column_count, "column")?;
        return Ok(ItemSpec { row, column });
    }
    Ok(ItemSpec {
        row: resolve_axis(item.row_start, item.row_end, row_count, "row")?,
        column: resolve_axis(item.column_start, item.column_end, column_count, "column")?,
    })
}

fn resolve_axis(
    start: GridPlacementLine,
    end: GridPlacementLine,
    track_count: usize,
    axis: &str,
) -> Result<AxisSpec, GridPlacementError> {
    let parse_span = |value| -> Result<usize, GridPlacementError> {
        let GridPlacementLine::Span(span) = value else {
            return Err(GridPlacementError::invalid("grid placement expected a span"));
        };
        if span == 0 {
            return Err(GridPlacementError::invalid("grid placement spans must be positive"));
        }
        let span = usize::try_from(span)
            .map_err(|_| GridPlacementError::overflow("grid placement span overflowed"))?;
        if span > MAX_GRID_PLACEMENT_SPAN {
            return Err(GridPlacementError::limit(format!(
                "grid placement span exceeds maximum {MAX_GRID_PLACEMENT_SPAN}"
            )));
        }
        Ok(span)
    };
    let parse_line = |value| -> Result<usize, GridPlacementError> {
        let GridPlacementLine::Line(line) = value else {
            return Err(GridPlacementError::invalid("grid placement expected a line"));
        };
        if line == 0 {
            return Err(GridPlacementError::invalid("grid placement lines are 1-based"));
        }
        let line = usize::try_from(line)
            .map_err(|_| GridPlacementError::overflow("grid placement line overflowed"))?;
        if line > track_count.saturating_add(1) {
            return Err(GridPlacementError::invalid(format!(
                "grid placement {axis} line is outside resolved tracks"
            )));
        }
        Ok(line - 1)
    };

    let spec = match (start, end) {
        (GridPlacementLine::Auto, GridPlacementLine::Auto) => AxisSpec::auto(1),
        (GridPlacementLine::Line(line), GridPlacementLine::Line(end)) => {
            let start = parse_line(GridPlacementLine::Line(line))?;
            let end = parse_line(GridPlacementLine::Line(end))?;
            AxisSpec::definite(start, end, end.saturating_sub(start), true, true)
        }
        (GridPlacementLine::Line(line), GridPlacementLine::Span(span)) => {
            let start = parse_line(GridPlacementLine::Line(line))?;
            let span = parse_span(GridPlacementLine::Span(span))?;
            AxisSpec::definite(start, start.saturating_add(span), span, true, false)
        }
        (GridPlacementLine::Span(span), GridPlacementLine::Line(line)) => {
            let end = parse_line(GridPlacementLine::Line(line))?;
            let span = parse_span(GridPlacementLine::Span(span))?;
            let start = end.checked_sub(span).ok_or_else(|| {
                GridPlacementError::invalid(format!(
                    "grid placement {axis} span starts before line one"
                ))
            })?;
            AxisSpec::definite(start, end, span, true, true)
        }
        (GridPlacementLine::Line(line), GridPlacementLine::Auto) => {
            let start = parse_line(GridPlacementLine::Line(line))?;
            AxisSpec::definite(start, start.saturating_add(1), 1, true, false)
        }
        (GridPlacementLine::Auto, GridPlacementLine::Line(line)) => {
            let end = parse_line(GridPlacementLine::Line(line))?;
            let start = end.checked_sub(1).ok_or_else(|| {
                GridPlacementError::invalid(format!(
                    "grid placement {axis} line is before line one"
                ))
            })?;
            AxisSpec::definite(start, end, 1, false, true)
        }
        (GridPlacementLine::Auto, GridPlacementLine::Span(span))
        | (GridPlacementLine::Span(span), GridPlacementLine::Auto) => {
            AxisSpec::auto(parse_span(GridPlacementLine::Span(span))?)
        }
        (GridPlacementLine::Span(_), GridPlacementLine::Span(_)) => {
            return Err(GridPlacementError::invalid(
                "grid placement cannot resolve two span-only lines",
            ));
        }
    };
    if spec.is_definite() {
        validate_axis_range(spec, track_count, axis)?;
    }
    Ok(spec)
}

fn validate_axis_range(
    axis: AxisSpec,
    track_count: usize,
    name: &str,
) -> Result<(), GridPlacementError> {
    let (Some(start), Some(end)) = (axis.start, axis.end) else {
        return Ok(());
    };
    if start >= end {
        return Err(GridPlacementError::invalid(format!(
            "grid placement {name} range must have positive size"
        )));
    }
    if axis.start_fixed && start > track_count {
        return Err(GridPlacementError::invalid(format!(
            "grid placement {name} line is outside resolved tracks"
        )));
    }
    if axis.end_fixed && end > track_count {
        return Err(GridPlacementError::invalid(format!(
            "grid placement {name} line is outside resolved tracks"
        )));
    }
    if !axis.start_fixed && start > track_count {
        return Err(GridPlacementError::invalid(format!(
            "grid placement {name} span is outside resolved tracks"
        )));
    }
    Ok(())
}

fn place_definite(
    state: &mut PlacementState,
    spec: ItemSpec,
    limits: GridPlacementLimits,
) -> Result<Position, GridPlacementError> {
    ensure_span_capacity(state, spec, limits)?;
    let position = Position {
        row_start: spec
            .row
            .start
            .ok_or_else(|| GridPlacementError::invalid("missing row start"))?,
        row_end: spec.row.end.ok_or_else(|| GridPlacementError::invalid("missing row end"))?,
        column_start: spec
            .column
            .start
            .ok_or_else(|| GridPlacementError::invalid("missing column start"))?,
        column_end: spec
            .column
            .end
            .ok_or_else(|| GridPlacementError::invalid("missing column end"))?,
    };
    state.reserve(position)?;
    Ok(position)
}

fn place_auto(
    state: &mut PlacementState,
    spec: ItemSpec,
    flow: GridAutoFlow,
    cursor: &mut ScanCursor,
    limits: GridPlacementLimits,
) -> Result<Position, GridPlacementError> {
    ensure_span_capacity(state, spec, limits)?;
    loop {
        let row_start = spec.row.start;
        let column_start = spec.column.start;
        let row_span = spec.row.span;
        let column_span = spec.column.span;
        let row_limit = state.rows.len().checked_sub(row_span).ok_or_else(|| {
            GridPlacementError::invalid("grid row span is outside available tracks")
        })?;
        let column_limit = state.columns.len().checked_sub(column_span).ok_or_else(|| {
            GridPlacementError::invalid("grid column span is outside available tracks")
        })?;
        let mut found = None;
        if flow.is_row() {
            for row in 0..=row_limit {
                for column in 0..=column_limit {
                    if row_start.is_some_and(|value| value != row)
                        || column_start.is_some_and(|value| value != column)
                    {
                        continue;
                    }
                    if !flow.is_dense() && before_cursor(flow, row, column, *cursor) {
                        continue;
                    }
                    let position = Position {
                        row_start: row,
                        row_end: row + row_span,
                        column_start: column,
                        column_end: column + column_span,
                    };
                    if state.is_free(position)? {
                        found = Some(position);
                        break;
                    }
                }
                if found.is_some() {
                    break;
                }
            }
        } else {
            for column in 0..=column_limit {
                for row in 0..=row_limit {
                    if row_start.is_some_and(|value| value != row)
                        || column_start.is_some_and(|value| value != column)
                    {
                        continue;
                    }
                    if !flow.is_dense() && before_cursor(flow, row, column, *cursor) {
                        continue;
                    }
                    let position = Position {
                        row_start: row,
                        row_end: row + row_span,
                        column_start: column,
                        column_end: column + column_span,
                    };
                    if state.is_free(position)? {
                        found = Some(position);
                        break;
                    }
                }
                if found.is_some() {
                    break;
                }
            }
        }
        if let Some(position) = found {
            state.reserve(position)?;
            if !flow.is_dense() {
                advance_cursor(cursor, flow, position);
            }
            return Ok(position);
        }
        if flow.is_row() {
            if spec.row.start.is_none() {
                state.add_row(limits)?;
            } else if spec.column.start.is_none() {
                state.add_column(limits)?;
            } else {
                return Err(GridPlacementError::invalid("grid placement has no auto axis"));
            }
        } else if spec.column.start.is_none() {
            state.add_column(limits)?;
        } else if spec.row.start.is_none() {
            state.add_row(limits)?;
        } else {
            return Err(GridPlacementError::invalid("grid placement has no auto axis"));
        }
    }
}

fn place_major_definite(
    state: &mut PlacementState,
    spec: ItemSpec,
    flow: GridAutoFlow,
    cursors: &mut BTreeMap<usize, usize>,
    limits: GridPlacementLimits,
) -> Result<Position, GridPlacementError> {
    let major = if flow.is_row() { spec.row.start } else { spec.column.start };
    let major = major
        .ok_or_else(|| GridPlacementError::invalid("grid major-axis placement is not definite"))?;
    let minor = cursors.get(&major).copied().unwrap_or_default();
    let mut cursor = if flow.is_row() {
        ScanCursor { row: major, column: minor }
    } else {
        ScanCursor { row: minor, column: major }
    };
    let position = place_auto(state, spec, flow, &mut cursor, limits)?;
    if !flow.is_dense() {
        let next_minor = if flow.is_row() { cursor.column } else { cursor.row };
        cursors.insert(major, next_minor);
    }
    Ok(position)
}

fn ensure_span_capacity(
    state: &mut PlacementState,
    spec: ItemSpec,
    limits: GridPlacementLimits,
) -> Result<(), GridPlacementError> {
    if let Some(end) = spec.row.end {
        if end > state.rows.len() {
            if spec.row.end_fixed {
                return Err(GridPlacementError::invalid(
                    "grid placement row end is outside resolved tracks",
                ));
            }
            while state.rows.len() < end {
                state.add_row(limits)?;
            }
        }
    } else if spec.row.start.is_none() {
        while state.rows.len() < spec.row.span {
            state.add_row(limits)?;
        }
    }
    if let Some(end) = spec.column.end {
        if end > state.columns.len() {
            if spec.column.end_fixed {
                return Err(GridPlacementError::invalid(
                    "grid placement column end is outside resolved tracks",
                ));
            }
            while state.columns.len() < end {
                state.add_column(limits)?;
            }
        }
    } else if spec.column.start.is_none() {
        while state.columns.len() < spec.column.span {
            state.add_column(limits)?;
        }
    }
    Ok(())
}

fn before_cursor(flow: GridAutoFlow, row: usize, column: usize, cursor: ScanCursor) -> bool {
    if flow.is_row() {
        (row, column) < (cursor.row, cursor.column)
    } else {
        (column, row) < (cursor.column, cursor.row)
    }
}

fn advance_cursor(cursor: &mut ScanCursor, flow: GridAutoFlow, position: Position) {
    if flow.is_row() {
        cursor.row = position.row_start;
        cursor.column = position.column_end;
    } else {
        cursor.row = position.row_end;
        cursor.column = position.column_start;
    }
}
