//! Bounded, deterministic diffs between retained native screens.

use std::fmt;

use sytui_engine_text::CursorShape;

use crate::{
    AnsiColor, CellRole, GlyphId, ScreenBuffer, ScreenBufferError, TextStyle, scroll::ScrollShift,
};

/// Maximum number of operations admitted in one frame diff.
pub const MAX_FRAME_DIFF_OPERATIONS: usize = crate::MAX_SCREEN_CELLS.saturating_mul(2);

/// A materialized glyph patch carried by one diff operation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpanPatch {
    /// Stable grapheme identity.
    pub glyph_id: GlyphId,
    /// Display-ready grapheme text, stored once per changed span.
    pub text: Box<str>,
    /// Number of occupied cells.
    pub width: usize,
    /// Style identity.
    pub style: TextStyle,
    /// Selection metadata.
    pub selected: bool,
    /// Cursor metadata.
    pub cursor: bool,
}

/// One atomic replacement of a complete grapheme span.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpanReplacement {
    /// Row containing the span head.
    pub row: usize,
    /// Column containing the span head.
    pub column: usize,
    /// Width occupied by the old span, or zero when the destination was empty.
    pub old_width: usize,
    /// New span, or `None` when the destination is cleared.
    pub new: Option<SpanPatch>,
}

/// One contiguous run of empty cells repainted with a retained style.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleSpanReplacement {
    /// Row containing the styled empty cells.
    pub row: usize,
    /// First styled column.
    pub column: usize,
    /// Number of contiguous cells to repaint.
    pub width: usize,
    /// New style identity, or the default style when clearing an old fill.
    pub style: TextStyle,
}

/// One ordered screen-diff operation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DiffOperation {
    /// Resize/reset the destination before applying replacements.
    Resize {
        /// New column count.
        columns: usize,
        /// New row count.
        rows: usize,
    },
    /// Replace one complete grapheme span.
    ReplaceSpan(SpanReplacement),
    /// Repaint one contiguous run of cells without manufacturing glyphs.
    ReplaceStyle(StyleSpanReplacement),
}

/// A deterministic screen diff.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FrameDiff {
    columns: usize,
    rows: usize,
    operations: Vec<DiffOperation>,
    cursor: Option<(usize, usize)>,
    hidden_cursor: Option<(usize, usize)>,
    cursor_was_visible: bool,
    caret_changed: bool,
    cursor_shape: CursorShape,
    cursor_color: Option<[u8; 3]>,
    previous_cursor_color: Option<[u8; 3]>,
    scroll: Option<ScrollShift>,
}

impl FrameDiff {
    pub(crate) fn no_op(columns: usize, rows: usize) -> Self {
        Self {
            columns,
            rows,
            operations: Vec::new(),
            cursor: None,
            hidden_cursor: None,
            cursor_was_visible: false,
            caret_changed: false,
            cursor_shape: CursorShape::Bar,
            cursor_color: None,
            previous_cursor_color: None,
            scroll: None,
        }
    }

    /// The rows the terminal moves before the operations are written.
    pub(crate) const fn scroll(&self) -> Option<ScrollShift> {
        self.scroll
    }

    /// Where the terminal cursor belongs once the frame is drawn: the caret cell, if any.
    #[must_use]
    pub const fn cursor(&self) -> Option<(usize, usize)> {
        self.cursor
    }

    /// Where the terminal cursor waits unseen while a picture draws the caret: input methods open
    /// their window there.
    #[must_use]
    pub const fn hidden_cursor(&self) -> Option<(usize, usize)> {
        self.hidden_cursor
    }

    /// Whether a frame without a caret says that the cursor is hidden: the previous one left it shown,
    /// or had it unseen on a caret.
    #[must_use]
    pub const fn cursor_was_visible(&self) -> bool {
        self.cursor_was_visible
    }

    /// The shape the caret asks the terminal cursor to take (`caret-shape`).
    #[must_use]
    pub const fn cursor_shape(&self) -> CursorShape {
        self.cursor_shape
    }

