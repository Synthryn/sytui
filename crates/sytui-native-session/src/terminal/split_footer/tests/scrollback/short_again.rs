//! Lines printed in the write that puts the footer in place on a taller screen, which the terminal reads
//! when it is short again.

use super::*;

/// The lines go out where the old footer was, and the rows for the new one come after them: made first,
/// they would be scrolled off blank, as many as there are lines.
#[test]
fn lines_read_by_a_screen_that_is_short_again_have_no_blank_rows_between_them() {
    for footer in [3, 6, 8] {
        for short in [footer, footer + 1] {
            for count in 1..=7 {
                for pictures in [false, true] {
                    let mut inline = Inline::new(false, 30, Emulated::Ghostty);
                    let paint = |inline: &mut Inline| {
                        if pictures { inline.paint_blank(None) } else { inline.paint(footer, None) }
                    };
                    inline.resize(COLUMNS, 24);
                    inline.set_rows(footer);
                    paint(&mut inline);
                    inline.write(20);
                    paint(&mut inline);
                    for _ in 0..3 {
                        inline.resize(COLUMNS, short);
                        paint(&mut inline);
                        inline.write(2);
                        paint(&mut inline);
                        // The app hears of the taller screen when that is gone.
                        inline.terminal.resize(COLUMNS, 24).expect("resize");
                        inline.screen.resize(COLUMNS, 24);
                        inline.screen.resize(COLUMNS, short);
                        inline.write(count);
                        inline.write(1);
                    }
                    inline.resize(COLUMNS, short);
                    paint(&mut inline);
                    let text = inline.screen.text();
                    let case =
                        format!("{footer} rows on {short}, {count} lines, {pictures}: {text:#?}");
                    assert_eq!(names(&inline.screen), inline.written, "{case}");
                    let last =
                        text.iter().rposition(|row| row.starts_with("item")).expect("a line");
                    // What the first footer left blank above itself is before the first of these.
                    let first =
                        text.iter().position(|row| row.starts_with("item")).expect("a line");
                    let blank =
                        text[first..last].iter().filter(|row| row.trim().is_empty()).count();
                    assert_eq!(blank, 0, "{case}");
                }
            }
        }
    }
}
