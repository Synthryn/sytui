//! Writes a terminal reads at a size the app has yet to hear of, or never does.

use super::super::super::bytes;
use super::resizes::{doubled, print};
use super::*;

/// These wrap or drop rows before the app hears of a new size, and take lines back from the scrollback.
const TOLD_LATE: [Emulated; 2] = [Emulated::Ghostty, Emulated::WezTerm];

/// A shorter screen hides the first rows of a tall footer, and a taller one shows them again. They
/// are erased once.
#[test]
fn a_frame_read_by_a_screen_that_is_tall_again_keeps_the_line_above() {
    for terminal in TOLD_LATE {
        for anchor_cursor in ANCHORS {
            let mut inline = Inline::new(anchor_cursor, 1, terminal);
            inline.write(4);
            inline.set_rows(6);
            inline.resize(COLUMNS, 5);
            inline.screen.resize(COLUMNS, ROWS);
            inline.paint(5, None);
            inline.resize(COLUMNS, ROWS);
            inline.paint(6, None);
            assert_eq!(names(&inline.screen), inline.written, "{terminal:?} {anchor_cursor}");
        }
    }
}

/// A print read by a shorter screen pushes the footer's last rows off its foot. A screen that gets
/// shorter still then drops blank rows there, and hides none of the footer's first ones.
#[test]
fn a_print_that_pushed_the_last_row_off_a_shorter_screen_keeps_every_line() {
    for terminal in TOLD_LATE {
        for count in [1, 2, 3] {
            let mut inline = Inline::new(false, 0, terminal);
            inline.set_rows(6);
            inline.caret_column = 1;
            inline.paint_blank(Some(0));
            inline.screen.resize(COLUMNS, 7);
            inline.write(count);
            inline.resize(COLUMNS, 5);
            inline.paint_blank(None);
            inline.resize(COLUMNS, ROWS);
            inline.paint_blank(None);
            assert_eq!(names(&inline.screen), inline.written, "{terminal:?}, {count} lines");
        }
    }
}

/// A terminal that got narrower has wrapped the footer when it reads a print.
#[test]
fn a_print_read_by_a_narrower_screen_keeps_every_line() {
    for terminal in [Emulated::Ghostty, Emulated::WezTerm, Emulated::Kitty] {
        for caret in [None, Some(0), Some(1)] {
            for (count, prints_first) in [(1, false), (3, false), (1, true), (3, true)] {
                let mut inline = Inline::new(false, 3, terminal);
                inline.write(6);
                inline.paint(3, caret);
                inline.screen.resize(25, ROWS);
                inline.write(count);
                if prints_first {
                    tell_device(&inline.terminal, 25, ROWS);
                    inline.write(1);
                }
                inline.resize(25, ROWS);
                inline.paint(3, caret);
                inline.write(1);
                let shown = names(&inline.screen);
                let case = format!("{terminal:?}, {caret:?}, {count} lines, {prints_first}");
                assert_eq!(shown, inline.written, "{case}");
            }
        }
    }
}

/// The app hears only of the last of two new heights. The footer is still there, so nothing goes into
/// the scrollback for a new one, also where the size is the one the app knows.
#[test]
fn a_height_the_app_never_heard_of_leaves_no_second_footer() {
    for emulated in [Emulated::Ghostty, Emulated::WezTerm, Emulated::Kitty] {
        for heights in [[24, 24, 24], [24, 20, 24], [16, 24, 24]] {
            let mut inline = Inline::new(false, 24, emulated);
            inline.resize(79, 24);
            inline.grow(8);
            inline.paint(8, None);
            print(&mut inline, 30);
            inline.paint(8, None);
            let before = inline.screen.text();

            for rows in heights {
                inline.rest();
                let same = inline.terminal.told_dimensions() == (79, rows);
                inline.screen.resize(79, 8);
                inline.screen.resize(79, rows);
                inline.terminal.resize(79, rows).expect("resize");
                if same {
                    let cancel = AtomicBool::new(false);
                    inline.terminal.replay_modes(true, &cancel).expect("replay");
                }
                inline.drain();
                inline.paint(8, None);
            }
            // Kitty has blank rows below the footer then, which the next lines take.
            let mut after = inline.screen.text();
            after
                .truncate(after.iter().rposition(|row| !row.is_empty()).map_or(0, |last| last + 1));
            assert_eq!(after, before, "{emulated:?} {heights:?}");
            print(&mut inline, 3);
            inline.check();
            inline.assert_one_footer();
        }
    }
}

