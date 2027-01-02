//! Where the runs of a text sit in the pixels of its box.

use sytui_engine_core::SaturatingFrom;

use super::{Run, cell_runs, runs};
use crate::layout_mapping::proportional_request;
use crate::retained_render::OffGrid;
use crate::retained_render::transform::inherited_scale;
use crate::{EngineState, InlineFragment, LayoutPlacement, NativeTextAnchor, TextAlign, TextFrame};
use sytui_protocol::PropertyValue;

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
    /// See [`part_starts`].
    pub(super) starts: Vec<(u32, u32, usize)>,
    /// See [`run_overhang`].
    pub(super) overhang: i64,
    pub(super) layout_cell: (i64, i64),
    /// The cell a column and a row of the frame stand for: larger than a layout cell when a
    /// display size is drawn a glyph a cell.
    pub(super) cell: (i64, i64),
    pub(super) scale: (f32, f32),
    pub(super) face: Face,
    /// See [`align_share`].
    pub(super) share: Option<f32>,
    /// The text's placement as it was solved; `None` where that is cells.
    pub(super) solved: Option<OffGrid>,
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
    /// The pieces of the text that are shaped one by one.
    pub(super) fn runs(&self) -> Vec<Run> {
        // Cells hold the marks of right-to-left text already mirrored, which shaping does itself.
        let mirrored = self.node.resolved_rtl && self.face != Face::Shaped;
        let source = self.node.text.as_deref().filter(|_| mirrored);
        if self.face == Face::PerCell {
            cell_runs(self.frame, source)
        } else {
            runs(self.frame, source, |start| self.starts_part(start))
        }
    }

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
        let shift = self.cells_shift(run);
        let left =
            i64::from(bounds.x) + self.overhang + self.across(part_x + column - back) + shift;
        let solved_top = self.solved_top(run).unwrap_or(top);
        let off = (self.across(start_x - back) + shift, self.down(start_y + solved_top - top));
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
                let glyphs = (wide, self.across(self.cell.0));
                let inset = self
                    .share
                    .and_then(|share| {
                        aligned_inset(self.node, share, self.anchor, glyphs, (self.frame, run))
                    })
                    .map_or(0, |px| px - self.across(column));
                (inset, f32::saturating_from(free))
            }
        };
        RunSeat { left, top, inset, room, off }
    }

    /// How far right of the cells that stand for it `run` goes when a glyph takes a cell: its part
    /// of a shared line starts between two cells, or the line is aligned in a box that does.
    fn cells_shift(&self, run: &Run) -> i64 {
        let solved = self.solved.as_ref().filter(|_| self.face != Face::Shaped);
        let Some(solved) = solved else { return 0 };
        let across = |cells: usize| i64::try_from(cells).unwrap_or(0) * self.cell.0;
        if let Some(parts) = self.parts {
            let exact = self.part_index(parts, run).and_then(|index| {
                let (part, edge) = (parts.get(index)?, self.in_box(0, 0)?.1);
                let column = i64::from(part.x + part.inset) - i64::from(edge);
                Some(solved.part_left(index, self.cell.0)? - column * self.cell.0)
            });
            return exact.filter(|_| self.cell == self.layout_cell).map_or(0, |px| self.across(px));
        }
        let Some(share) = self.share else { return 0 };
        let slack = i64::from(self.anchor.bounds.width) - self.across(across(run.width));
        if slack <= 0 || !place_in_row(self.frame, run).lone {
            return 0;
        }
        let inset = i64::saturating_from((f32::saturating_from(slack) * share).round());
        inset - self.across(across(run.column))
    }

    fn start(&self) -> (i64, i64) {
        self.solved
            .as_ref()
            .map_or((0, 0), |solved| solved.start(self.placement.content_rect, self.layout_cell))
    }

    /// Pixels from the top of the content to the part of a shared line that `run` is.
    fn solved_top(&self, run: &Run) -> Option<i64> {
        let index = if self.cell == self.layout_cell {
            self.part_index(self.parts?, run)?
        } else {
            run.row
        };
        self.solved.as_ref()?.part_top(index, self.layout_cell.1)
    }

    /// How far from `left` the glyphs of a line in an exact box start, and the width they may
    /// take: the line begins at the box or is aligned in it, whatever cells it is seated on.
    fn solved_inset(&self, run: &Run, wide: f32, left: i64) -> (i64, f32) {
        let bounds = self.anchor.bounds;
        let width = f32::saturating_from(bounds.width);
        let share = self.share;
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

    /// Whether `run` goes against the direction of its text.
    pub(super) fn is_phrase(&self, run: &Run) -> bool {
        self.parts.and_then(|parts| self.part_at(parts, run)).is_some_and(|part| part.turned)
    }

    /// Whether a part of the text starts at `row` and `column` of its content.
    fn starts_part(&self, (row, column): (usize, usize)) -> bool {
        self.starts.len() > 1
            && self.in_box(row, column).is_some_and(|at| {
                self.starts.binary_search_by(|(y, x, _)| (*y, *x).cmp(&at)).is_ok()
            })
    }

    /// The row and column in the box of the text of a `row` and `column` of its content.
    fn in_box(&self, row: usize, column: usize) -> Option<(u32, u32)> {
        let content = (self.placement.content_rect, self.placement.rect);
        Some((
            u32::try_from(row).ok()? + content.0.y.abs_diff(content.1.y),
            u32::try_from(column).ok()? + content.0.x.abs_diff(content.1.x),
        ))
    }

    /// The part `run`, in the rows and columns of the text's content, is in: a line cut after a box
    /// has a second part of the text before the box.
    fn part_at<'a>(&self, parts: &'a [InlineFragment], run: &Run) -> Option<&'a InlineFragment> {
        parts.get(self.part_index(parts, run)?)
    }

    fn part_index(&self, parts: &[InlineFragment], run: &Run) -> Option<usize> {
        let (row, column) = self.in_box(run.row, run.column)?;
        // The parts of one line all start on its first row.
        let through_row = self.starts.partition_point(|(y, ..)| *y <= row);
        let line = self.starts[..through_row].last()?.0;
        let before = self.starts.partition_point(|(y, x, _)| (*y, *x) <= (line, column));
        let (y, _, index) = self.starts[..before].last()?;
        let part = parts.get(*index)?;
        (*y == line && row < line + part.height).then_some(*index)
    }
}

