//! Where the runs of a text sit in the pixels of its box.

use sytui_engine_core::SaturatingFrom;

use super::Run;
use crate::layout_mapping::proportional_request;
use crate::retained_render::OffGrid;
use crate::retained_render::transform::inherited_scale;
use crate::{EngineState, InlineFragment, LayoutPlacement, NativeTextAnchor, TextAlign, TextFrame};

/// How the glyphs of a text fill the cells of its frame.
#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum Face {
    /// Each run takes the width its glyphs were shaped to.
    Shaped,
    /// A run takes the cells of its characters.
    Cells,
    /// Each character is centred in its own cells.
    PerCell,
}

/// The grid the runs of one text are seated on.
pub(super) struct RunGrid<'a> {
    pub(super) node: &'a crate::node::RetainedNode,
    pub(super) anchor: &'a NativeTextAnchor,
    pub(super) placement: &'a LayoutPlacement,
    pub(super) frame: &'a TextFrame,
    pub(super) parts: Option<&'a [InlineFragment]>,
    /// See [`run_overhang`].
    pub(super) overhang: i64,
    pub(super) layout_cell: (i64, i64),
    /// The cell a column and a row of the frame stand for: larger than a layout cell when a
    /// display size is drawn a glyph a cell.
    pub(super) cell: (i64, i64),
    pub(super) scale: (f32, f32),
    pub(super) face: Face,
    /// The text's placement as it was solved; `None` where that is cells.
    pub(super) solved: Option<OffGrid<'a>>,
}

/// Where one run goes, in device pixels.
pub(super) struct RunSeat {
    /// The left edge of its first cell.
    pub(super) left: i64,
    pub(super) top: i64,
    /// How far right of `left` its glyphs start.
    pub(super) inset: i64,
    /// The width its glyphs may take.
    pub(super) room: f32,
    /// How far the run is drawn from the cells that stand for it.
    pub(super) off: (i64, i64),
}

impl RunGrid<'_> {
    pub(super) fn across(&self, value: i64) -> i64 {
        i64::saturating_from((f32::saturating_from(value) * self.scale.0).round())
    }

    pub(super) fn down(&self, value: i64) -> i64 {
        i64::saturating_from((f32::saturating_from(value) * self.scale.1).round())
    }

    /// Seat `run`, whose glyphs are `wide` pixels wide.
    pub(super) fn seat(&self, run: &Run, wide: f32) -> RunSeat {
        let bounds = self.anchor.bounds;
        let column = i64::try_from(run.column).unwrap_or(0) * self.cell.0;
        let row = i64::try_from(run.row).unwrap_or(0);
        let (part_x, top) = self.part_origin(run).unwrap_or((0, row * self.cell.1));
        // The frame counts columns from the first cell of the content. A shaped line is told from
        // there where it starts; cells begin where the content does.
        let (start_x, start_y) = self.start();
        let back = if self.face == Face::Shaped { start_x } else { 0 };
        let left = i64::from(bounds.x) + self.overhang + self.across(part_x + column - back);
        let solved_top = self.solved_top(run).unwrap_or(top);
        let off = (self.across(start_x - back), self.down(start_y + solved_top - top));
        let top = i64::from(bounds.y) + self.down(solved_top);
        let cells = f32::saturating_from(run.width) * f32::saturating_from(self.cell.0);
        let room = cells * self.scale.0;
        let (inset, room) = match (self.face, self.parts) {
            (Face::PerCell, _) => (i64::saturating_from(((room - wide) / 2.0).round()), wide),
            (Face::Cells, _) => (0, room),
            // Drawn whole where the line puts it, past its box by what rounding left.
            (Face::Shaped, Some(parts)) => {
                (self.across(lead_pixels(self.part_at(parts, run), self.cell.0)), wide)
            }
            (Face::Shaped, None) if self.solved.is_some() => self.solved_inset(run, wide, left),
            // Its box is its shaped width, not a cell per character.
            (Face::Shaped, None) => {
                let free = i64::from(bounds.x) + i64::from(bounds.width) - left;
                let inset = aligned_inset(self.node, self.anchor, wide, (self.frame, run))
                    .map_or(0, |px| px - self.across(column));
                (inset, f32::saturating_from(free))
            }
        };
        RunSeat { left, top, inset, room, off }
    }

    fn start(&self) -> (i64, i64) {
        self.solved
            .map_or((0, 0), |solved| solved.start(self.placement.content_rect, self.layout_cell))
    }

    /// Pixels from the top of the content to the part of a shared line that `run` is.
    fn solved_top(&self, run: &Run) -> Option<i64> {
        let index = if self.cell == self.layout_cell {
            self.part_index(self.parts?, run)?
        } else {
            run.row
        };
        self.solved?.part_top(index, self.layout_cell.1)
    }

    /// How far from `left` the glyphs of a line in an exact box start, and the width they may
    /// take: the line begins at the box or is aligned in it, whatever cells it is seated on.
    fn solved_inset(&self, run: &Run, wide: f32, left: i64) -> (i64, f32) {
        let bounds = self.anchor.bounds;
        let width = f32::saturating_from(bounds.width);
        let share = align_share(self.node);
        let place = place_in_row(self.frame, run);
        let starts_box = share.is_none() && place.first;
        if !(place.lone || starts_box) {
            let end = i64::from(bounds.x) + i64::from(bounds.width);
            return (0, f32::saturating_from(end - left));
        }
        let slack = (width - wide).max(0.0) * share.unwrap_or(0.0);
        let inset = i64::from(bounds.x) + i64::saturating_from(slack.round()) - left;
        // Rounding the edges of a box can take a pixel off the width its line was solved in.
        (inset, if wide <= width + 1.0 { wide } else { width })
    }

    /// Where the part `run` is starts in the content of its text, in layout pixels, when the frame
    /// has a row for each part.
    fn part_origin(&self, run: &Run) -> Option<(i64, i64)> {
        if self.cell == self.layout_cell {
            return None;
        }
        let part = self.parts?.get(run.row)?;
        let edge = self.placement.content_rect.x.abs_diff(self.placement.rect.x);
        let across = i64::from((part.x + part.inset).saturating_sub(edge));
        let above = self.placement.content_rect.y.abs_diff(self.placement.rect.y);
        let down = i64::from(part.y.saturating_sub(above));
        Some((across * self.layout_cell.0, down * self.layout_cell.1))
    }

    /// Whether `run` is a left-to-right phrase of a right-to-left line.
    pub(super) fn is_phrase(&self, run: &Run) -> bool {
        self.parts.and_then(|parts| self.part_at(parts, run)).is_some_and(|part| part.ltr)
    }

    /// Whether a part of the text starts at `row` and `column` of its content.
    pub(super) fn starts_part(&self, (row, column): (usize, usize)) -> bool {
        let Some(parts) = self.parts.filter(|parts| parts.len() > 1) else { return false };
        let content = (self.placement.content_rect, self.placement.rect);
        let above = content.0.y.abs_diff(content.1.y);
        let edge = content.0.x.abs_diff(content.1.x);
        parts.iter().any(|part| {
            usize::try_from(part.y.saturating_sub(above)) == Ok(row)
                && usize::try_from((part.x + part.inset).saturating_sub(edge)) == Ok(column)
        })
    }

    /// The part `run`, in the rows and columns of the text's content, is in: a line cut after a box
    /// has a second part of the text before the box.
    fn part_at<'a>(&self, parts: &'a [InlineFragment], run: &Run) -> Option<&'a InlineFragment> {
        parts.get(self.part_index(parts, run)?)
    }

    fn part_index(&self, parts: &[InlineFragment], run: &Run) -> Option<usize> {
        let content = (self.placement.content_rect, self.placement.rect);
        let row = u32::try_from(run.row).ok()? + content.0.y.abs_diff(content.1.y);
        let column = u32::try_from(run.column).ok()? + content.0.x.abs_diff(content.1.x);
        parts
            .iter()
            .enumerate()
            .filter(|(_, part)| {
                (part.y..part.y + part.height).contains(&row) && part.x + part.inset <= column
            })
            .max_by_key(|(_, part)| part.x + part.inset)
            .map(|(index, _)| index)
    }
}

