//! A write the terminal took only the first bytes of.
//!
//! How many it took is known, and so is what they were, so nothing has to be guessed: the footer
//! counts as being where the whole write puts it, and the rest goes out ahead of whatever is written
//! next, the exit included. That holds however often a write is cut, and for every operation. Between
//! the two only bytes go out that move no cursor. It ends when something else changes the screen: a
//! resize moves half a write in ways nobody can tell. The rest is dropped then and the footer is at an
//! unknown row, from which nothing may be erased. A terminal that takes the rest too slowly for an
//! app that is leaving does not get all of it either.

use std::sync::atomic::AtomicBool;

use sytui_terminal::CutOutput;

use super::asked;
use super::bytes::{self, text_width, token_length, without_leading_zeros};
use super::{Above, NativeTerminal, SplitFooter, climb};
use crate::BindingResult;

/// The bytes that make up for what the terminal has not taken, from where it stands after the
/// controls and the style left open were reset.
pub(super) fn rest_of(cut: &CutOutput) -> Vec<u8> {
    let (bytes, taken) = (cut.bytes.as_slice(), cut.taken);
    let mut out = Vec::new();
    let (mut autowrap, mut reverse_wrap) = (true, false);
    let mut next = 0;
    while next < taken {
        let piece = &bytes[next..next + token_length(&bytes[next..])];
        if next + piece.len() > taken {
            break;
        }
        next += piece.len();
        if let Some(style) = piece.strip_prefix(b"\x1b[").and_then(|body| body.strip_suffix(b"m")) {
            let first = style.split(|&byte| byte == b';').next();
            if first.is_some_and(|code| without_leading_zeros(code).is_empty()) {
                out.clear();
            }
            out.extend_from_slice(piece);
        }
        autowrap = match piece {
            super::NO_AUTOWRAP => false,
            super::AUTOWRAP => true,
            _ => autowrap,
        };
        reverse_wrap = match piece {
            climb::REVERSE_WRAP => true,
            climb::NO_REVERSE_WRAP => false,
            _ => reverse_wrap,
        };
    }
    if !autowrap {
        out.extend_from_slice(super::NO_AUTOWRAP);
    }
    if reverse_wrap {
        out.extend_from_slice(climb::REVERSE_WRAP);
    }
    if next < taken {
        next = resumed_at(&mut out, bytes, next, taken);
    }
    let lead = out.len();
    while next < bytes.len() {
        let piece = &bytes[next..next + token_length(&bytes[next..])];
        next += piece.len();
        // Pictures are placed afresh by the next frame, and a question would be answered twice.
        let picture = piece.starts_with(b"\x1b_") || piece.starts_with(b"\x1bP");
        let question =
            asked::is_question(piece) || (piece.starts_with(b"\x1b[") && piece.ends_with(b"n"));
        if !picture && !question {
            out.extend_from_slice(piece);
        }
    }
    if out.len() == lead && !out.ends_with(b" ") {
        out.clear();
    }
    out
}

/// Where to go on in the token at `start` that the terminal took up to `taken`.
fn resumed_at(out: &mut Vec<u8>, bytes: &[u8], start: usize, taken: usize) -> usize {
    let length = token_length(&bytes[start..]);
    if bytes[start] == 0x1b {
        // Cut off, a sequence does nothing, but a block of sized text shows what it has.
        let mut parts = bytes[start..taken].splitn(3, |&byte| byte == b';');
        let sized =
            parts.next() == Some(b"\x1b]66") && parts.nth(1).is_some_and(|text| !text.is_empty());
        return if sized { start + length } else { start };
    }
    let is_start = |at: &usize| bytes.get(*at).is_none_or(|byte| byte & 0xc0 != 0x80);
    let end = (taken..=bytes.len()).find(is_start).unwrap_or(bytes.len());
    if end > taken {
        // Half a character shows as one mark; a wide one has another cell to fill.
        let character = (start..taken).rev().find(is_start).unwrap_or(start);
        let width = std::str::from_utf8(&bytes[character..end]).map_or(1, text_width);
        out.extend(std::iter::repeat_n(b' ', width.saturating_sub(1)));
    }
    end
}

/// `rest` and then `bytes`.
pub(super) fn joined(mut rest: Vec<u8>, bytes: Vec<u8>) -> Vec<u8> {
    if rest.is_empty() {
        return bytes;
    }
    rest.extend_from_slice(&bytes);
    rest
}

/// Leave the terminal below everything on the screen.
pub(super) fn leave_lost() -> Vec<u8> {
    let mut out = b"\x1b[0m".to_vec();
    bytes::to_foot(&mut out);
    out.extend_from_slice(b"\r\n");
    out
}

