//! Display projection of a child screen: styled text runs per row with resolved colours.
//!
//! The host draws these runs as ordinary text; it never sees a child control byte.

use crate::{ChildVtCellRole, ChildVtModel, ChildVtScreenKind, ChildVtStyle};

/// A child style with every SGR parameter resolved to a colour name or `#rrggbb`.
#[expect(clippy::struct_excessive_bools, reason = "each flag is an independent SGR attribute")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildScreenStyle {
    /// Foreground: `default`, an ANSI colour name (`red`, `bright-red`) or `#rrggbb`.
    pub foreground: String,
    /// Background, in the same grammar as the foreground.
    pub background: String,
    /// Bold weight.
    pub bold: bool,
    /// Faint intensity.
    pub dim: bool,
    /// Italic slant.
    pub italic: bool,
    /// Single underline on the cell.
    pub underline: bool,
    /// Swapped foreground and background.
    pub inverse: bool,
}

/// Adjacent cells of one row that share a style.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildScreenRun {
    /// Display text; an empty cell is a space and a wide grapheme counts once.
    pub text: String,
    /// Index into [`ChildScreenView::styles`].
    pub style: usize,
}

/// Input modes the child asked for; they decide how the host encodes keys and pointer reports.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct ChildInputModes {
    /// Application cursor keys (DECCKM).
    pub application_cursor: bool,
    /// Pastes arrive wrapped in `ESC [200~` ... `ESC [201~` (mode 2004).
    pub bracketed_paste: bool,
    /// Pointer reporting level: 0 off, 1000 press/release, 1002 drag, 1003 any motion.
    pub mouse: u16,
    /// SGR (1006) pointer encoding.
    pub mouse_sgr: bool,
}

/// One drawable state of the child screen.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildScreenView {
    /// Cells wide.
    pub columns: usize,
    /// Cells high.
    pub rows: usize,
    /// Rows of history above the live screen.
    pub history_rows: usize,
    /// Rows that went into the history so far, with those it has dropped since.
    pub scrolled_off: u64,
    /// How many rows of the history the view is scrolled back by; 0 shows the live screen.
    pub scrolled_rows: usize,
    /// Visible cursor as `(row, column)`.
    pub cursor: Option<(usize, usize)>,
    /// Whether the alternate screen is showing.
    pub alternate: bool,
    /// Styles the runs refer to.
    pub styles: Vec<ChildScreenStyle>,
    /// One list of runs per row.
    pub lines: Vec<Vec<ChildScreenRun>>,
    /// Requested input modes.
    pub modes: ChildInputModes,
}

impl ChildScreenView {
    /// Project the active screen of `model`, scrolled back by at most `scrolled_rows` of history.
    #[must_use]
    pub fn of(model: &ChildVtModel, scrolled_rows: usize) -> Self {
        let frame = model.frame();
        let columns = frame.columns();
        let cursor = frame.cursor();
        let history = frame.scrollback();
        let scrolled_rows = scrolled_rows.min(history.len());
        let cursor_row = cursor.row + scrolled_rows;
        let cursor =
            (cursor.visible && cursor_row < frame.rows()).then_some((cursor_row, cursor.column));
        let source = frame.styles();
        let mut styles: Vec<ChildScreenStyle> = Vec::new();
        // The view's index of each model style it has used so far.
        let mut shown = vec![None; source.len()];
        let mut lines = Vec::with_capacity(frame.rows());
        for row in 0..frame.rows() {
            let mut runs: Vec<ChildScreenRun> = Vec::new();
            let cells = match row.checked_sub(scrolled_rows) {
                Some(live) => &frame.cells()[live * columns..(live + 1) * columns],
                None => history[history.len() - scrolled_rows + row].as_slice(),
            };
            for (column, cell) in cells.iter().enumerate() {
                let text = match cell.role() {
                    ChildVtCellRole::Empty => " ",
                    ChildVtCellRole::Head { .. } => cell.display_text(),
                    ChildVtCellRole::Continuation { .. } => continue,
                };
                let id = cell.style().value();
                let mut style = *shown[id].get_or_insert_with(|| {
                    styles.push(resolve_style(&source[id]));
                    styles.len() - 1
                });
                // The cursor is its cell with colours swapped, in one extra style.
                if cursor == Some((row, column)) {
                    let mut derived = styles[style].clone();
                    derived.inverse = !derived.inverse;
                    styles.push(derived);
                    style = styles.len() - 1;
                }
                match runs.last_mut() {
                    Some(run) if run.style == style => run.text.push_str(text),
                    _ => runs.push(ChildScreenRun { text: text.to_owned(), style }),
                }
            }
            lines.push(runs);
        }
        Self {
            columns,
            rows: frame.rows(),
            history_rows: history.len(),
            scrolled_off: model.active_screen().scrolled_off(),
            scrolled_rows,
            cursor,
            alternate: frame.screen() == ChildVtScreenKind::Alternate,
            styles,
            lines,
            modes: ChildInputModes {
                application_cursor: model.mode(true, 1),
                bracketed_paste: model.mode(true, 2004),
                mouse: [1003_u16, 1002, 1000]
                    .into_iter()
                    .find(|mode| model.mode(true, u32::from(*mode)))
                    .unwrap_or(0),
                mouse_sgr: model.mode(true, 1006),
            },
        }
    }
}

