//! Consecutive sans runs of a row are one line on the pixel route: each box ends where the text so
//! far rounds to and each run's glyphs start at their exact shaped offset, so no run rounds its own
//! width up to whole cells. A cell-only run (a code chip) keeps its cells and ends the line.

use super::*;
use sytui_engine::LayoutPlacement;
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, TransactionId,
};

/// One child of the row.
#[derive(Clone, Copy)]
enum Run<'a> {
    /// Sans text, a child of the row.
    Sans(&'a str),
    /// Sans text inside a box of its own, as a date segment is.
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

/// A row of `runs` on the pixel route; run `index` is node `10 + index` (a box's text is `50 +
/// index`).
fn row(runs: &[Run<'_>]) -> Engine {
    let (root, row) = (handle(1), handle(2));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: row, parent: root },
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(root, "background", text("truecolor:101010")),
        style(row, "flex-direction", text("row")),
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
                mutations.push(Mutation::CreateText {
                    handle: content,
                    parent: node,
                    text: bounded(label),
                });
                mutations.push(ink(content));
            }
        }
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine.set_cell_pixel_metrics(Some(PixelDimensions::try_new(CELL.0, CELL.1).expect("cell")));
    engine
}

fn placements(engine: &mut Engine) -> Vec<LayoutPlacement> {
    engine
        .layout(LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) })
        .expect("layout")
        .placements
}

/// The placement of run `index`'s text.
fn text_of(all: &[LayoutPlacement], runs: &[Run<'_>], index: usize) -> LayoutPlacement {
    let node = match runs[index] {
        Run::Boxed(_) => 50,
        Run::Sans(_) | Run::Mono(_) => 10,
    } + u64::try_from(index).expect("index");
    *all.iter().find(|placement| placement.id == node).expect("run placement")
}

/// Where the glyphs of a run start, in cells.
fn start(run: &LayoutPlacement) -> f64 {
    f64::from(run.rect.x) + f64::from(run.text_lead.expect("an inline run")) / 64.0
}

fn right(run: &LayoutPlacement) -> i64 {
    i64::from(run.rect.x) + i64::from(run.rect.width)
}

/// The cells a lone run of `label` reserves: its advance rounded up.
fn alone(label: &str) -> u32 {
    let runs = [Run::Sans(label)];
    let mut engine = row(&runs);
    let all = placements(&mut engine);
    let run = text_of(&all, &runs, 0);
    assert_eq!(run.text_lead, None, "a lone run is no line");
    run.rect.width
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
        let first = text_of(&all, runs, 0);
        let last = text_of(&all, runs, runs.len() - 1);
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
            let (this, next) = (text_of(&all, runs, index), text_of(&all, runs, index + 1));
            // The exact advance of a run is within a cell of the cells it alone would reserve, so
            // the gap between a run's ink and the next run's is the shaped space and no rounding.
            let reserved = f64::from(alone(pair[0].label()));
            let advance = start(&next) - start(&this);
            assert!(
                advance > reserved - 1.0 && advance <= reserved + 1e-3,
                "run {index} advances {advance} cells where it alone reserves {reserved}"
            );
            assert!(
                (-1.0..1.0).contains(&(start(&next) - f64::from(next.rect.x))),
                "run {} starts {} cells from its box",
                index + 1,
                start(&next) - f64::from(next.rect.x)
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
            let (before, run) = (text_of(&all, runs, index - 1), text_of(&all, runs, index));
            assert_eq!(right(&before), i64::from(run.rect.x), "run {index} touches the one before");
            assert!(run.rect.width >= 1, "every run keeps a cell to be hit in");
        }
        assert_eq!(text_of(&all, runs, 0).text_lead, Some(0), "a line starts on a cell");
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
    let chip = text_of(&all, &runs, 2);
    assert_eq!(chip.text_lead, None, "a cell-only run is laid out on its cells");
    assert_eq!(chip.rect.width, 4, "a column per character");
    let before = text_of(&all, &runs, 1);
    assert_eq!(right(&before), i64::from(chip.rect.x), "the line ends on the chip's cell");
    assert_eq!(text_of(&all, &runs, 3).text_lead, Some(0), "the next line starts on a cell");
    let (first, second) = (text_of(&all, &runs, 0), text_of(&all, &runs, 1));
    let reserved = f64::from(alone("Wi Wi "));
    assert!(
        start(&second) - start(&first) > reserved - 1.0,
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
