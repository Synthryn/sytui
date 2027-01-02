//! Reveals in which the box of the focused field and the containers around it cannot all show.

use super::focus_reveal::{column, commit, context, immediate, offset_rows, on_screen};
use super::focus_reveal::{rigid, scroll, size, style, text, touch};
use super::{prelude::*, support::*};

const FIELD: u64 = 9;

/// A 10x3 scroll area (2) on a 10x6 screen: six rows (3), then what `inside` adds to it.
fn scene(inside: Vec<Mutation>) -> Vec<u8> {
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
    operations.extend(rigid(3, 10, 6));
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
    let mut inside = vec![
        Mutation::CreateView { handle: handle(4), parent: handle(2) },
        Mutation::CreateView { handle: handle(FIELD), parent: handle(4) },
        style(4, "position", PropertyValue::Text(text("relative"))),
        style(FIELD, "position", PropertyValue::Text(text("absolute"))),
        style(FIELD, "top", PropertyValue::Integer(12)),
    ];
    inside.extend(rigid(4, 10, 1));
    inside.extend(size(FIELD, 4, 1));
    let revealed = revealed(&scene(inside));
    // The box is row 6 and the field row 18: three rows never show both.
    assert!(on_screen(&revealed, FIELD));
    assert_eq!(offset_rows(&revealed, 2), 16);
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
    let revealed = revealed(&scene(inside));
    // The field starts at the top of the inner container, which shows whole in the outer one.
    assert!(on_screen(&revealed, FIELD));
    assert_eq!(offset_rows(&revealed, 4), 4);
    assert_eq!(offset_rows(&revealed, 2), 5);
}
