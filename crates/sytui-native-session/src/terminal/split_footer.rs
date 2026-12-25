//! Split-footer output: a live footer on the main screen under rows committed to scrollback.

use std::sync::atomic::AtomicBool;

use sytui_terminal::KittyFrameEnvelope;

use super::{NativeTerminal, NativeTerminalBackend};
use crate::{BindingError, BindingResult};

/// The footer of a split-footer terminal; its rows are the requested height before clamping.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct SplitFooter {
    pub(super) rows: u16,
}

impl SplitFooter {
    /// Rows the footer occupies on a terminal of `terminal_rows`.
    fn effective(self, terminal_rows: u16) -> u16 {
        self.rows.min(terminal_rows).max(1)
    }

    /// Zero-based row where the footer starts.
    fn offset(self, terminal_rows: u16) -> u16 {
        terminal_rows - self.effective(terminal_rows)
    }
}

const BEGIN_SYNCHRONIZED: &[u8] = b"\x1b[?2026h";
const CLEAR_SCREEN: &[u8] = b"\x1b[2J";
/// Erase from the cursor to the end of the screen.
const CLEAR_BELOW: &[u8] = b"\x1b[J";

/// A frame confined to the footer region: origin mode puts the frame's row 0 at the region top.
/// A complete frame opens by clearing the screen; at the footer that clear stops at the region
/// top, so the rows above keep what was written there.
fn frame_bytes(
    footer: SplitFooter,
    terminal_rows: u16,
    frame: &[u8],
    background: &[u8],
) -> Vec<u8> {
    let mut bytes =
        format!("\x1b[{};{terminal_rows}r\x1b[?6h\x1b[H", footer.offset(terminal_rows) + 1)
            .into_bytes();
    let synchronized =
        usize::from(frame.starts_with(BEGIN_SYNCHRONIZED)) * BEGIN_SYNCHRONIZED.len();
    match frame[synchronized..].strip_prefix(CLEAR_SCREEN) {
        Some(rest) => {
            bytes.extend_from_slice(&frame[..synchronized]);
            bytes.extend_from_slice(b"\x1b[H");
            bytes.extend_from_slice(background);
            bytes.extend_from_slice(CLEAR_BELOW);
            bytes.extend_from_slice(rest);
        }
        None => bytes.extend_from_slice(frame),
    }
    bytes.extend_from_slice(b"\x1b[0m\x1b[?6l\x1b[r");
    // Leaving origin mode and the margins homes the cursor, so a shown caret is parked again at
    // its absolute cell.
    if let Some((row, column)) = parked_caret(frame) {
        let row = usize::from(footer.offset(terminal_rows)) + row;
        bytes.extend_from_slice(format!("\x1b[{row};{column}H").as_bytes());
    }
    bytes
}

