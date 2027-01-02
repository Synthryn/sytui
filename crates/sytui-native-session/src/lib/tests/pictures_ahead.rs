//! What happens while a large change waits for its pictures: the page on the screen stays the one
//! that is clicked and typed into.

use std::time::Duration;

use super::media_payload::noise_png;
use super::{focus_reveal::context, prelude::*, support::*};
use sytui_protocol::BoundedBytes;

const BUTTON: u64 = 10;
const DIALOG: u64 = 20;
const COLUMNS: u32 = 100;
/// The rows of the dialog. The button takes four more.
const ROWS: u32 = 36;
/// Longer than any machine needs for what a test does during the wait.
const LONG: Duration = Duration::from_mins(2);

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: bounded_text(name), value }
}

/// What lets `node` take the keyboard.
fn control(node: u64) -> [Mutation; 2] {
    [
        style(node, "focusable", PropertyValue::Bool(true)),
        Mutation::SetProperty {
            handle: handle(node),
            name: bounded_text("semanticRole"),
            value: PropertyValue::Text(bounded_text("button")),
        },
    ]
}

fn commit(session: &NativeSession, wire: &[u8], focused: u64) {
    let nodes = if focused == DIALOG { vec![1, BUTTON, DIALOG] } else { vec![1, BUTTON] };
    let context = crate::NativeCommitContext {
        columns: COLUMNS,
        rows: ROWS + 4,
        target_bindings: Some(
            nodes.into_iter().map(|node| target_binding(node, node, 1)).collect(),
        ),
        ..context(Some(focused), None)
    };
    session.commit_with_context_handle(wire, context).assert_value("admit");
}

/// A page with a button in the first row, drawn in pictures and all there. A change waits for its
/// pictures up to `longest`.
fn page(longest: Duration) -> NativeSession {
    let session = NativeSession::with_event_limit_and_trusted_graphics(8);
    session.state.lock().assert_value("state").longest_picture_wait = Some(longest);
    session.resize_handle(COLUMNS, ROWS + 4).assert_value("resize");
    let _ = drain_ready_input(&session, 1);
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "direction", PropertyValue::Text(bounded_text("column"))),
        style(1, "width", PropertyValue::Integer(COLUMNS.into())),
        style(1, "height", PropertyValue::Integer((ROWS + 4).into())),
        Mutation::CreateView { handle: handle(BUTTON), parent: handle(1) },
        style(BUTTON, "width", PropertyValue::Integer(COLUMNS.into())),
        style(BUTTON, "height", PropertyValue::Integer(4)),
        style(BUTTON, "radius", PropertyValue::Integer(8)),
        style(BUTTON, "background", PropertyValue::Text(bounded_text("#0000ffcc"))),
    ];
    operations.extend(control(BUTTON));
    commit(&session, &wire(1, operations), BUTTON);
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "1");
    assert!(written(&session).contains("a=p"), "the page stands in pictures");
    session
}

/// A dialog of many pictures where the button was. The button moves below it.
fn open_dialog(session: &NativeSession) {
    let before = handle(BUTTON);
    let place = Mutation::InsertBefore { parent: handle(1), child: handle(DIALOG), before };
    open_dialog_with(session, vec![place]);
}

/// A dialog of many pictures, which `moves` puts where the button was, and the button below it.
fn open_dialog_with(session: &NativeSession, moves: Vec<Mutation>) {
    let noise = noise_png(COLUMNS * 4, ROWS * 8);
    let source = BoundedBytes::try_from_slice(&noise, u32::MAX);
    let mut operations = vec![
        Mutation::CreateView { handle: handle(DIALOG), parent: handle(1) },
        style(DIALOG, "width", PropertyValue::Integer(COLUMNS.into())),
        style(DIALOG, "height", PropertyValue::Integer(ROWS.into())),
        Mutation::SetProperty {
            handle: handle(DIALOG),
            name: bounded_text("image.source"),
            value: PropertyValue::Bytes(source.assert_value("source")),
        },
    ];
    operations.extend(moves);
    operations.extend(control(DIALOG));
    commit(session, &wire(2, operations), DIALOG);
    wait_for_output(session);
    assert_eq!(session.pending_ready_events_handle().assert_value("events"), 0, "it waits");
}

/// Everything in the output queue.
fn written(session: &NativeSession) -> String {
    let mut bytes = Vec::new();
    while session.pending_output_handle().assert_value("pending output") > 0 {
        bytes.extend(session.drain_output_handle(u32::MAX).assert_value("output"));
    }
    String::from_utf8(bytes).assert_value("text")
}

