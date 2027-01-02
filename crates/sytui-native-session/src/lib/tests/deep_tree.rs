//! The deepest tree the protocol admits is laid out and drawn on the stack of the session's thread.

use sytui_protocol::MAX_NESTING_DEPTH;

use super::{prelude::*, support::*};

/// The session puts one node of its own around the tree.
const TIP: u64 = MAX_NESTING_DEPTH as u64 - 1;

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).assert_value("bounded text")
}

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: text(name), value }
}

fn encoded(transaction: u64, mut mutations: Vec<Mutation>) -> Vec<u8> {
    let transaction = TransactionId::new(transaction).assert_value("transaction");
    mutations.push(Mutation::Commit { transaction });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations)
        .assert_value("batch")
        .encode()
        .assert_value("encoded batch")
}

/// A root, one box in the other with `css` on each, and a text in the last one.
fn nested(css: &[(&str, PropertyValue)]) -> Vec<Mutation> {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "width", PropertyValue::Integer(8)),
        style(1, "height", PropertyValue::Integer(2)),
    ];
    for node in 2..TIP {
        mutations.push(Mutation::CreateView { handle: handle(node), parent: handle(node - 1) });
        mutations.extend(css.iter().map(|(name, value)| style(node, name, value.clone())));
    }
    let (parent, label) = (handle(TIP - 1), text("first"));
    mutations.push(Mutation::CreateText { handle: handle(TIP), parent, text: label });
    mutations
}

fn first_row(session: &NativeSession) -> String {
    let events = drain_ready_events(session, 1);
    let applied = events[0].applied.as_ref().assert_value("applied frame");
    let spans = &applied.native_frame.spans;
    spans.iter().filter(|span| span.row == 0).map(|span| span.text.as_str()).collect()
}

#[test]
fn the_deepest_tree_is_drawn_and_changed_whatever_its_boxes_are() {
    let word = |value: &str| PropertyValue::Text(text(value));
    let kinds: [&[(&str, PropertyValue)]; 6] = [
        &[("display", word("block"))],
        &[("direction", word("row")), ("width", word("fit-content"))],
        &[("display", word("grid"))],
        &[("display", word("inline"))],
        &[("direction", word("row")), ("overflow-y", word("scroll"))],
        &[("opacity", PropertyValue::Integer(250)), ("position", word("relative"))],
    ];
    for css in kinds {
        let session = NativeSession::with_event_limit(2);
        let mut context = full_frame_context("4", "2", 8, 2);
        context.full_frame = None;
        context.recovery_of_transaction = None;
        session
            .commit_with_context_handle(&encoded(1, nested(css)), context)
            .assert_value("first commit");
        assert_eq!(first_row(&session).trim_end(), "first", "{css:?}");

        let change = Mutation::SetText { handle: handle(TIP), text: text("second") };
        let mut context = full_frame_context("5", "2", 8, 2);
        context.recovery_of_transaction = None;
        session
            .commit_with_context_handle(&encoded(2, vec![change]), context)
            .assert_value("second commit");
        assert_eq!(first_row(&session).trim_end(), "second", "{css:?}");
        session.dispose_handle().assert_value("dispose");
    }
}