/// The terminal device has the new size a moment before the app is told of it, and a write reads it
/// there. The news is no other size then, and the footer is where that write put it.
#[test]
fn a_print_made_for_a_height_before_the_app_is_told_leaves_no_blank_rows() {
    for emulated in [Emulated::Ghostty, Emulated::WezTerm, Emulated::Kitty] {
        let mut inline = Inline::new(false, 24, emulated);
        inline.resize(79, 24);
        inline.grow(8);
        inline.paint(8, None);
        print(&mut inline, 30);
        for rows in [16, 12, 9] {
            inline.paint(8, None);
            inline.reshape(79, rows);
            print(&mut inline, 1);
            inline.terminal.resize(79, rows).expect("resize");
            inline.drain();
            inline.paint(8, None);
            print(&mut inline, 2);
            inline.check();
            inline.assert_one_footer();
        }
    }
}

/// A line printed right before the screen gets as short as the footer leaves no second footer, whether
/// Kitty reads it before or after that.
#[test]
fn a_kitty_that_gets_as_short_as_its_footer_after_a_print_leaves_no_second_one() {
    for late in [false, true] {
        for (height, rows, most) in [(8, 8, 1), (8, 9, 2), (5, 7, 3)] {
            for lines in 1..=most {
                let mut inline = Inline::new(false, 24, Emulated::Kitty);
                inline.resize(79, 24);
                inline.grow(height);
                inline.paint(height, None);
                inline.write(30);
                inline.paint(height, None);
                let printed: Vec<String> = (0..lines).map(|_| inline.line("item")).collect();
                let cancel = AtomicBool::new(false);
                inline.terminal.write_above(&printed, &cancel).expect("write above");
                let output = inline.terminal.take_output(usize::MAX).expect("output");
                if late {
                    inline.screen.resize(79, rows);
                }
                inline.read(&output);
                inline.resize(79, rows);
                inline.paint(height, None);
                inline.write(2);
                let at = format!("late {late}, {height} on {rows} rows, {lines} lines");
                assert_eq!(names(&inline.screen), inline.written, "{at}");
                // Lines that were on their way push one row off the shorter screen themselves.
                let left = doubled(&inline, usize::from(height));
                assert!(left <= usize::from(late), "{at}: {left} rows of an old footer");
            }
        }
    }
}

/// The app was told of a narrower Kitty, which is wide again by the time the first write goes out: the
/// footer has fewer rows on the screen then than the app was told of.
#[test]
fn a_kitty_that_is_wide_again_before_the_first_write_keeps_every_line() {
    for (height, narrow) in [(3, 24), (3, 12), (5, 24), (8, 30)] {
        for rows in [ROWS - 3, ROWS, ROWS + 4] {
            for frame_first in [false, true] {
                let mut inline = Inline::new(false, 3, Emulated::Kitty);
                inline.write(12);
                inline.grow(height);
                inline.paint(height, None);
                inline.resize(narrow, ROWS);
                inline.screen.resize(COLUMNS, rows);
                if frame_first {
                    inline.paint(height, None);
                }
                inline.write(2);
                inline.resize(COLUMNS, rows);
                inline.paint(height, None);
                inline.write(1);
                let at = format!("{height} rows, {narrow} columns, {rows}, {frame_first}");
                assert_eq!(names(&inline.screen), inline.written, "{at}");
            }
        }
    }
}

