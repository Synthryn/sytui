//! The screen cells a frame's cell bytes write, so that only the placeholders they replaced are
//! written again.

use std::collections::BTreeMap;

use super::PlaceholderRect;

/// Screen cells, as column spans by row.
#[derive(Clone, Debug, Default)]
pub(crate) struct TouchedCells {
    everything: bool,
    rows: BTreeMap<u32, Vec<(u32, u32)>>,
}

impl TouchedCells {
    /// No cell.
    pub(crate) fn none() -> Self {
        Self::default()
    }

    /// Every cell of the screen.
    pub(crate) fn all() -> Self {
        Self { everything: true, rows: BTreeMap::new() }
    }

    /// The cells a frame writes: every one after an erase, none where its bytes are the last
    /// frame's and so are not written.
    pub(crate) fn in_frame(cell_bytes: &[u8], changed: bool, erased: bool) -> Self {
        if erased {
            Self::all()
        } else if changed {
            Self::of(cell_bytes)
        } else {
            Self::none()
        }
    }

    /// The cells the cell renderer's `bytes` write. They position the cursor absolutely or
    /// along a row, so anything else in them, or text before the first position, counts as
    /// every cell.
    pub(crate) fn of(bytes: &[u8]) -> Self {
        core::str::from_utf8(bytes).ok().and_then(written).unwrap_or_else(Self::all)
    }

    pub(crate) fn add(&mut self, row: u32, from: u32, to: u32) {
        let spans = self.rows.entry(row).or_default();
        match spans.last_mut() {
            Some(last) if last.1 == from => last.1 = to,
            _ => spans.push((from, to)),
        }
    }

    pub(crate) fn add_rect(&mut self, rect: PlaceholderRect) {
        for row in rect.row..rect.row.saturating_add(rect.rows) {
            self.add(row, rect.column, rect.column.saturating_add(rect.columns));
        }
    }

    pub(crate) fn contains(&self, column: u32, row: u32) -> bool {
        self.everything
            || self
                .rows
                .get(&row)
                .is_some_and(|spans| spans.iter().any(|&(from, to)| from <= column && column < to))
    }
}

/// `None` when the bytes hold something whose effect on the screen is not known here.
fn written(text: &str) -> Option<TouchedCells> {
    let mut touched = TouchedCells::none();
    let mut row = None;
    // Absent after text whose width terminals disagree on: the row is taken to its end.
    let mut column = None;
    let mut chars = text.chars();
    while let Some(next) = chars.next() {
        if next == '\x1b' {
            match chars.next()? {
                '[' => {
                    let (parameters, last) = control_sequence(&mut chars)?;
                    let mut numbers =
                        parameters.split(';').map(|number| number.parse::<u32>().ok());
                    let first = numbers.next().flatten().unwrap_or(1).max(1);
                    match last {
                        'H' | 'f' => {
                            row = Some(first - 1);
                            column = Some(numbers.next().flatten().unwrap_or(1).max(1) - 1);
                        }
                        'C' => column = column.map(|column: u32| column.saturating_add(first)),
                        // Styles, modes and the cursor's shape write nothing.
                        'm' | 'h' | 'l' | 'q' => {}
                        _ => return None,
                    }
                }
                ']' => {
                    let command = operating_system_command(&mut chars)?;
                    // Links and the cursor's colour write nothing; sized text does.
                    if !["8;", "12;", "112"].iter().any(|known| command.starts_with(known)) {
                        return None;
                    }
                }
                _ => return None,
            }
            continue;
        }
        if next.is_control() {
            return None;
        }
        let row = row?;
        match column {
            Some(at) if matches!(next, ' '..='~' | '\u{2500}'..='\u{259f}') => {
                touched.add(row, at, at.saturating_add(1));
                column = Some(at.saturating_add(1));
            }
            Some(at) => {
                touched.add(row, at, u32::MAX);
                column = None;
            }
            None => {}
        }
    }
    Some(touched)
}

/// The parameters and final character of the control sequence that `chars` is inside.
fn control_sequence(chars: &mut core::str::Chars<'_>) -> Option<(String, char)> {
    let mut parameters = String::new();
    for next in chars.by_ref() {
        if matches!(next, '@'..='~') {
            return Some((parameters, next));
        }
        parameters.push(next);
    }
    None
}

/// The body of the operating system command that `chars` is inside, ended by `BEL` or `ST`.
fn operating_system_command(chars: &mut core::str::Chars<'_>) -> Option<String> {
    let mut body = String::new();
    while let Some(next) = chars.next() {
        match next {
            '\x07' => return Some(body),
            '\x1b' => return (chars.next() == Some('\\')).then_some(body),
            _ => body.push(next),
        }
    }
    None
}
