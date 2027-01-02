//! The focused box is brought into view where transforms draw it.

use std::sync::Arc;

use sytui_engine::{Engine, StyleLocalVariantContext, StyleStates};
use sytui_protocol::{Mutation, PropertyValue};

use super::pixel_box_tests::{COLUMNS, ROWS, terminal_with};
use super::scale_tests::{Unlimited, handle, pending, property, style, text};
use super::{PreviousReceipt, apply_pending_commit};
use crate::session::{CommitContext, NativeTerminal};

/// Ten rows, `BOX` with `FIELD` in it, and ten rows more, in the scroll box `PORT`.
const AROUND: u64 = 2;
const PORT: u64 = 3;
const BEFORE: u64 = 4;
const BOX: u64 = 5;
const FIELD: u64 = 6;
const AFTER: u64 = 7;

fn word(value: &str) -> PropertyValue {
    PropertyValue::Text(text(value))
}

fn block(node: u64, parent: u64, rows: i64) -> [Mutation; 5] {
    [
        Mutation::CreateView { handle: handle(node), parent: handle(parent) },
        style(node, "direction", word("column")),
        style(node, "width", PropertyValue::Integer(20)),
        style(node, "height", PropertyValue::Integer(rows)),
        style(node, "flex-shrink", PropertyValue::Integer(0)),
    ]
}

/// `PORT` shows `view` rows, and `BOX` and `FIELD` are `rows` high.
fn page(view: i64, rows: [i64; 2]) -> Vec<Mutation> {
    let mut page = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "direction", word("column")),
        style(PORT, "overflow", word("scroll")),
    ];
    let blocks = [
        block(AROUND, 1, 10),
        block(PORT, AROUND, view),
        block(BEFORE, PORT, 10),
        block(BOX, PORT, rows[0]),
        block(FIELD, BOX, rows[1]),
        block(AFTER, PORT, 10),
    ];
    page.splice(2..2, blocks.into_iter().flatten());
    page
}

/// Downwards by CSS pixels, of which a row has 16.
fn down(node: u64, pixels: i32) -> Mutation {
    style(node, "translate", word(&format!("0 0 0 {pixels} 0 0")))
}