/// Kitty and `WezTerm` wrap a footer when they get narrower. What was printed and drawn a moment before the
/// app hears of that may have been read before or after it, and the footer is found as a whole either way.
#[test]
fn a_narrower_terminal_keeps_no_row_of_a_footer_it_has_just_read() {
    for terminal in [Emulated::Kitty, Emulated::WezTerm] {
        for (narrow, caret) in [(25, None), (25, Some(1)), (COLUMNS - 1, None), (12, None)] {
            for late in ["", "print", "frame", "print frame", "frame print"] {
                let mut inline = Inline::new(false, 3, terminal);
                inline.write(12);
                inline.paint(3, caret);
                inline.write(1);
                inline.paint(3, caret);
                inline.screen.resize(narrow, ROWS);
                for write in late.split_whitespace() {
                    if write == "print" {
                        inline.write(1);
                    } else {
                        inline.paint(3, caret);
                    }
                }
                inline.terminal.resize(narrow, ROWS).expect("resize");
                inline.width = narrow;
                inline.drain();
                inline.paint(3, caret);
                inline.write(1);
                inline.paint(3, caret);
                let at = format!("{terminal:?}, {narrow} columns, caret {caret:?}, {late:?}");
                assert_eq!(names(&inline.screen), inline.written, "{at}");
                assert_eq!(doubled(&inline, 3), 0, "{at}: {:#?}", inline.screen.text());
                let joined = |row: &String| row.contains(FOOTER) && row.contains("item");
                assert!(!inline.screen.text().iter().any(joined), "{at}");
            }
        }
    }
}

/// Kitty has put the first rows of a footer it has no room for into its scrollback by the time the app
/// hears of that. They are taken back.
#[test]
fn a_kitty_shorter_than_its_footer_keeps_none_of_it_in_the_scrollback() {
    for (height, rows) in [(8, 5), (10, 4), (9, 8)] {
        let mut inline = Inline::new(false, 3, Emulated::Kitty);
        inline.write(12);
        inline.grow(height);
        inline.paint(height, None);
        for _ in 0..3 {
            inline.write(2);
            inline.paint(height, None);
            inline.resize(COLUMNS, rows);
            inline.paint(rows, None);
            inline.write(2);
            inline.paint(rows, None);
            let at = format!("{height} rows on {rows}");
            assert_eq!(names(&inline.screen), inline.written, "{at}");
            assert_eq!(doubled(&inline, usize::from(rows)), 0, "{at}");
            inline.resize(COLUMNS, ROWS);
            inline.paint(height, None);
            assert_eq!(doubled(&inline, usize::from(height)), 0, "{at}");
        }
    }
}

/// A Ghostty that gets taller has rows without a line as long as there is little in its scrollback. Lines
/// printed before the first frame take them.
#[test]
fn a_print_before_the_first_frame_in_a_taller_ghostty_leaves_no_blank_rows() {
    for (rows, count) in [(24, 7), (24, 1), (16, 3)] {
        let mut inline = Inline::new(false, 1, Emulated::Ghostty);
        inline.resize(COLUMNS, 5);
        inline.paint_blank(None);
        inline.write(1);
        inline.resize(COLUMNS, rows);
        inline.write(count);
        inline.write(30);
        inline.paint(3, None);
        inline.check();
    }
}

