//! Translation of parsed child output into typed screen operations such as styled text.

use super::validation::{one_param, supported_sgr};
use super::{
    ChildVtControlFamily, ChildVtCursor, ChildVtDiagnosticKind, ChildVtEdit, ChildVtErase,
    ChildVtFeed, ChildVtMode, ChildVtOperation, ChildVtParser, ChildVtReport, ChildVtStyle,
    ChildVtTab, FLAG_OPERATION_LIMIT_REPORTED, FLAG_TEXT_LIMIT_REPORTED,
};

impl ChildVtParser {
    pub(super) fn dispatch_csi(
        &mut self,
        private: Option<u8>,
        has_intermediates: bool,
        params: &[u32],
        final_byte: u8,
        result: &mut ChildVtFeed,
    ) {
        if private.is_some_and(|marker| marker != b'?') {
            result.diagnose(
                ChildVtDiagnosticKind::UnsupportedPrivate,
                ChildVtControlFamily::Csi,
                Some(final_byte),
            );
            return;
        }
        if has_intermediates {
            result.diagnose(
                ChildVtDiagnosticKind::Unsupported,
                ChildVtControlFamily::Csi,
                Some(final_byte),
            );
            return;
        }
        let is_private = private.is_some();
        if is_private && final_byte == b'n' && params == [996] {
            self.operation(ChildVtOperation::Report(ChildVtReport::ColorScheme), result);
            return;
        }
        if is_private && !matches!(final_byte, b'h' | b'l') {
            result.diagnose(
                ChildVtDiagnosticKind::UnsupportedPrivate,
                ChildVtControlFamily::Csi,
                Some(final_byte),
            );
            return;
        }
        match final_byte {
            b'A' => self.cursor_one(params, ChildVtCursor::Up, result),
            b'B' | b'e' => self.cursor_one(params, ChildVtCursor::Down, result),
            b'C' | b'a' => self.cursor_one(params, ChildVtCursor::Right, result),
            b'D' => self.cursor_one(params, ChildVtCursor::Left, result),
            b'E' => self.cursor_one(params, ChildVtCursor::NextLine, result),
            b'F' => self.cursor_one(params, ChildVtCursor::PreviousLine, result),
            b'G' | b'`' => self.cursor_position_one(params, true, result),
            b'd' => self.cursor_position_one(params, false, result),
            b'H' | b'f' => self.cursor_position(params, result),
            b'I' => self.tab(params, ChildVtTab::Forward, result),
            b'Z' => self.tab(params, ChildVtTab::Back, result),
            b'g' if params.is_empty() || params == [0] => {
                self.operation(ChildVtOperation::Tab(ChildVtTab::Clear), result);
            }
            b'g' if params == [3] => {
                self.operation(ChildVtOperation::Tab(ChildVtTab::ClearAll), result);
            }
            b'J' => self.erase_display(params, result),
            b'K' => self.erase_line(params, result),
            b'X' => self.erase_characters(params, result),
            b'n' if params == [5] => {
                self.operation(ChildVtOperation::Report(ChildVtReport::Status), result);
            }
            b'n' if params == [6] => {
                self.operation(ChildVtOperation::Report(ChildVtReport::CursorPosition), result);
            }
            b'c' if params.is_empty() || params == [0] => {
                self.operation(ChildVtOperation::Report(ChildVtReport::DeviceAttributes), result);
            }
            b'L' => self.edit(params, ChildVtEdit::InsertLines, result),
            b'M' => self.edit(params, ChildVtEdit::DeleteLines, result),
            b'@' => self.edit(params, ChildVtEdit::InsertCharacters, result),
            b'P' => self.edit(params, ChildVtEdit::DeleteCharacters, result),
            b'S' => self.edit(params, ChildVtEdit::ScrollUp, result),
            b'T' => self.edit(params, ChildVtEdit::ScrollDown, result),
            b'r' if !is_private && params.len() <= 2 => {
                let top = params.first().copied().unwrap_or(0).max(1);
                let bottom = params.get(1).copied().unwrap_or(0);
                self.operation(ChildVtOperation::ScrollRegion { top, bottom }, result);
            }
            b'm' if !is_private => self.style(params, result),
            b'b' if !is_private => {
                if let (Some(count), Some(character)) = (one_param(params, 1), self.last_character)
                {
                    for _ in 0..count.min(MAX_REPEAT) {
                        self.text(character, result);
                    }
                    self.flush_text(result);
                }
            }
            b'h' | b'l' => self.mode(is_private, params, final_byte == b'h', result),
            b's' if !is_private && params.is_empty() => {
                self.saved_charset = (self.line_drawing, self.shifted);
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::Save), result);
            }
            b'u' if !is_private && params.is_empty() => {
                (self.line_drawing, self.shifted) = self.saved_charset;
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::Restore), result);
            }
            _ => result.diagnose(
                if is_private {
                    ChildVtDiagnosticKind::UnsupportedPrivate
                } else {
                    ChildVtDiagnosticKind::Unsupported
                },
                ChildVtControlFamily::Csi,
                Some(final_byte),
            ),
        }
    }

    fn cursor_one(
        &mut self,
        params: &[u32],
        constructor: fn(u32) -> ChildVtCursor,
        result: &mut ChildVtFeed,
    ) {
        if let Some(value) = one_param(params, 1) {
            self.operation(ChildVtOperation::Cursor(constructor(value)), result);
        } else {
            unsupported_csi(result);
        }
    }

    fn tab(
        &mut self,
        params: &[u32],
        constructor: fn(u32) -> ChildVtTab,
        result: &mut ChildVtFeed,
    ) {
        if let Some(value) = one_param(params, 1) {
            self.operation(ChildVtOperation::Tab(constructor(value)), result);
        } else {
            unsupported_csi(result);
        }
    }

    fn edit(
        &mut self,
        params: &[u32],
        constructor: fn(u32) -> ChildVtEdit,
        result: &mut ChildVtFeed,
    ) {
        if let Some(value) = one_param(params, 1) {
            self.operation(ChildVtOperation::Edit(constructor(value)), result);
        } else {
            unsupported_csi(result);
        }
    }

    fn cursor_position_one(&mut self, params: &[u32], column: bool, result: &mut ChildVtFeed) {
        if let Some(value) = one_param(params, 1) {
            let cursor =
                if column { ChildVtCursor::Column(value) } else { ChildVtCursor::Row(value) };
            self.operation(ChildVtOperation::Cursor(cursor), result);
        } else {
            unsupported_csi(result);
        }
    }

    fn cursor_position(&mut self, params: &[u32], result: &mut ChildVtFeed) {
        if params.len() <= 2 {
            let row = params.first().copied().map_or(1, |value| value.max(1));
            let column = params.get(1).copied().map_or(1, |value| value.max(1));
            self.operation(
                ChildVtOperation::Cursor(ChildVtCursor::Position { row, column }),
                result,
            );
        } else {
            unsupported_csi(result);
        }
    }

    fn erase_display(&mut self, params: &[u32], result: &mut ChildVtFeed) {
        if params.len() == 1 && params[0] <= 3 {
            self.operation(
                ChildVtOperation::Erase(ChildVtErase::Display(
                    u8::try_from(params[0]).unwrap_or(0),
                )),
                result,
            );
        } else if params.is_empty() {
            self.operation(ChildVtOperation::Erase(ChildVtErase::Display(0)), result);
        } else {
            unsupported_csi(result);
        }
    }

    fn erase_line(&mut self, params: &[u32], result: &mut ChildVtFeed) {
        if params.len() == 1 && params[0] <= 2 {
            self.operation(
                ChildVtOperation::Erase(ChildVtErase::Line(u8::try_from(params[0]).unwrap_or(0))),
                result,
            );
        } else if params.is_empty() {
            self.operation(ChildVtOperation::Erase(ChildVtErase::Line(0)), result);
        } else {
            unsupported_csi(result);
        }
    }

    fn erase_characters(&mut self, params: &[u32], result: &mut ChildVtFeed) {
        if let Some(value) = one_param(params, 1) {
            self.operation(ChildVtOperation::Erase(ChildVtErase::Characters(value)), result);
        } else {
            unsupported_csi(result);
        }
    }

    fn style(&mut self, params: &[u32], result: &mut ChildVtFeed) {
        let supported = supported_sgr(params);
        if supported.len() != params.len() {
            unsupported_csi(result);
        }
        // An empty list is a reset, so a sequence with nothing known must not become one.
        if params.is_empty() || !supported.is_empty() {
            self.operation(ChildVtOperation::Style(ChildVtStyle { params: supported }), result);
        }
    }

    fn mode(&mut self, private: bool, params: &[u32], enabled: bool, result: &mut ChildVtFeed) {
        if params.is_empty() {
            unsupported_csi(result);
            return;
        }
        for &mode in params {
            self.one_mode(private, mode, enabled, result);
        }
    }

    fn one_mode(&mut self, private: bool, mode: u32, enabled: bool, result: &mut ChildVtFeed) {
        if private && matches!(mode, 47 | 1047 | 1049) {
            self.operation(ChildVtOperation::AlternateScreen { enabled }, result);
        } else if (private
            && matches!(mode, 1 | 6 | 7 | 25 | 1000 | 1002 | 1003 | 1006 | 1015 | 1016 | 2004))
            || (!private && matches!(mode, 4 | 20))
        {
            self.operation(ChildVtOperation::Mode(ChildVtMode { private, mode, enabled }), result);
        } else {
            result.diagnose(
                if private {
                    ChildVtDiagnosticKind::UnsupportedPrivate
                } else {
                    ChildVtDiagnosticKind::Unsupported
                },
                ChildVtControlFamily::Csi,
                None,
            );
        }
    }

    pub(super) fn operation(&mut self, operation: ChildVtOperation, result: &mut ChildVtFeed) {
        if result.operations.len() >= self.limits.max_operations {
            if self.flags & FLAG_OPERATION_LIMIT_REPORTED == 0 {
                self.flags |= FLAG_OPERATION_LIMIT_REPORTED;
                result.diagnose(
                    ChildVtDiagnosticKind::OperationLimit,
                    ChildVtControlFamily::Csi,
                    None,
                );
            }
            return;
        }
        result.operations.push(operation);
    }

    pub(super) fn text(&mut self, character: char, result: &mut ChildVtFeed) {
        let character = if self.line_drawing[usize::from(self.shifted)] {
            line_drawing(character)
        } else {
            character
        };
        self.last_character = Some(character);
        let bytes = character.len_utf8();
        if self.feed_text_bytes.saturating_add(bytes) > self.limits.max_text_bytes {
            self.flush_text(result);
            if self.flags & FLAG_TEXT_LIMIT_REPORTED == 0 {
                self.flags |= FLAG_TEXT_LIMIT_REPORTED;
                result.diagnose(ChildVtDiagnosticKind::TextLimit, ChildVtControlFamily::Utf8, None);
            }
            return;
        }
        self.feed_text_bytes += bytes;
        self.text.push(character);
    }

    pub(super) fn flush_text(&mut self, result: &mut ChildVtFeed) {
        if !self.text.is_empty() {
            let text = core::mem::take(&mut self.text);
            self.operation(ChildVtOperation::Text(text), result);
        }
    }
}

