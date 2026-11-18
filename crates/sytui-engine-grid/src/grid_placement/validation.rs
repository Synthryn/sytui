use std::collections::{BTreeMap, BTreeSet};

use crate::{GridPlan, MAX_LAYOUT_DIMENSION};

use super::model::{
    AxisSpec, GridNamedArea, GridNamedAreas, GridPlacementError, GridPlacementItem,
    GridPlacementLimits, GridPlacementLine, ItemSpec, MAX_GRID_IMPLICIT_TRACKS,
    MAX_GRID_NAMED_AREA_TOKEN_BYTES, MAX_GRID_NAMED_AREA_TOTAL_BYTES, MAX_GRID_NAMED_AREAS,
    MAX_GRID_PLACEMENT_ITEMS, MAX_GRID_PLACEMENT_SPAN, MAX_GRID_PLACEMENT_TRACKS,
};

fn collect_named_area_rows<R, I, S>(rows: R) -> Result<Vec<Vec<String>>, GridPlacementError>
where
    R: IntoIterator<Item = I>,
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut cells: Vec<Vec<S>> = Vec::new();
    let mut structural_error = None;
    for row in rows {
        let mut iterator = row.into_iter();
        let (lower, upper) = iterator.size_hint();
        if lower > MAX_GRID_PLACEMENT_TRACKS
            || upper.is_some_and(|count| count > MAX_GRID_PLACEMENT_TRACKS)
        {
            structural_error = Some(GridPlacementError::limit(format!(
                "grid named-area columns exceed maximum {MAX_GRID_PLACEMENT_TRACKS}"
            )));
            break;
        }
        let mut row = Vec::with_capacity(lower.min(MAX_GRID_PLACEMENT_TRACKS));
        let mut exhausted = false;
        for _ in 0..MAX_GRID_PLACEMENT_TRACKS {
            let Some(cell) = iterator.next() else {
                exhausted = true;
                break;
            };
            row.push(cell);
        }
        // An unknown upper bound needs one probe to distinguish exactly the
        // hard limit from an excess cell. The probe is never retained.
        if !exhausted && !matches!(iterator.size_hint().1, Some(0)) && iterator.next().is_some() {
            structural_error = Some(GridPlacementError::limit(format!(
                "grid named-area columns exceed maximum {MAX_GRID_PLACEMENT_TRACKS}"
            )));
            cells.push(row);
            break;
        }
        if row.is_empty() {
            structural_error =
                Some(GridPlacementError::invalid("grid named-area rows must not be empty"));
            cells.push(row);
            break;
        }
        if let Some(width) = cells.first().map(Vec::len) {
            if row.len() != width {
                structural_error = Some(GridPlacementError::invalid(
                    "grid named-area template must be rectangular",
                ));
                cells.push(row);
                break;
            }
        }
        cells.push(row);
        if cells.len() > MAX_GRID_PLACEMENT_TRACKS {
            structural_error = Some(GridPlacementError::limit(format!(
                "grid named-area rows exceed maximum {MAX_GRID_PLACEMENT_TRACKS}"
            )));
            break;
        }
    }

    let mut total_bytes = 0_usize;
    let mut names: Vec<Vec<&str>> = Vec::with_capacity(cells.len());
    for row in &cells {
        let mut names_row = Vec::with_capacity(row.len());
        for cell in row {
            let name = cell.as_ref();
            if name.is_empty() {
                return Err(GridPlacementError::invalid("grid named-area names must not be empty"));
            }
            if name.len() > MAX_GRID_NAMED_AREA_TOKEN_BYTES {
                return Err(GridPlacementError::limit(format!(
                    "grid named-area token exceeds maximum {MAX_GRID_NAMED_AREA_TOKEN_BYTES} bytes"
                )));
            }
            total_bytes = total_bytes
                .checked_add(name.len())
                .filter(|bytes| *bytes <= MAX_GRID_NAMED_AREA_TOTAL_BYTES)
                .ok_or_else(|| {
                    GridPlacementError::limit(format!(
                        "grid named-area tokens exceed maximum {MAX_GRID_NAMED_AREA_TOTAL_BYTES} bytes"
                    ))
                })?;
            names_row.push(name);
        }
        names.push(names_row);
    }
    if let Some(error) = structural_error {
        return Err(error);
    }
    Ok(names.into_iter().map(|row| row.into_iter().map(str::to_owned).collect()).collect())
}

