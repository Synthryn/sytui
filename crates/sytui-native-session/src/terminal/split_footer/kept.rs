//! The footer that stays on the terminal when the app leaves: drawn once more, as text.
//!
//! The terminal can have another size by then that the app has not heard of, and no frame follows for it. So
//! this one is laid out and placed for the size the terminal has, whatever the app has drawn for last.

use std::sync::atomic::AtomicBool;

use super::{NativeTerminal, cut};
use crate::BindingResult;

impl NativeTerminal {
    /// Whether a footer that is to stay on screen has to be drawn again to be readable there: it
    /// was erased or moved and no frame has drawn it since, or it has pictures, which leave with the
    /// app.
    pub(crate) fn kept_footer_needs_redraw(&self, suspending: bool) -> bool {
        !self.released
            && self.split_footer.as_ref().is_some_and(|footer| {
                (self.split_footer_needs_repaint()
                    || self.has_graphics_state()
                    || footer.together.waiting.is_some()
                    || footer.together.held.is_some()
                    || footer.overlay.is_some())
                    && footer.placed.is_some()
                    && (suspending || !footer.settings.clear_on_exit)
            })
    }

    /// The columns and rows to lay that footer out in, which the app has laid out in at most
    /// `rows` rows last: a footer of a fixed height has more on a screen that is taller by now, and one that
    /// follows its content has as many as it may take.
    pub(crate) fn kept_footer_viewport(&self, rows: u16) -> (u16, u16) {
        let (columns, most) = self.live_dimensions();
        let asked = self.split_footer.as_ref().map_or(0, |footer| footer.settings.rows);
        (columns, rows.max(asked).min(most))
    }

    /// Draw `frame`, which holds no pictures, on the footer's rows now, ahead of leaving the
    /// terminal. The footer gets `rows` rows for it, if that is given.
    pub(crate) fn redraw_split_footer(
        &mut self,
        frame: &[u8],
        rows: Option<u16>,
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        self.end_footer_rest(|terminal| {
            terminal.follow_footer_write(|terminal| {
                let bytes = terminal.last_footer_frame(frame, rows);
                if !terminal.has_graphics_state() {
                    return terminal.write_split_bytes(bytes, cancel);
                }
                terminal.graphics.invalidate_cell_cache();
                terminal.replace_footer_graphics(&bytes, cancel)
            })
        })
    }

    fn last_footer_frame(&mut self, frame: &[u8], rows: Option<u16>) -> Vec<u8> {
        let size = self.live_dimensions();
        let Some(footer) = self.footer_mut() else { return Vec::new() };
        // Nobody is there any more to take the answers in.
        footer.check.drop_questions();
        let lead = footer.take_rest(size);
        let mut lead = cut::joined(lead, footer.end_overlay(size));
        if let Some(rows) = rows.filter(|rows| *rows != footer.height(size.1)) {
            lead = cut::joined(lead, footer.set_rows_on_main(size, rows));
            footer.check.drop_questions();
        }
        cut::joined(lead, self.footer_frame_for(size, frame).unwrap_or_default())
    }
}
