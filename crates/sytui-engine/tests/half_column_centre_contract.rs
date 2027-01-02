#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! CSS centres a text on a half column when the free columns are odd. Cells keep it on whole
//! columns; where text is drawn as pixels the words move the half column and boxes stay.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod graphics_transform_common;
mod handle_fixture;
mod style_fixture;
use graphics_transform_common::*;

use sytui_engine::{Engine, LayoutViewport};
use sytui_protocol::{BoundedText, HostHandle, MAX_TEXT_BYTES, Mutation, PropertyValue};

const CARD: u64 = 3;

fn label(id: u64, parent: HostHandle, content: &str) -> Vec<Mutation> {
    vec![
        Mutation::CreateText {
            handle: handle(id),
            parent,
            text: BoundedText::try_from_str(content, MAX_TEXT_BYTES).expect("text"),
        },
        style(handle(id), "fontFamily", text("mono")),
        Mutation::Append { parent, child: handle(id) },
    ]
}

/// A flat blue box of `columns` columns and one row that places mono `words` with `justify`.
fn row(columns: i64, justify: &str, words: &[&str]) -> Engine {
    styled_row(columns, justify, words, Vec::new())
}

fn styled_row(columns: i64, justify: &str, words: &[&str], extra: Vec<Mutation>) -> Engine {
    let mut engine = flat_scene(&[]);
    let card = handle(CARD);
    let mut mutations = vec![
        style(card, "width", PropertyValue::Integer(columns)),
        style(card, "height", PropertyValue::Integer(1)),
        style(card, "direction", text("row")),
        style(card, "justify-content", text(justify)),
    ];
    for (id, word) in (4..).zip(words) {
        mutations.extend(label(id, card, word));
    }
    mutations.extend(extra);
    amend(&mut engine, mutations);
    engine
}

fn viewport() -> LayoutViewport {
    LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) }
}

/// Column of a placement from the left of the card, and its `column_shift`.
fn seat(engine: &mut Engine, id: u64) -> (i32, i32) {
    let layout = engine.layout(viewport()).expect("layout");
    let placement = |id| layout.placements.all().iter().find(|p| p.id == id).expect("placement");
    (placement(id).rect.x - placement(CARD).rect.x, placement(id).column_shift)
}

#[test]
fn cells_keep_the_text_on_whole_columns() {
    let mut engine = row(8, "center", &["M"]);
    assert_eq!(seat(&mut engine, 4), (4, -32));
    let frame = engine.commit_frame(COLUMNS).expect("cell frame");
    let drawn: Vec<usize> = (0..usize::from(ROWS))
        .flat_map(|row| (0..usize::from(COLUMNS)).map(move |column| (row, column)))
        .filter(|&(row, column)| frame.screen().text_at(row, column) == Some("M"))
        .map(|(_, column)| column)
        .collect();
    // The card starts at column 10.
    assert_eq!(drawn, vec![14]);
}

#[test]
fn pixels_centre_the_text_on_the_half_column() {
    let spans = |engine: &mut Engine| -> Vec<(i32, u32)> {
        surfaces(&kitty_frame(engine)).into_iter().map(|(x, _, width, _)| (x, width)).collect()
    };
    // Cells are 8 pixels wide. The picture's middle is the middle of the box, which spans
    // pixels 80 to 144.
    assert_eq!(spans(&mut row(8, "center", &["M"])), vec![(108, 8)]);
    // Whole free columns, or a text at the start: nothing moves off the cells.
    assert_eq!(spans(&mut row(9, "center", &["M"])), vec![]);
    assert_eq!(spans(&mut row(8, "start", &["M"])), vec![]);
}

/// Texts centred together keep their distance from each other.
#[test]
fn texts_of_one_row_move_alike() {
    let mut engine = row(8, "center", &["M", "MM"]);
    let (first, second) = (seat(&mut engine, 4), seat(&mut engine, 5));
    assert_eq!((first.1, second), (-32, (first.0 + 1, -32)));
}

