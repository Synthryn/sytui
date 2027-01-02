//! Reveals in which the box of the focused field and the containers around it cannot all show.

use super::focus_reveal::{column, commit, context, immediate, offset_rows, on_screen};
use super::focus_reveal::{rigid, scroll, size, style, text, touch};
use super::{prelude::*, support::*};

const FIELD: u64 = 9;

/// A 10x3 scroll area (2) on a 10x6 screen: `above` rows (3), then what `inside` adds to it.
fn scene(above: i64, inside: Vec<Mutation>) -> Vec<u8> {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateView { handle: handle(3), parent: handle(2) },
        column(1),
        column(2),
        scroll(2),
    ];
    operations.extend(size(1, 10, 6));
    operations.extend(size(2, 10, 3));
    operations.extend(rigid(3, 10, above));
    operations.extend(inside);
    wire(1, operations)
}

fn revealed(scene: &[u8]) -> crate::NativeAppliedCommit {
    let session = NativeSession::with_event_limit(4);
    commit(&session, scene, context(None, None));
    let revealed = commit(&session, &touch(2), immediate(context(Some(FIELD), Some(true))));
    session.dispose_handle().assert_value("dispose");
    revealed
}

#[test]
fn a_field_that_stands_far_below_its_box_is_shown() {
    // Three rows never show both. The box starts below the view, then in it: whichever of the two
    // would have the last turn, the field shows.
    for (above, offset) in [(6, 16), (2, 12)] {
        let mut inside = vec![
            Mutation::CreateView { handle: handle(4), parent: handle(2) },
            Mutation::CreateView { handle: handle(FIELD), parent: handle(4) },
            style(4, "position", PropertyValue::Text(text("relative"))),
            style(FIELD, "position", PropertyValue::Text(text("absolute"))),
            style(FIELD, "top", PropertyValue::Integer(12)),
        ];
        inside.extend(rigid(4, 10, 1));
        inside.extend(size(FIELD, 4, 1));
        let revealed = revealed(&scene(above, inside));
        assert!(on_screen(&revealed, FIELD), "{above} rows above the box");
        assert_eq!(offset_rows(&revealed, 2), offset, "{above} rows above the box");
    }
}

#[test]
fn a_field_beside_its_box_is_shown_where_that_is_too_long_to_show() {
    // The box is as wide as the view and longer, so across it is in place wherever it is down.
    let mut inside = vec![
        Mutation::CreateView { handle: handle(4), parent: handle(2) },
        Mutation::CreateView { handle: handle(FIELD), parent: handle(4) },
        style(4, "position", PropertyValue::Text(text("relative"))),
        style(FIELD, "position", PropertyValue::Text(text("absolute"))),
        style(FIELD, "left", PropertyValue::Integer(21)),
        style(FIELD, "top", PropertyValue::Integer(-3)),
    ];
    inside.extend(rigid(4, 10, 8));
    inside.extend(size(FIELD, 10, 2));
    assert!(on_screen(&revealed(&scene(4, inside)), FIELD));
}

#[test]
fn text_that_hangs_over_its_box_elsewhere_does_not_stop_the_reveal() {
    let mut inside = vec![
        Mutation::CreateText { handle: handle(4), parent: handle(2), text: text("\u{6f22}") },
        Mutation::CreateView { handle: handle(5), parent: handle(2) },
        Mutation::CreateView { handle: handle(FIELD), parent: handle(2) },
    ];
    // A character two columns wide in a box of one, which is in view.
    inside.extend(rigid(4, 1, 1));
    inside.extend(rigid(5, 10, 6));
    inside.extend(rigid(FIELD, 4, 1));
    let revealed = revealed(&scene(1, inside));
    assert!(on_screen(&revealed, FIELD));
}

#[test]
fn a_container_the_screen_cuts_off_shows_the_field_in_the_rest_of_it() {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateView { handle: handle(7), parent: handle(2) },
        Mutation::CreateView { handle: handle(3), parent: handle(2) },
        Mutation::CreateView { handle: handle(4), parent: handle(3) },
        Mutation::CreateView { handle: handle(5), parent: handle(3) },
        Mutation::CreateView { handle: handle(FIELD), parent: handle(3) },
        Mutation::CreateView { handle: handle(6), parent: handle(3) },
        column(1),
        column(2),
        scroll(2),
        column(3),
        scroll(3),
    ];
    // The page is ten rows high on a screen of six, and has nothing to scroll.
    operations.extend(size(1, 10, 6));
    operations.extend(rigid(2, 10, 10));
    operations.extend(rigid(7, 10, 4));
    operations.extend(rigid(3, 10, 6));
    operations.extend(rigid(4, 10, 2));
    operations.extend(rigid(5, 10, 2));
    operations.extend(rigid(FIELD, 4, 3));
    operations.extend(rigid(6, 10, 9));
    let revealed = revealed(&wire(1, operations));
    // Two rows of the container are on the screen, and the field starts in the first.
    assert_eq!(offset_rows(&revealed, 3), 4);
    assert!(on_screen(&revealed, FIELD));
}