const ANSI: [&str; 8] = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

fn ansi(index: u32, bright: bool) -> String {
    let name = ANSI[usize::try_from(index).unwrap_or(0) % 8];
    if bright { format!("bright-{name}") } else { name.to_owned() }
}

/// The xterm 256-colour palette entry as `#rrggbb`, or an ANSI name for the first sixteen.
fn palette(index: u32) -> String {
    match index {
        0..=7 => ansi(index, false),
        8..=15 => ansi(index - 8, true),
        16..=231 => {
            let cube = index - 16;
            let level = |value: u32| if value == 0 { 0 } else { 55 + value * 40 };
            format!("#{:02x}{:02x}{:02x}", level(cube / 36), level(cube / 6 % 6), level(cube % 6))
        }
        _ => {
            let gray = 8 + (index.min(255) - 232) * 10;
            format!("#{gray:02x}{gray:02x}{gray:02x}")
        }
    }
}

fn extended(params: &[u32], index: &mut usize) -> Option<String> {
    match params.get(*index + 1)? {
        5 => {
            let color = palette(*params.get(*index + 2)?);
            *index += 2;
            Some(color)
        }
        2 => {
            let channel =
                |offset: usize| params.get(*index + offset).map(|value| (*value).min(255));
            let color = format!("#{:02x}{:02x}{:02x}", channel(2)?, channel(3)?, channel(4)?);
            *index += 4;
            Some(color)
        }
        _ => None,
    }
}

