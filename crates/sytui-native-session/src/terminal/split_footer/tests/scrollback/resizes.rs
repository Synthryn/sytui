//! What a resize does to a footer in terminals that differ in it.

use super::super::super::bytes;
use super::*;

const CARETS: [u16; 4] = [1, 21, 31, 40];

#[test]
fn a_caret_past_the_new_width_keeps_the_line_above_a_footer_of_pictures() {
    for terminal in [Emulated::Kitty, Emulated::Tmux, Emulated::Ghostty, Emulated::WezTerm] {
        for caret_column in CARETS {
            let mut inline = Inline::new(false, 0, terminal);
            inline.write(12);
            inline.caret_column = caret_column;
            inline.paint_blank(Some(1));
            inline.resize(20, ROWS);
            inline.paint_blank(Some(1));
            assert_eq!(names(&inline.screen), inline.written, "{terminal:?}, caret {caret_column}");
        }
    }
}

#[test]
fn a_caret_right_after_a_row_as_wide_as_the_new_screen_leaves_one_footer() {
    for terminal in [Emulated::Kitty, Emulated::Tmux] {
        let mut inline = Inline::new(false, 0, terminal);
        inline.write(12);
        let field = "t".repeat(29);
        inline.paint(3, None);
        inline.paint_changes(&format!(
            "\x1b[2J\x1b[H\x1b[1;1H{FOOTER}a\x1b[2;1H{FOOTER}{field}\x1b[3;1H{FOOTER}b\x1b[2;31H\x1b[?25h"
        ));
        inline.resize(30, ROWS);
        inline.paint(3, None);
        inline.check();
        inline.assert_one_footer();
    }
}

#[test]
fn a_terminal_that_cuts_its_rows_keeps_every_line_above_the_footer() {
    for caret in [None, Some(0), Some(2)] {
        let mut inline = Inline::new(false, 0, Emulated::Xterm);
        inline.write(12);
        inline.paint(3, caret);
        inline.resize(30, ROWS);
        inline.paint(3, caret);
        inline.check();
        inline.assert_one_footer();
    }
}

#[test]
fn a_row_that_became_short_counts_as_the_terminal_wraps_it() {
    for terminal in [Emulated::WezTerm, Emulated::Kitty, Emulated::Tmux] {
        let mut inline = Inline::new(false, 0, terminal);
        inline.write(12);
        inline.paint(3, None);
        let blank = " ".repeat(35);
        inline.paint_changes(&format!("\x1b[1;1H{FOOTER}done{blank}\x1b[2;1H{FOOTER}done{blank}"));
        inline.resize(20, ROWS);
        inline.paint(3, None);
        inline.check();
        inline.assert_one_footer();
    }
}

#[test]
fn a_caret_in_the_first_column_keeps_every_line_while_the_window_is_dragged_narrower() {
    for caret in [0, 1, 2] {
        let mut inline = Inline::new(false, 0, Emulated::WezTerm);
        inline.write(12);
        inline.caret_column = 1;
        inline.paint(3, Some(caret));
        for columns in [38, 35, 32, 30] {
            inline.resize(columns, ROWS);
        }
        inline.paint(3, Some(caret));
        inline.check();
        inline.assert_one_footer();
    }
}

#[test]
fn a_screen_that_got_shorter_and_taller_again_shows_one_footer() {
    for caret in [None, Some(0), Some(2)] {
        let mut inline = Inline::new(false, 0, Emulated::Kitty);
        inline.write(12);
        inline.paint(3, caret);
        inline.resize(COLUMNS, 6);
        inline.resize(COLUMNS, 9);
        inline.paint(3, caret);
        inline.check();
        inline.assert_one_footer();
    }
}

#[test]
fn leaving_between_a_shorter_screen_and_its_first_frame_keeps_the_whole_footer() {
    let mut inline = Inline::new(false, 0, Emulated::Ghostty);
    inline.write(12);
    inline.size(8);
    inline.size(3);
    inline.resize(COLUMNS, 7);
    inline.terminal.write_split_footer_exit(false, &AtomicBool::new(false)).expect("exit");
    inline.drain();
    inline.shell("after", 1);
    assert_eq!(names(&inline.screen), inline.written);
    let all = inline.screen.text();
    assert_eq!(all.iter().filter(|line| line.starts_with(FOOTER)).count(), 3, "{all:#?}");
}

