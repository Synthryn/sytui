use std::fmt::Write as _;

use super::styles::COMPACTIONS;
use super::totals_tests::amount;
use super::*;
use crate::parse_child_vt;

/// Writes `count` cells from the top left, each in a colour of its own, starting at `first`.
fn write_colours(model: &mut ChildVtModel, first: usize, count: usize) {
    for start in (first..first + count).step_by(256) {
        let mut output = String::new();
        for number in start..(start + 256).min(first + count) {
            let [_, red, green, blue] = u32::try_from(number).expect("a colour").to_be_bytes();
            write!(output, "\x1b[38;2;{red};{green};{blue}mx").expect("text");
        }
        let feed = parse_child_vt(output.as_bytes());
        assert_eq!(feed.dropped_bytes, 0);
        model.apply_feed(&feed).expect("colours");
    }
}

#[test]
fn new_colours_stay_cheap_when_every_cell_of_the_largest_pane_has_its_own() {
    // Both screens together are every cell a model may keep; under Miri just more colours than the
    // table holds before it looks for unused ones.
    let (columns, rows) = (amount(512, 64), amount(256, 40));
    let screen = columns * rows;
    assert_eq!(screen * 2, amount(MAX_CHILD_VT_CELLS, 5_120));
    let mut model = ChildVtModel::new(columns, rows).expect("model");
    model.apply_feed(parse_child_vt(b"\x1b[?1049h")).expect("alternate screen");
    write_colours(&mut model, 1, screen);
    model.apply_feed(parse_child_vt(b"\x1b[?1049l\x1b[H")).expect("primary screen");
    write_colours(&mut model, 1 + screen, screen);

    // As many as the longest poll can bring, 256 KiB of the shortest colour codes, and as many again.
    COMPACTIONS.set(0);
    model.apply_feed(parse_child_vt(b"\x1b[H")).expect("home");
    write_colours(&mut model, 1 + 2 * screen, amount(30_000, 5_000));
    assert!(COMPACTIONS.get() <= 1, "went through every cell {} times", COMPACTIONS.get());
    let last = model.style_at(rows - 1, columns - 1).expect("the last cell");
    assert_eq!(last.params[..2], [38, 2], "the screen keeps its colours");
}

#[test]
fn a_program_with_a_colour_for_every_letter_keeps_its_history() {
    // More colours than the table holds before it looks for unused ones, also under Miri.
    let columns = amount(80, 5);
    let mut model = ChildVtModel::new(columns, 24).expect("model");
    // 1,100 full rows: more than the history and the screen hold.
    write_colours(&mut model, 1, 1_100 * columns);
    assert_eq!(model.scrollback_len(), DEFAULT_CHILD_VT_MAX_SCROLLBACK);
    let colour = |number: usize| {
        let [_, red, green, blue] = u32::try_from(number).expect("a colour").to_be_bytes();
        [38, 2, u32::from(red), u32::from(green), u32::from(blue)]
    };
    let oldest = model.scrollback()[0][0].style();
    // Row 53 is the oldest that is left.
    assert_eq!(model.style(oldest).expect("style").params, colour(52 * columns + 1));
    let newest = model.style_at(23, columns - 1).expect("the last letter");
    assert_eq!(newest.params, colour(1_100 * columns));
}