fn resolve_style(style: &ChildVtStyle) -> ChildScreenStyle {
    let mut out = ChildScreenStyle {
        foreground: "default".to_owned(),
        background: "default".to_owned(),
        bold: false,
        dim: false,
        italic: false,
        underline: false,
        inverse: false,
    };
    let params = &style.params;
    let mut index = 0;
    while let Some(&parameter) = params.get(index) {
        match parameter {
            1 => out.bold = true,
            2 => out.dim = true,
            3 => out.italic = true,
            4 | 21 => out.underline = true,
            7 => out.inverse = true,
            30..=37 => out.foreground = ansi(parameter - 30, false),
            90..=97 => out.foreground = ansi(parameter - 90, true),
            40..=47 => out.background = ansi(parameter - 40, false),
            100..=107 => out.background = ansi(parameter - 100, true),
            38 | 48 => {
                if let Some(color) = extended(params, &mut index) {
                    if parameter == 38 {
                        out.foreground = color;
                    } else {
                        out.background = color;
                    }
                }
            }
            _ => {}
        }
        index += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse_child_vt;

    fn view(bytes: &[u8]) -> ChildScreenView {
        let mut model = ChildVtModel::new(6, 2).expect("model");
        model.apply_feed(parse_child_vt(bytes)).expect("feed");
        ChildScreenView::of(&model, 0)
    }

    fn row_text(view: &ChildScreenView, row: usize) -> String {
        view.lines[row]
            .iter()
            .map(|run| run.text.as_str())
            .collect::<String>()
            .trim_end()
            .to_owned()
    }

    #[test]
    fn scrolling_back_shows_history_with_its_colours_and_stops_at_the_oldest_row() {
        let mut model = ChildVtModel::new(6, 2).expect("model");
        model
            .apply_feed(parse_child_vt(b"\x1b[31mone\x1b[0m\r\ntwo\r\nthree\r\nfour"))
            .expect("feed");

        let live = ChildScreenView::of(&model, 0);
        assert_eq!((live.history_rows, live.scrolled_rows), (2, 0));
        assert_eq!([row_text(&live, 0), row_text(&live, 1)], ["three", "four"]);
        assert_eq!(live.cursor, Some((1, 4)));

        let back = ChildScreenView::of(&model, 1);
        assert_eq!([row_text(&back, 0), row_text(&back, 1)], ["two", "three"]);
        assert_eq!(back.cursor, None);

        let oldest = ChildScreenView::of(&model, usize::MAX);
        assert_eq!(oldest.scrolled_rows, 2);
        assert_eq!([row_text(&oldest, 0), row_text(&oldest, 1)], ["one", "two"]);
        assert_eq!(oldest.styles[oldest.lines[0][0].style].foreground, "red");
    }

    #[test]
    fn a_full_history_still_counts_the_rows_that_reach_it() {
        let limits =
            crate::ChildVtModelLimits { max_scrollback: 3, ..crate::ChildVtModelLimits::DEFAULT };
        let mut model = ChildVtModel::with_limits(6, 2, limits).expect("model");
        model.apply_feed(parse_child_vt(b"1\r\n2\r\n3\r\n4\r\n5\r\n6")).expect("feed");
        let read = ChildScreenView::of(&model, 2);
        assert_eq!((read.history_rows, read.scrolled_off, row_text(&read, 0)), (3, 4, "3".into()));

        model.apply_feed(parse_child_vt(b"\r\n7")).expect("feed");
        let moved = ChildScreenView::of(&model, 3);
        assert_eq!((moved.history_rows, moved.scrolled_off), (3, 5));
        assert_eq!(row_text(&moved, 0), "3", "back by the growth of the count, the row stays");
    }

    #[test]
    fn runs_merge_equal_styles_and_resolve_colours() {
        let view = view(b"\x1b[?25lab\x1b[1;31mc\x1b[38;5;196md\x1b[38;2;1;2;3me\x1b[0mf");
        let row = &view.lines[0];
        let texts: Vec<_> = row.iter().map(|run| run.text.as_str()).collect();
        assert_eq!(texts, ["ab", "c", "d", "e", "f"]);
        let styles: Vec<_> = row.iter().map(|run| &view.styles[run.style]).collect();
        assert_eq!(styles[1].foreground, "red");
        assert!(styles[1].bold);
        assert_eq!(styles[2].foreground, "#ff0000");
        assert_eq!(styles[3].foreground, "#010203");
        assert_eq!(styles[4].foreground, "default");
        assert_eq!(view.lines[1].iter().map(|run| run.text.as_str()).collect::<String>(), "      ");
    }

    #[test]
    fn the_visible_cursor_cell_swaps_colours_in_a_derived_style() {
        let view = view(b"\x1b[31mab\x1b[1D");
        let texts: Vec<_> = view.lines[0].iter().map(|run| run.text.as_str()).collect();
        assert_eq!(texts, ["a", "b", "    "]);
        let styles: Vec<_> = view.lines[0].iter().map(|run| &view.styles[run.style]).collect();
        assert!(!styles[0].inverse);
        assert!(styles[1].inverse);
        assert_eq!(styles[1].foreground, "red");
        assert_eq!(view.cursor, Some((0, 1)));
    }

    #[test]
    fn modes_and_alternate_screen_are_reported() {
        let view = view(b"\x1b[?1049h\x1b[?1h\x1b[?2004h\x1b[?1002h\x1b[?1006h\x1b[?25l");
        assert!(view.alternate);
        assert_eq!(view.cursor, None);
        assert_eq!(
            view.modes,
            ChildInputModes {
                application_cursor: true,
                bracketed_paste: true,
                mouse: 1002,
                mouse_sgr: true
            }
        );
    }
}