impl GridNamedAreas {
    /// Validate and retain a named-area matrix.
    ///
    /// Rows must be non-empty and rectangular.  `.` denotes an empty cell;
    /// every other token must form one complete rectangle. Dimensions and
    /// UTF-8 token bytes are bounded before names are cloned into the retained
    /// matrix; area count is bounded during shape validation.
    ///
    /// # Errors
    ///
    /// Returns an error for an empty/ragged matrix, invalid names, a
    /// non-rectangular name, or a bounded dimension/count violation.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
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
pub(super) fn validate_tracks(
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

pub(super) fn validate_item(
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

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn resolve_item(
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

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn resolve_axis(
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::GridPlacementErrorKind;
    use std::cell::Cell;

    struct ChangingName<'a> {
        calls: &'a Cell<usize>,
        first: &'a str,
        later: &'a str,
    }

    impl AsRef<str> for ChangingName<'_> {
        fn as_ref(&self) -> &str {
            let call = self.calls.get();
            self.calls.set(call + 1);
            if call == 0 { self.first } else { self.later }
        }
    }

    #[test]
    fn grid_placement_rejects_oversized_borrowed_named_area_tokens() {
        let name = "x".repeat(MAX_GRID_NAMED_AREA_TOKEN_BYTES + 1);
        let error = GridNamedAreas::new([[name.as_str()]]).err();

        assert_eq!(error.map(|error| error.kind()), Some(GridPlacementErrorKind::LimitExceeded));
    }

    #[test]
    fn grid_placement_rejects_aggregate_borrowed_named_area_bytes() {
        let cells = MAX_GRID_PLACEMENT_TRACKS * MAX_GRID_PLACEMENT_TRACKS;
        let name_bytes = (MAX_GRID_NAMED_AREA_TOTAL_BYTES / cells) + 1;
        let name = "x".repeat(name_bytes);
        let row = vec![name.as_str(); MAX_GRID_PLACEMENT_TRACKS];
        let rows = vec![row; MAX_GRID_PLACEMENT_TRACKS];
        let error = GridNamedAreas::new(rows).err();

        assert_eq!(error.map(|error| error.kind()), Some(GridPlacementErrorKind::LimitExceeded));
    }

    #[test]
    fn grid_placement_keeps_a_full_64_by_64_named_area_template() {
        let cells = MAX_GRID_PLACEMENT_TRACKS * MAX_GRID_PLACEMENT_TRACKS;
        let name_bytes = MAX_GRID_NAMED_AREA_TOTAL_BYTES / cells;
        let name = "x".repeat(name_bytes);
        let row = vec![name.as_str(); MAX_GRID_PLACEMENT_TRACKS];
        let rows = vec![row; MAX_GRID_PLACEMENT_TRACKS];
        let areas = GridNamedAreas::new(rows);

        assert_eq!(areas.map(|areas| (areas.row_count(), areas.column_count())), Ok((64, 64)));
    }

    #[test]
    fn grid_placement_clones_the_exact_named_area_bytes_it_admits() {
        let calls = Cell::new(0);
        let later = "x".repeat(MAX_GRID_NAMED_AREA_TOKEN_BYTES + 1);
        let name = ChangingName { calls: &calls, first: "main", later: &later };
        let areas = GridNamedAreas::new([[name]]).map(|areas| areas.rows()[0][0].clone());

        assert_eq!(areas, Ok(String::from("main")));
        assert_eq!(calls.get(), 1);
    }
}
