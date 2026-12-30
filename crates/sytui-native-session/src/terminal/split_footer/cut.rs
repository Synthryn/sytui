//! A write the terminal took only the first bytes of.
//!
//! How many it took is known, and so is what they were, so nothing has to be guessed: the footer
//! counts as being where the whole write puts it, and the rest goes out ahead of whatever is written
//! next, the exit included. That holds however often a write is cut, and for every operation. Between
//! the two only bytes go out that move no cursor. It ends when something else changes the screen: a
//! resize moves half a write in ways nobody can tell. The rest is dropped then and the footer is at an
//! unknown row, from which nothing may be erased.

use sytui_terminal::CutOutput;

use super::bytes::{self, text_width, token_length, without_leading_zeros};
use super::{Above, NativeTerminal, SplitFooter};

/// The bytes that make up for what the terminal has not taken, from where it stands after the
/// controls and the style left open were reset.
pub(super) fn rest_of(cut: &CutOutput) -> Vec<u8> {
    let (bytes, taken) = (cut.bytes.as_slice(), cut.taken);
    let mut out = Vec::new();
    let mut autowrap = true;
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
    }
    if !autowrap {
        out.extend_from_slice(super::NO_AUTOWRAP);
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
        let question = piece.starts_with(b"\x1b[") && piece.ends_with(b"n");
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
        self.rest = None;
        self.lost = false;
        self.repaint = true;
    }

    /// The terminal has `size` now; a rest laid out for another one is of no use.
    pub(super) fn lose_rest(&mut self, size: (u16, u16)) {
        if self.rest.as_ref().is_some_and(|(laid_out_for, _)| *laid_out_for != size) {
            self.displace();
            self.lost = true;
        }
    }

    /// What has to go out ahead of anything else written on a screen of `size`.
    pub(super) fn take_rest(&mut self, size: (u16, u16)) -> Vec<u8> {
        self.lose_rest(size);
        self.rest.take().map_or_else(Vec::new, |(_, rest)| rest)
    }

    /// The last write was cut short on a screen of `size`.
    fn owe(&mut self, size: (u16, u16), cut: &CutOutput) {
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
}