/// Ghostty reads a write in parts and can get shorter between any two. The app hears of that later, and
/// draws and prints on until then. Blank rows below the cursor go first, those of the footer too.
#[test]
fn a_ghostty_that_gets_shorter_while_it_reads_a_write_keeps_every_line() {
    for print in [false, true] {
        for (height, caret) in [(8, None), (8, Some(7)), (5, None), (5, Some(1)), (3, Some(0))] {
            for rows in [8, 6, 5, 3] {
                for more in [1, 6] {
                    let mut part = 0;
                    loop {
                        let mut inline = Inline::new(false, 3, Emulated::Ghostty);
                        inline.write(12);
                        inline.grow(height);
                        inline.paint(height, caret);
                        let bytes = if print {
                            let lines = [inline.line("item"), inline.line("item")];
                            let cancel = AtomicBool::new(false);
                            inline.terminal.write_above(&lines, &cancel).expect("write above");
                            inline.terminal.take_output(usize::MAX).expect("output")
                        } else {
                            inline.frame(height, caret)
                        };
                        if part > bytes.len() {
                            break;
                        }
                        let (head, tail) = bytes.split_at(part);
                        inline.screen.apply(head);
                        inline.screen.resize(COLUMNS, rows);
                        inline.read(tail);
                        inline.write(more);
                        inline.paint(height, caret);
                        inline.write(1);
                        inline.resize(COLUMNS, rows);
                        inline.paint(height.min(rows), None);
                        inline.write(1);
                        let at = format!(
                            "print {print}, {height} rows, caret {caret:?}, {part} bytes read at \
                             {rows}, {more} lines"
                        );
                        assert_eq!(names(&inline.screen), inline.written, "{at}");
                        // Lines that go over rows of the footer then are alone on theirs, but for one whose
                        // row was erased just before the cursor lost its place.
                        let text = inline.screen.text();
                        let shared = inline.written.iter().find(|line| !text.contains(line));
                        assert!(shared.is_none() || head.ends_with(b"\x1b[K"), "{at}: {text:#?}");
                        part += tail.first().map_or(1, |_| bytes::token_length(tail).min(9));
                    }
                }
            }
        }
    }
}

/// The terminal gets shorter at any place in a write. The footer's rows are taken back from Kitty's scrollback
/// afterwards, and no printed line with them. With `sized` text the footer is drawn as one with pictures is. A
/// `menu` gets its rows at once.
fn write_read_by_a_shorter_screen(terminal: Emulated, print: bool, sized: bool, menu: bool) {
    let compose = |inline: &mut Inline, height: u16, caret: Option<u16>| {
        let frame = inline.composed(height, caret);
        let first = if sized { "\x1b[H\x1b]66;s=1;~\x1b\\" } else { "\x1b[H" };
        frame.replacen("\x1b[H", first, 1)
    };
    let draw = |inline: &mut Inline, height: u16, caret: Option<u16>| {
        let frame = compose(inline, height, caret);
        inline.paint_changes(&frame);
    };
    for (height, caret) in [(9, None), (9, Some(4)), (6, None), (3, Some(0))] {
        for (rows, more, was_short) in
            [(8, 1, false), (5, 1, true), (5, 4, false), (5, 4, true), (3, 0, true)]
        {
            let mut part = 0;
            loop {
                let mut inline = Inline::new(false, 3, terminal);
                inline.write(12);
                if menu {
                    inline.set_rows(height);
                } else {
                    inline.grow(height);
                }
                draw(&mut inline, height, caret);
                if was_short {
                    // The rows Kitty adds are blank and below the footer.
                    inline.resize(COLUMNS, 5);
                    draw(&mut inline, height.min(5), None);
                    inline.resize(COLUMNS, ROWS);
                    draw(&mut inline, height, caret);
                    inline.write(2);
                    draw(&mut inline, height, caret);
                }
                let bytes = if print {
                    let lines = [inline.line("item"), inline.line("item")];
                    let cancel = AtomicBool::new(false);
                    inline.terminal.write_above(&lines, &cancel).expect("write above");
                    inline.terminal.take_output(usize::MAX).expect("output")
                } else {
                    let frame = compose(&mut inline, height, caret);
                    inline.terminal.split_footer_frame(frame.as_bytes()).expect("split footer")
                };
                if part > bytes.len() {
                    break;
                }
                let (head, tail) = bytes.split_at(part);
                inline.screen.apply(head);
                inline.screen.resize(COLUMNS, rows);
                inline.read(tail);
                draw(&mut inline, height, caret);
                inline.write(more);
                inline.resize(COLUMNS, rows);
                inline.write(1);
                draw(&mut inline, height.min(rows), None);
                inline.write(1);
                inline.print_held();
                let at = format!(
                    "{terminal:?}, print {print}, sized {sized}, menu {menu}, was short {was_short}, {height} \
                     rows, caret {caret:?}, {part} bytes read at {rows}, {more} lines"
                );
                assert_eq!(names(&inline.screen), inline.written, "{at}");
                part += tail.first().map_or(1, |_| bytes::token_length(tail).min(9));
            }
        }
    }
}

