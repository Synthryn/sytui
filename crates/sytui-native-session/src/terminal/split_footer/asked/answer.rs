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
    let (row, column) = answered_cursor(record)?;
    if column == 1 { row.checked_sub(1) } else { None }
}

/// The size, from the cursor in the last corner. A row is asked for in the first column.
pub(super) fn answered_corner(record: &TerminalInputEvent) -> Option<Size> {
    answered_cursor(record)
        .filter(|&(row, column)| row > 0 && column > 1)
        .map(|(row, column)| (column, row))
}

fn answered_cursor(record: &TerminalInputEvent) -> Option<(u16, u16)> {
    let InputEvent::Reply { kind: InputReplyKind::Csi, command, payload } = &record.event else {
        return None;
    };
    parse_cursor_position_report(payload).filter(|_| command == "R")
}