    /// The colour the caret asks the terminal cursor to take (`caret-color`), if any.
    #[must_use]
    pub const fn cursor_color(&self) -> Option<[u8; 3]> {
        self.cursor_color
    }

    /// The caret colour of the previous frame: the encoder resets or replaces it only when it differs.
    #[must_use]
    pub const fn previous_cursor_color(&self) -> Option<[u8; 3]> {
        self.previous_cursor_color
    }

    /// Whether the caret moved, appeared or went since the previous frame, which no cell patch
    /// shows when the cells under it did not change (a graphics frame, or a caret past the end of
    /// its text). The encoder must re-park the terminal cursor for such a frame.
    #[must_use]
    pub const fn caret_changed(&self) -> bool {
        self.caret_changed
    }

    /// Places the caret where the composed frame put it, which also covers a caret past the last
    /// cell of its text (no cell carries it there); `previous` is the previous frame's caret.
    #[must_use]
    pub fn with_caret(
        mut self,
        caret: Option<(usize, usize)>,
        previous: Option<(usize, usize)>,
    ) -> Self {
        self.cursor = caret;
        self.cursor_was_visible |= previous.is_some();
        self.caret_changed = caret != previous;
        self
    }

    /// Places the terminal cursor unseen at `caret`; `previous` is where the previous frame had it.
    #[must_use]
    pub fn with_hidden_caret(
        mut self,
        caret: Option<(usize, usize)>,
        previous: Option<(usize, usize)>,
    ) -> Self {
        self.hidden_cursor = caret;
        // Nothing else in the frame tells whoever places the cursor that this caret has gone.
        self.cursor_was_visible |= previous.is_some() && caret.is_none();
        self.caret_changed |= caret != previous;
        self
    }

    /// Marks the terminal cursor as possibly shown, so a frame without a caret hides it. A
    /// complete repaint has no previous frame to say whether the cursor was left visible (a
    /// write cut short ends with cleanup that shows it).
    #[must_use]
    pub const fn with_unknown_cursor(mut self) -> Self {
        self.cursor_was_visible = true;
        self
    }

    /// Records the caret shapes of this frame and the one before it, `None` where there is no caret.
    #[must_use]
    pub fn with_cursor_shapes(
        mut self,
        next: Option<CursorShape>,
        previous: Option<CursorShape>,
    ) -> Self {
        self.cursor_shape = next.unwrap_or(CursorShape::Bar);
        self.caret_changed |= next.is_some() && previous.is_some() && next != previous;
        self
    }

    /// Records the caret colours of this frame and the one before it; the diff itself only sees cells.
    #[must_use]
    pub const fn with_cursor_colors(
        mut self,
        next: Option<[u8; 3]>,
        previous: Option<[u8; 3]>,
    ) -> Self {
        self.cursor_color = next;
        self.previous_cursor_color = previous;
        self
    }

    /// Return the target screen dimensions.
    #[must_use]
    pub const fn dimensions(&self) -> (usize, usize) {
        (self.columns, self.rows)
    }

    /// Return ordered operations.
    #[must_use]
    pub fn operations(&self) -> &[DiffOperation] {
        &self.operations
    }

    /// Return whether applying this diff changes no cells.
    #[must_use]
    pub fn is_noop(&self) -> bool {
        self.operations.is_empty() && self.scroll.is_none()
    }

    /// Return the number of operations.
    #[must_use]
    pub fn operation_count(&self) -> usize {
        self.operations.len()
    }
}

/// Errors returned by bounded frame diffing.
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum FrameDiffError {
    /// A source screen is invalid or exceeds the native bounds.
    Screen(ScreenBufferError),
    /// The diff would exceed the native operation bound.
    OperationLimitExceeded {
        /// Operations the diff required.
        actual: usize,
        /// Operation bound.
        maximum: usize,
    },
}

impl fmt::Display for FrameDiffError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Screen(error) => error.fmt(f),
            Self::OperationLimitExceeded { actual, maximum } => {
                write!(f, "frame diff exceeds {maximum} operations (got {actual})")
            }
        }
    }
}

