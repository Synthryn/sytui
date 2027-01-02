//! A footer that becomes taller at once, such as an open menu or page, on the alternate screen of tmux,
//! `WezTerm` and Ghostty.
//!
//! On the main screen a taller footer moves lines into the scrollback. These terminals cannot take them
//! back out, so a menu that closes would leave as many blank rows above the footer as it had. On the
//! alternate screen the lines stay where they are: it shows the last printed ones again, and leaving
//! it brings back the main screen, resized as if it had been shown all along. A footer that grows
//! row by row, as a reply does, stays on the main screen, where its lines can be scrolled to.
//!
//! A reply can also grow by a few rows at a time. A growth that small goes to the main screen as soon as it
//! grows on. One by so few rows that they may stay blank counts as a menu only right after a key or a
//! click, and only until something is printed.
//!
//! Ghostty has the menu's pictures on the alternate screen, and they are gone whenever that is left. So
//! what is printed under a menu there waits, to be printed together within a second.

use std::sync::atomic::AtomicBool;

use sytui_terminal::{CLEAR_KEYBOARD_FLAGS, SET_KEYBOARD_FLAGS};

use super::bytes::{self, Cell};
use super::draw::Growth;
use super::place::Reflow;
use super::{
    Arc, BEGIN_SYNCHRONIZED, BindingResult, END_SYNCHRONIZED, KittyScrollGuard, NativeTerminal,
    SplitFooter,
};

/// Rows a footer must gain at once to be drawn there.
const LEAST_GROWTH: u16 = 5;
/// As that, where something was pressed since its height changed last.
const LEAST_PRESSED_GROWTH: u16 = 2;
/// Rows that may stay blank above a footer that shrinks.
const MOST_BLANK: u16 = 3;
/// How often it may grow there by less. A menu that loads more does so a few times, a reply all the
/// time.
const MOST_GROWTHS: u8 = 3;
/// Printed lines kept to be shown above it: more than a screen holds.
const KEPT_LINES: usize = 256;
/// How long lines wait to be printed under a menu with pictures, and how many bytes of them.
const HELD_MS: u64 = 1_000;
pub(super) const HELD_BYTES: usize = 64 * 1024;

const ENTER: &[u8] = b"\x1b[?1049h";
const LEAVE: &[u8] = b"\x1b[?1049l";

/// How the terminal reports keys. The flags for that are those of one screen.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(in crate::terminal) enum Keys {
    #[default]
    Plain,
    Flagged,
}

impl Keys {
    pub(in crate::terminal) const fn of(flagged: bool) -> Self {
        if flagged { Self::Flagged } else { Self::Plain }
    }

    /// Go back to the main screen.
    pub(in crate::terminal) fn leave(self) -> Vec<u8> {
        [if self == Self::Flagged { CLEAR_KEYBOARD_FLAGS } else { b"" }, LEAVE].concat()
    }
}

/// Whether a tall footer can go on the alternate screen.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Overlays {
    /// It is not known, and the terminal was not asked whether it has one.
    #[default]
    Unasked,
    Unavailable,
    Available,
}