fn scroll(node: u64, rows: i64) -> Mutation {
    property(node, "offsetRow", PropertyValue::Integer(rows))
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Screen {
    Cells,
    Pictures,
    PixelLayout,
}

const EACH: [Screen; 3] = [Screen::Cells, Screen::Pictures, Screen::PixelLayout];
const DRAWN: [Screen; 2] = [Screen::Pictures, Screen::PixelLayout];

/// How far each of `ports` is scrolled once `FIELD` is revealed in `page` with `edits`, and then
/// after a commit of `later` that reveals nothing.
fn revealed<const N: usize>(
    screen: Screen,
    page: Vec<Mutation>,
    edits: &[Mutation],
    later: &[Mutation],
    ports: [u64; N],
) -> [[u32; N]; 2] {
    let terminal = match screen {
        Screen::Cells => {
            NativeTerminal::new_injected(COLUMNS, ROWS, 4 * 1024 * 1024).expect("terminal")
        }
        _ => terminal_with(screen == Screen::PixelLayout),
    };
    let mut states = StyleStates::default();
    states.insert(handle(FIELD).node(), 1, StyleLocalVariantContext::new().with_focus(true));
    let states = Arc::new(states);
    let mut engine = Engine::new();
    let mut operations = page;
    operations.extend_from_slice(edits);
    let steps = [(1, operations), (2, later.to_vec())];
    steps.map(|(transaction, operations)| {
        let context = CommitContext {
            columns: COLUMNS,
            rows: ROWS,
            style_states: Arc::clone(&states),
            reduced_motion: Some(true),
            reveal_focus: transaction == 1,
            ..CommitContext::default()
        };
        let none = PreviousReceipt { authority: None, dispatcher: None, geometry: None };
        let (.., geometry) = apply_pending_commit(
            &mut engine,
            &mut pending(transaction, context, operations),
            &terminal,
            None,
            none,
            &mut Unlimited,
            &mut None,
        )
        .expect("commit");
        let told = geometry.told();
        ports.map(|port| {
            let held = told.placements.iter().find(|held| held.native_node.get() == port);
            held.expect("a scroll box").scroll_offset.rows
        })
    })
}

fn offset(screen: Screen, page: Vec<Mutation>, edits: &[Mutation]) -> u32 {
    revealed(screen, page, edits, &[], [PORT])[0][0]
}

#[test]
fn a_moved_field_comes_into_view_where_it_is_drawn() {
    for screen in EACH {
        for (moved, by, from, to) in [
            (BOX, 0, 0, 7),
            (BOX, 16, 0, 8),
            (BOX, -16, 0, 6),
            (BOX, 0, 16, 10),
            (BOX, 16, 16, 11),
            (BOX, -16, 16, 9),
            (FIELD, 16, 0, 8),
            (FIELD, -16, 16, 9),
            // In view already where it is drawn.
            (BOX, 16, 11, 11),
            (BOX, -160, 0, 0),
        ] {
            let edits = [down(moved, by), scroll(PORT, from)];
            let found = offset(screen, page(4, [1, 1]), &edits);
            assert_eq!(found, to, "{screen:?}: {moved} by {by} from {from}");
        }
        // A view with room for the field alone.
        for (from, to) in [(0, 11), (16, 11)] {
            let edits = [down(BOX, 16), scroll(PORT, from)];
            assert_eq!(offset(screen, page(1, [1, 1]), &edits), to, "{screen:?} from {from}");
        }
        // Both moves add up, and what follows the reveal scrolls nothing.
        let edits = [down(BOX, 16), down(FIELD, 16)];
        let both = revealed(screen, page(4, [1, 1]), &edits, &[down(BOX, 160)], [PORT]);
        assert_eq!(both, [[9], [9]], "{screen:?}");
    }
}

#[test]
fn a_field_drawn_between_rows_shows_whole() {
    for screen in DRAWN {
        assert_eq!(offset(screen, page(4, [1, 1]), &[down(BOX, 8)]), 8, "{screen:?}");
        let halves = [down(BOX, 8), down(FIELD, 8)];
        assert_eq!(offset(screen, page(4, [1, 1]), &halves), 8, "{screen:?}");
        let edits = [down(BOX, 8), scroll(PORT, 16)];
        assert_eq!(offset(screen, page(4, [1, 1]), &edits), 10, "{screen:?}");
    }
}

#[test]
fn a_scaled_field_comes_into_view_in_the_size_it_is_drawn_in() {
    let scale = |node: u64, by: &str| style(node, "scale", word(by));
    for screen in DRAWN {
        // Row 10 is drawn on rows 9 to 11.
        for (from, to) in [(0, 8), (16, 9)] {
            let edits = [scale(BOX, "1 3"), scroll(PORT, from)];
            assert_eq!(offset(screen, page(4, [1, 1]), &edits), to, "{screen:?} from {from}");
        }
        // Rows 10 to 13 are drawn on rows 11 and 12. All of the box comes into view.
        for (from, to) in [(0, 9), (16, 11)] {
            let edits = [scale(BOX, "1 0.5"), scroll(PORT, from)];
            assert_eq!(offset(screen, page(4, [4, 1]), &edits), to, "{screen:?} from {from}");
        }
    }
}

#[test]
fn a_transform_of_the_scroll_box_moves_its_view_along() {
    for screen in EACH {
        for moved in [PORT, AROUND] {
            for by in [16, -16, 48, 320] {
                let found = offset(screen, page(4, [1, 1]), &[down(moved, by)]);
                assert_eq!(found, 7, "{screen:?}: {moved} by {by}");
            }
        }
    }
    for screen in DRAWN {
        let edits = [style(PORT, "scale", word("2 2"))];
        assert_eq!(offset(screen, page(4, [1, 1]), &edits), 7, "{screen:?}");
    }
}

#[test]
fn a_moved_scroll_box_comes_into_view_in_the_one_around_it() {
    // `BOX` scrolls too: of its three rows the field is the sixth.
    let nested = || {
        let mut nested = page(4, [3, 1]);
        nested.extend(block(AFTER + 1, BOX, 5));
        nested.extend([
            Mutation::InsertBefore {
                parent: handle(BOX),
                child: handle(AFTER + 1),
                before: handle(FIELD),
            },
            style(BOX, "overflow", word("scroll")),
        ]);
        nested
    };
    for screen in EACH {
        for (by, outer) in [(0, 9), (16, 10), (-16, 8)] {
            let [found, _] = revealed(screen, nested(), &[down(BOX, by)], &[], [BOX, PORT]);
            assert_eq!(found, [3, outer], "{screen:?} by {by}");
        }
    }
}

#[test]
fn a_moved_box_that_sticks_keeps_its_field_in_view() {
    for screen in EACH {
        for (by, from, to) in [(16, 0, 8), (16, 16, 16), (-16, 16, 9)] {
            let edits = [
                style(BOX, "position", word("sticky")),
                style(BOX, "top", PropertyValue::Integer(0)),
                down(BOX, by),
                scroll(PORT, from),
            ];
            let found = offset(screen, page(4, [1, 1]), &edits);
            assert_eq!(found, to, "{screen:?} by {by} from {from}");
        }
    }
}
