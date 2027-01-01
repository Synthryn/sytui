//! Selectable text that something painted later lies over. It has no cells, and a copy of the
//! rows it is in still holds it, so the screen remembers where it was.

use super::{CellRole, ScreenBuffer, ScreenGlyph};
use crate::CompositeFrame;

/// Maximum UTF-8 bytes of covered text one screen keeps. Text covered after that is not kept.
pub const MAX_COVERED_TEXT_BYTES: usize = 65_536;

/// One selectable grapheme that later paint took a cell of.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CoveredGlyph {
    row: usize,
    column: usize,
    glyph: ScreenGlyph,
    paint_order: u64,
    cover: Option<u64>,
}

impl CoveredGlyph {
    /// Return the row the grapheme was in.
    #[must_use]
    pub const fn row(&self) -> usize {
        self.row
    }

    /// Return the first column the grapheme was in.
    #[must_use]
    pub const fn column(&self) -> usize {
        self.column
    }

    /// Return the grapheme.
    #[must_use]
    pub const fn glyph(&self) -> &ScreenGlyph {
        &self.glyph
    }

    /// Return the paint order of the surface that covers the grapheme.
    #[must_use]
    pub const fn paint_order(&self) -> u64 {
        self.paint_order
    }

    /// Return the retained node that covers the grapheme, if known.
    #[must_use]
    pub const fn cover(&self) -> Option<u64> {
        self.cover
    }
}

impl ScreenBuffer {
    /// Return the selectable graphemes that lie under something painted later, in the order they
    /// were covered. A wide one is here once, also when only part of it was covered.
    #[must_use]
    pub fn covered(&self) -> &[CoveredGlyph] {
        &self.storage.covered
    }

    /// Keep the selectable graphemes in `width` cells from `row`, `column`, which the surface of
    /// `paint_order` is about to paint over.
    pub(crate) fn cover(&mut self, (row, column): (usize, usize), width: usize, paint_order: u64) {
        let end = column.saturating_add(width);
        let mut next = column;
        while next < end {
            let Some(cell) = self.cell(row, next) else { return };
            let head = match cell.role() {
                CellRole::Continuation { head_column } => head_column,
                CellRole::Head | CellRole::Empty => next,
            };
            next += 1;
            if !cell.selectable() || self.storage.covered.len() >= self.cell_count() {
                continue;
            }
            let Some(glyph) = cell.glyph_id().and_then(|id| self.glyph(id)) else { continue };
            let bytes = self.storage.covered_bytes.saturating_add(glyph.text().len());
            if bytes > MAX_COVERED_TEXT_BYTES {
                continue;
            }
            next = next.max(head.saturating_add(glyph.width()));
            let glyph = ScreenGlyph { references: 0, ..glyph.clone() };
            self.storage.covered_bytes = bytes;
            self.storage.covered.push(CoveredGlyph {
                row,
                column: head,
                glyph,
                paint_order,
                cover: None,
            });
        }
    }

    /// The memory the covered graphemes take.
    pub(super) fn covered_memory_bytes(&self) -> usize {
        self.storage
            .covered
            .capacity()
            .saturating_mul(size_of::<CoveredGlyph>())
            .saturating_add(self.storage.covered_bytes)
    }
}

impl CompositeFrame {
    /// Name the retained node behind the paint order of every surface that covers text.
    pub fn name_covers(&mut self, node_of: impl Fn(u64) -> Option<u64>) {
        if self.screen.covered().is_empty() {
            return;
        }
        for covered in &mut self.screen.storage.covered {
            covered.cover = node_of(covered.paint_order);
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::{
        CompositeClip, CompositeFrame, LayoutRect, PaintSurface, TextFrame, TextStyle, VisualLayer,
        compose, default_unicode_profile,
    };
    use sytui_engine_text::{TextLayoutOptions, TextRun, TextRunBuffer};

    const COLUMNS: usize = 8;

    fn frame(value: &str, selectable: bool) -> TextFrame {
        let run =
            TextRun::new(value, TextStyle::default()).expect("run").with_selectable(selectable);
        TextRunBuffer::new(&[run], default_unicode_profile())
            .expect("text buffer")
            .layout(COLUMNS, TextLayoutOptions::default())
            .expect("text frame")
    }

    fn page(value: &str, selectable: bool) -> PaintSurface {
        PaintSurface::new(frame(value, selectable), VisualLayer::Content, 1)
    }

    /// A box that shows no text, as wide as `width` from `x` in the first row.
    fn cover(x: i32, width: u32) -> PaintSurface {
        PaintSurface::new(frame(" ", false), VisualLayer::Popover, 7)
            .with_clip(CompositeClip::new(7, 0, 1, 1))
            .with_background(LayoutRect { x, y: 0, width, height: 1 }, TextStyle::new(1))
            .with_background_clip(CompositeClip::new(x, 0, width, 1))
    }

    fn composed(surfaces: &[PaintSurface]) -> CompositeFrame {
        compose(COLUMNS, 1, surfaces).expect("composed")
    }

    fn covered(frame: &CompositeFrame) -> Vec<(usize, &str)> {
        let glyphs = frame.screen().covered().iter();
        glyphs.map(|glyph| (glyph.column(), glyph.glyph().text())).collect()
    }

    #[test]
    fn text_under_a_later_box_is_kept_with_its_place() {
        let frame = composed(&[page("abcd", true), cover(1, 2)]);
        assert_eq!(covered(&frame), [(1, "b"), (2, "c")]);
        assert_eq!(frame.screen().text_at(0, 1), None, "the box still hides it");
    }

    #[test]
    fn text_under_later_text_is_kept() {
        let over = PaintSurface::new(frame("XY", true), VisualLayer::Popover, 7);
        assert_eq!(covered(&composed(&[page("abcd", true), over])), [(0, "a"), (1, "b")]);
    }

    #[test]
    fn a_wide_grapheme_cut_by_the_edge_of_the_box_is_kept_whole_and_once() {
        for (x, width) in [(0, 2), (2, 1), (1, 2)] {
            let frame = composed(&[page("a界b", true), cover(x, width)]);
            let wide = covered(&frame).into_iter().filter(|(_, text)| *text == "界");
            assert_eq!(wide.collect::<Vec<_>>(), [(1, "界")], "a box {width} wide at {x}");
        }
    }

    #[test]
    fn text_that_cannot_be_selected_or_was_clipped_away_is_not_kept() {
        assert_eq!(
            covered(&composed(&[page("abcd", false), cover(0, 4)])),
            [] as [(usize, &str); 0]
        );
        let clipped = page("abcd", true).with_clip(CompositeClip::new(0, 0, 2, 1));
        assert_eq!(covered(&composed(&[clipped, cover(0, 4)])), [(0, "a"), (1, "b")]);
    }

    #[test]
    fn a_cover_is_named_by_its_paint_order() {
        let mut frame = composed(&[page("ab", true), cover(0, 1)]);
        frame.name_covers(|order| (order == 7).then_some(41));
        assert_eq!(frame.screen().covered()[0].cover(), Some(41));
    }
}
