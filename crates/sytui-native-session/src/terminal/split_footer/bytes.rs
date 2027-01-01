//! The bytes of each split-footer operation.
//!
//! The footer is addressed relative to the cell the terminal cursor rests on, so it needs no
//! scroll region (terminals ignore a one-line one) and no knowledge of where a resize left it.
//! Between operations the cursor is always on the footer.

use sytui_engine::{default_unicode_profile, segment_utf8};

/// Far enough to reach any screen edge with a relative move, which stops there.
const EDGE: u32 = 9999;

/// To the start of the next row in one step, which scrolls at the foot of the screen.
pub(super) const NEXT_LINE: &[u8] = b"\x1bE";
/// As [`NEXT_LINE`], without scrolling.
pub(super) const NEXT_ROW: &[u8] = b"\x1b[E";

/// Append `CSI count final`; nothing for zero, which terminals would read as one.
pub(super) fn csi(out: &mut Vec<u8>, count: u32, final_byte: char) {
    if count > 0 {
        out.extend_from_slice(format!("\x1b[{count}{final_byte}").as_bytes());
    }
}

/// To the last screen row.
pub(super) fn to_foot(out: &mut Vec<u8>) {
    csi(out, EDGE, 'B');
}

/// To the last cell of the last screen row in one step.
pub(super) fn to_last_cell(out: &mut Vec<u8>) {
    out.extend_from_slice(format!("\x1b[{EDGE};{EDGE}H").as_bytes());
}

/// Delete the cursor's row and all below it.
pub(super) fn delete_below(out: &mut Vec<u8>) {
    csi(out, EDGE, 'M');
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
    make_rows(out, rows, bottom);
    csi(out, u32::from(rows.saturating_sub(1)), 'A');
}

