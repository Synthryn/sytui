//! The runs of a block are one line on the pixel route: no run rounds its own width up to whole
//! cells. A cell-only run (a code chip) keeps its cells, and starts on one.

use super::*;
use std::collections::BTreeSet;

mod breaks;
mod fills;
mod list;
mod paragraph;

use sytui_engine::{LayoutPlacement, LayoutPlacements};
use sytui_protocol::HostHandle;
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, TransactionId,
};

#[derive(Clone, Copy)]
enum Run<'a> {
    /// Sans text, a child of the block.
    Sans(&'a str),
    /// Sans text inside an inline element, as emphasis is.
    Boxed(&'a str),
    /// Cell-only text, as an inline code chip is.
    Mono(&'a str),
}

impl<'a> Run<'a> {
    const fn label(self) -> &'a str {
        match self {
            Self::Sans(label) | Self::Boxed(label) | Self::Mono(label) => label,
        }
    }
}

fn bounded(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

/// A block of `runs` on the pixel route; run `index` is node `10 + index` (a box's text is `50 +
/// index`).
fn row(runs: &[Run<'_>]) -> Engine {
    let (root, row) = (handle(1), handle(2));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: row, parent: root },
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(root, "background", text("truecolor:101010")),
        style(row, "display", text("block")),
        style(row, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        Mutation::Append { parent: root, child: row },
    ];
    for (index, run) in runs.iter().enumerate() {
        let index = u64::try_from(index).expect("index");
        let (node, content) = (handle(10 + index), handle(50 + index));
        let run = *run;
        let ink = |node| style(node, "foreground", text("truecolor:ffffff"));
        match run {
            Run::Sans(label) | Run::Mono(label) => {
                mutations.push(Mutation::CreateText {
                    handle: node,
                    parent: row,
                    text: bounded(label),
                });
                mutations.push(ink(node));
                if matches!(run, Run::Mono(_)) {
                    mutations.push(style(node, "fontFamily", text("mono")));
                }
            }
            Run::Boxed(label) => {
                mutations.push(Mutation::CreateView { handle: node, parent: row });
                mutations.push(style(node, "display", text("inline")));
                mutations.push(Mutation::CreateText {
                    handle: content,
                    parent: node,
                    text: bounded(label),
                });
                mutations.push(ink(content));
            }
        }
    }
    pixel_engine(mutations)
}

fn pixel_engine(mut mutations: Vec<Mutation>) -> Engine {
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine.set_cell_pixel_metrics(Some(PixelDimensions::try_new(CELL.0, CELL.1).expect("cell")));
    engine
}

fn placements(engine: &mut Engine) -> LayoutPlacements {
    engine
        .layout(LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) })
        .expect("layout")
        .placements
}