/// The first row and column of each part's text, in that order, with the index of the part.
pub(super) fn part_starts(parts: Option<&[InlineFragment]>) -> Vec<(u32, u32, usize)> {
    let parts = parts.unwrap_or_default().iter().enumerate();
    let mut starts: Vec<_> =
        parts.map(|(index, part)| (part.y, part.x + part.inset, index)).collect();
    starts.sort_unstable();
    starts
}

/// Pixels a line of `wide` sits in from the start of its anchor's box when the node centres or
/// end-aligns it. The box holds whole cells, so layout seats an aligned line to the cell; the
/// line's own width is not whole cells, and the slack is what alignment splits. Only the sole run
/// of a row is aligned: any other run is drawn where layout seated it.
fn aligned_inset(
    node: &crate::node::RetainedNode,
    share: f32,
    anchor: &NativeTextAnchor,
    (wide, cell_width): (f32, i64),
    (frame, run): (&TextFrame, &Run),
) -> Option<i64> {
    let mut slack = f32::saturating_from(anchor.bounds.width) - wide;
    if node.text_side() == TextAlign::EndBeforeCaret {
        slack -= f32::saturating_from(cell_width);
    }
    (place_in_row(frame, run).lone && slack > 0.0).then_some(())?;
    Some(i64::saturating_from((slack * share).round()))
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
/// it for text at the right; `None` for text at the left, which keeps the cell grid. The only child
/// of a flex box that centres it is centred text too: its box is whole cells, wider than its letters.
pub(super) fn align_share(state: &EngineState, node: &crate::node::RetainedNode) -> Option<f32> {
    match node.text_side() {
        TextAlign::Center => Some(0.5),
        TextAlign::End | TextAlign::EndBeforeCaret => Some(1.0),
        TextAlign::Start => centred_alone(state, node).then_some(0.5),
    }
}

fn centred_alone(state: &EngineState, node: &crate::node::RetainedNode) -> bool {
    let Some(parent) = node.parent.and_then(|parent| state.nodes.get(&parent)) else {
        return false;
    };
    let says = |keys: &[&str], word: &str| {
        keys.iter().any(|key| {
            matches!(parent.styles.get(*key), Some(PropertyValue::Text(value)) if value.as_str().starts_with(word))
        })
    };
    let centring: &[&str] = if says(&["flex-direction", "flexDirection", "direction"], "column") {
        &["align-items", "alignItems", "align"]
    } else {
        &["justify-content", "justifyContent", "justify"]
    };
    parent.children.len() == 1 && says(centring, "center")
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
