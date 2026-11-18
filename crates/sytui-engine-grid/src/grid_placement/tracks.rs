use crate::{GridPlan, GridTrackBox, LayoutRect};

use super::model::{GridPlacementError, GridPlacementLimits, MAX_GRID_PLACEMENT_TRACKS, Position};

pub(super) struct PlacementState {
    pub(super) rows: Vec<GridTrackBox>,
    pub(super) columns: Vec<GridTrackBox>,
    row_gap: u32,
    column_gap: u32,
    max_dimension: u32,
    occupied: Vec<bool>,
    pub(super) implicit_tracks: usize,
}

impl PlacementState {
    pub(super) fn new(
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

    pub(super) fn is_free(&self, position: Position) -> Result<bool, GridPlacementError> {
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

    pub(super) fn reserve(&mut self, position: Position) -> Result<(), GridPlacementError> {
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

    pub(super) fn add_row(
        &mut self,
        limits: GridPlacementLimits,
    ) -> Result<(), GridPlacementError> {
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

    pub(super) fn add_column(
        &mut self,
        limits: GridPlacementLimits,
    ) -> Result<(), GridPlacementError> {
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

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn rect(&self, position: Position) -> Result<LayoutRect, GridPlacementError> {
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