#[test]
fn a_terminal_that_gets_shorter_while_it_reads_a_write_keeps_every_line() {
    for terminal in [Emulated::Kitty, Emulated::Ghostty] {
        for (print, sized) in [(false, false), (false, true), (true, false), (true, true)] {
            for menu in [false, true] {
                write_read_by_a_shorter_screen(terminal, print, sized, menu);
            }
        }
    }
}

/// Frames of pictures leave the footer's rows blank. Those the app sends before it hears of a shorter
/// screen push no more rows into the scrollback than Ghostty did.
#[test]
fn a_picture_footer_too_tall_for_a_ghostty_that_got_shorter_adds_no_blank_rows() {
    for caret in [None, Some(7)] {
        let after = |late_frames: usize| {
            let mut inline = Inline::new(false, 3, Emulated::Ghostty);
            inline.write(12);
            inline.grow(8);
            inline.paint_blank(caret);
            inline.screen.resize(COLUMNS, 5);
            for _ in 0..late_frames {
                inline.paint_blank(caret);
            }
            inline.resize(COLUMNS, 5);
            inline.write(2);
            assert_eq!(names(&inline.screen), inline.written, "caret {caret:?}");
            inline.screen.text()
        };
        let without = after(0);
        assert_eq!(after(1), without, "caret {caret:?}");
        assert_eq!(after(3), without, "caret {caret:?}");
    }
}

#[test]
fn a_ghostty_that_gets_shorter_while_it_reads_a_frame_of_pictures_keeps_every_line() {
    for (height, caret) in [(8, None), (8, Some(7)), (8, Some(2)), (3, None), (3, Some(0))] {
        for rows in [8, 5, 3] {
            let mut part = 0;
            loop {
                let mut inline = Inline::new(false, 3, Emulated::Ghostty);
                inline.write(12);
                inline.grow(height);
                inline.paint_blank(caret);
                let frame = caret.map_or("\x1b[2J\x1b[H\x1b[?25l".to_owned(), |row| {
                    format!("\x1b[2J\x1b[H\x1b[{};{}H\x1b[?25h", row + 1, inline.caret_column)
                });
                let bytes =
                    inline.terminal.split_footer_frame(frame.as_bytes()).expect("split footer");
                if part > bytes.len() {
                    break;
                }
                let (head, tail) = bytes.split_at(part);
                inline.screen.apply(head);
                inline.screen.resize(COLUMNS, rows);
                inline.read(tail);
                inline.write(2);
                inline.paint_blank(caret);
                inline.resize(COLUMNS, rows);
                inline.write(1);
                let at = format!("{height} rows, caret {caret:?}, {part} bytes read at {rows}");
                assert_eq!(names(&inline.screen), inline.written, "{at}");
                part += tail.first().map_or(1, |_| bytes::token_length(tail).min(9));
            }
        }
    }
}

/// Kitty takes lines back from the scrollback for the rows a wrapped footer frees. On a screen that is
/// wide again and has not told so the footer was not wrapped, and those lines need the same room.
#[test]
fn a_kitty_that_is_wide_again_untold_keeps_the_lines_it_takes_back() {
    for (height, narrow) in [(3, 24), (3, 12), (5, 24), (8, 30)] {
        for prints in [0, 1, 4] {
            for shrinks in [false, true] {
                let mut inline = Inline::new(false, 3, Emulated::Kitty);
                inline.write(12);
                inline.grow(height);
                inline.paint(height, None);
                inline.resize(narrow, ROWS);
                inline.write(prints);
                inline.resize(narrow, ROWS - 1);
                inline.screen.resize(COLUMNS, ROWS);
                if shrinks {
                    inline.set_rows(height - 1);
                }
                inline.write(1);
                inline.resize(COLUMNS, ROWS);
                inline.paint(height, None);
                inline.write(1);
                let at = format!("{height} rows, {narrow} columns, {prints} lines, {shrinks}");
                assert_eq!(names(&inline.screen), inline.written, "{at}");
            }
        }
    }
}

