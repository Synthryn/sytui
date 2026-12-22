#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! Rings and rounded caps on cells are decoration: as in CSS they never cover content text,
//! a box's caps do not stack on its parent's, and what remains is a whole box.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod cell_degradation_common;
mod handle_fixture;
use cell_degradation_common::*;

use sytui_engine::AnsiColorDepth;
use sytui_protocol::{Mutation, PropertyValue, StylePaintColor, StyleShadowValue};

const COLUMNS: u32 = 12;

fn grid(mutations: Vec<Mutation>, rows: u32) -> Vec<String> {
    let (_, frame) = render(engine_for(mutations, COLUMNS, rows), 12, AnsiColorDepth::TrueColor);
    (0..rows as usize)
        .map(|row| {
            (0..COLUMNS as usize)
                .map(|column| frame.screen().text_at(row, column).unwrap_or(" "))
                .collect()
        })
        .collect()
}

fn ring(inset: bool, radius: i64) -> Vec<Mutation> {
    let color = StylePaintColor::Rgba { red: 255, green: 0, blue: 0, alpha: 255 };
    let shadow =
        PropertyValue::Shadow(Some(StyleShadowValue::new(0, 0, 0, 1, color).expect("shadow")));
    let mut extra =
        vec![style(handle(3), "shadow", shadow), style(handle(3), "radius", int(radius))];
    if inset {
        extra.push(style(handle(3), "shadowInset", PropertyValue::Bool(true)));
    }
    extra
}

/// A one-row label at row 1, a 6x`rows` box right under it at column 2, an optional word in it.
fn scene(rows: i64, word_in_box: Option<&str>, extra: Vec<Mutation>) -> Vec<Mutation> {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateText { handle: handle(4), parent: handle(2), text: bounded("Label") },
        Mutation::Append { parent: handle(2), child: handle(4) },
        Mutation::CreateView { handle: handle(3), parent: handle(1) },
        style(handle(3), "background", word("blue")),
        style(handle(1), "padding", int(1)),
        Mutation::Append { parent: handle(1), child: handle(2) },
        Mutation::Append { parent: handle(1), child: handle(3) },
    ];
    if let Some(text) = word_in_box {
        mutations.push(Mutation::CreateText {
            handle: handle(5),
            parent: handle(3),
            text: bounded(text),
        });
        mutations.push(Mutation::Append { parent: handle(3), child: handle(5) });
    }
    mutations.extend(extra);
    mutations.extend(size(handle(1), COLUMNS.into(), rows + 4));
    mutations.extend(size(handle(2), 8, 1));
    mutations.extend(size(handle(3), 8, rows));
    mutations
}

/// A blank row between the label and the box, so a ring has room.
fn spacer() -> [Mutation; 3] {
    [
        Mutation::CreateView { handle: handle(6), parent: handle(1) },
        style(handle(6), "height", int(1)),
        Mutation::InsertBefore { parent: handle(1), child: handle(6), before: handle(3) },
    ]
}

#[test]
fn an_outside_ring_leaves_the_row_of_text_above_it_alone() {
    // A two-row box: the frame's top would land on the label's row, so only the free
    // parts of the frame are drawn.
    let rows = grid(scene(2, None, ring(false, 0)), 7);
    assert_eq!(rows[1], " Label      ", "the label keeps its row");
    assert_eq!(rows[4], "└────────┘  ", "the free side is drawn");
}

#[test]
fn a_ring_on_a_one_row_box_is_not_drawn_at_all() {
    let rows = grid(scene(1, None, ring(false, 0)), 6);
    assert_eq!(rows[1], " Label      ", "the label keeps its row");
    assert_eq!(rows[2], "            ", "no lone side bars");
    assert_eq!(rows[3], "            ", "nothing below either");
}

#[test]
fn a_ring_whose_top_falls_on_text_is_drawn_inside_the_box_as_a_whole_frame() {
    let rows = grid(scene(3, None, ring(false, 0)), 7);
    assert_eq!(rows[1], " Label      ", "the label keeps its row");
    assert_eq!(
        rows[2], " \u{250c}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2510}   ",
        "{rows:?}"
    );
    assert_eq!(rows[3], " \u{2502}      \u{2502}   ", "{rows:?}");
    assert_eq!(
        rows[4], " \u{2514}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2518}   ",
        "{rows:?}"
    );
}

#[test]
fn a_two_row_ring_whose_top_and_bottom_hit_text_is_not_left_as_two_bars() {
    let mut mutations = scene(2, None, ring(false, 0));
    mutations.extend([
        Mutation::CreateView { handle: handle(7), parent: handle(1) },
        Mutation::CreateText { handle: handle(8), parent: handle(7), text: bounded("Below") },
        Mutation::Append { parent: handle(7), child: handle(8) },
        Mutation::Append { parent: handle(1), child: handle(7) },
    ]);
    let rows = grid(mutations, 7);
    assert_eq!(rows[1], " Label      ", "{rows:?}");
    assert_eq!(rows[2], "            ", "no lone bars: {rows:?}");
    assert_eq!(rows[3], "            ", "no lone bars: {rows:?}");
    assert_eq!(rows[4], " Below      ", "{rows:?}");
}