impl Overlays {
    pub(super) fn follow(&mut self, available: bool) {
        if available {
            *self = Self::Available;
        } else if *self != Self::Unasked {
            *self = Self::Unavailable;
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
    /// It has grown so little that it may be a reply: it is there until something is printed.
    small: bool,
    held: Held,
}

/// Lines to be printed once the main screen is shown.
#[derive(Clone, Debug, Default)]
struct Held {
    /// Shared, because every write keeps a copy of the footer to go back to.
    lines: Arc<Vec<String>>,
    bytes: usize,
    due_ms: u64,
}

impl Reflow {
    /// Whether the terminal leaves the lines of its main screen in place under an alternate one. What is
    /// configured decides in tmux, which `answered` that it has one. `WezTerm` always has one, and does not
    /// answer whether it is shown.
    pub(super) const fn keeps_lines_under_menus(self, answered: bool) -> bool {
        match self {
            Self::Tmux => answered,
            Self::WezTerm | Self::Ghostty => true,
            _ => false,
        }
    }
}

impl SplitFooter {
    /// Keep the last printed `lines`, which the alternate screen shows again.
    pub(super) fn keep_lines(&mut self, lines: &[String]) {
        // The first lines can be printed before the terminal has given its name.
        if matches!(self.reflow, Reflow::Kitty | Reflow::XtermJs) {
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
    pub(super) fn overlays_at(&mut self, size: (u16, u16), rows: u16) -> bool {
        let pressed = self.together.pressed;
        self.together.pressed &= rows == self.settings.rows;
        if rows < self.settings.rows {
            self.together.growth = Growth::Unknown;
        }
        let least = if pressed {
            LEAST_PRESSED_GROWTH
        } else if self.overlay.is_none() && self.together.growth == Growth::Unknown {
            MOST_BLANK + 1
        } else {
            LEAST_GROWTH
        };
        let (before, after) = (self.height(size.1), rows.min(size.1).max(1));
        let available = self.overlays == Overlays::Available;
        // Rows it gets back from a screen that is taller again are no menu that opened.
        let jumps = after >= before.max(self.cut).saturating_add(least);
        let Some(overlay) = &self.overlay else {
            return jumps && available && self.at_bottom && self.stands(size);
        };
        let stays = jumps
            || after <= overlay.peak.min(size.1)
            || (overlay.growths < MOST_GROWTHS && !overlay.small);
        if !stays {
            self.together.growth = Growth::Steps;
        }
        stays && available && after > overlay.main.height(size.1)
    }

    /// The footer gets `rows` rows after `previous` on a screen of `screen_rows`. What it had before that became
    /// too short is no menu when it gets that back. A height laid out for a taller screen can come when that is
    /// gone again: the footer has had no more rows than the screen.
    pub(super) fn note_cut(&mut self, screen_rows: u16, rows: u16, previous: u16) {
        if rows >= screen_rows {
            self.cut = self.cut.max(self.shown);
        } else if rows != previous {
            // The height made for the shorter screen can come once more on the taller one.
            self.cut = 0;
        }
        self.shown = rows.min(screen_rows);
    }

    pub(super) fn set_rows(&mut self, size: (u16, u16), rows: u16) -> Vec<u8> {
        let mut out = Vec::new();
        if self.overlays_at(size, rows) {
            self.show_overlay(&mut out, size, rows);
            return out;
        }
        let hidden = self.hide_overlay(&mut out, size).is_some();
        out.extend_from_slice(&self.set_rows_on_main(size, rows));
        if !hidden {
            return out;
        }
        if !self.stands(size) {
            // One that had this height before the menu is looked for too: the terminal has moved it.
            self.settle(&mut out, size);
        }
        bytes::one_block(&out)
    }

    /// Show a footer of `rows` rows on the alternate screen, below the last printed lines.
    pub(super) fn show_overlay(&mut self, out: &mut Vec<u8>, size: (u16, u16), rows: u16) {
        out.extend_from_slice(BEGIN_SYNCHRONIZED);
        // It was made for the footer that this one takes the place of.
        self.together.waiting = None;
        let small = rows < self.height(size.1).saturating_add(LEAST_GROWTH);
        if let Some(overlay) = &mut self.overlay {
            if rows > overlay.peak {
                overlay.peak = rows;
                overlay.growths = overlay.growths.saturating_add(1);
                overlay.small &= small;
            }
        } else {
            // A shorter screen drops the rows below the cursor, also from the main one.
            self.bring_back_rows(out, size.1);
            self.park(out, true);
            let main = Box::new(self.clone());
            self.overlay =
                Some(Overlay { main, peak: rows, growths: 0, small, held: Held::default() });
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
        if self.keys == Keys::Flagged {
            out.extend_from_slice(SET_KEYBOARD_FLAGS);
        }
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(&self.background);
        out.extend_from_slice(b"\x1b[H");
        self.clear_below(out);
        out.extend_from_slice(format!("\x1b[{};1H", room - taken + 1).as_bytes());
        let lines: Vec<String> = self.recent.iter().skip(first).cloned().collect();
        bytes::print_lines(out, &lines, &self.background, false);
        out.extend_from_slice(b"\x1b[0m");
        self.place(size);
        self.at_bottom = true;
        self.below = None;
        self.slack = 0;
        self.spare = 0;
        self.stale.clear();
        self.pushed = 0;
        self.inserted = 0;
        self.cursor = Cell::default();
        self.painted.clear();
        self.repaint = true;
    }

    /// Go back to the main screen, where the footer is as it was before, and print what waits for that;
    /// returns the rows the footer had on the alternate one.
    pub(super) fn hide_overlay(&mut self, out: &mut Vec<u8>, size: (u16, u16)) -> Option<u16> {
        let overlay = self.overlay.take()?;
        out.extend_from_slice(&self.keys.leave());
        let rows = self.settings.rows;
        let mut main = *overlay.main;
        main.together.pressed = self.together.pressed;
        main.together.growth = self.together.growth;
        // It waits for lines, whichever screen it is on, and no more once they are printed.
        main.together.held = self.together.held;
        main.together.behind = self.together.behind;
        *self = Self {
            recent: Arc::clone(&self.recent),
            background: std::mem::take(&mut self.background),
            reflow: self.reflow,
            backspace: self.backspace,
            overlays: self.overlays,
            keys: self.keys,
            drawing: self.drawing,
            top_row: std::mem::take(&mut self.top_row).on_another_screen(),
            check: std::mem::take(&mut self.check).back_on(main.check),
            repaint: true,
            ..main
        };
        out.extend_from_slice(&self.back_to_caret());
        let lines = overlay.held.lines;
        if !lines.is_empty() {
            out.extend_from_slice(&self.print_above(size, &lines, &KittyScrollGuard::default()));
        }
        Some(rows)
    }

    /// The write that left the alternate screen may have been cut short, with the rest lost.
    pub(super) fn leave_lost_overlay(&self, out: &mut Vec<u8>) {
        if self.overlays == Overlays::Available {
            // The flags to clear are those of the other screen, also where that is not shown.
            out.extend_from_slice(if self.keys == Keys::Flagged { ENTER } else { b"" });
            out.extend_from_slice(&self.keys.leave());
        }
    }

    /// Whether the footer goes to the main screen with the next print: the rows it leaves there are few.
    fn leaves_with_lines(&self) -> bool {
        self.overlay.as_ref().is_some_and(|overlay| {
            overlay.small
                && self.settings.rows.saturating_sub(overlay.main.settings.rows) <= MOST_BLANK
        })
    }

    /// Run `operation` on the main screen, and show the alternate one again if it was shown. The smallest
    /// footers stay on the main one.
    pub(super) fn on_main_screen(
        &mut self,
        size: (u16, u16),
        operation: impl FnOnce(&mut Self) -> Vec<u8>,
    ) -> Vec<u8> {
        let mut out = Vec::new();
        let leaves = self.leaves_with_lines();
        let small = self.overlay.as_ref().is_some_and(|overlay| overlay.small);
        let rows = self.hide_overlay(&mut out, size);
        out.extend_from_slice(&operation(self));
        let Some(rows) = rows else { return out };
        if self.placed.is_none() || !self.stands(size) {
            self.settle(&mut out, size);
        }
        if leaves {
            out.extend_from_slice(&self.set_rows_on_main(size, rows));
        } else {
            self.show_overlay(&mut out, size, rows);
            if let Some(overlay) = &mut self.overlay {
                overlay.small = small;
            }
        }
        bytes::one_block(&out)
    }

    /// Put the footer of the main screen in its place at a new size, and show the alternate one again.
    pub(super) fn settle_under_overlay(&mut self, out: &mut Vec<u8>, size: (u16, u16)) {
        let Some(overlay) = &mut self.overlay else { return };
        // What waits is not printed along with a frame: one that is cut short can be dropped.
        let (small, held) = (overlay.small, std::mem::take(&mut overlay.held));
        let Some(rows) = self.hide_overlay(out, size) else { return };
        self.settle(out, size);
        self.show_overlay(out, size, rows);
        if let Some(overlay) = &mut self.overlay {
            (overlay.small, overlay.held) = (small, held);
        }
    }

    /// Print `lines` above the footer, on the main screen.
    pub(super) fn write_above(
        &mut self,
        size: (u16, u16),
        lines: &[String],
        images: &KittyScrollGuard,
    ) -> Vec<u8> {
        self.keep_lines(lines);
        self.on_main_screen(size, |footer| footer.print_above(size, lines, images))
    }

    /// Whether `lines` wait under a menu, from `now_ms` on, instead of being printed: `most` bytes do.
    pub(super) fn holds_back(&mut self, lines: &[String], most: usize, now_ms: u64) -> bool {
        if self.leaves_with_lines() {
            return false;
        }
        let Some(overlay) = &mut self.overlay else { return false };
        let bytes = overlay.held.bytes + lines.iter().map(String::len).sum::<usize>();
        if self.reflow != Reflow::Ghostty || bytes > most {
            return false;
        }
        if overlay.held.lines.is_empty() {
            overlay.held.due_ms = now_ms.saturating_add(HELD_MS);
        }
        overlay.held.bytes = bytes;
        Arc::make_mut(&mut overlay.held.lines).extend_from_slice(lines);
        self.keep_lines(lines);
        true
    }

    /// Leave the terminal below a kept footer, or on the erased rows of a cleared one.
    pub(super) fn leave(&mut self, size: (u16, u16), clear: bool) -> Vec<u8> {
        let shown = self.shows_overlay();
        let out = self.leave_main(size, clear);
        // The last write can have left its update open for the next frame.
        if shown { bytes::one_block(&out) } else { out }
    }

    /// Put the footer of the alternate screen on the main one, for what stays on the terminal.
    pub(super) fn end_overlay(&mut self, size: (u16, u16)) -> Vec<u8> {
        let mut out = Vec::new();
        if let Some(rows) = self.hide_overlay(&mut out, size) {
            out.extend_from_slice(&self.set_rows_on_main(size, rows));
        }
        out
    }
}

impl NativeTerminal {
    /// Whether a menu is on the alternate screen as the last frame drew it.
    pub(crate) fn shows_drawn_overlay(&self) -> bool {
        self.split_footer.as_ref().is_some_and(SplitFooter::shows_overlay)
            && !self.split_footer_needs_repaint()
    }

    /// Whether `lines` are kept to be printed under the open menu together with others.
    pub(super) fn holds_lines_back(&mut self, lines: &[String]) -> bool {
        let now = self.runtime_now_ms();
        // They go out in one write, with the menu's lines.
        let most = self.maximum_output().map_or(0, |bytes| HELD_BYTES.min(bytes / 2));
        self.footer_mut().is_some_and(|footer| footer.holds_back(lines, most, now))
    }

    fn held_lines(&self) -> Option<&Held> {
        let overlay = self.split_footer.as_ref()?.overlay.as_ref()?;
        (!overlay.held.lines.is_empty()).then_some(&overlay.held)
    }

    /// When the lines kept back have to be printed.
    pub(in crate::terminal) fn held_lines_due_ms(&self) -> Option<u64> {
        self.held_lines().map(|held| held.due_ms)
    }

    pub(crate) fn held_lines_are_due(&self) -> bool {
        self.held_lines_due_ms().is_some_and(|due| self.runtime_now_ms() >= due)
    }

    #[cfg(test)]
    pub(crate) fn held_lines_for_test(&self) -> usize {
        self.held_lines().map_or(0, |held| held.lines.len())
    }

    /// Print the lines kept back; returns whether the menu has to be drawn again. The update goes on
    /// until that is done, so that the screen is not seen without it.
    pub(crate) fn print_held_lines(&mut self) -> bool {
        let printed = self.write_held_lines();
        if let Err(error) = &printed {
            tracing::debug!(event = "sytui.terminal.lines-held", reason = error.message());
            let again = self.runtime_now_ms().saturating_add(HELD_MS);
            if let Some(overlay) =
                self.split_footer.as_mut().and_then(|footer| footer.overlay.as_mut())
            {
                overlay.held.due_ms = again;
            }
        }
        printed.is_ok()
    }

    fn write_held_lines(&mut self) -> BindingResult<()> {
        let cancel: Arc<AtomicBool> = Arc::clone(&self.cancel);
        let images = self.images_to_take_along()?;
        let deletes = images.as_ref().map_or(&[][..], |(_, envelope)| envelope.as_bytes());
        self.footer_operation(&cancel, |footer, size| {
            let shown = footer.on_main_screen(size, |_| Vec::new());
            let mut update = bytes::one_block(&[deletes, &shown].concat());
            update.truncate(update.len() - END_SYNCHRONIZED.len());
            update
        })?;
        images.map_or(Ok(()), |(bare, envelope)| self.took_images_along(bare, &envelope))
    }
}
