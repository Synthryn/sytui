//! A footer that becomes much taller at once, such as an open menu or page, on tmux's alternate
//! screen.
//!
//! On the main screen a taller footer moves lines into the scrollback. tmux cannot take them back
//! out, so a menu that closes would leave as many blank rows above the footer as it had. On the
//! alternate screen the lines stay where they are: it shows the last printed ones again, and leaving
//! it brings back the main screen, resized as if it had been shown all along. A footer that grows
//! row by row, as a reply does, stays on the main screen, where its lines can be scrolled to.

use super::bytes::{self, Cell};
use super::place::Reflow;
use super::{Arc, BEGIN_SYNCHRONIZED, END_SYNCHRONIZED, SplitFooter};

/// Rows a footer must gain at once to be drawn there.
const LEAST_GROWTH: u16 = 5;
/// How often it may grow there by less. A menu that loads more does so a few times, a reply all the
/// time.
const MOST_GROWTHS: u8 = 3;
/// Printed lines kept to be shown above it: more than a screen holds.
const KEPT_LINES: usize = 256;

const ENTER: &[u8] = b"\x1b[?1049h";
const LEAVE: &[u8] = b"\x1b[?1049l";

/// Whether a tall footer can go on the alternate screen.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Overlays {
    /// The terminal was not asked whether it has one.
    #[default]
    Unasked,
    Unavailable,
    Available,
}

impl Overlays {
    pub(super) fn follow(&mut self, available: bool) {
        if *self != Self::Unasked {
            *self = if available { Self::Available } else { Self::Unavailable };
        }
    }
}

/// What the main screen holds while the alternate one is shown.
#[derive(Clone, Debug)]
pub(super) struct Overlay {
    pub(super) main: Box<SplitFooter>,
    /// The most rows the footer had since.
    peak: u16,
    growths: u8,
}

impl SplitFooter {
    /// Keep the last printed `lines`, which the alternate screen shows again.
    pub(super) fn keep_lines(&mut self, lines: &[String]) {
        // The first lines can be printed before the terminal has given its name.
        if !matches!(self.reflow, Reflow::Tmux | Reflow::Unknown) {
            return;
        }
        let recent = Arc::make_mut(&mut self.recent);
        recent.extend(lines[lines.len().saturating_sub(KEPT_LINES)..].iter().cloned());
        let excess = recent.len().saturating_sub(KEPT_LINES);
        recent.drain(..excess);
    }

    /// The last `replaced` printed lines are `lines` now.
    pub(super) fn swap_kept_lines(&mut self, replaced: usize, lines: &[String]) {
        let left = self.recent.len().saturating_sub(replaced);
        Arc::make_mut(&mut self.recent).truncate(left);
        self.keep_lines(lines);
    }

    /// Whether tmux still has to be asked for its alternate screen; true once.
    pub(in crate::terminal) fn take_overlay_question(&mut self) -> bool {
        let unasked = self.overlays == Overlays::Unasked;
        if unasked {
            self.overlays = Overlays::Unavailable;
        }
        unasked
    }

    /// Whether the alternate screen is shown.
    pub(in crate::terminal) const fn shows_overlay(&self) -> bool {
        self.overlay.is_some()
    }

    /// Whether a footer that gets `rows` rows on a screen of `size` goes on, or stays on, the
    /// alternate screen.
    pub(super) fn overlays_at(&self, size: (u16, u16), rows: u16) -> bool {
        let (before, after) = (self.height(size.1), rows.min(size.1).max(1));
        let available = self.overlays == Overlays::Available;
        // Rows it gets back from a screen that is taller again are no menu that opened.
        let jumps = after >= before.max(self.cut).saturating_add(LEAST_GROWTH);
        match &self.overlay {
            Some(overlay) => {
                available
                    && after > overlay.main.height(size.1)
                    && (jumps
                        || after <= overlay.peak.min(size.1)
                        || overlay.growths < MOST_GROWTHS)
            }
            None => jumps && available && self.at_bottom && self.stands(size),
        }
    }

