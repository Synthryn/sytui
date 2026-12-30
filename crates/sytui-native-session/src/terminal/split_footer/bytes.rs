//! The bytes of each split-footer operation.
//!
//! The footer is addressed relative to the cell the terminal cursor rests on, so it needs no
//! scroll region (terminals ignore a one-line one) and no knowledge of where a resize left it.
//! Between operations the cursor is always on the footer.

use std::fmt::Write as _;

use sytui_engine::{default_unicode_profile, segment_utf8};

/// Far enough to reach any screen edge with a relative move, which stops there.
const EDGE: u32 = 9999;

/// Append `CSI count final`; nothing for zero, which terminals would read as one.
pub(super) fn csi(out: &mut Vec<u8>, count: u32, final_byte: char) {
    if count > 0 {
        out.extend_from_slice(format!("\x1b[{count}{final_byte}").as_bytes());
    }
}

/// From the footer's row `row` to the first column of its top row.
pub(super) fn to_top(out: &mut Vec<u8>, row: u16) {
    out.push(b'\r');
    csi(out, u32::from(row), 'A');
}

/// Make `rows` free rows from the cursor down, scrolling what is above them into history when the
/// screen ends first, and leave the cursor on the first of them. `bottom` then drops them to the
/// foot of the screen.
pub(super) fn reserve(out: &mut Vec<u8>, rows: u16, bottom: bool) {
    let below = u32::from(rows.saturating_sub(1));
    out.extend(std::iter::repeat_n(b'\n', below as usize));
    csi(out, below, 'A');
    if bottom {
        csi(out, EDGE, 'B');
        csi(out, below, 'A');
    }
    out.push(b'\r');
}

/// The first placement. At the bottom, what is on screen scrolls up by the footer height; at the
/// cursor, a line holding unfinished output is closed first.
pub(super) fn start(out: &mut Vec<u8>, rows: u16, columns: u16, bottom: bool) {
    if bottom {
        csi(out, EDGE, 'B');
        out.extend(std::iter::repeat_n(b'\n', usize::from(rows)));
        csi(out, u32::from(rows.saturating_sub(1)), 'A');
        out.push(b'\r');
    } else {
        // Spaces to the last column wrap to a new line only when the cursor was not at the first.
        out.extend(std::iter::repeat_n(b' ', usize::from(columns.saturating_sub(1))));
        out.push(b'\r');
        reserve(out, rows, false);
    }
}

/// Erase the footer's `rows` rows with `background`, starting and ending on its top row.
pub(super) fn erase(out: &mut Vec<u8>, rows: u16, background: &[u8]) {
    out.extend_from_slice(background);
    for row in 0..rows {
        if row > 0 {
            out.extend_from_slice(b"\x1b[B");
        }
        out.extend_from_slice(b"\x1b[2K");
    }
    csi(out, u32::from(rows.saturating_sub(1)), 'A');
}

/// Insert `lines` above the footer of `footer_rows` rows, moving the footer down without
/// repainting it. `lines` must fit beside the footer. They take the `spare` blank rows right above
/// the footer first.
pub(super) fn insert_above(
    out: &mut Vec<u8>,
    lines: &[String],
    screen_rows: usize,
    footer_rows: u16,
    spare: u16,
    background: &[u8],
) {
    let count = u32::try_from(screen_rows).unwrap_or(u32::MAX);
    let used = count.min(u32::from(spare));
    let needed = count - used;
    let below = u32::from(footer_rows.saturating_sub(1));
    // Make room under the footer first, so the inserted lines push no footer row off the screen.
    csi(out, below, 'B');
    out.extend(std::iter::repeat_n(b'\n', needed as usize));
    csi(out, below.saturating_add(needed), 'A');
    out.extend_from_slice(b"\x1b[0m");
    out.extend_from_slice(background);
    csi(out, needed, 'L');
    csi(out, u32::from(spare), 'A');
    print_lines(out, lines, background);
    csi(out, u32::from(spare) - used, 'B');
}

/// Print each line and step to the start of the next one, scrolling at the screen's end.
pub(super) fn print_lines(out: &mut Vec<u8>, lines: &[String], background: &[u8]) {
    for line in lines {
        // A row may end in a reset, so the canvas background is set again for each one.
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(background);
        out.push(b'\r');
        out.extend_from_slice(line.as_bytes());
        out.extend_from_slice(b"\r\n");
    }
}