fn text_of(all: &[LayoutPlacement], runs: &[Run<'_>], index: usize) -> LayoutPlacement {
    let node = match runs[index] {
        Run::Boxed(_) => 50,
        Run::Sans(_) | Run::Mono(_) => 10,
    } + u64::try_from(index).expect("index");
    *all.iter().find(|placement| placement.id == node).expect("run placement")
}

/// Where the glyphs of a run start, in cells.
fn start(all: &LayoutPlacements, run: &LayoutPlacement) -> f64 {
    f64::from(run.rect.x) + f64::from(lead(all, run)) / 64.0
}

/// How far right of its first cell the text of a run starts, in 64ths of a cell.
fn lead(all: &LayoutPlacements, run: &LayoutPlacement) -> i32 {
    all.fragments(run.id).expect("a run of a line")[0].lead
}

fn right(run: &LayoutPlacement) -> i64 {
    i64::from(run.rect.x) + i64::from(run.rect.width)
}

/// The cells a lone run of `label`, with the spaces at its ends, reserves: its advance rounded up.
fn alone(label: &str) -> u32 {
    let mut engine = spaced(&[label], COLUMNS, "pre");
    placements(&mut engine)
        .all()
        .iter()
        .find(|placement| placement.id == 10)
        .expect("run")
        .rect
        .width
}

const LINES: [&[Run]; 3] = [
    &[Run::Sans("Wi Wi "), Run::Sans("iW Wi "), Run::Sans("ii W")],
    &[Run::Boxed("1"), Run::Boxed("/"), Run::Boxed("10"), Run::Boxed("/"), Run::Boxed("2026")],
    &[Run::Sans("iiii "), Run::Sans("lll "), Run::Sans("ii "), Run::Sans("jj")],
];

#[test]
fn a_line_of_runs_is_as_wide_as_the_same_text_in_one_run() {
    for runs in LINES {
        let joined: String = runs.iter().map(|run| run.label()).collect();
        let single = alone(&joined);
        let mut engine = row(runs);
        let all = placements(&mut engine);
        let first = text_of(all.all(), runs, 0);
        let last = text_of(all.all(), runs, runs.len() - 1);
        let width = right(&last) - i64::from(first.rect.x);
        assert!(
            (width - i64::from(single)).abs() <= 1,
            "{} runs take {width} cells, one run {single}",
            runs.len()
        );
    }
}

#[test]
fn every_run_starts_where_the_text_before_it_ends() {
    for runs in LINES {
        let mut engine = row(runs);
        let all = placements(&mut engine);
        for (index, pair) in runs.windows(2).enumerate() {
            let (this, next) =
                (text_of(all.all(), runs, index), text_of(all.all(), runs, index + 1));
            // The exact advance of a run is within a cell of the cells it alone would reserve, so
            // the gap between a run's ink and the next run's is the shaped space and no rounding.
            let reserved = f64::from(alone(pair[0].label()));
            let advance = start(&all, &next) - start(&all, &this);
            assert!(
                advance > reserved - 1.0 && advance <= reserved + 1e-3,
                "run {index} advances {advance} cells where it alone reserves {reserved}"
            );
            assert!(
                (-1.0..1.0).contains(&(start(&all, &next) - f64::from(next.rect.x))),
                "run {} starts {} cells from its box",
                index + 1,
                start(&all, &next) - f64::from(next.rect.x)
            );
        }
    }
}

#[test]
fn the_boxes_of_a_line_tile_the_cells() {
    for runs in LINES {
        let mut engine = row(runs);
        let all = placements(&mut engine);
        for index in 1..runs.len() {
            let (before, run) =
                (text_of(all.all(), runs, index - 1), text_of(all.all(), runs, index));
            assert_eq!(right(&before), i64::from(run.rect.x), "run {index} touches the one before");
            assert!(run.rect.width >= 1, "every run keeps a cell to be hit in");
        }
        assert_eq!(lead(&all, &text_of(all.all(), runs, 0)), 0, "a line starts on a cell");
    }
}

#[test]
fn a_code_chip_keeps_its_cells_and_ends_the_line_on_a_cell() {
    let runs = [
        Run::Sans("Wi Wi "),
        Run::Sans("iW "),
        Run::Mono("chip"),
        Run::Sans(" ii "),
        Run::Sans("ji"),
    ];
    let mut engine = row(&runs);
    let all = placements(&mut engine);
    let chip = text_of(all.all(), &runs, 2);
    assert_eq!(lead(&all, &chip), 0, "a cell-only run is laid out on its cells");
    assert_eq!(chip.rect.width, 4, "a column per character");
    let before = text_of(all.all(), &runs, 1);
    assert_eq!(right(&before), i64::from(chip.rect.x), "the line ends on the chip's cell");
    assert_eq!(
        lead(&all, &text_of(all.all(), &runs, 3)),
        0,
        "the text goes on from the chip's cell"
    );
    let (first, second) = (text_of(all.all(), &runs, 0), text_of(all.all(), &runs, 1));
    let reserved = f64::from(alone("Wi Wi "));
    assert!(
        start(&all, &second) - start(&all, &first) > reserved - 1.0,
        "words before the chip keep shaped gaps"
    );
}

/// What the committed cells hold across row 0, concealed or not; a cell that continues a wider
/// grapheme is blank.
fn row_cells(frame: &CommittedFrame) -> String {
    (0..usize::from(COLUMNS))
        .map(|column| {
            let cell = frame.screen().cell(0, column).expect("cell");
            match (cell.role(), frame.screen().text_at(0, column)) {
                (CellRole::Continuation { .. }, _) | (_, None) => " ",
                (_, Some(text)) => text,
            }
        })
        .collect()
}

#[test]
fn graphemes_of_runs_sit_on_the_cells_the_same_text_in_one_run_gives_them() {
    for runs in LINES {
        let joined: String = runs.iter().map(|run| run.label()).collect();
        let mut one = row(&[Run::Sans(&joined)]);
        let mut many = row(runs);
        let (one, many) = (row_cells(&frame(&mut one)), row_cells(&frame(&mut many)));
        let seats = |text: &str| -> Vec<usize> {
            text.chars().enumerate().filter(|(_, c)| *c != ' ').map(|(at, _)| at).collect()
        };
        let (one, many) = (seats(&one), seats(&many));
        assert_eq!(one.len(), many.len(), "every grapheme is seated: {one:?} / {many:?}");
        for (a, b) in one.iter().zip(&many) {
            assert!(a.abs_diff(*b) <= 1, "a grapheme seats at {a} in one run, {b} in several");
        }
    }
}

#[test]
fn editable_text_on_a_line_keeps_its_graphemes_and_its_caret() {
    // A date: each part is text with a caret of its own, on the line of the others.
    let runs = LINES[1];
    let plain = row_cells(&frame(&mut row(runs)));
    let mut engine = row(runs);
    let mut mutations = Vec::new();
    for index in [0, 2, 4] {
        let part = handle(50 + index);
        mutations.push(style(part, "display", text("inline")));
        mutations.push(Mutation::SetProperty {
            handle: part,
            name: bounded("inputFocused"),
            value: PropertyValue::Bool(index == 2),
        });
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
    let day = text_of(placements(&mut engine).all(), runs, 2);
    let drawn = frame(&mut engine);
    assert_eq!(row_cells(&drawn), plain);
    // The box ends with the text, so the caret after "10" stands on its last cell.
    let caret = drawn.composite().cursor().expect("caret of the focused part");
    assert_eq!((caret.row(), i64::try_from(caret.column()).expect("column")), (0, right(&day) - 1));
}

/// The ink the text surfaces of a frame lay down: the coverage of every pixel, which moving a
/// glyph by a fraction of a pixel leaves as it was.
fn ink(frame: &CommittedFrame) -> usize {
    // An identical surface is uploaded once and placed once per use.
    frame
        .graphics()
        .placements()
        .iter()
        .filter_map(|placed| {
            frame.graphics().resources().iter().find(|r| r.resource() == placed.resource())
        })
        .map(|surface| {
            surface.rgba().iter().skip(3).step_by(4).map(|alpha| usize::from(*alpha)).sum::<usize>()
        })
        .sum()
}

#[test]
fn a_run_draws_the_ink_that_runs_past_the_cells_of_its_box() {
    // Where the line rounds a box's edge the glyphs run up to a cell outside it: none of that ink
    // may be cut off, so the runs ink as many pixels as the same text in one run.
    for runs in LINES {
        let joined: String = runs.iter().map(|run| run.label()).collect();
        let mut one = row(&[Run::Sans(&joined)]);
        let mut many = row(runs);
        let (one, many) = (ink(&frame(&mut one)), ink(&frame(&mut many)));
        assert!(one > 0, "the single run draws pixels");
        assert!(many * 100 >= one * 98, "{many} ink in several runs, {one} in one");
    }
}

const TALL: u16 = 6;

/// A screen `columns` wide with a block at its top; `build` returns the mutations that fill it.
fn wide(columns: u16, build: impl FnOnce(HostHandle) -> Vec<Mutation>) -> Engine {
    let (root, row) = (handle(1), handle(2));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: row, parent: root },
        style(root, "width", PropertyValue::Integer(i64::from(columns))),
        style(root, "height", PropertyValue::Integer(i64::from(TALL))),
        style(root, "background", text("truecolor:101010")),
        style(row, "display", text("block")),
        style(row, "width", PropertyValue::Integer(i64::from(columns))),
        Mutation::Append { parent: root, child: row },
    ];
    mutations.extend(build(row));
    pixel_engine(mutations)
}