impl std::error::Error for FrameDiffError {}

impl From<ScreenBufferError> for FrameDiffError {
    fn from(error: ScreenBufferError) -> Self {
        Self::Screen(error)
    }
}

/// Like [`diff_screens`], but lets the terminal move a block of rows that only changed place.
/// The terminal must show `previous` over its whole screen, at the size of the frames, and have
/// left and right margins for `side_margins`.
pub(crate) fn diff_frames_scrolling(
    previous: Option<&ScreenBuffer>,
    next: &ScreenBuffer,
    side_margins: bool,
    recolored_selection: bool,
) -> Result<FrameDiff, FrameDiffError> {
    let shift = previous.and_then(|previous| {
        crate::scroll::detect_shift(previous, next, side_margins)
            .map(|shift| (previous.scrolled(shift), shift))
    });
    let Some((shown, shift)) = shift else {
        return diff_screens(previous, next, recolored_selection);
    };
    Ok(FrameDiff { scroll: Some(shift), ..diff_screens(Some(&shown), next, recolored_selection)? })
}

/// Compute a sparse, span-atomic diff from `previous` to `next`. A span that shows the same
/// text in the same style where it was is unchanged, whatever source it came from.
///
/// # Errors
///
/// Returns an error when the frame dimensions or span data are inconsistent.
pub fn diff_frames(
    previous: Option<&ScreenBuffer>,
    next: &ScreenBuffer,
) -> Result<FrameDiff, FrameDiffError> {
    diff_screens(previous, next, false)
}

/// [`diff_frames`], writing the selected spans again when `recolored_selection`: the cells hold
/// no selection colour, so a new pair changes none of them.
pub(crate) fn diff_screens(
    previous: Option<&ScreenBuffer>,
    next: &ScreenBuffer,
    recolored_selection: bool,
) -> Result<FrameDiff, FrameDiffError> {
    let (columns, rows) = (next.columns(), next.rows());
    let resized =
        previous.is_some_and(|screen| screen.columns() != columns || screen.rows() != rows);
    let mut operations = Vec::new();
    if resized {
        operations.push(DiffOperation::Resize { columns, rows });
    }

    // A resized screen is drawn afresh: nothing of the previous one is comparable.
    let kept = previous.filter(|_| !resized);
    let mut starts = Vec::new();
    if let Some(previous) = kept {
        collect_span_starts(previous, &mut starts);
    }
    collect_span_starts(next, &mut starts);
    starts.sort_unstable();
    starts.dedup();

    let mut shifted_wide_span = false;
    let mut next_cursor = None;
    // After a resize the terminal's cursor state is unknown, so a frame without a caret hides it.
    let mut cursor_was_visible = resized && previous.is_some();
    for (row, column) in starts {
        // Clear an old span before redrawing when its head crosses a continuation.
        let old_role = previous
            .filter(|_| !resized)
            .and_then(|screen| screen.cell(row, column))
            .map(crate::ScreenCell::role);
        let new_role = next.cell(row, column).map(crate::ScreenCell::role);
        shifted_wide_span |= matches!(
            (old_role, new_role),
            (Some(CellRole::Continuation { .. }), Some(CellRole::Head))
                | (Some(CellRole::Head), Some(CellRole::Continuation { .. }))
        );
        let old = kept.and_then(|screen| span_look(screen, row, column));
        let new = span_look(next, row, column);
        if new.is_some_and(|span| span.cursor) {
            next_cursor = Some((row, column));
        }
        cursor_was_visible |= old.is_some_and(|span| span.cursor);
        let repaint = recolored_selection && new.is_some_and(|span| span.selected);
        if !repaint && old == new {
            continue;
        }
        if previous
            .filter(|_| !resized)
            .is_some_and(|previous| same_blanks(previous, next, row, column, [old, new]))
        {
            continue;
        }
        // A cleared span that becomes a styled fill is repainted by the style run, so
        // clearing it first would only draw every cell twice.
        if let (Some(old), None) = (old, new)
            && !old.cursor
            && is_covered_by_style_fill(kept, next, row, column, old.width)
        {
            continue;
        }
        operations.push(DiffOperation::ReplaceSpan(SpanReplacement {
            row,
            column,
            old_width: old.map_or(0, |span| span.width),
            new: span_patch(next, row, column),
        }));
        if operations.len() > MAX_FRAME_DIFF_OPERATIONS {
            return Err(FrameDiffError::OperationLimitExceeded {
                actual: operations.len(),
                maximum: MAX_FRAME_DIFF_OPERATIONS,
            });
        }
    }

    collect_style_replacements(kept, next, &mut operations)?;
    let blocks = scaled_block_tails(next);
    if !blocks.is_empty() {
        operations = skip_scaled_blocks(operations, &blocks);
    }
    order_operations(&mut operations[usize::from(resized)..], shifted_wide_span);

    merge_adjacent_style_runs(&mut operations);
    Ok(FrameDiff {
        columns,
        rows,
        operations,
        cursor: next_cursor,
        hidden_cursor: None,
        cursor_was_visible,
        caret_changed: false,
        cursor_shape: CursorShape::Bar,
        cursor_color: None,
        previous_cursor_color: None,
        scroll: None,
    })
}