#[test]
fn a_rewrite_leaves_alone_what_the_terminal_may_have_cut() {
    let mut inline = Inline::new(false, 0, Emulated::Xterm);
    inline.terminal.split_footer.as_mut().expect("footer").settings.rebuilds = true;
    inline.write(6);
    inline.resize(30, ROWS);
    inline.paint(3, None);
    let replaced = inline.written[3..].to_vec();
    inline.rewrite(&replaced);
    inline.paint(3, None);
    inline.check();
}

/// `WezTerm` applies a synchronized block as one, and what follows it a moment later.
#[test]
fn a_resize_at_the_end_of_a_synchronized_block_keeps_every_line() {
    let mut inline = Inline::new(false, 3, Emulated::WezTerm);
    for (from, to) in [(50, 79), (50, 31), (40, 41)] {
        inline.resize(from, ROWS);
        inline.paint(3, None);
        let line = inline.line("item");
        inline.terminal.write_above(&[line], &AtomicBool::new(false)).expect("write above");
        let output = inline.terminal.take_output(usize::MAX).expect("output");
        let end = b"\x1b[?2026l";
        let block = output.windows(end.len()).rposition(|piece| piece == end).expect("a block");
        let (block, rest) = output.split_at(block + end.len());
        inline.screen.apply(block);
        inline.screen.resize(to, ROWS);
        inline.read(rest);
        inline.resize(to, ROWS);
        inline.paint(3, None);
        assert_eq!(names(&inline.screen), inline.written, "{:#?}", inline.screen.text());
    }
}

/// A frame and a print bring blocks of their own, and the terminal takes sixteen bytes at a time.
#[test]
fn a_write_taken_in_parts_is_a_single_synchronized_block_in_wezterm() {
    let (begin, end) = ("\x1b[?2026h", "\x1b[?2026l");
    let mut inline = Inline::new(false, 3, Emulated::WezTerm);
    inline.write(6);
    let clock = inline.terminal.runtime_kitty_clock.clone();
    let NativeTerminalBackend::Injected { io, .. } = &inline.terminal.backend else {
        panic!("an injected terminal");
    };
    io.read_slowly(16, clock);
    let lines: Vec<String> = (0..400).map(|_| inline.line("item")).collect();
    inline.terminal.write_above(&lines, &AtomicBool::new(false)).expect("write above");
    let print = inline.terminal.take_output(usize::MAX).expect("output");
    inline.read(&print);
    let frame = format!("{begin}\x1b[2J\x1b[H{FOOTER}{end}");
    inline.send_frame(&frame).expect("frame");
    let frame = inline.terminal.take_output(usize::MAX).expect("output");
    inline.read(&frame);
    for write in [print, frame] {
        let write = String::from_utf8(write).expect("text");
        assert!(write.starts_with(begin) && write.ends_with(end), "{write:?}");
        assert_eq!((write.matches(begin).count(), write.matches(end).count()), (1, 1), "{write:?}");
    }
    assert_eq!(names(&inline.screen), inline.written);
}

/// The app closes with an answer still to come, and the screen has changed in the meantime.
#[test]
fn the_last_prints_of_a_closing_app_keep_every_line_without_an_answer() {
    for terminal in [Emulated::Tmux, Emulated::Ghostty, Emulated::WezTerm] {
        for (columns, rows) in [(COLUMNS, 7), (16, ROWS), (COLUMNS, 20)] {
            let mut inline = Inline::new(false, 3, terminal);
            inline.write(12);
            inline.reshape(COLUMNS, ROWS + 1);
            inline.terminal.resize(COLUMNS, ROWS + 1).expect("resize");
            let line = inline.line("item");
            inline.terminal.write_above(&[line], &AtomicBool::new(false)).expect("write above");
            let output = inline.terminal.take_output(usize::MAX).expect("output");
            inline.screen.apply(&output);
            inline.screen.answers.clear();
            inline.screen.resize(columns, rows);
            assert!(inline.terminal.footer_holds_operation());
            inline.terminal.end_footer_answers();
            for _ in 0..3 {
                assert!(!inline.terminal.footer_holds_operation());
                let line = inline.line("item");
                inline.terminal.write_above(&[line], &AtomicBool::new(false)).expect("write above");
            }
            inline.drain();
            assert_eq!(names(&inline.screen), inline.written, "{:#?}", inline.screen.text());
        }
    }
}