/// As [`reserve`], and stay on the last of them.
pub(super) fn make_rows(out: &mut Vec<u8>, rows: u16, bottom: bool) {
    out.extend(std::iter::repeat_n(b'\n', usize::from(rows.saturating_sub(1))));
    if bottom {
        csi(out, EDGE, 'B');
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
        // Left there, they would make two rows of the footer's first one on a narrower screen.
        erase_in_place(out, 1, b"");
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

/// As [`erase`], with a space left on the last row, which is not blank at any time in between.
pub(super) fn erase_but_for_a_mark(out: &mut Vec<u8>, rows: u16, background: &[u8]) {
    out.extend_from_slice(background);
    for _ in 1..rows {
        out.extend_from_slice(b"\x1b[2K\x1b[B");
    }
    out.extend_from_slice(b"\r \x1b[K\r");
    csi(out, u32::from(rows.saturating_sub(1)), 'A');
}

/// Ends the wrap of the row above into the cursor's in Kitty from 0.43 on, from the first cell of that,
/// which is blank and stays so.
///
/// The wrap is kept in the last cell of the row above, and nothing done to this row ends it. U+FF9E joins the
/// character before it: where the rows are wrapped it goes to that last cell, and the cursor stays. Where
/// they are not it takes the first cell here. So a backspace leads to the cell a space belongs in: there
/// it ends the wrap, and here it keeps the row from being dropped by a resize on the way down and back up,
/// which is right from either cell.
pub(super) const END_WRAP: &[u8] = "\u{ff9e}\x08 \x08\n\x08\r\x1b[K".as_bytes();

/// As [`END_WRAP`] where the other row is on the screen. This one can be at the foot, and nothing scrolls.
pub(super) const END_WRAP_BELOW: &[u8] = "\u{ff9e}\x08 \x08\x08\r\x1b[B\x1b[K".as_bytes();

/// Have the row above the cursor's on the screen in Kitty, where it can be the last one in the scrollback. The
/// screen goes down by a row, and the cursor with it. At its foot that is a blank one.
pub(super) fn show_row_above(out: &mut Vec<u8>) {
    out.extend_from_slice(b"\x1b[1+T\n");
}

/// As [`erase`], without moving the cursor.
pub(super) fn erase_in_place(out: &mut Vec<u8>, rows: u16, background: &[u8]) {
    out.extend_from_slice(background);
    csi(out, u32::from(rows), 'M');
    csi(out, u32::from(rows), 'L');
}

/// Print each line and step to the start of the next one, scrolling at the screen's end. `clears`
/// erases the row each of them starts on.
pub(super) fn print_lines(out: &mut Vec<u8>, lines: &[String], background: &[u8], clears: bool) {
    for line in lines {
        // A row may end in a reset, so the canvas background is set again for each one.
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(background);
        out.push(b'\r');
        if clears {
            out.extend_from_slice(b"\x1b[K");
        }
        push_on_page(out, line.as_bytes(), background);
        out.extend_from_slice(b"\r\n");
    }
}

/// As [`print_lines`] in Kitty, from a blank row on. A line ends in one step: if Kitty got
/// narrower between two, a long one would have other rows, and the next would start on the last of them.
pub(super) fn print_lines_in_kitty(out: &mut Vec<u8>, lines: &[String], background: &[u8]) {
    for line in lines {
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(background);
        push_on_page(out, line.as_bytes(), background);
        out.extend_from_slice(NEXT_LINE);
    }
}

/// Go to the start of a line of `rows` screen rows at most from its last one. tmux goes back from the
/// first column to the row before only where that one wraps into this.
pub(super) fn to_line_start(out: &mut Vec<u8>, rows: usize) {
    out.push(b'\r');
    for _ in 1..rows {
        out.extend_from_slice(b"\x08\r");
    }
}

/// Go back by `cells` cells of a line from the last column of the screen row the cursor is on: to the
/// row that starts `cells` cells before, or the one after it, whatever the screen's width is. The
/// terminal goes on at the end of the row before: Kitty with a backspace (`backspaces`), others in DEC
/// mode 45 (see `SplitFooter::climb_by_cells`).
pub(super) fn back_by_cells(out: &mut Vec<u8>, cells: u16, backspaces: bool) {
    if cells == 0 {
        return;
    }
    out.extend_from_slice(b"\x1b[9999C");
    if backspaces {
        out.extend(std::iter::repeat_n(b'\x08', usize::from(cells)));
    } else {
        csi(out, u32::from(cells), 'D');
    }
}

/// Go up from the first screen row of a line to the line before and back over `cells` cells of that, as in
/// [`back_by_cells`]. With `steps_back` a backspace leads there from the first column.
pub(super) fn up_by_cells(out: &mut Vec<u8>, cells: u16, backspaces: bool, steps_back: bool) {
    if steps_back {
        // Up and to the last column in one step: a Kitty that gets narrower between two would wrap the line there,
        // and the way back from the end of its first part would lead into the line before.
        out.push(b'\r');
        out.extend(std::iter::repeat_n(b'\x08', usize::from(cells) + 1));
    } else {
        out.extend_from_slice(b"\x1b[A");
        back_by_cells(out, cells, backspaces);
    }
}

/// Append `line` with the page's `background` under every cell that names none of its own: a style
/// that goes back to the terminal's background goes back to the page's.
fn push_on_page(out: &mut Vec<u8>, line: &[u8], background: &[u8]) {
    if background.is_empty() {
        out.extend_from_slice(line);
        return;
    }
    let mut rest = line;
    while !rest.is_empty() {
        let (token, after) = rest.split_at(token_length(rest));
        out.extend_from_slice(token);
        rest = after;
        let style = token.strip_prefix(b"\x1b[").and_then(|body| body.strip_suffix(b"m"));
        if !rest.is_empty() && style.is_some_and(ends_on_default_background) {
            out.extend_from_slice(background);
        }
    }
}

/// A style code as it is compared: `00` is the reset and `049` is `49`.
pub(super) fn without_leading_zeros(code: &[u8]) -> &[u8] {
    let zeros = code.iter().take_while(|&&digit| digit == b'0').count();
    &code[zeros..]
}

/// Whether the style parameters `style` leave the terminal's own background set.
fn ends_on_default_background(style: &[u8]) -> bool {
    let mut default = false;
    let mut codes = style.split(|&byte| byte == b';');
    while let Some(code) = codes.next() {
        match without_leading_zeros(code) {
            b"" | b"49" => default = true,
            code @ (b"38" | b"48" | b"58") => {
                default &= code != b"48";
                // The colour's own numbers are not codes.
                let numbers =
                    if codes.next().map(without_leading_zeros) == Some(b"2") { 3 } else { 1 };
                codes.by_ref().take(numbers).for_each(drop);
            }
            [b'4', b'8', b':', ..] | [b'4', b'0'..=b'7'] | [b'1', b'0', b'0'..=b'7'] => {
                default = false;
            }
            _ => {}
        }
    }
    default
}

/// A printed line without its escape sequences, which take no cells.
fn plain(line: &str) -> String {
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
    text
}

/// Screen rows a printed line takes at `columns`.
pub(super) fn screen_rows(line: &str, columns: u16) -> usize {
    wrapped_rows(&plain(line), columns)
}

/// As [`screen_rows`], without the blanks at the line's end.
pub(super) fn text_rows(line: &str, columns: u16) -> usize {
    wrapped_rows(plain(line).trim_end_matches(' '), columns)
}

/// Cells a printed line takes, with the blanks at its end or without.
pub(super) fn line_cells(line: &str, blanks: bool) -> usize {
    let text = plain(line);
    text_width(if blanks { &text } else { text.trim_end_matches(' ') })
}

/// A wide character that does not fit starts the next row.
fn wrapped_rows(text: &str, columns: u16) -> usize {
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

/// The cells written on a footer row, from its first one.
#[derive(Clone, Debug, Default)]
pub(super) struct PaintedRow {
    /// Whether each of them shows something other than a blank.
    cells: Vec<bool>,
}

impl PaintedRow {
    /// Columns written, blanks included.
    pub(super) fn written(&self) -> u16 {
        u16::try_from(self.cells.len()).unwrap_or(u16::MAX)
    }

    /// Columns up to the last one that shows something.
    pub(super) fn text(&self) -> u16 {
        let last = self.cells.iter().rposition(|&shown| shown);
        last.map_or(0, |last| u16::try_from(last + 1).unwrap_or(u16::MAX))
    }

    pub(super) fn clear(&mut self) {
        self.cells.clear();
    }

    /// The row was drawn on a screen of `columns`: what goes past its edge is written over the last cell.
    pub(super) fn cut(&mut self, columns: u16) {
        let columns = usize::from(columns);
        if self.cells.len() > columns {
            let shown = self.cells.last().copied().unwrap_or_default();
            self.cells.truncate(columns);
            if let Some(edge) = self.cells.last_mut() {
                *edge = shown;
            }
        }
    }

    /// Record `text` written from `column` on, and return its columns.
    pub(super) fn write(&mut self, column: u16, text: &str) -> u16 {
        if text.is_ascii() {
            for (at, byte) in (usize::from(column)..).zip(text.bytes()) {
                self.fill(at, 1, byte != b' ');
            }
            return u16::try_from(text.len()).unwrap_or(u16::MAX);
        }
        let mut at = usize::from(column);
        for cluster in segment_utf8(text.as_bytes(), default_unicode_profile()).clusters() {
            self.fill(at, cluster.width, cluster.text != " ");
            at += cluster.width;
        }
        u16::try_from(at - usize::from(column)).unwrap_or(u16::MAX)
    }

    /// Record `count` cells from `column` on.
    fn fill(&mut self, column: usize, count: usize, shown: bool) {
        let end = column + count;
        if self.cells.len() < end {
            self.cells.resize(end, false);
        }
        self.cells[column..end].fill(shown);
    }
}

/// Where a frame left the cursor, as footer-relative zero-based cells.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Cell {
    pub(super) row: u16,
    pub(super) column: u16,
}

/// What a frame writes on every so many rows on its way over the footer.
#[derive(Clone, Copy, Debug)]
pub(super) struct Mark {
    pub(super) text: &'static [u8],
    /// Each row whose number this divides has it.
    pub(super) every: u16,
}

impl Mark {
    pub(super) const NONE: Self = Self { text: b"", every: 1 };

    pub(super) const fn is_on(self, row: u16) -> bool {
        !self.text.is_empty() && row.is_multiple_of(self.every)
    }
}

/// Where [`relative`] left the cursor.
pub(super) struct Placed {
    pub(super) cursor: Cell,
    /// The frame's last cursor address is below the footer, so the cursor is not on it.
    pub(super) clipped: bool,
    /// The bytes of the frame's last move and the row it started on, where nothing is drawn after it.
    last_move: Option<(std::ops::Range<usize>, u16)>,
    /// The rows `mark` was written on, in order.
    pub(super) marked: Vec<u16>,
}

impl Placed {
    /// Have the way from the last thing drawn to the cursor lead over `foot`, the footer's last row.
    /// Line feeds bring that back where the screen has dropped it, and the way up from there ends on
    /// the row the cursor counts as being on. `mark` is written there.
    pub(super) fn pass_foot(&self, out: &mut Vec<u8>, foot: u16, mark: &[u8]) {
        let (range, from) =
            self.last_move.clone().unwrap_or((out.len()..out.len(), self.cursor.row));
        let mut way = vec![b'\n'; usize::from(foot - from)];
        way.extend_from_slice(mark);
        csi(&mut way, u32::from(foot - self.cursor.row), 'A');
        csi(&mut way, u32::from(self.cursor.column) + 1, 'G');
        out.splice(range, way);
    }
}

/// Append `frame` with its absolute cursor addresses (`CSI row ; column H`) turned into moves
/// relative to the footer's top row, where the cursor starts.
///
/// `painted` holds one entry for each footer row: what is written on it so far. A frame laid
/// out for a taller footer draws nothing below the last of them, where it would land on rows that
/// are not the footer's. `feeds` goes down with line feeds, which also get to rows the screen has
/// dropped. `mark` is written after each move to a row that has it, and after one that leads up again.
pub(super) fn relative(
    out: &mut Vec<u8>,
    frame: &[u8],
    painted: &mut [PaintedRow],
    feeds: bool,
    mark: Mark,
) -> Placed {
    let mut marked = Vec::new();
    let mut cell = Cell::default();
    let mut column = 0_u16;
    let mut clipped = false;
    let mut last_move = None;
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
                let start = out.len();
                if row > cell.row && feeds {
                    out.extend(std::iter::repeat_n(b'\n', usize::from(row - cell.row)));
                } else if row > cell.row {
                    csi(out, u32::from(row - cell.row), 'B');
                } else {
                    csi(out, u32::from(cell.row - row), 'A');
                }
                if at == 0 {
                    out.push(b'\r');
                } else {
                    csi(out, u32::from(at) + 1, 'G');
                }
                last_move = Some((start..out.len(), cell.row));
                let goes_up = row < cell.row && !mark.text.is_empty();
                if (mark.is_on(row) || goes_up) && marked.last() != Some(&row) {
                    out.extend_from_slice(mark.text);
                    marked.push(row);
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
            last_move = None;
            let columns = sized_width(sized);
            painted[usize::from(cell.row)].fill(usize::from(column), usize::from(columns), true);
            column = column.saturating_add(columns);
        } else if token.first() != Some(&0x1b) {
            if clipped {
                continue;
            }
            last_move = None;
            let text = String::from_utf8_lossy(token);
            column = column.saturating_add(painted[usize::from(cell.row)].write(column, &text));
        }
        out.extend_from_slice(token);
    }
    Placed { cursor: cell, clipped, last_move, marked }
}

/// Bytes of the control sequence, command string, or run of text that `rest` starts with.
pub(super) fn token_length(rest: &[u8]) -> usize {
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
        // Any other string goes on over BEL. One wrapped for tmux has each ESC in it twice.
        Some(b'_' | b'P' | b'^') => {
            let mut end = 2;
            while end < rest.len() && !rest[end..].starts_with(b"\x1b\\") {
                end += 1 + usize::from(rest[end..].starts_with(b"\x1b\x1b"));
            }
            rest.len().min(end + 2)
        }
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
pub(super) fn text_width(text: &str) -> usize {
    if text.is_ascii() {
        return text.len();
    }
    let profile = default_unicode_profile();
    segment_utf8(text.as_bytes(), profile).clusters().iter().map(|cluster| cluster.width).sum()
}

/// Bytes of the start of `text` that takes `columns` at most.
pub(super) fn length_of_cells(text: &str, columns: usize) -> usize {
    if text.is_ascii() {
        return text.len().min(columns);
    }
    let mut taken = (0, 0);
    for cluster in segment_utf8(text.as_bytes(), default_unicode_profile()).clusters() {
        if taken.0 + cluster.width > columns {
            break;
        }
        taken = (taken.0 + cluster.width, taken.1 + cluster.text.len());
    }
    taken.1
}

/// The zero-based cell of a cursor position parameter list; an omitted value is the first.
pub(super) fn address(parameters: &[u8]) -> Option<(u16, u16)> {
    let text = std::str::from_utf8(parameters).ok()?;
    let (row, column) = text.split_once(';').unwrap_or((text, ""));
    let value = |text: &str| {
        if text.is_empty() { Some(1_u16) } else { text.parse().ok() }
    };
    Some((value(row)?.saturating_sub(1), value(column)?.saturating_sub(1)))
}

/// `bytes` as a single synchronized block, without those inside.
pub(super) fn one_block(bytes: &[u8]) -> Vec<u8> {
    let (begin, end) = (super::BEGIN_SYNCHRONIZED, super::END_SYNCHRONIZED);
    let mut out = Vec::with_capacity(begin.len() + bytes.len() + end.len());
    out.extend_from_slice(begin);
    let mut rest = bytes;
    while let Some(at) = rest.windows(begin.len()).position(|piece| piece == begin || piece == end)
    {
        out.extend_from_slice(&rest[..at]);
        rest = &rest[at + begin.len()..];
    }
    out.extend_from_slice(rest);
    out.extend_from_slice(end);
    out
}

/// Whether `frame` leaves the cursor on a caret, or `None` when it does not touch it. A caret drawn
/// as a picture has the cursor on its cell unseen: that frame ends in a cursor address.
pub(super) fn rests_on_caret(frame: &[u8]) -> Option<bool> {
    let body = frame.strip_suffix(super::END_SYNCHRONIZED).unwrap_or(frame);
    let last = body.iter().rposition(|&byte| byte == 0x1b).map(|start| &body[start..]);
    let parameters = last.and_then(|last| last.strip_prefix(b"\x1b[")?.strip_suffix(b"H"));
    if parameters.and_then(address).is_some() {
        return Some(true);
    }
    let last = |needle: &[u8]| frame.windows(needle.len()).rposition(|window| window == needle);
    let (show, hide) = (last(b"\x1b[?25h"), last(b"\x1b[?25l"));
    (show.is_some() || hide.is_some()).then_some(show > hide)
}

/// The page's own background as a complete frame names it right after its clear, as the sequence
/// that sets it; empty for the terminal's own. Rows scrolled in or freed beside the footer take it,
/// so they match the page.
pub(super) fn canvas(frame: &[u8]) -> &[u8] {
    let Some(sequence) = frame.strip_prefix(b"\x1b[H") else { return &[] };
    // Anything else can stand there: a cursor address where the first rows are blank, or the style
    // of the first cell, which starts with a reset.
    let token = &sequence[..token_length(sequence)];
    let style = token.strip_prefix(b"\x1b[").and_then(|body| body.strip_suffix(b"m"));
    let code = style.and_then(|style| style.split(|byte| matches!(byte, b';' | b':')).next());
    match code {
        Some([b'4', b'0'..=b'8'] | [b'1', b'0', b'0'..=b'7']) => token,
        _ => &[],
    }
}
