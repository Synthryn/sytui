//! Text readability in sixteen colors, settled while the authored background is still known.

use sytui_engine_text::TextStyle;

use super::{
    AnsiColor, ansi_rgb, color::draws_shapes, color::readable_entry, compact::compact_style,
    compact::with_foreground, nearest_ansi16,
};
use crate::{CellRole, CompositeFrame};

impl CompositeFrame {
    /// Sixteen colors round a background before the encoder sees it, so the pair it compares is no
    /// longer the authored one. `behind` gives the authored color of a cell's background; text
    /// whose own color would no longer read on the entry drawn there takes one that does.
    pub fn keep_text_readable(&mut self, behind: impl Fn(usize, usize) -> Option<(u8, u8, u8)>) {
        for row in 0..self.screen.rows() {
            for column in 0..self.screen.columns() {
                let Some(cell) = self.screen.cell(row, column) else { continue };
                if cell.role() != CellRole::Head
                    || self
                        .screen
                        .text_at(row, column)
                        .is_none_or(|text| text.trim().is_empty() || draws_shapes(text))
                {
                    continue;
                }
                let Some(style) = restyled(cell.style(), behind(row, column)) else { continue };
                let mut next = column;
                while self.screen.cell(row, next).is_some_and(|cell| {
                    next == column
                        || matches!(cell.role(), CellRole::Continuation { head_column } if head_column == column)
                }) {
                    if self.screen.set_style_at(row, next, style).is_err() {
                        break;
                    }
                    next += 1;
                }
            }
        }
    }
}

/// `style` with a readable text color, where the cell shows the entry `behind` rounds to.
fn restyled(style: TextStyle, behind: Option<(u8, u8, u8)>) -> Option<TextStyle> {
    let behind = behind?;
    let shown = compact_style(style.id())?;
    if shown.conceal
        || shown.reverse
        || shown.background != AnsiColor::Ansi16(nearest_ansi16(behind))
    {
        return None;
    }
    let entry = readable_entry(ansi_rgb(shown.foreground)?, behind)?;
    Some(with_foreground(style, entry))
}