/// Each width moves a caret that stands past the text of its row somewhere else.
#[test]
fn a_caret_past_its_text_keeps_every_line_through_widths_without_a_frame() {
    each(|inline| {
        inline.write(12);
        for widths in [[26, 32, 13], [30, 36, 12], [20, 38, 15]] {
            let text = "-".repeat(31);
            let frame =
                format!("\x1b[2J\x1b[H{FOOTER}{text}\x1b[3;1H{FOOTER}{text}\x1b[3;36H\x1b[?25h");
            inline.paint_changes(&frame);
            for columns in widths {
                inline.resize(columns, ROWS);
            }
            inline.paint(3, None);
            assert_eq!(names(&inline.screen), inline.written, "{:#?}", inline.screen.text());
            inline.resize(COLUMNS, ROWS);
        }
    });
}

/// A window dragged by its corner changes both its sizes, and each time the rows are laid out anew.
#[test]
fn rows_laid_out_again_after_both_sizes_changed_are_there_once() {
    for (count, sizes) in
        [(3, [(16, 11), (36, 20)]), (2, [(20, 9), (30, 14)]), (5, [(24, 8), (18, 13)])]
    {
        each(|inline| {
            inline.terminal.split_footer.as_mut().expect("footer").settings.rebuilds = true;
            inline.write(count);
            for (columns, rows) in sizes.into_iter().cycle().take(6) {
                inline.resize(columns, rows);
                inline.paint(3, None);
                let replaced = inline.written[inline.written.len() - usize::from(count)..].to_vec();
                inline.rewrite(&replaced);
                assert_eq!(names(&inline.screen), inline.written, "{:#?}", inline.screen.text());
                inline.paint(3, None);
            }
        });
    }
}

/// The text cursor is in an empty field in the first column, and the lines above are written again
/// at each width. `WezTerm` has moved the cursor one row up when it reads the print.
#[test]
fn a_print_before_the_lines_are_written_again_keeps_them_all_in_wezterm() {
    for shell in STARTS {
        let mut inline = Inline::new(false, shell, Emulated::WezTerm);
        inline.terminal.split_footer.as_mut().expect("footer").settings.rebuilds = true;
        inline.caret_column = 1;
        inline.write(2);
        inline.paint(3, Some(2));
        for (columns, untold) in [(24, 39), (20, 36), (30, 18)] {
            inline.resize(columns, ROWS);
            inline.paint(3, Some(2));
            inline.write(1);
            inline.paint(3, Some(2));
            inline.rest();
            inline.screen.resize(untold, ROWS);
            inline.write(1);
            inline.resize(untold, ROWS);
            inline.paint(3, Some(2));
            assert_eq!(names(&inline.screen), inline.written, "{:#?}", inline.screen.text());
        }
    }
}

#[test]
fn a_shell_starts_below_a_footer_that_was_wrapped_before_it_was_left() {
    each(|inline| {
        inline.write(3);
        inline.paint(3, None);
        inline.resize(16, ROWS);
        inline.terminal.suspend(&AtomicBool::new(false)).expect("suspend");
        inline.drain();
        inline.shell("shell", 2);
        let last = &inline.written[inline.written.len() - 2..];
        let lines = inline.screen.text();
        assert!(last.iter().all(|line| lines.contains(line)), "{lines:#?}");
    });
}