fn wait_for_output(session: &NativeSession) {
    let written =
        worker_settles(|| session.pending_output_handle().assert_value("pending output") > 0);
    assert!(written, "the worker wrote nothing");
}

fn press(session: &NativeSession, row: u32) -> Option<String> {
    session.feed_input_handle(format!("\x1b[<0;5;{row}M").as_bytes()).assert_value("press");
    drain_ready_input(session, 1).events[0].hit_test.as_ref().map(|hit| hit.target.node.clone())
}

fn enter(session: &NativeSession) -> Option<String> {
    session.feed_input_handle(b"\r").assert_value("Enter");
    drain_ready_input(session, 1).events[0].target.as_ref().map(|target| target.node.clone())
}

/// Take the output as a terminal does until the commit is told of. Returns what came before that,
/// and what came with it.
fn take_until_shown(session: &NativeSession, transaction: &str) -> (String, String) {
    let (mut ahead, mut with) = (String::new(), String::new());
    let shown = worker_settles(|| {
        ahead.push_str(&std::mem::take(&mut with));
        with = written(session);
        session.pending_ready_events_handle().assert_value("events") > 0
    });
    assert!(shown, "the dialog never came");
    assert_eq!(drain_ready_events(session, 1)[0].transaction, transaction);
    with.push_str(&written(session));
    (ahead, with)
}

fn assert_dialog_is_there(session: &NativeSession) {
    let (dialog, button) = (DIALOG.to_string(), BUTTON.to_string());
    assert_eq!(press(session, 1), Some(dialog.clone()));
    assert_eq!(press(session, ROWS + 1), Some(button));
    assert_eq!(enter(session), Some(dialog));
}

#[test]
fn a_click_and_enter_are_for_the_page_until_the_dialog_is_shown() {
    let session = page(LONG);
    open_dialog(&session);

    let button = BUTTON.to_string();
    assert_eq!(press(&session, 1), Some(button.clone()), "the button is still in the first row");
    assert_eq!(press(&session, ROWS + 1), Some(String::from("1")), "and not yet below the dialog");
    assert_eq!(enter(&session), Some(button), "Enter does not confirm the dialog");
    let hit = session.hit_test_handle(4, 0, None).assert_value("query").assert_value("hit");
    assert_eq!(hit.target.node, BUTTON.to_string());

    let (ahead, frame) = take_until_shown(&session, "2");
    assert!(ahead.contains("a=t"), "its pictures went ahead");
    assert!(!ahead.contains("a=p") && !ahead.contains("a=d"), "nothing on the screen changed");
    assert!(frame.contains("a=p"), "the frame places them");
    assert_dialog_is_there(&session);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn a_click_is_for_a_box_where_it_is_shown_before_translate_moves_it() {
    let session = page(LONG);
    // Cells of 8 by 16 pixels.
    let down = |node: u64, rows: i64| {
        let by = PropertyValue::Text(bounded_text(&format!("0 0 0 {} 0 0", rows * 16)));
        style(node, "translate", by)
    };
    open_dialog_with(&session, vec![down(BUTTON, ROWS.into()), down(DIALOG, -4)]);

    assert_eq!(press(&session, 1), Some(BUTTON.to_string()), "the button has not moved yet");
    assert_eq!(press(&session, ROWS + 1), Some(String::from("1")));
    take_until_shown(&session, "2");
    assert_dialog_is_there(&session);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn a_commit_during_the_wait_follows_the_one_that_waits() {
    let session = page(LONG);
    open_dialog(&session);
    let color = PropertyValue::Text(bounded_text("#00ff00cc"));
    commit(&session, &wire(3, vec![style(BUTTON, "background", color)]), DIALOG);
    assert_eq!(press(&session, 1), Some(BUTTON.to_string()), "input does not wait for it");

    take_until_shown(&session, "2");
    take_until_shown(&session, "3");
    assert_dialog_is_there(&session);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn a_resize_ends_the_wait() {
    let session = page(LONG);
    open_dialog(&session);
    session.resize_handle(COLUMNS - 10, ROWS).assert_value("resize");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "2");
    assert_eq!(drain_ready_input(&session, 1).events[0].kind, "resize");
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn a_dialog_whose_last_picture_never_comes_is_shown_with_cells() {
    let session = page(Duration::from_millis(200));
    open_dialog(&session);
    // The terminal takes nothing more.
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "2");
    let output = written(&session);
    let (_, frame) = output.split_once("Image").assert_value("cells stand in for the dialog");
    assert!(frame.contains("a=p"), "the button is drawn below it");
    assert_dialog_is_there(&session);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn closing_during_the_wait_does_not_take_it_out() {
    let session = page(LONG);
    open_dialog(&session);
    dispose_with_retry(&session);
}