/// Most cells one repeat (`CSI n b`) can fill: the widest row.
const MAX_REPEAT: u32 = 512;

/// DEC Special Graphics, the set `ESC ( 0` selects; ncurses draws boxes with it.
fn line_drawing(character: char) -> char {
    const GLYPHS: [char; 31] = [
        '\u{25c6}', '\u{2592}', '\u{2409}', '\u{240c}', '\u{240d}', '\u{240a}', '\u{b0}', '\u{b1}',
        '\u{2424}', '\u{240b}', '\u{2518}', '\u{2510}', '\u{250c}', '\u{2514}', '\u{253c}',
        '\u{23ba}', '\u{23bb}', '\u{2500}', '\u{23bc}', '\u{23bd}', '\u{251c}', '\u{2524}',
        '\u{2534}', '\u{252c}', '\u{2502}', '\u{2264}', '\u{2265}', '\u{3c0}', '\u{2260}',
        '\u{a3}', '\u{b7}',
    ];
    match u32::from(character).checked_sub(0x60).and_then(|index| usize::try_from(index).ok()) {
        Some(index) => GLYPHS.get(index).copied().unwrap_or(character),
        None => character,
    }
}

fn unsupported_csi(result: &mut ChildVtFeed) {
    result.diagnose(ChildVtDiagnosticKind::Unsupported, ChildVtControlFamily::Csi, None);
}