/// tmux tells of a resize a quarter of a second late, and the footer of a long reply is drawn many
/// times until then. A program that draws all its rows each time leaves those a shorter pane has no room
/// for once with the change and once with each frame. The footer does so with the first frame only, which
/// carries a probe.
#[test]
fn a_footer_drawn_on_a_shorter_screen_than_told_leaves_no_whole_copy() {
    for terminal in [Emulated::Tmux, Emulated::Xterm] {
        for caret in [None, Some(8), Some(6)] {
            let mut inline = Inline::new(false, 30, terminal);
            inline.write(6);
            inline.set_rows(10);
            inline.paint(10, caret);
            for rows in [6, 20, 8, ROWS] {
                inline.pass(100);
                inline.screen.resize(COLUMNS, rows);
                for _ in 0..5 {
                    inline.paint(10, caret);
                    inline.paint_changes("\x1b[2;1H~changed\x1b[6;1H~changed");
                }
            }
            inline.terminal.resize(COLUMNS, ROWS).expect("resize");
            inline.paint(10, caret);
            let all = inline.screen.text();
            let rows = all.iter().filter(|line| line.starts_with(FOOTER)).count();
            let most = if terminal == Emulated::Tmux { 10 + 2 * ((10 - 6) + (10 - 8)) } else { 10 };
            assert!((10..=most).contains(&rows), "{terminal:?}, caret {caret:?}: {all:#?}");
            assert_eq!(names(&inline.screen), inline.written, "{terminal:?}, caret {caret:?}");
        }
    }
}

#[test]
fn a_footer_as_tall_as_every_screen_leaves_no_whole_copy_when_the_height_changes() {
    for caret in [None, Some(8), Some(6)] {
        let mut inline = Inline::new(false, 30, Emulated::Tmux);
        inline.write(6);
        inline.set_rows(10);
        inline.paint(10, caret);
        for rows in [6, 20, 8, 5, ROWS] {
            inline.pass(100);
            inline.screen.resize(COLUMNS, rows);
            inline.paint(10, caret);
            inline.terminal.resize(COLUMNS, rows).expect("resize");
            let shown = rows.min(10);
            inline.paint(shown, caret.map(|row| row.min(shown - 1)));
            inline.paint(shown, None);
        }
        let all = inline.screen.text();
        let rows = all.iter().filter(|line| line.starts_with(FOOTER)).count();
        let most = 10 + 2 * ((10 - 6) + (10 - 8) + (10 - 5));
        assert!((10..=most).contains(&rows), "caret {caret:?}: {all:#?}");
        assert_eq!(names(&inline.screen), inline.written, "caret {caret:?}");
    }
}

#[test]
fn a_screen_that_was_shorter_than_the_footer_leaves_no_row_of_it() {
    const CARETS: &[Option<u16>] = &[None, Some(0), Some(2)];
    for (terminal, carets) in [
        (Emulated::Ghostty, CARETS),
        (Emulated::Kitty, CARETS),
        (Emulated::WezTerm, CARETS),
        (Emulated::Tmux, CARETS),
        (Emulated::XtermJs, CARETS),
        // It does not say what it does with the rows below a caret.
        (Emulated::Xterm, &[None, Some(2)]),
    ] {
        for lines in [0, 3, 20] {
            for &caret in carets {
                let mut inline = Inline::new(false, 1, terminal);
                inline.gaps = true;
                inline.write(lines);
                inline.paint(3, caret);
                for rows in [5, 2, 1, 14] {
                    inline.resize(COLUMNS, rows);
                    inline.paint(3.min(rows), caret.filter(|&row| row < rows));
                    inline.check();
                }
                let text = inline.screen.text();
                let shown = text.iter().filter(|line| line.starts_with(FOOTER)).count();
                assert_eq!(shown, 3, "{terminal:?}, {lines} lines, caret {caret:?}: {text:#?}");
            }
        }
    }
}

/// The rows of a footer there are more of than the footer has.
fn doubled(inline: &Inline, height: usize) -> usize {
    let all = inline.screen.text();
    all.iter().filter(|line| line.contains(FOOTER)).count().saturating_sub(height)
}