/// Screen rows a printed line takes at `columns`: escape sequences take no cells, and a wide
/// character that does not fit starts the next row.
pub(super) fn screen_rows(line: &str, columns: u16) -> usize {
    let mut text = String::with_capacity(line.len());
    let mut characters = line.chars();
    while let Some(character) = characters.next() {
        if character != '\x1b' {
            text.push(character);
            continue;
        }
        match characters.next() {
            // A control sequence ends at its first byte in `@..~`.
            Some('[') => _ = characters.find(|next| ('@'..='~').contains(next)),
            // A command string (link, mark) ends at BEL or `ESC \`.
            Some(']') => {
                let end = characters.find(|next| matches!(next, '\x07' | '\x1b'));
                if end == Some('\x1b') {
                    characters.next();
                }
            }
            _ => {}
        }
    }
    let columns = usize::from(columns.max(1));
    let mut rows = 1;
    let mut used = 0;
    for cluster in segment_utf8(text.as_bytes(), default_unicode_profile()).clusters() {
        if used + cluster.width > columns {
            rows += 1;
            used = 0;
        }
        used += cluster.width;
    }
    rows
}

/// Where a frame left the cursor, as footer-relative zero-based cells.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Cell {
    pub(super) row: u16,
    pub(super) column: u16,
}

/// Where [`relative`] left the cursor.
pub(super) struct Placed {
    pub(super) cursor: Cell,
    /// The frame's last cursor address is below the footer, so the cursor is not on it.
    pub(super) clipped: bool,
}

/// Append `frame` with its absolute cursor addresses (`CSI row ; column H`) turned into moves
/// relative to the footer's top row, where the cursor starts.
///
/// `painted` holds one entry for each footer row: the columns written on it so far. A frame laid
/// out for a taller footer draws nothing below the last of them, where it would land on rows that
/// are not the footer's.
pub(super) fn relative(out: &mut Vec<u8>, frame: &[u8], painted: &mut [u16]) -> Placed {
    let mut cell = Cell::default();
    let mut column = 0_u16;
    let mut clipped = false;
    let mut index = 0;
    while index < frame.len() {
        let rest = &frame[index..];
        let length = token_length(rest);
        let token = &rest[..length];
        index += length;
        if let Some(body) = token.strip_prefix(b"\x1b[") {
            let Some((&last, parameters)) = body.split_last() else {
                continue;
            };
            if last == b'H'
                && let Some((row, at)) = address(parameters)
            {
                clipped = usize::from(row) >= painted.len();
                if clipped {
                    continue;
                }
                if row > cell.row {
                    csi(out, u32::from(row - cell.row), 'B');
                } else {
                    csi(out, u32::from(cell.row - row), 'A');
                }
                if at == 0 {
                    out.push(b'\r');
                } else {
                    csi(out, u32::from(at) + 1, 'G');
                }
                cell = Cell { row, column: at };
                column = at;
                continue;
            }
            // Below the footer only what draws nothing and moves nothing goes on.
            if clipped && !matches!(last, b'm' | b'h' | b'l' | b'q') {
                continue;
            }
            if last == b'C' {
                let gap = std::str::from_utf8(parameters).ok().and_then(|text| text.parse().ok());
                column = column.saturating_add(gap.unwrap_or(1_u16).max(1));
            }
        } else if let Some(sized) = token.strip_prefix(b"\x1b]66;") {
            if clipped {
                continue;
            }
            column = column.saturating_add(sized_width(sized));
            paint(painted, cell.row, column);
        } else if token.first() != Some(&0x1b) {
            if clipped {
                continue;
            }
            let width = std::str::from_utf8(token).map_or(token.len(), text_width);
            column = column.saturating_add(u16::try_from(width).unwrap_or(u16::MAX));
            paint(painted, cell.row, column);
        }
        out.extend_from_slice(token);
    }
    Placed { cursor: cell, clipped }
}

fn paint(painted: &mut [u16], row: u16, column: u16) {
    if let Some(width) = painted.get_mut(usize::from(row)) {
        *width = (*width).max(column);
    }
}

/// Bytes of the control sequence, command string, or run of text that `rest` starts with.
fn token_length(rest: &[u8]) -> usize {
    if rest.first() != Some(&0x1b) {
        return rest.iter().position(|&byte| byte == 0x1b).unwrap_or(rest.len());
    }
    match rest.get(1) {
        Some(b'[') => rest[2..]
            .iter()
            .position(|byte| (0x40..=0x7e).contains(byte))
            .map_or(rest.len(), |end| end + 3),
        // A command string ends at BEL or `ESC \`.
        Some(b']') => rest[2..]
            .iter()
            .position(|&byte| byte == 0x07 || byte == 0x1b)
            .map_or(rest.len(), |end| end + 3 + usize::from(rest[end + 2] == 0x1b)),
        _ => rest.len().min(2),
    }
}