/// The text cursor is in an empty field, on a row of the footer without a cell. Kitty leaves it on its
/// screen row there while the rows a narrower screen wraps move, whatever row the field is on.
#[test]
fn a_caret_on_a_blank_row_loses_no_line_when_kitty_narrows() {
    for anchor_cursor in ANCHORS {
        for shell in STARTS {
            for (field, column) in [(1, 1), (2, 3), (3, 40)] {
                let mut inline = Inline::new(anchor_cursor, shell, Emulated::Kitty);
                inline.write(1);
                let row = "~".to_owned() + &"-".repeat(30);
                inline.set_rows(3);
                let mut frame = "\x1b[2J\x1b[H".to_owned();
                for at in (1..=3).filter(|&at| at != field) {
                    write!(frame, "\x1b[{at};1H{row}").expect("a string takes text");
                }
                write!(frame, "\x1b[{field};{column}H\x1b[?25h").expect("a string takes text");
                inline.paint_changes(&frame);
                inline.resize(18, ROWS + 1);
                inline.paint(3, None);
                assert_eq!(
                    names(&inline.screen),
                    inline.written,
                    "{field} {:#?}",
                    inline.screen.text()
                );
            }
        }
    }
}

/// Without autowrap, what a frame writes past the edge goes over the last cell. Whether that shows something
/// matters in terminals that wrap a row by its text. tmux wraps it by what was written.
#[test]
fn what_a_frame_writes_past_the_edge_of_a_tmux_pane_changes_no_later_write() {
    let later = |past_the_edge: &str| {
        let mut inline = Inline::new(false, 3, Emulated::Tmux);
        inline.write(6);
        let blank = " ".repeat(usize::from(COLUMNS) - 1);
        let row = format!("{FOOTER}{blank}{past_the_edge}");
        let frame = format!("\x1b[2J\x1b[H{row}\x1b[2;1H{row}\x1b[3;1H{row}\x1b[?25l");
        inline.send_frame(&frame).expect("frame");
        inline.drain();
        let mut bytes = Vec::new();
        for columns in [25, 60, COLUMNS] {
            inline.screen.resize(columns, ROWS);
            for told in [false, true] {
                if told {
                    inline.terminal.resize(columns, ROWS).expect("resize");
                }
                let line = inline.line("item");
                inline.terminal.write_above(&[line], &AtomicBool::new(false)).expect("write above");
                let output = inline.terminal.take_output(usize::MAX).expect("output");
                inline.read(&output);
                bytes.push(String::from_utf8(output).expect("text"));
            }
        }
        bytes
    };
    assert_eq!(later("  "), later(" x"));
}

/// The footer's last row holds blanks up to where the caret was, and nothing else. `WezTerm` drops such a row
/// when its height changes.
#[test]
fn a_last_row_of_blanks_loses_no_line_when_the_height_changes() {
    for rows in [ROWS - 1, ROWS + 1] {
        for column in [6, 9, 38] {
            let mut inline = Inline::new(false, 0, Emulated::WezTerm);
            inline.write(1);
            inline.paint_changes(&format!("\x1b[2J\x1b[H\x1b[3;{column}H\x1b[?25h"));
            inline.paint_changes("\x1b[2;1H\x1b[?25h");
            inline.screen.resize(COLUMNS, rows);
            inline.write(1);
            assert_eq!(names(&inline.screen), inline.written, "{rows} rows, caret at {column}");
        }
    }
}