/// A pane that gets shorter drops the rows below the cursor, which is somewhere in the footer while a
/// write is read.
#[test]
fn a_pane_that_gets_shorter_while_it_reads_a_write_keeps_every_line() {
    for print in [false, true] {
        for (lines, height, caret) in
            [(2, 10, None), (12, 10, Some(8)), (12, 7, None), (30, 5, Some(1)), (4, 12, None)]
        {
            for rows in [8, 5, 3] {
                let mut part = 0;
                loop {
                    let mut inline = Inline::new(false, 3, Emulated::Tmux);
                    inline.write(lines);
                    inline.set_rows(height);
                    inline.paint(height, caret);
                    inline.pass(100);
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
                    // The app draws and prints on before it is told.
                    inline.commit(height, caret);
                    inline.write(1);
                    inline.commit(height, caret);
                    inline.resize(COLUMNS, rows);
                    inline.paint(height.min(rows), None);
                    inline.resize(COLUMNS, 20);
                    inline.paint(height, caret);
                    inline.write(1);
                    let at = format!(
                        "print {print}, {lines} lines, {height} rows, {part} bytes read at {rows}"
                    );
                    assert_eq!(names(&inline.screen), inline.written, "{at}");
                    // Any program that draws all its rows leaves those the pane has no room for.
                    let left = height.saturating_sub(rows);
                    let most = usize::from((ROWS - rows).max(height) + left);
                    assert!(doubled(&inline, usize::from(height)) <= most, "{at}");
                    // The screen here does not put a sequence together that comes in two parts.
                    part += tail.first().map_or(1, |_| bytes::token_length(tail).min(9));
                }
            }
        }
    }
}

/// `count` lines of all lengths.
fn print(inline: &mut Inline, count: usize) {
    let start = inline.written.len();
    let lines = (start..start + count).map(|n| format!("item {n:03} {}", "x".repeat(n * 17 % 90)));
    inline.written.extend(lines);
    let lines = &inline.written[start..];
    inline.terminal.write_above(lines, &AtomicBool::new(false)).expect("write above");
    inline.drain();
}

/// tmux has wrapped the rows of a footer at rest, or under a menu, and the app prints before it hears
/// of that: the lines are among those rows then.
#[test]
fn lines_printed_before_the_app_hears_of_a_narrower_pane_stay_whole() {
    const WIDE: u16 = 79;
    const TALL: u16 = 30;
    for (rows, menu) in [(1, false), (3, false), (3, true)] {
        for caret in [None, Some(0), Some(rows - 1)] {
            for narrow in [50, 39, 24, 12] {
                for last in [narrow, WIDE, 60] {
                    let mut inline = Inline::new(false, 30, Emulated::Tmux);
                    answer_alternate_screen(&mut inline.terminal);
                    inline.resize(WIDE, TALL);
                    inline.set_rows(rows);
                    print(&mut inline, 12);
                    inline.paint(rows, caret);
                    if menu {
                        inline.set_rows(20);
                        inline.paint(20, None);
                        assert!(inline.screen.shows_alternate());
                    }
                    inline.screen.resize(narrow, TALL);
                    print(&mut inline, 5);
                    inline.screen.resize(last, TALL);
                    print(&mut inline, 1);
                    inline.resize(last, TALL);
                    inline.set_rows(rows);
                    inline.paint(rows, caret);
                    let at = format!("{rows} rows, menu {menu}, caret {caret:?}, {narrow}, {last}");
                    let named: Vec<&str> =
                        inline.written.iter().map(|line| line[..9].trim_end()).collect();
                    assert_eq!(names(&inline.screen), named, "{at}");
                    assert_eq!(cut_line(&inline.screen, &inline.written), None, "{at}");
                }
            }
        }
    }
}

