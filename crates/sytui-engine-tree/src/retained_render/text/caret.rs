//! Where the caret of a focused field stands in the pixels of its text.

use sytui_engine_core::SaturatingFrom;
use sytui_protocol::PropertyValue;

use super::lines::{SeatedLine, SeatedText};
use super::{Run, TextRaster};
use crate::retained_render::model::LengthScale;
use crate::retained_render::transform::device;
use crate::{CursorShape, FramePipelineError, NativeTextAnchor, PaintRect};

/// How wide the caret is in logical pixels, as Kitty's beam cursor is by default.
const CARET_WIDTH: f64 = 1.5;

/// How much of the letter under a block caret the block covers.
pub(in crate::retained_render) const BLOCK_ALPHA: u8 = 128;

/// The caret in device pixels.
pub(in crate::retained_render) struct Caret {
    pub(in crate::retained_render) bounds: PaintRect,
    pub(in crate::retained_render) color: [u8; 3],
    pub(in crate::retained_render) alpha: u8,
}

impl TextRaster<'_> {
    /// Whether `anchor` is the text of the field the caret is in.
    pub(in crate::retained_render) fn is_focused(&self, anchor: &NativeTextAnchor) -> bool {
        self.resolve(anchor).is_some_and(|(node, _)| {
            node.properties.get("inputFocused") == Some(&PropertyValue::Bool(true))
        })
    }

    /// The colour of the letters of `anchor`.
    pub(in crate::retained_render) fn letter_color(
        &self,
        anchor: &NativeTextAnchor,
    ) -> Option<[u8; 3]> {
        let (node, _) = self.resolve(anchor)?;
        let [red, green, blue, _] = super::text_paint(self.state, node).color;
        Some([red, green, blue])
    }

    /// The caret in the drawn text of `anchor`; `None` where the text shows none.
    pub(in crate::retained_render) fn caret(
        &mut self,
        anchor: &NativeTextAnchor,
    ) -> Result<Option<Caret>, FramePipelineError> {
        let text = self.seat_rows(anchor, |frame, mut runs| {
            let Some(cursor) = frame.cursor() else { return Vec::new() };
            runs.retain(|run| run.row == cursor.row());
            if runs.is_empty() {
                // A row without text still has the place where its first letter will stand.
                let (row, column) = (cursor.row(), cursor.column());
                runs.push(Run { row, column, width: 0, text: String::new() });
            }
            runs
        })?;
        let Some(text) = text else { return Ok(None) };
        let Some(cursor) = text.frame.cursor().filter(|cursor| cursor.visible()) else {
            return Ok(None);
        };
        let holds = |line: &&SeatedLine| {
            spans(&text, line).any(|(start, end, _)| (start..=end).contains(&cursor.offset()))
        };
        let Some(line) = text.lines.iter().find(holds).or_else(|| text.lines.first()) else {
            return Ok(None);
        };
        let scale = LengthScale::new(self.cell.height());
        let thickness = i64::from(device(scale.device(CARET_WIDTH))).max(1);
        let between = between_letters(&text, line, cursor.offset()).unwrap_or_else(|| {
            let columns = i64::try_from(cursor.column()).unwrap_or(0)
                - i64::try_from(line.run.column).unwrap_or(0);
            f32::saturating_from(line.left)
                + f32::saturating_from(columns * text.cell.0) * text.across
        });
        // A bar stands around the place between two letters, the other shapes on the next letter.
        let (place, width) = if cursor.shape() == CursorShape::Bar {
            (between - f32::saturating_from(thickness) / 2.0, thickness)
        } else {
            let across = letter_after(&text, line, cursor.offset())
                .map_or(f32::saturating_from(text.cell.0) * text.across, |next| next - between);
            (between + across.min(0.0), i64::saturating_from(across.abs().round()).max(1))
        };
        // Inside the box: its clip would cut the caret at the start of the text and at the end of
        // a full line.
        let (start, room) = (i64::from(anchor.bounds.x), i64::from(anchor.bounds.width));
        let left = i64::saturating_from(place.round()).min(start + room - width).max(start);
        let tall = text.box_height.max(1);
        let (top, height) = if cursor.shape() == CursorShape::Underline {
            (line.top + tall - thickness, thickness)
        } else {
            (line.top, tall)
        };
        let [red, green, blue, _] = text.paint.color;
        Ok(Some(Caret {
            bounds: PaintRect::new(
                i32::try_from(left).unwrap_or(i32::MAX),
                i32::try_from(top).unwrap_or(i32::MAX),
                u32::try_from(width).unwrap_or(1),
                u32::try_from(height).unwrap_or(1),
            ),
            color: cursor.color().unwrap_or([red, green, blue]),
            alpha: if cursor.shape() == CursorShape::Block { BLOCK_ALPHA } else { u8::MAX },
        }))
    }
}

/// The source range and the bytes of each part of `line`, in the cells of its frame.
fn spans<'a>(
    text: &'a SeatedText,
    line: &'a SeatedLine,
) -> impl Iterator<Item = (usize, usize, usize)> + 'a {
    let run = &line.run;
    let columns = run.column..run.column + run.width;
    text.frame
        .spans()
        .iter()
        .filter(move |span| span.row() == run.row && columns.contains(&span.column()))
        .map(|span| (span.source_range().0, span.source_range().1, span.text().len()))
}

/// The device pixel between the letters around the source byte `offset`; `None` where the letters
/// stand on cells, which tell it exactly.
fn between_letters(text: &SeatedText, line: &SeatedLine, offset: usize) -> Option<f32> {
    if !text.paint.proportional {
        return None;
    }
    let before = spans(text, line)
        .map(
            |(start, end, bytes)| {
                if offset >= end { bytes } else { offset.saturating_sub(start).min(bytes) }
            },
        )
        .sum();
    let across = line.line.shaped.caret_x(before)? * text.ink_scale;
    Some(f32::saturating_from(line.origin.0) + across)
}

/// The device pixel after the letter the source byte `offset` starts.
fn letter_after(text: &SeatedText, line: &SeatedLine, offset: usize) -> Option<f32> {
    let (_, end, _) = spans(text, line).find(|(start, end, _)| (*start..*end).contains(&offset))?;
    between_letters(text, line, end)
}