/// Lines are laid out again on a screen that got narrower, and the app has not heard of it.
#[test]
fn a_rewrite_read_by_a_narrower_screen_leaves_every_line_once() {
    for terminal in [Emulated::WezTerm, Emulated::Kitty] {
        for columns in [COLUMNS - 1, 25] {
            let mut inline = Inline::new(false, 0, terminal);
            inline.screen.resize(columns, ROWS);
            inline.write(1);
            let lines = inline.written.clone();
            inline.rewrite(&lines);
            assert_eq!(names(&inline.screen), inline.written, "{terminal:?}, {columns} columns");
        }
    }
}

/// A wider Kitty joins the rows of a wrapped line and has blank ones at its foot for them. The footer stays
/// above those, and the next rewrite finds the line right above it.
#[test]
fn rewrites_in_a_kitty_that_joined_a_line_leave_it_there_once() {
    for paints_first in [false, true] {
        let mut inline = Inline::new(false, 0, Emulated::Kitty);
        inline.resize(37, ROWS);
        inline.paint(3, None);
        let line = format!("item 000 {}", "x".repeat(29));
        inline
            .terminal
            .write_above(std::slice::from_ref(&line), &AtomicBool::new(false))
            .expect("write above");
        inline.drain();
        inline.resize(COLUMNS, ROWS);
        if paints_first {
            inline.paint(3, None);
        }
        for _ in 0..2 {
            inline.rewrite(std::slice::from_ref(&line));
        }
        let text = inline.screen.text();
        let shown = text.iter().filter(|row| row.contains("item 000")).count();
        assert_eq!(shown, 1, "{paints_first} {text:#?}");
    }
}

/// `WezTerm` moves a cursor in the first column up at a new width, and a footer that is not at the foot of the
/// screen gives no way back to it. What is printed then clears no line.
#[test]
fn a_print_under_a_wezterm_cursor_that_moved_up_clears_no_line() {
    for field in 1..=3 {
        for columns in [COLUMNS - 1, COLUMNS + 1, 50] {
            let mut inline = Inline::new(true, 1, Emulated::WezTerm);
            inline.paint_changes(&format!("\x1b[2J\x1b[H\x1b[{field};1H\x1b[?25h"));
            inline.screen.resize(columns, ROWS);
            inline.write(1);
            let shown = names(&inline.screen);
            let all = inline.written.iter().all(|line| shown.contains(line));
            assert!(all, "field in row {field}, {columns} columns: {shown:#?}");
        }
    }
}

/// A shorter Kitty leaves its cursor on the screen row it was on while the footer moves up from under it, so
/// at the next width it is on another row of the footer, which may be blank.
#[test]
fn a_kitty_that_gets_shorter_and_then_narrower_keeps_the_whole_line() {
    let mut inline = Inline::new(false, 0, Emulated::Kitty);
    inline.screen.resize(COLUMNS, 10);
    inline.paint_changes("\x1b[2J\x1b[H\x1b[1;6H\x1b[?25h");
    let line = format!("item 000 {}", "x".repeat(46));
    inline
        .terminal
        .write_above(std::slice::from_ref(&line), &AtomicBool::new(false))
        .expect("print");
    inline.drain();
    inline.resize(COLUMNS, 9);
    inline.resize(18, ROWS);
    inline.paint_blank(None);
    let text = inline.screen.text();
    assert!(text.contains(&line), "{text:#?}");
}

/// A Ghostty that got narrower and shorter without a word has wrapped the footer's row. A line printed on
/// the blank rows above the footer stays there, also when the next write goes up by the footer's cells.
#[test]
fn a_line_on_blank_rows_above_a_wrapped_ghostty_footer_stays() {
    // The footer's height, the taller screen, the row of the text, and the narrow width, one too few for
    // that text; then how many lines are printed there, and the width the app hears of next.
    for (height, rows, row, narrow, lines, told) in
        [(4, 17, 3, 24, 1, 24), (3, 19, 2, 33, 3, COLUMNS)]
    {
        let mut inline = Inline::new(false, 0, Emulated::Ghostty);
        inline.grow(height);
        inline.paint(height, None);
        inline.resize(COLUMNS, rows);
        let text = "-".repeat(usize::from(narrow));
        inline.paint_changes(&format!("\x1b[2J\x1b[H\x1b[{row};1H~{text}\x1b[?25l"));
        inline.screen.resize(narrow, 12);
        inline.write(lines);
        inline.resize(told, 12);
        inline.write(1);
        assert_eq!(names(&inline.screen), inline.written, "{narrow}");
    }
}