impl SplitFooter {
    /// Forget where the footer was: something else used the terminal.
    fn displace(&mut self) {
        if self.placed.take().is_some() {
            self.above = Above::Unknown;
        }
        if let Some(overlay) = &mut self.overlay {
            overlay.main.displace();
        }
        self.check.drop_questions();
        self.rest = None;
        self.together.waiting = None;
        self.together.held = None;
        self.lost = false;
        self.repaint = true;
    }

    /// The rest will not go out, so nobody can tell which row the footer is on.
    pub(super) fn lose(&mut self) {
        self.displace();
        self.lost = true;
    }

    /// The terminal has `size` now; a rest laid out for another one is of no use. Whether there was
    /// one.
    pub(super) fn lose_rest(&mut self, size: (u16, u16)) -> bool {
        let stale = self.rest.as_ref().is_some_and(|(laid_out_for, _)| *laid_out_for != size);
        if stale {
            self.lose();
        }
        stale
    }

    /// What has to go out ahead of anything else written on a screen of `size`.
    pub(super) fn take_rest(&mut self, size: (u16, u16)) -> Vec<u8> {
        self.lose_rest(size);
        self.rest.take().map_or_else(Vec::new, |(_, rest)| rest)
    }

    /// The last write was cut short on a screen of `size`.
    pub(super) fn owe(&mut self, size: (u16, u16), cut: &CutOutput) {
        self.check.cut(&cut.bytes, cut.taken);
        self.check.note_move();
        if self.lose_rest(size) {
            return;
        }
        // An older rest is still here when the write went out without it.
        let older = self.rest.take().map_or_else(Vec::new, |(_, rest)| rest);
        self.rest = Some((size, joined(older, rest_of(cut))));
        self.repaint = true;
    }
}

impl NativeTerminal {
    /// Forget where the footer was: something else used the terminal.
    pub(crate) fn displace_split_footer(&mut self) {
        if let Some(footer) = &mut self.split_footer {
            footer.displace();
        }
    }

    /// Draw the footer in full with the next frame, from where it is.
    pub(crate) fn repaint_split_footer(&mut self) {
        if let Some(footer) = &mut self.split_footer {
            footer.repaint = true;
        }
    }

    /// Run `write`, which lays out bytes for the footer and sends them. When the terminal took none
    /// of them, the footer is still where it was; when it took some, it still gets the others.
    pub(super) fn follow_footer_write<T, E>(
        &mut self,
        write: impl FnOnce(&mut Self) -> Result<T, E>,
    ) -> Result<T, E> {
        let before = self.split_footer.clone();
        let size = self.live_dimensions();
        self.cut_output = None;
        let written = write(self);
        if written.is_err() {
            match (self.cut_output.take(), &mut self.split_footer) {
                (Some(cut), Some(footer)) => footer.owe(size, &cut),
                _ => self.split_footer = before,
            }
        }
        written
    }
    /// Leave the footer before the terminal is given back. The rest of a cut write goes out first if
    /// the terminal takes it in time; otherwise the cursor is left below everything on the screen.
    pub(crate) fn leave_split_footer(
        &mut self,
        suspending: bool,
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        if self.split_footer.as_ref().is_some_and(|footer| footer.rest.is_some())
            && self
                .end_footer_rest(|terminal| terminal.write_split_footer_exit(suspending, cancel))
                .is_ok()
        {
            return Ok(());
        }
        if self.split_footer.as_ref().is_some_and(|footer| footer.lost) {
            return self
                .in_exit_time(|terminal| terminal.write_split_footer_exit(suspending, cancel));
        }
        self.write_split_footer_exit(suspending, cancel)
    }

    /// Run `write`, which starts with the rest of a cut write if there is one, as the app leaves
    /// the terminal: what is not taken in time is dropped.
    pub(super) fn end_footer_rest(
        &mut self,
        write: impl FnOnce(&mut Self) -> BindingResult<()>,
    ) -> BindingResult<()> {
        if self.split_footer.as_ref().is_none_or(|footer| footer.rest.is_none()) {
            return write(self);
        }
        let written = self.in_exit_time(write);
        if written.is_err()
            && let Some(footer) = &mut self.split_footer
        {
            footer.lose();
        }
        written
    }

    /// Run `write` with a limit on all of it. The host thread waits for the terminal to be restored
    /// and handles no signal meanwhile, so two such writes and the restore fit in that wait.
    fn in_exit_time(
        &mut self,
        write: impl FnOnce(&mut Self) -> BindingResult<()>,
    ) -> BindingResult<()> {
        let limit = crate::config::write_retry_deadline_ms() / 3;
        self.write_until_ms = Some(self.runtime_kitty_clock.now_ms().saturating_add(limit));
        let written = write(self);
        self.write_until_ms = None;
        written
    }
}