/// The answers about a print among the footer's wrapped rows come late, or never. After two seconds
/// they are given up.
#[test]
fn answers_that_come_late_or_never_lose_no_line() {
    for (late, tells) in [
        (5, Tells::Everything),
        (100, Tells::Everything),
        (1_999, Tells::Everything),
        (2_100, Tells::Everything),
        (2_100, Tells::Nothing),
    ] {
        for (rows, narrow) in [(1, 50), (1, 24), (3, 50), (3, 24)] {
            let mut inline = Inline::new(false, 30, Emulated::Tmux);
            inline.resize(79, 30);
            inline.set_rows(rows);
            print(&mut inline, 12);
            inline.paint(rows, None);

            inline.screen.resize(narrow, 30);
            let line = inline.line("item");
            inline.terminal.write_above(&[line], &AtomicBool::new(false)).expect("write above");
            let output = inline.terminal.take_output(usize::MAX).expect("output");
            inline.screen.apply(&output);
            inline.terminal.pass_time_for_test(late);
            inline.tells = tells;
            inline.answer_sizes();
            inline.tells = Tells::Everything;
            check_told(&mut inline, rows, &[narrow, 79, 30], &format!("{late} ms, {rows} rows"));
        }
    }
}

/// One that never answers is not asked again, and what it is told in time keeps the lines.
#[test]
fn a_tmux_that_never_answers_keeps_every_line() {
    for rows in [1, 3] {
        let mut inline = Inline::new(false, 30, Emulated::Tmux);
        inline.terminal.split_footer.as_mut().expect("footer").check =
            super::super::super::asked::SizeCheck::default();
        inline.tells = Tells::Nothing;
        inline.set_rows(rows);
        print(&mut inline, 1);
        inline.terminal.pass_time_for_test(2_100);
        assert!(!inline.terminal.split_footer.as_ref().expect("footer").asks());
        inline.paint(rows, None);
        check_told(&mut inline, rows, &[79, 50, 24, 60, 14, 79], &format!("{rows} rows"));
    }
}

/// The app hears of each of `widths` at once, prints and draws on.
fn check_told(inline: &mut Inline, rows: u16, widths: &[u16], what: &str) {
    for &columns in widths {
        inline.resize(columns, 30);
        print(inline, 5);
        inline.paint(rows, None);
        let named: Vec<&str> =
            inline.written.iter().map(|line| line[..9.min(line.len())].trim_end()).collect();
        assert_eq!(names(&inline.screen), named, "{what}, {columns}");
        assert_eq!(cut_line(&inline.screen, &inline.written), None, "{what}, {columns}");
        inline.assert_footer_at_the_foot();
    }
}

/// A reply grows in the footer while the width changes, and the app hears of each width late.
#[test]
fn a_footer_that_grows_while_the_width_changes_keeps_every_line() {
    const WIDTHS: [u16; 4] = [28, 52, 24, COLUMNS];
    for overlays in [false, true] {
        for (late, start) in
            (0..12_u16).flat_map(|late| (0..30_u16).map(move |start| (late, start)))
        {
            for speed in [1, 2, 5] {
                let mut inline = Inline::new(false, 0, Emulated::Tmux);
                if overlays {
                    answer_alternate_screen(&mut inline.terminal);
                }
                inline.set_rows(1);
                inline.write(1);
                let (mut letters, mut rows) = (start * 8, 1);
                for step in 0..64_u16 {
                    let real = WIDTHS[usize::from(step / 4 % 4)];
                    if step % 4 == 0 {
                        inline.screen.resize(real, ROWS);
                    }
                    if (step + late) % 12 < 2 && real != inline.width {
                        inline.terminal.resize(real, ROWS).expect("resize");
                        inline.width = real;
                        inline.drain();
                    }
                    letters += speed * 4;
                    let wanted = (letters.div_ceil(inline.width) + 1).min(ROWS);
                    if wanted != rows {
                        rows = wanted;
                        inline.set_rows(rows);
                    }
                    inline.paint(rows, None);
                    let at = format!("late {late}, start {start}, speed {speed}, step {step}");
                    assert_eq!(names(&inline.screen), inline.written, "{at}");
                }
            }
        }
    }
}

#[test]
fn heights_the_app_hears_of_too_late_lose_no_line() {
    each(|inline| {
        inline.write(10);
        inline.paint(3, None);
        for rows in [24, 40, 20, 30] {
            inline.screen.resize(COLUMNS, rows);
            inline.write(4);
        }
        inline.terminal.resize(COLUMNS, 30).expect("resize");
        inline.drain();
        inline.paint(3, None);
        assert_eq!(names(&inline.screen), inline.written);
    });
}