    /// Show a footer of `rows` rows on the alternate screen, below the last printed lines.
    pub(super) fn show_overlay(&mut self, out: &mut Vec<u8>, size: (u16, u16), rows: u16) {
        out.extend_from_slice(BEGIN_SYNCHRONIZED);
        // It was made for the footer that this one takes the place of.
        self.together.waiting = None;
        if let Some(overlay) = &mut self.overlay {
            if rows > overlay.peak {
                overlay.peak = rows;
                overlay.growths = overlay.growths.saturating_add(1);
            }
        } else {
            // A shorter screen drops the rows below the cursor, also from the main one.
            self.bring_back_rows(out, size.1);
            self.park(out, true);
            let main = Box::new(self.clone());
            self.overlay = Some(Overlay { main, peak: rows, growths: 0 });
        }
        self.settings.rows = rows;
        self.paint_overlay(out, size);
        out.extend_from_slice(END_SYNCHRONIZED);
    }

    /// Draw the alternate screen anew: the printed lines that fit above the footer, right above it.
    pub(super) fn paint_overlay(&mut self, out: &mut Vec<u8>, size: (u16, u16)) {
        let room = usize::from(size.1 - self.height(size.1));
        let (mut first, mut taken) = (self.recent.len(), 0);
        while let Some(line) = first.checked_sub(1).and_then(|index| self.recent.get(index)) {
            let rows = bytes::screen_rows(line, size.0);
            if taken + rows > room {
                break;
            }
            taken += rows;
            first -= 1;
        }
        // Entering it twice does nothing. The write that entered it may have been cut short.
        out.extend_from_slice(ENTER);
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(&self.background);
        out.extend_from_slice(b"\x1b[H");
        bytes::delete_below(out);
        out.extend_from_slice(format!("\x1b[{};1H", room - taken + 1).as_bytes());
        let lines: Vec<String> = self.recent.iter().skip(first).cloned().collect();
        bytes::print_lines(out, &lines, &self.background, false);
        out.extend_from_slice(b"\x1b[0m");
        self.place(size);
        self.at_bottom = true;
        self.below = None;
        self.slack = 0;
        self.spare = 0;
        self.stale = 0;
        self.pushed = 0;
        self.inserted = 0;
        self.cursor = Cell::default();
        self.painted.clear();
        self.repaint = true;
    }

    /// Go back to the main screen, where the footer is as it was before; returns the rows it had on
    /// the alternate one.
    pub(super) fn hide_overlay(&mut self, out: &mut Vec<u8>) -> Option<u16> {
        let overlay = self.overlay.take()?;
        out.extend_from_slice(LEAVE);
        let rows = self.settings.rows;
        let main = *overlay.main;
        *self = Self {
            recent: Arc::clone(&self.recent),
            background: std::mem::take(&mut self.background),
            reflow: self.reflow,
            overlays: self.overlays,
            drawing: self.drawing,
            top_row: std::mem::take(&mut self.top_row).on_another_screen(),
            check: std::mem::take(&mut self.check).back_on(main.check),
            repaint: true,
            ..main
        };
        Some(rows)
    }

    /// The write that left the alternate screen may have been cut short, with the rest lost.
    pub(super) fn leave_lost_overlay(&self, out: &mut Vec<u8>) {
        if self.overlays == Overlays::Available {
            out.extend_from_slice(LEAVE);
        }
    }

    /// Run `operation` on the main screen, and show the alternate one again if it was shown.
    pub(super) fn on_main_screen(
        &mut self,
        size: (u16, u16),
        operation: impl FnOnce(&mut Self) -> Vec<u8>,
    ) -> Vec<u8> {
        let mut out = Vec::new();
        let shown = self.overlay.is_some();
        if shown {
            out.extend_from_slice(BEGIN_SYNCHRONIZED);
        }
        let rows = self.hide_overlay(&mut out);
        out.extend_from_slice(&operation(self));
        if let Some(rows) = rows {
            if self.placed.is_none() || !self.stands(size) {
                self.settle(&mut out, size);
            }
            self.show_overlay(&mut out, size, rows);
        }
        out
    }

    /// Put the footer of the alternate screen on the main one, for what stays on the terminal.
    pub(super) fn end_overlay(&mut self, size: (u16, u16)) -> Vec<u8> {
        let mut out = Vec::new();
        if let Some(rows) = self.hide_overlay(&mut out) {
            out.extend_from_slice(&self.set_rows_on_main(size, rows));
        }
        out
    }
}