/// Each line of a centred column has its own remainder.
#[test]
fn lines_of_a_column_move_on_their_own() {
    let mut engine = row(8, "start", &["M", "MM"]);
    let card = handle(CARD);
    amend(
        &mut engine,
        vec![
            style(card, "direction", text("column")),
            style(card, "height", PropertyValue::Integer(2)),
            style(card, "align-items", text("center")),
        ],
    );
    assert_eq!((seat(&mut engine, 4), seat(&mut engine, 5)), ((4, -32), (3, 0)));
}

/// A centred box keeps its columns, and so does the text that fills it.
#[test]
fn a_centred_box_keeps_its_columns() {
    let mut engine = row(8, "center", &[]);
    let inner = handle(6);
    let mut mutations = vec![
        Mutation::CreateView { handle: inner, parent: handle(CARD) },
        style(inner, "background", text("truecolor:204080")),
        Mutation::Append { parent: handle(CARD), child: inner },
    ];
    mutations.extend(label(4, inner, "M"));
    amend(&mut engine, mutations);
    assert_eq!((seat(&mut engine, 6), seat(&mut engine, 4)), ((4, 0), (4, 0)));
    assert_eq!(surfaces(&kitty_frame(&mut engine)), vec![]);
}

/// The text's cells are the same in a box of 8 and of 9 columns; only the remainder differs.
#[test]
fn a_resized_box_drops_the_half_column() {
    let mut engine = row(8, "center", &["M"]);
    let width = |columns| vec![style(handle(CARD), "width", PropertyValue::Integer(columns))];
    assert_eq!(seat(&mut engine, 4), (4, -32));
    amend(&mut engine, width(9));
    assert_eq!(seat(&mut engine, 4), (4, 0));
    amend(&mut engine, width(8));
    assert_eq!(seat(&mut engine, 4), (4, -32));
}

/// The caret is drawn between the letters, so what is typed stands in the middle like any text.
#[test]
fn a_centred_input_stands_in_the_middle_like_a_label() {
    let label = surfaces(&kitty_frame(&mut row(8, "center", &["M"])));
    assert_eq!(label.len(), 1);
    // Controlled inputs carry `value`, uncontrolled ones only the focus marker.
    for (name, value) in [("value", text("M")), ("inputFocused", PropertyValue::Bool(false))] {
        let mut engine = row(8, "center", &["M"]);
        amend(
            &mut engine,
            vec![
                // Layout only flows an input's text when it authors a text style.
                style(handle(4), "white-space", text("pre")),
                Mutation::SetProperty {
                    handle: handle(4),
                    name: BoundedText::try_from_str(name, MAX_TEXT_BYTES).expect("name"),
                    value,
                },
            ],
        );
        assert_eq!(seat(&mut engine, 4).1, -32, "{name}");
        assert_eq!(surfaces(&kitty_frame(&mut engine)), label, "{name}");
    }
}

/// The letters of a proportional text are narrower than the whole cells its box takes.
#[test]
fn the_letters_of_a_centred_text_stand_in_the_middle_of_the_box() {
    for direction in ["row", "column"] {
        for words in ["Overview", "ill", "title"] {
            let sans = vec![
                style(handle(CARD), "direction", text(direction)),
                style(handle(CARD), "align-items", text("center")),
                style(handle(4), "fontFamily", text("sans")),
                style(handle(4), "foreground", text("truecolor:ffffff")),
            ];
            let mut engine = styled_row(12, "center", &[words], sans);
            let frame = kitty_frame(&mut engine);
            let resource = &frame.graphics().resources()[0];
            let (left, _, width, _) = surfaces(&frame)[0];
            let ink: Vec<i32> = resource
                .rgba()
                .as_chunks::<4>()
                .0
                .iter()
                .zip((0..i32::try_from(width).expect("width")).cycle())
                .filter(|(pixel, _)| pixel[0] > 160 && pixel[3] > 100)
                .map(|(_, x)| left + x)
                .collect();
            let first = ink.iter().min().expect("ink");
            let last = ink.iter().max().expect("ink");
            // The card spans pixels 80 to 176.
            let gaps = (first - 80, 175 - last);
            assert!((gaps.0 - gaps.1).abs() <= 2, "{direction} {words}: {gaps:?}");
        }
    }
}