#[test]
fn a_ring_around_a_bordered_box_merges_into_the_border_as_one_frame() {
    let mut extra = ring(false, 0);
    extra
        .extend([style(handle(3), "border", word("red")), style(handle(3), "borderWidth", int(1))]);
    let mut mutations = scene(3, None, extra);
    mutations.extend(spacer());
    let rows = grid(mutations, 9);
    assert_eq!(rows[2], "            ", "no second frame outside: {rows:?}");
    assert_eq!(
        rows[3], " \u{250c}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2510}   ",
        "{rows:?}"
    );
    assert_eq!(rows[6], "            ", "{rows:?}");
}

#[test]
fn a_ring_without_content_in_its_way_is_a_whole_rounded_box() {
    let mut mutations = scene(3, None, ring(false, 8));
    mutations.extend(spacer());
    let rows = grid(mutations, 9);
    assert_eq!(rows[2], "╭────────╮  ");
    assert_eq!(rows[6], "╰────────╯  ");
}

#[test]
fn an_inset_ring_yields_the_edge_cells_that_hold_text() {
    let rows = grid(scene(3, Some("hi"), ring(true, 0)), 8);
    assert!(rows[2].contains("hi"), "{rows:?}");
}

#[test]
fn a_cap_never_replaces_a_glyph() {
    // The box is one row, rounded and filled; its own text starts in the first cell.
    let mut mutations = scene(1, Some("xxxxxxxx"), vec![style(handle(3), "radius", int(8))]);
    mutations.extend(spacer());
    let rows = grid(mutations, 6);
    assert_eq!(rows[3].trim(), "xxxxxxxx", "{rows:?}");
}

#[test]
fn a_cap_beats_a_blank_glyph_in_its_cell() {
    // An unchecked checkbox: the box's own text is a blank, which must not square its ends.
    let mut mutations = scene(1, Some("        "), vec![style(handle(3), "radius", int(8))]);
    mutations.extend(spacer());
    let rows = grid(mutations, 6);
    assert_eq!(rows[3], " \u{2590}      \u{258c}   ", "{rows:?}");
}

/// `scene` plus text laid over the last row of the box, after it: blanks sit on both end cells.
fn over_box(rows: i64) -> Vec<Mutation> {
    let mut mutations = scene(rows, None, vec![style(handle(3), "radius", int(8))]);
    mutations.extend(spacer());
    mutations.extend([
        Mutation::CreateText { handle: handle(7), parent: handle(1), text: bounded("a bcdefg h") },
        Mutation::Append { parent: handle(1), child: handle(7) },
        style(handle(7), "margin", int(-1)),
    ]);
    mutations.extend(size(handle(7), 10, 1));
    mutations
}

#[test]
fn a_cap_never_replaces_a_blank_of_text_painted_above_its_box() {
    let rows = grid(over_box(1), 6);
    assert_eq!(rows[3], "a bcdefg h  ", "{rows:?}");
    let rows = grid(over_box(3), 8);
    assert_eq!(rows[3], "            ", "a tall box is square, with no caps: {rows:?}");
    assert_eq!(rows[5], "a bcdefg h  ", "{rows:?}");
}

#[test]
fn a_nested_cap_does_not_stack_on_its_parent_s() {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateView { handle: handle(3), parent: handle(2) },
        style(handle(2), "background", word("blue")),
        style(handle(3), "background", word("red")),
        style(handle(2), "radius", int(8)),
        style(handle(3), "radius", int(8)),
        Mutation::Append { parent: handle(2), child: handle(3) },
        Mutation::Append { parent: handle(1), child: handle(2) },
    ];
    mutations.extend(size(handle(1), COLUMNS.into(), 1));
    mutations.extend(size(handle(2), 8, 1));
    mutations.extend(size(handle(3), 8, 1));
    let rows = grid(mutations, 1);
    assert_eq!(rows[0], "▐      ▌    ");
}

#[test]
fn a_ringed_card_with_a_top_ruled_one_row_body_keeps_the_body() {
    // card(ring, rounded) > header + [border-t, rounded-b] > body, as the tool cards are.
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(3), parent: handle(1) },
        Mutation::CreateText { handle: handle(4), parent: handle(3), text: bounded("Header") },
        Mutation::CreateView { handle: handle(6), parent: handle(3) },
        Mutation::CreateText { handle: handle(5), parent: handle(6), text: bounded("Body") },
        Mutation::Append { parent: handle(3), child: handle(4) },
        Mutation::Append { parent: handle(6), child: handle(5) },
        Mutation::Append { parent: handle(3), child: handle(6) },
        Mutation::Append { parent: handle(1), child: handle(3) },
        style(handle(3), "background", word("blue")),
        style(handle(1), "padding", int(1)),
        style(handle(6), "borderTopWidth", int(1)),
        style(handle(6), "border", word("red")),
    ];
    mutations.extend(ring(false, 8));
    mutations.extend(size(handle(1), COLUMNS.into(), 7));
    mutations.extend(size(handle(3), 8, 3));
    let rows = grid(mutations, 7);
    assert!(rows.iter().any(|r| r.contains("Body")), "{rows:#?}");
    assert!(rows.iter().any(|r| r.contains("Header")), "{rows:#?}");
}

#[test]
fn a_ring_only_box_has_no_half_blocks_on_or_around_its_rows() {
    for rows_high in [1_u32, 3] {
        let mut mutations = scene(i64::from(rows_high), None, ring(false, 8));
        mutations.push(style(handle(3), "background", word("transparent")));
        mutations.extend(spacer());
        for line in grid(mutations, rows_high + 5) {
            assert!(
                !line.chars().any(|c| ('\u{2580}'..='\u{259f}').contains(&c)),
                "{rows_high} rows: {line:?}"
            );
        }
    }
}
