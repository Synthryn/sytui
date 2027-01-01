//! `translate` on cells: what the host reads about moved boxes.

use super::focus_reveal::{column, commit, context, scroll, size, style, text};
use super::{prelude::*, support::*};

fn translate(node: u64, by: &str) -> Mutation {
    style(node, "translate", PropertyValue::Text(text(by)))
}

/// A tree under a 10x6 column root: `views` are `(node, parent, width, height)`.
fn scene(views: &[(u64, u64, i64, i64)], styles: Vec<Mutation>) -> Vec<u8> {
    let mut operations = vec![Mutation::CreateRoot { handle: handle(1) }, column(1)];
    operations.extend(size(1, 10, 6));
    for &(node, parent, width, height) in views {
        operations.push(Mutation::CreateView { handle: handle(node), parent: handle(parent) });
        operations.extend(size(node, width, height));
    }
    operations.extend(styles);
    wire(1, operations)
}

/// The column, row, width and height of the part of `node` on screen.
fn shown(applied: &crate::NativeAppliedCommit, node: u64) -> Option<(i32, i32, u32, u32)> {
    let placement = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node.0 == node && !placement.is_overlay)
        .assert_value("placement");
    let rect = placement.clipped_rect.as_ref()?;
    Some((rect.column, rect.row, rect.width, rect.height))
}

#[test]
fn a_scroller_whose_first_child_is_translated_commits() {
    // Its first row moved down, out to the side and up out of view.
    for by in ["0 0 0 64 0 0", "0 100 0 0 0 0", "0 0 0 -64 0 0"] {
        let session = NativeSession::with_event_limit(4);
        let applied = commit(
            &session,
            &scene(
                &[(2, 1, 10, 3), (3, 2, 10, 1), (4, 2, 10, 1), (5, 2, 10, 1)],
                vec![column(2), scroll(2), translate(3, by)],
            ),
            context(None, None),
        );
        let owner = applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.node.0 == 2)
            .assert_value("scroller");
        let anchor = owner.visible_child_anchor.as_ref().assert_value("anchor");
        assert!(shown(&applied, anchor.child.node.0).is_some(), "{by}");
        session.dispose_handle().assert_value("dispose");
    }
}

#[test]
fn a_track_slides_under_the_clip_of_its_window() {
    let slides = |by: &str| {
        let session = NativeSession::with_event_limit(4);
        let mut styles = vec![
            column(2),
            style(2, "overflow", PropertyValue::Text(text("hidden"))),
            style(3, "direction", PropertyValue::Text(text("row"))),
            translate(3, by),
        ];
        styles.extend([4, 5, 6].map(|slide| style(slide, "flexShrink", PropertyValue::Integer(0))));
        let applied = commit(
            &session,
            &scene(
                &[(2, 1, 10, 1), (3, 2, 30, 1), (4, 3, 10, 1), (5, 3, 10, 1), (6, 3, 10, 1)],
                styles,
            ),
            context(None, None),
        );
        let slides = [4, 5, 6].map(|slide| shown(&applied, slide));
        session.dispose_handle().assert_value("dispose");
        slides
    };
    let window = Some((0, 0, 10, 1));
    assert_eq!(slides("0 0 0 0 0 0"), [window, None, None]);
    assert_eq!(slides("0 0 -10 0 0 0"), [None, window, None]);
    assert_eq!(slides("0 0 -20 0 0 0"), [None, None, window]);
    // Half a window along, two slides share it.
    assert_eq!(slides("0 0 -5 0 0 0"), [Some((0, 0, 5, 1)), Some((5, 0, 5, 1)), None]);
}

#[test]
fn a_popup_opens_at_its_anchor_where_that_is_drawn() {
    let session = NativeSession::with_event_limit(4);
    let bytes = scene(
        &[(2, 1, 4, 1), (3, 2, 4, 1), (4, 1, 3, 1)],
        vec![
            translate(2, "0 0 5 16 0 0"),
            Mutation::SetProperty {
                handle: handle(4),
                name: text("overlay"),
                value: PropertyValue::Bool(true),
            },
        ],
    );
    let mut context = context(None, None);
    context.overlays = Some(vec![crate::NativeOverlay {
        kind: String::from("retained"),
        id: String::from("90"),
        owner: String::from("4"),
        x: 0,
        y: 0,
        width: None,
        height: None,
        z_index: 3,
        clip_to_owner: None,
        retained_root: Some(String::from("4")),
        backdrop: None,
        placement: Some(crate::NativeOverlayPlacement {
            kind: String::from("anchored"),
            node: Some(String::from("3")),
            side: Some(String::from("bottom")),
            align: Some(String::from("start")),
            ..crate::NativeOverlayPlacement::default()
        }),
    }]);
    let applied = commit(&session, &bytes, context);
    let popup = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.is_overlay)
        .assert_value("popup");
    // The trigger is drawn five columns right and one row down of where layout put it.
    assert_eq!(shown(&applied, 3), Some((5, 1, 4, 1)));
    assert_eq!((popup.rect.column, popup.rect.row), (5, 2));
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn a_moved_line_shows_past_the_edge_of_the_box_it_is_in() {
    let session = NativeSession::with_event_limit(4);
    let nowrap = |node| style(node, "white-space", PropertyValue::Text(text("nowrap")));
    let applied = commit(
        &session,
        &scene(
            &[(2, 1, 6, 1), (3, 2, 6, 1)],
            vec![
                scroll(2),
                translate(3, "-64 0 0 0 0 0"),
                Mutation::CreateText {
                    handle: handle(4),
                    parent: handle(3),
                    text: text("0123456789ab"),
                },
                nowrap(4),
            ],
        ),
        context(None, None),
    );
    // Twelve letters from column -8 leave four in a window of six; the box itself is out of it.
    assert_eq!(shown(&applied, 3), None);
    assert_eq!(shown(&applied, 4), Some((0, 0, 4, 1)));
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn a_box_moves_and_comes_back_as_its_translate_is_set_and_removed() {
    let session = NativeSession::with_event_limit(4);
    let mut step = {
        let mut packet = 1;
        let session = &session;
        move |operations: Vec<Mutation>| {
            packet += 1;
            let applied = commit(session, &wire(packet, operations), context(None, None));
            [2, 3].map(|node| shown(&applied, node))
        }
    };
    let untranslate =
        |node: u64| Mutation::RemoveStyle { handle: handle(node), name: text("translate") };
    let (first, second) = (Some((0, 0, 4, 1)), Some((0, 1, 4, 1)));
    let boxes = scene(&[(2, 1, 4, 1), (3, 1, 4, 1)], Vec::new());
    let applied = commit(&session, &boxes, context(None, None));
    assert_eq!([2, 3].map(|node| shown(&applied, node)), [first, second]);

    let moved = [Some((3, 0, 4, 1)), second];
    assert_eq!(step(vec![translate(2, "0 0 3 0 0 0")]), moved);
    assert_eq!(step(vec![translate(3, "0 0 2 0 0 0")]), [moved[0], Some((2, 1, 4, 1))]);
    assert_eq!(step(vec![untranslate(3)]), moved);
    assert_eq!(step(vec![untranslate(2)]), [first, second]);
    session.dispose_handle().assert_value("dispose");
}
