use std::collections::{BTreeMap, BTreeSet};

use crate::{GridPlan, MAX_LAYOUT_DIMENSION};

use super::{
    model::{
        GridAutoFlow, GridNamedAreas, GridNamedAreasInput, GridPlacementBox, GridPlacementError,
        GridPlacementItem, GridPlacementLimits, GridPlacementPlan, GridPlacementPlanner, ItemSpec,
        MAX_GRID_IMPLICIT_TRACKS, MAX_GRID_PLACEMENT_ITEMS, Position, ScanCursor,
    },
    tracks::PlacementState,
    validation::{resolve_item, validate_item, validate_tracks},
};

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
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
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