/// Pixels a line of `wide` sits in from the start of its anchor's box when the node centres or
/// end-aligns it. The box holds whole cells, so layout seats an aligned line to the cell; the
/// line's own width is not whole cells, and the slack is what alignment splits. Only the sole run
/// of a row is aligned: any other run is drawn where layout seated it.
fn aligned_inset(
    node: &crate::node::RetainedNode,
    anchor: &NativeTextAnchor,
    wide: f32,
    (frame, run): (&TextFrame, &Run),
) -> Option<i64> {
    let slack = f32::saturating_from(anchor.bounds.width) - wide;
    (place_in_row(frame, run).lone && slack > 0.0).then_some(())?;
    Some(i64::saturating_from((slack * align_share(node)?).round()))
}

struct PlaceInRow {
    /// The row has no other run.
    lone: bool,
    first: bool,
}

fn place_in_row(frame: &TextFrame, run: &Run) -> PlaceInRow {
    // `runs` joins the touching spans of a row, so the row holds one run when its spans touch.
    let mut row: Vec<_> = frame.spans().iter().filter(|span| span.row() == run.row).collect();
    row.sort_by_key(|span| span.column());
    PlaceInRow {
        lone: row.windows(2).all(|pair| pair[0].column() + pair[0].width() == pair[1].column()),
        first: row.first().is_some_and(|span| span.column() == run.column),
    }
}

/// The share of its slack a line sits in from the left of its box: half for centred text, all of
/// it for text at the right; `None` for text at the left, which keeps the cell grid.
pub(super) fn align_share(node: &crate::node::RetainedNode) -> Option<f32> {
    match node.text_side() {
        TextAlign::Center => Some(0.5),
        TextAlign::End => Some(1.0),
        TextAlign::Start => None,
    }
}

/// Device pixels the anchor of text on shared lines reaches past each side of its box: where a line
/// rounded the box's edges the ink runs up to a cell outside them. Zero for any other text.
pub(in crate::retained_render) fn run_overhang(
    state: &EngineState,
    node: &crate::node::RetainedNode,
    parts: Option<&[InlineFragment]>,
    cell_width: u32,
) -> i32 {
    if parts.is_none() || proportional_request(node, state.foreground_known()).is_none() {
        return 0;
    }
    let (scale_x, _) = inherited_scale(state, node);
    i32::saturating_from((f32::saturating_from(cell_width) * scale_x).round())
}

/// Device pixels from its first cell that text on a shared line starts, given the lead of its part
/// in 64ths of a cell.
fn lead_pixels(part: Option<&InlineFragment>, cell_width: i64) -> i64 {
    part.map_or(0, |part| {
        i64::saturating_from(
            (f32::saturating_from(part.lead) / 64.0 * f32::saturating_from(cell_width)).round(),
        )
    })
}