#[test]
fn a_container_stays_where_the_one_inside_it_shows_the_field() {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateView { handle: handle(3), parent: handle(2) },
        Mutation::CreateView { handle: handle(4), parent: handle(2) },
        Mutation::CreateView { handle: handle(5), parent: handle(4) },
        Mutation::CreateView { handle: handle(6), parent: handle(4) },
        Mutation::CreateView { handle: handle(FIELD), parent: handle(6) },
        Mutation::CreateView { handle: handle(7), parent: handle(2) },
        column(1),
        column(2),
        scroll(2),
        column(4),
        scroll(4),
    ];
    operations.extend(size(1, 10, 6));
    operations.extend(rigid(2, 10, 4));
    operations.extend(rigid(3, 10, 1));
    operations.extend(rigid(4, 10, 1));
    operations.extend(rigid(5, 10, 1));
    // The box of the field is hidden, and longer than either container.
    operations.extend(rigid(6, 10, 5));
    operations.extend(rigid(FIELD, 4, 1));
    operations.extend(rigid(7, 10, 3));
    let revealed = revealed(&wire(1, operations));
    assert!(on_screen(&revealed, FIELD));
    assert_eq!(offset_rows(&revealed, 4), 1);
    assert_eq!(offset_rows(&revealed, 2), 0);
}

#[test]
fn a_field_longer_than_the_visible_part_of_its_container_shows_whole() {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateView { handle: handle(3), parent: handle(2) },
        Mutation::CreateView { handle: handle(FIELD), parent: handle(2) },
        Mutation::CreateView { handle: handle(4), parent: handle(1) },
        column(1),
        scroll(1),
        column(2),
        scroll(2),
        // Two of the four rows of the container are above the screen.
        Mutation::SetProperty {
            handle: handle(1),
            name: text("offsetRow"),
            value: PropertyValue::Integer(2),
        },
    ];
    operations.extend(size(1, 10, 6));
    operations.extend(rigid(2, 10, 4));
    operations.extend(rigid(3, 10, 3));
    operations.extend(rigid(FIELD, 4, 4));
    operations.extend(rigid(4, 10, 5));
    let revealed = revealed(&wire(1, operations));
    assert_eq!(offset_rows(&revealed, 2), 3);
    assert_eq!(offset_rows(&revealed, 1), 0);
}

#[test]
fn a_scroll_box_that_does_not_hold_the_field_stays_where_it_is() {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateView { handle: handle(3), parent: handle(1) },
        Mutation::CreateView { handle: handle(4), parent: handle(3) },
        Mutation::CreateView { handle: handle(5), parent: handle(4) },
        Mutation::CreateView { handle: handle(FIELD), parent: handle(4) },
        column(1),
        scroll(1),
        scroll(4),
        style(3, "position", PropertyValue::Text(text("relative"))),
        style(FIELD, "position", PropertyValue::Text(text("absolute"))),
        style(FIELD, "top", PropertyValue::Integer(0)),
        style(FIELD, "left", PropertyValue::Integer(5)),
    ];
    operations.extend(size(1, 10, 6));
    operations.extend(rigid(2, 10, 8));
    operations.extend(rigid(3, 10, 4));
    operations.extend(rigid(4, 4, 2));
    operations.extend(rigid(5, 12, 1));
    operations.extend(size(FIELD, 4, 4));
    let revealed = revealed(&wire(1, operations));
    // The field is rows 8 to 11, beside the box of two rows that it is written in.
    assert_eq!(offset_rows(&revealed, 1), 6);
    let node = "4".to_owned();
    let beside = revealed.geometry.placements.iter().find(|placement| placement.node == node);
    assert_eq!(beside.map(|placement| placement.scroll_offset.columns), Some(0));
}

#[test]
fn a_field_longer_than_two_containers_shows_in_both() {
    let mut inside = vec![
        Mutation::CreateView { handle: handle(4), parent: handle(2) },
        Mutation::CreateView { handle: handle(5), parent: handle(4) },
        Mutation::CreateView { handle: handle(FIELD), parent: handle(4) },
        column(4),
        scroll(4),
    ];
    inside.extend(rigid(4, 10, 2));
    inside.extend(rigid(5, 10, 4));
    inside.extend(rigid(FIELD, 4, 7));
    let revealed = revealed(&scene(6, inside));
    // The field starts at the top of the inner container, which shows whole in the outer one.
    assert!(on_screen(&revealed, FIELD));
    assert_eq!(offset_rows(&revealed, 4), 4);
    assert_eq!(offset_rows(&revealed, 2), 5);
}