/// The background SGR a complete frame paints its first cell with, or empty for the terminal
/// default. Rows scrolled in or freed beside the footer take this background, so they match the
/// painted canvas instead of showing the terminal's own colour.
fn leading_background(frame: &[u8]) -> Vec<u8> {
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
    if background.is_empty() {
        Vec::new()
    } else {
        format!("\x1b[{}m", background.join(";")).into_bytes()
    }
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

/// The footer-relative one-based cell where the frame leaves the cursor shown, if it does.
fn parked_caret(frame: &[u8]) -> Option<(usize, usize)> {
    const SHOW: &[u8] = b"\x1b[?25h";
    const HIDE: &[u8] = b"\x1b[?25l";
    let last = |needle: &[u8]| frame.windows(needle.len()).rposition(|window| window == needle);
    let show = last(SHOW)?;
    if last(HIDE).is_some_and(|hide| hide > show) {
        return None;
    }
    let before = &frame[..show];
    let open = before.windows(2).rposition(|window| window == b"\x1b[")?;
    let position = std::str::from_utf8(before[open + 2..].strip_suffix(b"H")?).ok()?;
    let (row, column) = position.split_once(';')?;
    Some((row.parse().ok()?, column.parse().ok()?))
}

/// Row that closes the area above the footer; the whole screen when the footer fills it.
fn bottom_above(footer: SplitFooter, terminal_rows: u16) -> u16 {
    match footer.offset(terminal_rows) {
        0 => terminal_rows,
        offset => offset,
    }
}

fn resize_bytes(before: u16, after: u16, terminal_rows: u16, background: &[u8]) -> Vec<u8> {
    let mut bytes = b"\x1b[?2026h\x1b[0m".to_vec();
    // Scrolled-in and erased rows take the active background, so it is the canvas one.
    bytes.extend_from_slice(background);
    if after > before {
        let above = terminal_rows - before;
        bytes.extend_from_slice(format!("\x1b[1;{above}r\x1b[{above};1H").as_bytes());
        bytes.extend(std::iter::repeat_n(b'\n', usize::from(after - before)));
        bytes.extend_from_slice(b"\x1b[0m\x1b[r");
    } else {
        // Scroll the area down so its content stays against the footer; the rows pushed off
        // the bottom are the freed ones, and the rows that appear at the top take the canvas.
        let above = terminal_rows - after;
        bytes.extend_from_slice(
            format!("\x1b[1;{above}r\x1b[1;1H\x1b[{}T\x1b[r", before - after).as_bytes(),
        );
    }
    bytes.extend_from_slice(b"\x1b[0m\x1b[?2026l");
    bytes
}

fn write_above_bytes(
    footer: SplitFooter,
    terminal_rows: u16,
    rows: &[String],
    background: &[u8],
) -> Vec<u8> {
    let bottom = bottom_above(footer, terminal_rows);
    let mut bytes = format!("\x1b[?2026h\x1b[0m\x1b[1;{bottom}r\x1b[{bottom};1H").into_bytes();
    for row in rows {
        // A row may end in a reset, so the canvas background is set again before each scroll.
        bytes.extend_from_slice(background);
        bytes.extend_from_slice(b"\r\n");
        bytes.extend_from_slice(row.as_bytes());
    }
    bytes.extend_from_slice(b"\x1b[0m\x1b[r\x1b[?2026l");
    bytes
}

fn clear_scrollback_bytes(background: &[u8]) -> Vec<u8> {
    let mut bytes = b"\x1b[?2026h\x1b[0m\x1b[r".to_vec();
    bytes.extend_from_slice(background);
    bytes.extend_from_slice(b"\x1b[2J\x1b[3J\x1b[H\x1b[0m\x1b[?2026l");
    bytes
}

impl NativeTerminal {
    pub(crate) fn enable_split_footer(&mut self, rows: u16) {
        self.split_footer = Some(SplitFooter { rows });
    }

    fn terminal_rows(&self) -> u16 {
        match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.size().rows,
            NativeTerminalBackend::Injected { session, .. } => session.size().rows,
        }
    }

    /// Rows and zero-based first row of the footer region, or `None` outside split-footer mode.
    pub(crate) fn footer_region(&self) -> Option<(u16, u16)> {
        let footer = self.split_footer?;
        let rows = self.terminal_rows();
        Some((footer.effective(rows), footer.offset(rows)))
    }

    /// Retire the footer's Kitty placements before an operation that scrolls or clears the
    /// screen under them, so none reaches scrollback or lingers at a stale row.
    fn retire_footer_graphics(&mut self, cancel: &AtomicBool) -> BindingResult<()> {
        if !self.has_graphics_state() {
            return Ok(());
        }
        let maximum_output = self.maximum_output()?;
        self.write_graphics_cleanup_frame(&[], maximum_output, maximum_output.max(1), cancel)
            .map(|_| ())
            .map_err(|error| match error {
                super::CommittedFrameError::Output(error)
                | super::CommittedFrameError::Preparation(error) => error,
            })
    }

    /// The frame wrapped for the footer region, or `None` outside split-footer mode.
    pub(crate) fn split_footer_frame(&mut self, frame: &[u8]) -> Option<Vec<u8>> {
        let footer = self.split_footer?;
        self.split_footer_repaint = false;
        let synchronized =
            usize::from(frame.starts_with(BEGIN_SYNCHRONIZED)) * BEGIN_SYNCHRONIZED.len();
        let complete = frame[synchronized..].strip_prefix(CLEAR_SCREEN);
        if let Some(rest) = complete {
            self.split_footer_background = leading_background(rest);
        }
        Some(frame_bytes(footer, self.terminal_rows(), frame, &self.split_footer_background))
    }

    /// The cell bytes to write when they differ from `frame`: confined to the footer region, or
    /// with a clear that spares the static proof's image. ED 2 frees every image on screen, while
    /// erasing from the home cell down blanks the same cells and keeps them.
    pub(crate) fn frame_cells(&mut self, frame: &[u8]) -> Option<Vec<u8>> {
        if self.split_footer.is_some() {
            return self.split_footer_frame(frame);
        }
        if !self.static_probe_image_resident() {
            return None;
        }
        let synchronized =
            usize::from(frame.starts_with(BEGIN_SYNCHRONIZED)) * BEGIN_SYNCHRONIZED.len();
        let rest = frame[synchronized..].strip_prefix(CLEAR_SCREEN)?;
        Some([&frame[..synchronized], b"\x1b[H", CLEAR_BELOW, rest].concat())
    }

    /// Whether the footer rows hold something other than the last frame, so a sparse diff would
    /// patch the wrong cells and the next frame must be a complete one.
    pub(crate) const fn split_footer_needs_repaint(&self) -> bool {
        self.split_footer_repaint
    }

    fn write_split_bytes(&mut self, bytes: Vec<u8>, cancel: &AtomicBool) -> BindingResult<()> {
        let envelope = KittyFrameEnvelope::new(bytes);
        let maximum_writes = envelope.len().max(1);
        self.write_envelope(&envelope, None, maximum_writes, cancel).map(|_| ())
    }

    fn split_footer_state(&self) -> BindingResult<SplitFooter> {
        self.split_footer
            .ok_or_else(|| BindingError::invalid_state("native terminal is not a split footer"))
    }

    /// Change the footer height, clamped to the terminal; the next frame is a complete one.
    pub(crate) fn set_footer_rows(&mut self, rows: u16, cancel: &AtomicBool) -> BindingResult<()> {
        let footer = self.split_footer_state()?;
        let terminal_rows = self.terminal_rows();
        let before = footer.effective(terminal_rows);
        let after = SplitFooter { rows }.effective(terminal_rows);
        if after != before {
            self.retire_footer_graphics(cancel)?;
            self.write_split_bytes(
                resize_bytes(before, after, terminal_rows, &self.split_footer_background),
                cancel,
            )?;
            self.split_footer_repaint = true;
        }
        self.split_footer = Some(SplitFooter { rows });
        Ok(())
    }

    pub(crate) fn write_above(
        &mut self,
        rows: &[String],
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        let footer = self.split_footer_state()?;
        // With no area above the footer the rows scroll the whole screen, footer images included.
        if footer.offset(self.terminal_rows()) == 0 {
            self.retire_footer_graphics(cancel)?;
        }
        let bytes =
            write_above_bytes(footer, self.terminal_rows(), rows, &self.split_footer_background);
        self.write_split_bytes(bytes, cancel)
    }

    pub(crate) fn clear_scrollback(&mut self, cancel: &AtomicBool) -> BindingResult<()> {
        self.split_footer_state()?;
        self.retire_footer_graphics(cancel)?;
        let bytes = clear_scrollback_bytes(&self.split_footer_background);
        self.write_split_bytes(bytes, cancel)?;
        self.split_footer_repaint = true;
        Ok(())
    }

    /// Leave the footer on screen with the cursor on a fresh row below it.
    pub(crate) fn write_split_footer_exit(&mut self, cancel: &AtomicBool) -> BindingResult<()> {
        if self.split_footer.is_none() {
            return Ok(());
        }
        let rows = self.terminal_rows();
        self.write_split_bytes(
            format!("\x1b[0m\x1b[?6l\x1b[r\x1b[{rows};1H\r\n").into_bytes(),
            cancel,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FOOTER: SplitFooter = SplitFooter { rows: 3 };

    #[test]
    fn frame_is_confined_to_the_footer_region() {
        assert_eq!(
            frame_bytes(FOOTER, 24, b"X", b""),
            b"\x1b[22;24r\x1b[?6h\x1b[HX\x1b[0m\x1b[?6l\x1b[r".to_vec()
        );
    }

    #[test]
    fn a_shown_caret_is_parked_again_at_its_absolute_cell_after_the_region_is_left() {
        assert_eq!(
            frame_bytes(FOOTER, 24, b"X\x1b[6 q\x1b[2;5H\x1b[?25h\x1b[?2026l", b""),
            b"\x1b[22;24r\x1b[?6h\x1b[HX\x1b[6 q\x1b[2;5H\x1b[?25h\x1b[?2026l\x1b[0m\x1b[?6l\x1b[r\x1b[23;5H"
                .to_vec()
        );
        assert_eq!(
            frame_bytes(FOOTER, 24, b"X\x1b[2;5H\x1b[?25h\x1b[?25l", b""),
            b"\x1b[22;24r\x1b[?6h\x1b[HX\x1b[2;5H\x1b[?25h\x1b[?25l\x1b[0m\x1b[?6l\x1b[r".to_vec()
        );
    }

    #[test]
    fn complete_frame_clears_only_the_footer_region() {
        assert_eq!(
            frame_bytes(FOOTER, 24, b"\x1b[?2026h\x1b[2J\x1b[HX", b""),
            b"\x1b[22;24r\x1b[?6h\x1b[H\x1b[?2026h\x1b[H\x1b[J\x1b[HX\x1b[0m\x1b[?6l\x1b[r"
                .to_vec()
        );
    }

    #[test]
    fn footer_clamps_to_the_terminal() {
        assert_eq!(SplitFooter { rows: 99 }.effective(10), 10);
        assert_eq!(bottom_above(SplitFooter { rows: 99 }, 10), 10);
        assert_eq!(bottom_above(FOOTER, 24), 21);
    }

    #[test]
    fn growing_scrolls_rows_above_into_scrollback() {
        assert_eq!(
            resize_bytes(3, 5, 24, b""),
            b"\x1b[?2026h\x1b[0m\x1b[1;21r\x1b[21;1H\n\n\x1b[0m\x1b[r\x1b[0m\x1b[?2026l".to_vec()
        );
    }

    #[test]
    fn shrinking_scrolls_the_area_down_over_the_freed_rows() {
        assert_eq!(
            resize_bytes(5, 3, 24, b""),
            b"\x1b[?2026h\x1b[0m\x1b[1;21r\x1b[1;1H\x1b[2T\x1b[r\x1b[0m\x1b[?2026l".to_vec()
        );
    }

    /// Just enough of a terminal to replay scroll regions, scrolling and text.
    fn replay(rows: usize, grid: &mut Vec<String>, bytes: &[u8]) {
        let (mut row, mut top, mut bottom) = (0usize, 0usize, rows - 1);
        let text = String::from_utf8_lossy(bytes);
        let mut chars = text.chars().peekable();
        while let Some(c) = chars.next() {
            match c {
                '\x1b' => {
                    chars.next();
                    let mut params = String::new();
                    while let Some(p) = chars.next_if(|p| !p.is_ascii_alphabetic()) {
                        params.push(p);
                    }
                    let end = chars.next().expect("final byte");
                    let n: Vec<usize> = params.split(';').map(|p| p.parse().unwrap_or(0)).collect();
                    let one = |i: usize| n.get(i).copied().filter(|&v| v > 0).unwrap_or(1);
                    match end {
                        'r' if params.is_empty() => (top, bottom) = (0, rows - 1),
                        'r' => (top, bottom) = (one(0) - 1, one(1) - 1),
                        'H' => row = one(0) - 1,
                        'T' => {
                            for _ in 0..one(0) {
                                grid.remove(bottom);
                                grid.insert(top, String::new());
                            }
                        }
                        'K' => grid[row].clear(),
                        _ => {}
                    }
                }
                '\n' if row == bottom => {
                    grid.remove(top);
                    grid.insert(bottom, String::new());
                }
                '\n' => row += 1,
                '\r' => {}
                c => grid[row].push(c),
            }
        }
    }

    #[test]
    fn rows_written_above_after_a_shrink_sit_against_the_footer() {
        let mut grid = vec![String::new(); 24];
        for (i, text) in ["old1", "old2", "old3"].into_iter().enumerate() {
            grid[16 + i] = text.to_owned();
        }
        grid[19] = "dialog".to_owned();
        grid[20] = "dialog".to_owned();
        for row in &mut grid[21..] {
            *row = "footer".to_owned();
        }
        replay(24, &mut grid, &resize_bytes(5, 3, 24, b""));
        let rows = ["new".to_owned()];
        replay(24, &mut grid, &write_above_bytes(SplitFooter { rows: 3 }, 24, &rows, b""));
        assert_eq!(grid[17..21], ["old1", "old2", "old3", "new"]);
        assert_eq!(grid[21..], ["footer"; 3]);
    }

    #[test]
    fn write_above_appends_rows_at_the_bottom_of_the_area_above() {
        assert_eq!(
            write_above_bytes(FOOTER, 24, &["a".to_owned(), "b".to_owned()], b""),
            b"\x1b[?2026h\x1b[0m\x1b[1;21r\x1b[21;1H\r\na\r\nb\x1b[0m\x1b[r\x1b[?2026l".to_vec()
        );
    }

    const CANVAS: &[u8] = b"\x1b[48;2;19;19;22m";

    #[test]
    fn rows_scrolled_in_or_freed_take_the_canvas_background() {
        assert_eq!(
            resize_bytes(3, 5, 24, CANVAS),
            b"\x1b[?2026h\x1b[0m\x1b[48;2;19;19;22m\x1b[1;21r\x1b[21;1H\n\n\x1b[0m\x1b[r\x1b[0m\x1b[?2026l"
                .to_vec()
        );
        assert_eq!(
            resize_bytes(5, 3, 24, CANVAS),
            b"\x1b[?2026h\x1b[0m\x1b[48;2;19;19;22m\x1b[1;21r\x1b[1;1H\x1b[2T\x1b[r\x1b[0m\x1b[?2026l"
                .to_vec()
        );
        assert_eq!(
            write_above_bytes(FOOTER, 24, &["a".to_owned(), "b".to_owned()], CANVAS),
            b"\x1b[?2026h\x1b[0m\x1b[1;21r\x1b[21;1H\x1b[48;2;19;19;22m\r\na\x1b[48;2;19;19;22m\r\nb\x1b[0m\x1b[r\x1b[?2026l"
                .to_vec()
        );
        assert!(
            clear_scrollback_bytes(CANVAS)
                .windows(CANVAS.len() + 4)
                .any(|window| window == [CANVAS, b"\x1b[2J"].concat())
        );
    }

    #[test]
    fn the_canvas_is_the_background_a_complete_frame_paints_first() {
        let first = |frame: &[u8]| leading_background(frame);
        assert_eq!(first(b"\x1b[H\x1b[0;38;2;1;2;3;48;2;19;19;22mX\x1b[48;5;9mY"), CANVAS);
        assert_eq!(first(b"\x1b[1;1H\x1b[44m\x1b[1mX"), b"\x1b[44m");
        assert_eq!(first(b"\x1b[48;5;7m\x1b[0mX"), b"");
        assert_eq!(first(b"X\x1b[48;5;7m"), b"");
    }

    #[test]
    fn a_complete_frame_teaches_the_terminal_its_canvas() {
        let cancel = AtomicBool::new(false);
        let mut terminal = injected(24);
        terminal.split_footer_frame(b"\x1b[2J\x1b[H\x1b[48;2;19;19;22mX").expect("framed");
        terminal.set_footer_rows(5, &cancel).expect("grow");
        assert_eq!(drain(&terminal), resize_bytes(3, 5, 24, CANVAS));
        terminal.split_footer_frame(b"\x1b[48;2;1;1;1mX").expect("sparse");
        terminal.write_above(&["r".to_owned()], &cancel).expect("above");
        assert_eq!(
            drain(&terminal),
            write_above_bytes(SplitFooter { rows: 5 }, 24, &["r".to_owned()], CANVAS)
        );
    }

    fn injected(rows: u16) -> NativeTerminal {
        let mut terminal =
            NativeTerminal::new_headless(80, rows, 1 << 16).expect("injected terminal opens");
        terminal.enable_split_footer(3);
        terminal
    }

    fn drain(terminal: &NativeTerminal) -> Vec<u8> {
        terminal.take_output(usize::MAX).expect("output")
    }

    #[test]
    fn terminal_writes_ops_and_exit_in_order() {
        let cancel = AtomicBool::new(false);
        let mut terminal = injected(24);
        terminal.set_footer_rows(5, &cancel).expect("grow");
        assert_eq!(drain(&terminal), resize_bytes(3, 5, 24, b""));
        terminal.write_above(&["row".to_owned()], &cancel).expect("above");
        assert_eq!(
            drain(&terminal),
            write_above_bytes(SplitFooter { rows: 5 }, 24, &["row".to_owned()], b"")
        );
        terminal.clear_scrollback(&cancel).expect("clear");
        assert_eq!(drain(&terminal), clear_scrollback_bytes(b""));
        terminal.write_split_footer_exit(&cancel).expect("exit");
        assert_eq!(drain(&terminal), b"\x1b[0m\x1b[?6l\x1b[r\x1b[24;1H\r\n".to_vec());
    }

    #[test]
    fn moving_or_clearing_the_footer_owes_a_complete_frame() {
        let cancel = AtomicBool::new(false);
        let mut terminal = injected(24);
        terminal.set_footer_rows(3, &cancel).expect("same height");
        assert!(!terminal.split_footer_needs_repaint());
        terminal.set_footer_rows(5, &cancel).expect("grow");
        assert!(terminal.split_footer_needs_repaint());
        terminal.split_footer_frame(b"x").expect("framed");
        assert!(!terminal.split_footer_needs_repaint());
        terminal.set_footer_rows(2, &cancel).expect("shrink");
        assert!(terminal.split_footer_needs_repaint());
        terminal.split_footer_frame(b"x").expect("framed");
        terminal.clear_scrollback(&cancel).expect("clear");
        assert!(terminal.split_footer_needs_repaint());
    }

    #[test]
    fn ops_are_refused_outside_split_footer() {
        let cancel = AtomicBool::new(false);
        let mut terminal = NativeTerminal::new_headless(80, 24, 1 << 16).expect("opens");
        assert!(terminal.write_above(&[], &cancel).is_err());
        assert!(terminal.split_footer_frame(b"x").is_none());
    }
}
