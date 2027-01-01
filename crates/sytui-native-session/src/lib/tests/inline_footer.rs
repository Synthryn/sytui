use super::{prelude::*, support::*};
use crate::NativeInputTarget;

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).assert_value("text")
}

fn property(node: u64, name: &str, value: bool) -> Mutation {
    Mutation::SetProperty {
        handle: handle(node),
        name: text(name),
        value: PropertyValue::Bool(value),
    }
}

fn line(parent: u64, node: u64, content: &str) -> [Mutation; 2] {
    [
        Mutation::CreateText { handle: handle(node), parent: handle(parent), text: text(content) },
        Mutation::Append { parent: handle(parent), child: handle(node) },
    ]
}

/// Root 1 with two text lines, plus a held-out red subtree 10 of two lines.
fn scene(fit_height: bool) -> Vec<u8> {
    let mut operations = vec![Mutation::CreateRoot { handle: handle(1) }];
    operations.extend(line(1, 2, "one"));
    operations.extend(line(1, 3, "two"));
    operations.extend([
        Mutation::CreateView { handle: handle(10), parent: handle(1) },
        Mutation::Append { parent: handle(1), child: handle(10) },
        property(10, "detached", true),
        Mutation::SetStyle {
            handle: handle(10),
            name: text("foreground"),
            value: PropertyValue::Text(text("truecolor:ff0000")),
        },
    ]);
    operations.extend(line(10, 11, "red one"));
    operations.extend(line(10, 12, "red two"));
    if fit_height {
        operations.push(property(1, "fitHeight", true));
    }
    wire(1, operations)
}

fn context() -> crate::NativeCommitContext {
    crate::NativeCommitContext {
        session_generation: String::from("1"),
        scene_revision: String::from("1"),
        root_epoch: String::from("1"),
        columns: 20,
        rows: 40,
        frame: None,
        target_bindings: None,
        overlays: None,
        color_depth: Some(String::from("truecolor")),
        no_color: Some(false),
        profile: None,
        unicode_profile: None,
        capability_snapshot: None,
        style_states: None,
        selection: None,
        reduced_motion: None,
        contrast: None,
        modes: None,
        full_frame: None,
        recovery_of_transaction: None,
        reveal_focus: None,
        scroll: None,
        dark: None,
        hover_capable: None,
        delta: None,
    }
}

fn commit(fit_height: bool) -> (NativeSession, crate::NativeAppliedCommit) {
    let session = NativeSession::with_event_limit(8);
    session.commit_with_context_handle(&scene(fit_height), context()).assert_value("commit");
    let applied = drain_ready_events(&session, 1).remove(0).applied.assert_value("applied frame");
    (session, applied)
}

fn target(node: u64) -> NativeInputTarget {
    NativeInputTarget {
        session: String::from("1"),
        node: node.to_string(),
        generation: String::from("1"),
    }
}

#[test]
fn a_fit_height_root_commits_at_its_content_height() {
    let (_session, applied) = commit(true);
    assert_eq!(applied.rows, 40, "the viewport is the cap, not the frame");
    assert_eq!(applied.content_rows, 2);
}

#[test]
fn a_fixed_root_reports_the_whole_viewport() {
    let (_session, applied) = commit(false);
    assert_eq!(applied.content_rows, 40);
}

#[test]
fn paint_detached_returns_coloured_rows_without_cursor_movement() {
    let (session, _applied) = commit(true);
    let rows = session.paint_detached_handle(&target(10), 20).assert_value("paint");
    assert_eq!(rows.len(), 2);
    for (row, expected) in rows.iter().zip(["red one", "red two"]) {
        assert!(row.contains(expected), "{row:?}");
        assert!(row.contains("38;2;255;0;0"), "{row:?}");
        assert!(!row.contains("\x1b[H") && !row.contains('\n'), "{row:?}");
    }
    session.paint_detached_handle(&target(99), 20).assert_error("unknown node");
}

fn value(
    values: &[crate::NativeComputedStyleProperty],
    property: &str,
) -> Option<crate::NativeComputedStyleValue> {
    values.iter().find(|entry| entry.property == property).assert_value("property").value.clone()
}

#[test]
fn computed_styles_are_read_from_the_committed_frame_and_refused_without_one() {
    let session = NativeSession::with_event_limit(8);
    session.read_computed_style_handle(&target(2)).assert_error("no frame yet");
    let (session, _applied) = commit(true);
    let values = session.read_computed_style_handle(&target(11)).assert_value("read");
    let color = value(&values, "color").assert_value("inherited color");
    assert_eq!((color.kind.as_str(), color.color.as_deref()), ("color", Some("#ff0000")));
    // Held out of the frame, so it has no size to tell.
    assert_eq!(value(&values, "width"), None);
    let values = session.read_computed_style_handle(&target(2)).assert_value("read");
    assert_eq!(value(&values, "color"), None, "the terminal decides the text colour");
    let height = value(&values, "height").assert_value("height");
    assert_eq!((height.kind.as_str(), height.cells), ("length", Some(1.0)));

    session.read_computed_style_handle(&target(99)).assert_error("unknown node");
    let stale = NativeInputTarget { generation: String::from("2"), ..target(2) };
    session.read_computed_style_handle(&stale).assert_error("stale node");
    session.dispose_handle().assert_value("dispose");
    session.read_computed_style_handle(&target(2)).assert_error("disposed");
}
