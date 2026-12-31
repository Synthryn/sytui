//! The answers as the input parser hands them over.

use sytui_terminal::{
    InputEvent, InputReplyKind, TerminalInputEvent, parse_cursor_position_report,
};

use super::Size;

pub(super) fn answered_size(record: &TerminalInputEvent) -> Option<Size> {
    let InputEvent::Reply { kind: InputReplyKind::Csi, command, payload } = &record.event else {
        return None;
    };
    let (rows, columns) = payload.strip_prefix("8;").filter(|_| command == "t")?.split_once(';')?;
    let side = |text: &str| text.parse::<u16>().ok().filter(|&side| side > 0);
    Some((side(columns)?, side(rows)?))
}

/// The row of a cursor in the first column, from zero.
pub(super) fn answered_row(record: &TerminalInputEvent) -> Option<u16> {
    let InputEvent::Reply { kind: InputReplyKind::Csi, command, payload } = &record.event else {
        return None;
    };
    let (row, column) = parse_cursor_position_report(payload).filter(|_| command == "R")?;
    if column == 1 { row.checked_sub(1) } else { None }
}