/// Row by row, left to right. Where a wide span moved by one cell, a row's clearing writes go
/// before its new spans and its fills after them.
fn order_operations(operations: &mut [DiffOperation], shifted_wide_span: bool) {
    operations.sort_by_key(|operation| match operation {
        DiffOperation::Resize { .. } => (0, 0, 0),
        DiffOperation::ReplaceSpan(replacement) if shifted_wide_span => {
            (replacement.row, usize::from(replacement.new.is_some()), replacement.column)
        }
        DiffOperation::ReplaceStyle(replacement) if shifted_wide_span => {
            (replacement.row, 2, replacement.column)
        }
        DiffOperation::ReplaceSpan(replacement) => (replacement.row, replacement.column, 0),
        DiffOperation::ReplaceStyle(replacement) => (replacement.row, replacement.column, 1),
    });
}

/// Whether the cells under the old and new span at `column` show the same blanks in both screens. A concealed glyph is
/// written as a blank, so changing, moving or clearing text that a pixel surface draws would
/// repaint what the terminal already shows.
fn same_blanks(
    previous: &ScreenBuffer,
    next: &ScreenBuffer,
    row: usize,
    column: usize,
    spans: [Option<SpanLook<'_>>; 2],
) -> bool {
    let width = spans.into_iter().flatten().map(|span| span.width).max().unwrap_or(1);
    let same = |mut cells: std::ops::Range<usize>| {
        cells.all(|cell| {
            blank_background(previous, row, cell)
                .is_some_and(|before| blank_background(next, row, cell) == Some(before))
        })
    };
    let (mut start, mut end) = (column, column.saturating_add(width));
    // Drawing a span clears every cell it covers, so spans that overlap are skipped together or not
    // at all: widen the range until no span crosses its edges.
    while same(start..end) {
        let (mut first, mut last) = (start, end);
        for (screen, cell) in [previous, next]
            .into_iter()
            .flat_map(|screen| [(screen, start), (screen, end.saturating_sub(1))])
        {
            let head = match screen.cell(row, cell).map(crate::ScreenCell::role) {
                Some(CellRole::Continuation { head_column }) => head_column,
                _ => cell,
            };
            let span = span_look(screen, row, head).map_or(1, |span| span.width);
            first = first.min(head);
            last = last.max(head.saturating_add(span));
        }
        if (first, last) == (start, end) {
            return true;
        }
        (start, end) = (first, last);
    }
    false
}

/// The background of a cell the terminal shows as blank: an empty cell or a concealed glyph.
fn blank_background(screen: &ScreenBuffer, row: usize, column: usize) -> Option<AnsiColor> {
    let cell = screen.cell(row, column)?;
    let head = match cell.role() {
        CellRole::Continuation { head_column } => screen.cell(row, head_column)?,
        CellRole::Head | CellRole::Empty => cell,
    };
    if head.cursor() || head.selected() {
        return None;
    }
    let (background, concealed) = crate::render::blank_look(cell.style())?;
    (concealed || cell.role() == CellRole::Empty).then_some(background)
}

/// Join style fills that touch on one row with one style; old glyph heads split them
/// while they were being collected.
fn merge_adjacent_style_runs(operations: &mut Vec<DiffOperation>) {
    let mut merged: Vec<DiffOperation> = Vec::with_capacity(operations.len());
    for operation in operations.drain(..) {
        if let (Some(DiffOperation::ReplaceStyle(last)), DiffOperation::ReplaceStyle(next)) =
            (merged.last_mut(), &operation)
            && last.row == next.row
            && last.style == next.style
            && last.column.saturating_add(last.width) == next.column
        {
            last.width = last.width.saturating_add(next.width);
            continue;
        }
        merged.push(operation);
    }
    *operations = merged;
}

fn collect_style_replacements(
    previous: Option<&ScreenBuffer>,
    next: &ScreenBuffer,
    operations: &mut Vec<DiffOperation>,
) -> Result<(), FrameDiffError> {
    for row in 0..next.rows() {
        let mut column = 0;
        while column < next.columns() {
            let Some(style) = changed_fill_style(previous, next, row, column) else {
                column = column.saturating_add(1);
                continue;
            };
            let start = column;
            column = column.saturating_add(1);
            while column < next.columns()
                && changed_fill_style(previous, next, row, column) == Some(style)
                && previous
                    .and_then(|screen| screen.cell(row, column))
                    .is_none_or(|cell| cell.role() != CellRole::Head)
            {
                column = column.saturating_add(1);
            }
            operations.push(DiffOperation::ReplaceStyle(StyleSpanReplacement {
                row,
                column: start,
                width: column.saturating_sub(start),
                style,
            }));
            if operations.len() > MAX_FRAME_DIFF_OPERATIONS {
                return Err(FrameDiffError::OperationLimitExceeded {
                    actual: operations.len(),
                    maximum: MAX_FRAME_DIFF_OPERATIONS,
                });
            }
        }
    }
    Ok(())
}

/// Whether `width` cells from `column` all become empty cells of one non-default style that
/// `collect_style_replacements` repaints.
fn is_covered_by_style_fill(
    previous: Option<&ScreenBuffer>,
    next: &ScreenBuffer,
    row: usize,
    column: usize,
    width: usize,
) -> bool {
    let Some(style) = changed_empty_style(previous, next, row, column) else { return false };
    (1..width).all(|offset| {
        changed_empty_style(previous, next, row, column.saturating_add(offset)) == Some(style)
    })
}

/// The style of a cell that a style run repaints: an empty cell, or a later cell of a concealed
/// glyph whose color differs from the one its span is written in.
fn changed_fill_style(
    previous: Option<&ScreenBuffer>,
    next: &ScreenBuffer,
    row: usize,
    column: usize,
) -> Option<TextStyle> {
    let cell = next.cell(row, column)?;
    let CellRole::Continuation { head_column } = cell.role() else {
        return changed_empty_style(previous, next, row, column);
    };
    let head = next.cell(row, head_column)?;
    let kept = previous.filter(|previous| {
        span_look(previous, row, head_column) == span_look(next, row, head_column)
    });
    // An unchanged span is not written again, so only this cell's own change repaints it.
    let shown = match kept {
        Some(previous) => previous.cell(row, column)?.style(),
        None => head.style(),
    };
    (shown != cell.style()).then_some(cell.style())
}

fn changed_empty_style(
    previous: Option<&ScreenBuffer>,
    next: &ScreenBuffer,
    row: usize,
    column: usize,
) -> Option<TextStyle> {
    let next = next.cell(row, column)?;
    if next.role() != CellRole::Empty {
        return None;
    }
    let previous = previous
        .and_then(|screen| screen.cell(row, column))
        .filter(|cell| cell.role() == CellRole::Empty)
        .map_or_else(TextStyle::default, crate::ScreenCell::style);
    (previous != next.style()).then_some(next.style())
}

/// The lower-row cells `(row, column, width)` each text-scaled glyph of `screen` covers: the
/// terminal draws the glyph over them, and anything written there would displace it.
fn scaled_block_tails(screen: &ScreenBuffer) -> Vec<(usize, usize, usize)> {
    let mut blocks = Vec::new();
    for row in 0..screen.rows().saturating_sub(1) {
        for column in 0..screen.columns() {
            let Some(cell) = screen.cell(row, column) else { continue };
            if cell.role() != CellRole::Head || crate::text_scale(cell.style()) < 2 {
                continue;
            }
            let mut width = 1;
            while matches!(
                screen.cell(row, column + width).map(crate::ScreenCell::role),
                Some(CellRole::Continuation { head_column }) if head_column == column
            ) {
                width += 1;
            }
            blocks.push((row + 1, column, width));
        }
    }
    blocks
}

/// Drop the operations that would write into a covered block tail, splitting style runs around it.
fn skip_scaled_blocks(
    operations: Vec<DiffOperation>,
    blocks: &[(usize, usize, usize)],
) -> Vec<DiffOperation> {
    let covered = |row: usize, column: usize| {
        blocks.iter().any(|&(r, c, w)| r == row && (c..c + w).contains(&column))
    };
    let mut kept = Vec::with_capacity(operations.len());
    for operation in operations {
        match operation {
            DiffOperation::ReplaceSpan(ref replacement)
                if covered(replacement.row, replacement.column) => {}
            DiffOperation::ReplaceStyle(run) => {
                let mut start = run.column;
                for column in run.column..=run.column + run.width {
                    if column == run.column + run.width || covered(run.row, column) {
                        if column > start {
                            kept.push(DiffOperation::ReplaceStyle(StyleSpanReplacement {
                                column: start,
                                width: column - start,
                                ..run
                            }));
                        }
                        start = column + 1;
                    }
                }
            }
            other => kept.push(other),
        }
    }
    kept
}

fn collect_span_starts(screen: &ScreenBuffer, starts: &mut Vec<(usize, usize)>) {
    for row in 0..screen.rows() {
        for column in 0..screen.columns() {
            let Some(cell) = screen.cell(row, column) else { continue };
            let Some(glyph_id) = cell.glyph_id() else { continue };
            let head_column = match cell.role() {
                CellRole::Head => column,
                CellRole::Continuation { head_column } => head_column,
                CellRole::Empty => continue,
            };
            if screen.glyph(glyph_id).is_some() {
                starts.push((row, head_column));
            }
        }
    }
}

/// What the terminal shows for one span.
#[derive(Clone, Copy, PartialEq)]
struct SpanLook<'screen> {
    text: &'screen str,
    width: usize,
    style: TextStyle,
    selected: bool,
    cursor: bool,
}

fn span_look(screen: &ScreenBuffer, row: usize, column: usize) -> Option<SpanLook<'_>> {
    let cell = screen.cell(row, column)?;
    // Continuations belong to a head at another column and cannot anchor a patch.
    if cell.role() != CellRole::Head {
        return None;
    }
    let glyph = screen.glyph(cell.glyph_id()?)?;
    Some(SpanLook {
        text: glyph.text(),
        width: glyph.width(),
        style: cell.style(),
        selected: cell.selected(),
        cursor: cell.cursor(),
    })
}

fn span_patch(screen: &ScreenBuffer, row: usize, column: usize) -> Option<SpanPatch> {
    let glyph_id = screen.cell(row, column)?.glyph_id()?;
    let span = span_look(screen, row, column)?;
    Some(SpanPatch {
        glyph_id,
        text: span.text.into(),
        width: span.width,
        style: span.style,
        selected: span.selected,
        cursor: span.cursor,
    })
}
