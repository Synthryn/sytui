//! Translation of parsed child output into typed screen operations such as styled text.

use super::validation::{one_param, sgr_supported};
use super::{
    ChildVtControlFamily, ChildVtCursor, ChildVtDiagnostic, ChildVtDiagnosticKind, ChildVtEdit,
    ChildVtErase, ChildVtFeed, ChildVtMode, ChildVtOperation, ChildVtParser, ChildVtReport,
    ChildVtStyle, FLAG_DIAGNOSTIC_LIMIT_REPORTED, FLAG_OPERATION_LIMIT_REPORTED,
    FLAG_TEXT_LIMIT_REPORTED, MAX_DIAGNOSTICS_PER_FEED,
};

impl ChildVtParser {
    pub(super) fn dispatch_csi(
        &mut self,
        private: Option<u8>,
        intermediates: &[u8],
        params: &[u32],
        final_byte: u8,
        result: &mut ChildVtFeed,
    ) {
        if private.is_some_and(|marker| marker != b'?') {
            self.diagnostic(
                result,
                ChildVtDiagnosticKind::UnsupportedPrivate,
                ChildVtControlFamily::Csi,
                Some(final_byte),
            );
            return;
        }
        if !intermediates.is_empty() {
            self.diagnostic(
                result,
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
            self.diagnostic(
                result,
                ChildVtDiagnosticKind::UnsupportedPrivate,
                ChildVtControlFamily::Csi,
                Some(final_byte),
            );
            return;
        }
        match final_byte {
            b'A' => self.cursor_one(params, ChildVtCursor::Up, result),
            b'B' => self.cursor_one(params, ChildVtCursor::Down, result),
            b'C' => self.cursor_one(params, ChildVtCursor::Right, result),
            b'D' => self.cursor_one(params, ChildVtCursor::Left, result),
            b'E' => self.cursor_one(params, ChildVtCursor::NextLine, result),
            b'F' => self.cursor_one(params, ChildVtCursor::PreviousLine, result),
            b'G' | b'`' => self.cursor_position_one(params, true, result),
            b'd' => self.cursor_position_one(params, false, result),
            b'H' | b'f' => self.cursor_position(params, result),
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
            b'h' | b'l' => self.mode(is_private, params, final_byte == b'h', result),
            b's' if !is_private && params.is_empty() => {
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::Save), result);
            }
            b'u' if !is_private && params.is_empty() => {
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::Restore), result);
            }
            _ => self.diagnostic(
                result,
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
            self.unsupported_csi(result, None);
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
            self.unsupported_csi(result, None);
        }
    }

    fn cursor_position_one(&mut self, params: &[u32], column: bool, result: &mut ChildVtFeed) {
        if let Some(value) = one_param(params, 1) {
            let cursor =
                if column { ChildVtCursor::Column(value) } else { ChildVtCursor::Row(value) };
            self.operation(ChildVtOperation::Cursor(cursor), result);
        } else {
            self.unsupported_csi(result, None);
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
            self.unsupported_csi(result, None);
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
            self.unsupported_csi(result, None);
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
            self.unsupported_csi(result, None);
        }
    }

    fn erase_characters(&mut self, params: &[u32], result: &mut ChildVtFeed) {
        if let Some(value) = one_param(params, 1) {
            self.operation(ChildVtOperation::Erase(ChildVtErase::Characters(value)), result);
        } else {
            self.unsupported_csi(result, None);
        }
    }

    fn style(&mut self, params: &[u32], result: &mut ChildVtFeed) {
        if sgr_supported(params) {
            self.operation(
                ChildVtOperation::Style(ChildVtStyle { params: params.to_vec() }),
                result,
            );
        } else {
            self.unsupported_csi(result, None);
        }
    }

    fn mode(&mut self, private: bool, params: &[u32], enabled: bool, result: &mut ChildVtFeed) {
        if params.len() != 1 {
            self.unsupported_csi(result, None);
            return;
        }
        let mode = params[0];
        if private && matches!(mode, 47 | 1047 | 1049) {
            self.operation(ChildVtOperation::AlternateScreen { enabled }, result);
        } else if (private
            && matches!(mode, 1 | 25 | 1000 | 1002 | 1003 | 1006 | 1015 | 1016 | 2004))
            || (!private && matches!(mode, 4 | 20))
        {
            self.operation(ChildVtOperation::Mode(ChildVtMode { private, mode, enabled }), result);
        } else {
            self.diagnostic(
                result,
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

    fn unsupported_csi(&mut self, result: &mut ChildVtFeed, byte: Option<u8>) {
        self.diagnostic(
            result,
            ChildVtDiagnosticKind::Unsupported,
            ChildVtControlFamily::Csi,
            byte,
        );
    }

    pub(super) fn operation(&mut self, operation: ChildVtOperation, result: &mut ChildVtFeed) {
        if result.operations.len() >= self.limits.max_operations {
            if self.flags & FLAG_OPERATION_LIMIT_REPORTED == 0 {
                self.flags |= FLAG_OPERATION_LIMIT_REPORTED;
                self.diagnostic(
                    result,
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
        let bytes = character.len_utf8();
        if self.feed_text_bytes.saturating_add(bytes) > self.limits.max_text_bytes {
            self.flush_text(result);
            if self.flags & FLAG_TEXT_LIMIT_REPORTED == 0 {
                self.flags |= FLAG_TEXT_LIMIT_REPORTED;
                self.diagnostic(
                    result,
                    ChildVtDiagnosticKind::TextLimit,
                    ChildVtControlFamily::Utf8,
                    None,
                );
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

    pub(super) fn diagnostic(
        &mut self,
        result: &mut ChildVtFeed,
        kind: ChildVtDiagnosticKind,
        family: ChildVtControlFamily,
        byte: Option<u8>,
    ) {
        if result.diagnostics.len() >= MAX_DIAGNOSTICS_PER_FEED {
            if self.flags & FLAG_DIAGNOSTIC_LIMIT_REPORTED == 0 {
                self.flags |= FLAG_DIAGNOSTIC_LIMIT_REPORTED;
            }
            return;
        }
        result.diagnostics.push(ChildVtDiagnostic { kind, family, byte });
    }
}