fn sans(node: HostHandle, parent: HostHandle, label: &str, white_space: &str) -> Vec<Mutation> {
    vec![
        Mutation::CreateText { handle: node, parent, text: bounded(label) },
        style(node, "foreground", text("truecolor:ffffff")),
        style(node, "white-space", text(white_space)),
    ]
}

fn spaced(parts: &[&str], columns: u16, white_space: &str) -> Engine {
    wide(columns, |row| {
        (0..)
            .zip(parts)
            .flat_map(|(at, part)| sans(handle(10 + at), row, part, white_space))
            .collect()
    })
}

/// A paragraph of words, each an inline element around its parts; a `Run::Mono` part is a padded
/// code chip. Long words may break, as those of the markdown renderer.
fn rich(words: &[&[Run<'_>]], columns: u16, white_space: &str) -> Engine {
    wide(columns, |row| {
        let mut mutations = Vec::new();
        let mut next = 10;
        for word in words {
            let div = handle(next);
            next += 1;
            mutations.push(Mutation::CreateView { handle: div, parent: row });
            mutations.push(style(div, "display", text("inline")));
            for part in *word {
                let node = handle(next);
                next += 1;
                mutations.extend(sans(node, div, part.label(), white_space));
                mutations.push(style(node, "overflow-wrap", text("break-word")));
                if matches!(part, Run::Mono(_)) {
                    mutations.push(style(node, "fontFamily", text("mono")));
                    for side in ["padding-left", "padding-right"] {
                        mutations.push(style(node, side, PropertyValue::Integer(1)));
                    }
                }
            }
        }
        mutations
    })
}

fn wide_frame(engine: &mut Engine, columns: u16) -> CommittedFrame {
    frame_sized(engine, CELL, (columns, TALL))
}

/// The pixel columns that glyph ink covers in cell row `row`.
fn ink_columns(frame: &CommittedFrame, row: u32) -> BTreeSet<i64> {
    let (top, bottom) = (i64::from(row * CELL.1), i64::from((row + 1) * CELL.1));
    let mut columns = BTreeSet::new();
    for placed in frame.graphics().placements() {
        let Some(surface) =
            frame.graphics().resources().iter().find(|r| r.resource() == placed.resource())
        else {
            continue;
        };
        let (left, above) = (i64::from(placed.destination().x), i64::from(placed.destination().y));
        for x in 0..surface.width() {
            let inked = (0..surface.height()).any(|y| {
                let at = usize::try_from(y * surface.width() + x).expect("pixel") * 4 + 3;
                (top..bottom).contains(&(above + i64::from(y))) && surface.rgba()[at] > 128
            });
            if inked {
                columns.insert(left + i64::from(x));
            }
        }
    }
    columns
}

/// Two drawings of one line must put their glyphs within a pixel of each other.
fn assert_same_ink(many: &BTreeSet<i64>, one: &BTreeSet<i64>, context: &str) {
    let apart = |from: &BTreeSet<i64>, to: &BTreeSet<i64>| -> Vec<i64> {
        from.iter().copied().filter(|x| (x - 1..=x + 1).all(|near| !to.contains(&near))).collect()
    };
    assert_eq!(apart(many, one), Vec::<i64>::new(), "{context}: ink the line in one run lacks");
    assert_eq!(apart(one, many), Vec::<i64>::new(), "{context}: ink the runs lack");
}

const SPACES: [&str; 3] = ["pre", "pre-wrap", "normal"];

#[test]
fn runs_that_end_or_start_in_a_space_draw_the_words_of_the_whole_line() {
    let lines: [&[&str]; 3] = [
        &["a ", "hex "],
        &["The ", "text ", "commits ", "on ", "blur ", "or ", "Enter."],
        &["Wi ", " ii ", "W", " jj"],
    ];
    for parts in lines {
        let one_line = parts.concat();
        for white_space in SPACES {
            let mut whole = spaced(&[&one_line], 60, white_space);
            let whole = ink_columns(&wide_frame(&mut whole, 60), 0);
            let mut runs = spaced(parts, 60, white_space);
            let runs = ink_columns(&wide_frame(&mut runs, 60), 0);
            assert_same_ink(&runs, &whole, &format!("{parts:?} under {white_space}"));
        }
    }
}

const WORDS: [&str; 19] = [
    "A ",
    "text ",
    "field ",
    "for ",
    "a ",
    "colour: ",
    "a ",
    "hex ",
    "field ",
    "by ",
    "default, ",
    "or ",
    "a ",
    "number ",
    "field ",
    "for ",
    "one ",
    "channel ",
    "with ",
];

#[test]
fn wrapped_lines_of_words_draw_as_the_same_lines_in_one_run_each() {
    let words: Vec<[Run; 1]> = WORDS.iter().map(|word| [Run::Sans(word)]).collect();
    let words: Vec<&[Run]> = words.iter().map(<[Run; 1]>::as_slice).collect();
    for white_space in ["pre-wrap", "normal"] {
        let mut engine = rich(&words, 50, white_space);
        let all = placements(&mut engine);
        let frame = wide_frame(&mut engine, 50);
        // Word `at` is node `11 + 2 * at`: its box is the node before.
        let mut lines: Vec<Vec<(i32, usize)>> = Vec::new();
        let mut top = None;
        for at in 0..WORDS.len() {
            let id = 11 + 2 * u64::try_from(at).expect("index");
            let run = all.all().iter().find(|placement| placement.id == id).expect("word");
            if top != Some(run.rect.y) {
                lines.push(Vec::new());
                top = Some(run.rect.y);
                assert_eq!(lead(&all, run), 0, "a wrapped line starts on its cell");
            }
            lines.last_mut().expect("a line").push((run.rect.y, at));
        }
        assert!(lines.len() > 1, "the words wrap");
        for (row, line) in lines.iter().enumerate() {
            let one_line: String = line.iter().map(|(_, at)| WORDS[*at]).collect();
            let mut whole = spaced(&[&one_line], 50, "pre");
            let whole = ink_columns(&wide_frame(&mut whole, 50), 0);
            let many = ink_columns(&frame, u32::try_from(row).expect("row"));
            assert_same_ink(&many, &whole, &format!("line {row} under {white_space}"));
        }
    }
}

#[test]
fn a_code_chip_between_words_keeps_one_space_each_side() {
    let (before, chip, after) =
        ([Run::Sans("for ")], [Run::Mono("ab"), Run::Sans(" ")], [Run::Sans("a ")]);
    let mut engine = rich(&[&before, &chip, &after], 40, "pre");
    let all = placements(&mut engine);
    let at = |id: u64| *all.all().iter().find(|placement| placement.id == id).expect("node");
    let (word, code, space, next) = (at(11), at(13), at(14), at(16));
    assert_eq!(right(&word), i64::from(code.rect.x), "the space ends the word before the chip");
    assert_eq!(right(&code), i64::from(space.rect.x), "the chip meets the space after it");
    assert!(space.rect.width >= 1, "the space after the chip has a cell");
    assert_eq!(right(&space), i64::from(next.rect.x), "the next word follows the space");
    assert!(
        i64::from(word.rect.width) >= i64::from(alone("for ")) - 1,
        "the space before the chip is not trimmed"
    );
}

fn held_text(frame: &CommittedFrame, columns: u16) -> String {
    (0..usize::from(columns))
        .filter(|&column| {
            !matches!(
                frame.screen().cell(0, column).expect("cell").role(),
                CellRole::Continuation { .. }
            )
        })
        .filter_map(|column| frame.screen().text_at(0, column))
        .collect()
}

#[test]
fn a_selection_across_runs_copies_the_source_with_its_single_spaces() {
    let parts = ["The ", "text ", "commits ", "on ", "blur ", "or ", "Enter."];
    for white_space in SPACES {
        let mut engine = spaced(&parts, 60, white_space);
        let frame = wide_frame(&mut engine, 60);
        assert_eq!(held_text(&frame, 60).trim_end(), parts.concat(), "under {white_space}");
    }
}

#[test]
fn the_text_after_a_chip_is_one_line_with_the_words_that_follow() {
    let (say, word, chip) =
        ([Run::Sans("Say ")], [Run::Sans("a word ")], [Run::Mono("chip"), Run::Sans(". ")]);
    let (next, last) = ([Run::Sans("Next ")], [Run::Sans("words")]);
    let mut engine = rich(&[&say, &word, &chip, &next, &last], 60, "pre");
    let all = placements(&mut engine);
    let at = |id: u64| *all.all().iter().find(|placement| placement.id == id).expect("node");
    // Word `n` is a box, then its parts: `say` 10-11, `word` 12-13, `chip` 14-16, `next` 17-18.
    let (first, word, code, dot, next) = (at(11), at(13), at(15), at(16), at(18));
    assert_eq!(right(&word), i64::from(code.rect.x), "the chip starts where the words end");
    assert!(
        right(&word) - i64::from(first.rect.x) <= i64::from(alone("Say a word ")) + 1,
        "the words before the chip add at most the cell remainder to their shaped width"
    );
    assert_eq!(dot.rect.x, i32::try_from(right(&code)).expect("cell"), "the text follows the chip");
    assert_eq!(lead(&all, &dot), 0, "it starts on the chip's cell");
    let gap = start(&all, &next) - start(&all, &dot);
    let shaped = f64::from(alone(". "));
    assert!(gap > shaped - 1.0 && gap <= shaped, "one shaped space, not a rounded cell: {gap}");
    let frame = wide_frame(&mut engine, 60);
    let held = held_text(&frame, 60);
    assert!(held.contains(". Next words"), "the source reads through: {held:?}");
}

#[test]
fn a_chip_starts_one_shaped_space_and_a_cell_remainder_after_the_word_before_it() {
    let words: [&[Run]; 8] = [
        &[Run::Sans("for ")],
        &[Run::Sans("one ")],
        &[Run::Sans("channel ")],
        &[Run::Sans("with ")],
        &[Run::Mono("channel"), Run::Sans(". ")],
        &[Run::Sans("The ")],
        &[Run::Sans("text ")],
        &[Run::Sans("wraps")],
    ];
    let mut engine = rich(&words, 60, "pre");
    let all = placements(&mut engine);
    let at = |id: u64| *all.all().iter().find(|placement| placement.id == id).expect("node");
    // Word `n` is a box, then its parts: `with` 16-17, the chip word 18 with chip 19 and dot 20.
    let (with, chip) = (at(17), at(19));
    assert_eq!(right(&with), i64::from(chip.rect.x), "the chip starts where the line ends");
    assert_eq!(chip.content_rect.x, chip.rect.x + 1, "the chip's padding is inside its box");
    let frame = wide_frame(&mut engine, 60);
    let edge = i64::from(chip.rect.x) * i64::from(CELL.0);
    let ink_end = ink_columns(&frame, 0).range(..edge).next_back().copied().expect("ink") + 1;
    let gap = edge - ink_end;
    let space = i64::from(alone(" ") * CELL.0);
    assert!(gap <= space + i64::from(CELL.0), "one shaped space and a cell remainder: {gap}px");
}