/// The terminal's name can come after the first frame, and a new width before the next write.
#[test]
fn a_first_frame_without_the_terminals_name_leaves_no_row_in_a_narrower_one() {
    for terminal in [Emulated::Kitty, Emulated::WezTerm, Emulated::Ghostty, Emulated::Tmux] {
        for caret in [None, Some(1)] {
            let mut inline = Inline::unnamed(false, terminal);
            inline.terminal.identity_asked = true;
            inline.placements.push(0);
            inline.paint(3, caret);
            answer(&mut inline.terminal, terminal.version());
            inline.screen.resize(30, ROWS);
            inline.terminal.resize(30, ROWS).expect("resize");
            inline.width = 30;
            inline.write(2);
            inline.paint(3, caret);
            inline.check();
            inline.assert_one_footer();
        }
    }
}

/// A print laid out for a taller screen leaves no copy of the footer, however many lines it has.
#[test]
fn a_print_in_a_ghostty_just_tall_enough_for_the_footer_leaves_no_copy_of_it() {
    for (caret, before) in [(None, 3), (None, 20), (Some(3), 3), (Some(3), 20)] {
        for count in [1, 5, 11] {
            let mut inline = Inline::new(false, 0, Emulated::Ghostty);
            inline.resize(COLUMNS, 24);
            inline.grow(8);
            inline.paint(8, caret);
            inline.write(before);
            inline.paint(8, caret);
            inline.screen.resize(COLUMNS, 8);
            inline.write(count);
            let text = inline.screen.text();
            let copies = text.iter().filter(|line| line.starts_with(FOOTER)).count();
            assert_eq!(copies, 8, "{caret:?} {before} {count} {text:#?}");
            inline.resize(COLUMNS, 8);
            inline.paint(8, caret);
            inline.assert_one_footer();
            if before == 20 {
                // With fewer the footer had blank rows above it, which the screen has no room for.
                inline.check();
            }
        }
    }
}

/// Somebody set the width of the terminal device, or a serial line passes no resize on.
#[test]
fn a_footer_is_drawn_where_the_terminal_never_has_the_size_of_its_device() {
    for terminal in [Emulated::Ghostty, Emulated::Kitty, Emulated::WezTerm, Emulated::Tmux] {
        let mut inline = Inline::new(false, 30, terminal);
        inline.write(2);
        inline.paint(3, None);
        inline.terminal.resize(30, ROWS).expect("resize");
        inline.width = 30;
        inline.drain();
        for _ in 0..40 {
            inline.pass(50);
            inline.ask_first();
            let bytes = inline.frame(3, None);
            inline.read(&bytes);
        }
        inline.assert_one_footer();
        // It is trusted from then on, and a print asks once more at most.
        inline.write(2);
        inline.pass(50);
        assert!(!inline.frame(3, None).is_empty(), "{terminal:?} draws at once");
        assert_eq!(inline.terminal.footer_check_due_ms(), None, "{terminal:?} looks no further");
        assert_eq!(names(&inline.screen), inline.written, "{terminal:?}");
    }
}

/// An answer about the last corner of a single column looks like one about a row.
#[test]
fn a_print_in_a_ghostty_of_one_column_keeps_nothing_waiting() {
    let mut inline = Inline::new(false, 3, Emulated::Ghostty);
    inline.write(2);
    inline.paint(3, None);
    inline.resize(1, ROWS);
    for _ in 0..2 {
        inline.terminal.write_above(&["x".to_owned()], &AtomicBool::new(false)).expect("print");
        inline.drain();
        assert!(!inline.terminal.footer_holds_operation());
    }
}