/// Columns a block of Kitty's text sizing takes: `s=` cells for each of the `w=` it states, or for
/// each of its text where it states none.
fn sized_width(block: &[u8]) -> u16 {
    let block = std::str::from_utf8(block).unwrap_or_default();
    let (keys, text) = block.split_once(';').unwrap_or((block, ""));
    let value = |name: &str| {
        let mut pairs = keys.split(':').filter_map(|pair| pair.split_once('='));
        pairs.find(|(key, _)| *key == name).and_then(|(_, value)| value.parse::<u16>().ok())
    };
    let cells = value("w").filter(|cells| *cells > 0).unwrap_or_else(|| {
        let text = text.strip_suffix("\x1b\\").or_else(|| text.strip_suffix('\x07'));
        u16::try_from(text.map_or(0, text_width)).unwrap_or(u16::MAX)
    });
    value("s").unwrap_or(1).saturating_mul(cells)
}

/// Columns a run of printed text takes.
fn text_width(text: &str) -> usize {
    if text.is_ascii() {
        return text.len();
    }
    let profile = default_unicode_profile();
    segment_utf8(text.as_bytes(), profile).clusters().iter().map(|cluster| cluster.width).sum()
}

/// The zero-based cell of a cursor position parameter list; an omitted value is the first.
fn address(parameters: &[u8]) -> Option<(u16, u16)> {
    let text = std::str::from_utf8(parameters).ok()?;
    let (row, column) = text.split_once(';').unwrap_or((text, ""));
    let value = |text: &str| {
        if text.is_empty() { Some(1_u16) } else { text.parse().ok() }
    };
    Some((value(row)?.saturating_sub(1), value(column)?.saturating_sub(1)))
}

/// Whether `frame` leaves the caret shown or hidden, or `None` when it does not touch it.
pub(super) fn shows_caret(frame: &[u8]) -> Option<bool> {
    let last = |needle: &[u8]| frame.windows(needle.len()).rposition(|window| window == needle);
    let (show, hide) = (last(b"\x1b[?25h"), last(b"\x1b[?25l"));
    (show.is_some() || hide.is_some()).then_some(show > hide)
}

/// The background SGR a complete frame paints its first cell with, or empty for the terminal
/// default. Rows scrolled in or freed beside the footer take this background, so they match the
/// painted canvas instead of showing the terminal's own colour.
pub(super) fn leading_background(frame: &[u8]) -> Vec<u8> {
    let mut background: Vec<String> = Vec::new();
    let mut index = 0;
    while index < frame.len() {
        match frame[index] {
            0x1b if frame.get(index + 1) == Some(&b'[') => {
                let start = index + 2;
                let Some(length) =
                    frame[start..].iter().position(|byte| (0x40..=0x7e).contains(byte))
                else {
                    break;
                };
                if frame[start + length] == b'm' {
                    apply_sgr(&frame[start..start + length], &mut background);
                }
                index = start + length + 1;
            }
            0x1b if frame.get(index + 1) == Some(&b']') => {
                let rest = &frame[index + 2..];
                let end = rest.iter().position(|&byte| byte == 0x07 || byte == 0x1b);
                index += 2 + end.map_or(rest.len(), |end| end + usize::from(rest[end] == 0x07) + 1);
            }
            0x1b => index += 2,
            byte if byte < 0x20 => index += 1,
            _ => break,
        }
    }
    let mut sequence = String::new();
    if !background.is_empty() {
        let _written = write!(sequence, "\x1b[{}m", background.join(";"));
    }
    sequence.into_bytes()
}

/// Fold one SGR parameter list into the active background parameters.
fn apply_sgr(parameters: &[u8], background: &mut Vec<String>) {
    let text = String::from_utf8_lossy(parameters);
    let mut tokens = text.split(';');
    while let Some(token) = tokens.next() {
        match token.parse::<u16>().unwrap_or(0) {
            0 | 49 => background.clear(),
            code @ (40..=47 | 100..=107) => *background = vec![code.to_string()],
            48 => {
                let kind = tokens.next().unwrap_or_default();
                let count = if kind == "2" { 3 } else { 1 };
                let mut next = vec!["48".to_owned(), kind.to_owned()];
                next.extend(tokens.by_ref().take(count).map(str::to_owned));
                *background = next;
            }
            38 => {
                let count = if tokens.next() == Some("2") { 3 } else { 1 };
                tokens.by_ref().take(count).for_each(drop);
            }
            _ => {}
        }
    }
}