/// A reply grows in the footer while a person changes the height again and again. At the end tmux still
/// holds the rows of the last footer that did not fit out of reach, and what any program leaves that draws
/// all its rows: those without room, once with the change and once with each frame. The footer stops with
/// the answer to a probe.
#[test]
fn a_footer_that_grows_while_the_height_changes_leaves_only_what_tmux_holds_back() {
    const TALLEST: u16 = 40;
    const FRAME_MS: u64 = 16;
    for (heights, held_back) in [
        (&[24, TALLEST, 20, 30][..], 30 - 20),
        (&[24, TALLEST, 16], TALLEST - 16),
        (&[24, TALLEST, 12], TALLEST - 12),
    ] {
        for late in [0, 3, 8, 13] {
            for speed in [1, 2, 4] {
                let mut inline = Inline::new(false, 30, Emulated::Tmux);
                inline.resize(COLUMNS, 30);
                inline.set_rows(1);
                inline.write(1);
                let (mut rows, mut told) = (1_u16, 30);
                let (mut no_room, mut since_change) = (0, 0);
                for step in 0..360 {
                    let height_at = |step: u16| {
                        let change = usize::from(step % 60 / 10).min(heights.len() - 1);
                        heights[change]
                    };
                    inline.pass(FRAME_MS);
                    since_change += FRAME_MS;
                    if step % 10 == 0 {
                        inline.screen.resize(COLUMNS, height_at(step));
                        since_change = 0;
                        no_room += rows.saturating_sub(height_at(step));
                    }
                    if step >= late && height_at(step - late) != told {
                        told = height_at(step - late);
                        inline.terminal.resize(COLUMNS, told).expect("resize");
                        inline.drain();
                        inline.terminal.check_due_footer_size();
                        inline.drain();
                    }
                    let wanted = (step * speed / 8 + 2).min(told);
                    if wanted != rows {
                        rows = wanted;
                        inline.set_rows(rows);
                    }
                    if since_change <= 100 {
                        no_room += rows.saturating_sub(height_at(step));
                    }
                    let bytes = inline.frame(rows, None);
                    inline.read(&bytes);
                }
                let at = format!("{heights:?}, {late} frames late, speed {speed}");
                assert_eq!(names(&inline.screen), inline.written, "{at}");
                let left = doubled(&inline, usize::from(rows));
                let most = usize::from(held_back + no_room);
                assert!(left <= most, "{at}: {left} rows stayed, not {most}");
            }
        }
    }
}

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
                    inline.tell_device(25, ROWS);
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
            inline.set_rows(8);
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
        inline.set_rows(8);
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
                inline.set_rows(height);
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

/// Another program wrote over the footer and left the cursor anywhere.
#[test]
fn a_repaint_puts_the_footer_below_what_another_program_wrote() {
    for terminal in TERMINALS {
        let inline = &mut Inline::new(false, 12, terminal);
        inline.set_rows(3);
        inline.paint(3, None);
        inline.write(2);
        inline.paint(3, None);
        inline.screen.apply(b"\x1b[9999B\r\x1b[2A\x1b[J");
        inline.shell("shell", 2);
        inline.screen.apply(b"\x1b[H");
        inline.terminal.replay_modes(false, &AtomicBool::new(false)).expect("replay");
        inline.drain();
        inline.paint(3, None);
        inline.assert_one_footer();
        inline.assert_footer_at_the_foot();
        inline.write(2);
        assert_eq!(names(&inline.screen), inline.written, "{terminal:?}");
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
                        inline.set_rows(height);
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

/// Frames of pictures leave the footer's rows blank. Those the app sends before it hears of a shorter
/// screen push no more rows into the scrollback than Ghostty did.
#[test]
fn a_picture_footer_too_tall_for_a_ghostty_that_got_shorter_adds_no_blank_rows() {
    for caret in [None, Some(7)] {
        let after = |late_frames: usize| {
            let mut inline = Inline::new(false, 3, Emulated::Ghostty);
            inline.write(12);
            inline.set_rows(8);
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
                inline.set_rows(height);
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
                inline.set_rows(height);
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
