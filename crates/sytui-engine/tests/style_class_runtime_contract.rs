#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::Engine;
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, SessionId, TransactionId,
};

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("bounded text")
}

fn batch(transaction: u64, operations: Vec<Mutation>) -> MutationBatch {
    let operations = operations.into_iter().chain([Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    }]);
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations.collect()).expect("mutation batch")
}

#[test]
fn complete_class_lists_compile_in_rust_and_preserve_inline_precedence() {
    let root = handle(1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::SetStyleClasses { handle: root, source: text("row gap-2 bg-red bold") },
                Mutation::SetStyle {
                    handle: root,
                    name: text("background"),
                    value: sytui_protocol::PropertyValue::Text(text("truecolor:010203")),
                },
            ],
        ))
        .expect("class list applies");

    let node = engine.node(root).expect("root snapshot");
    assert_eq!(
        node.styles().get("direction"),
        Some(&sytui_protocol::PropertyValue::Text(text("row")))
    );
    assert_eq!(node.styles().get("gap"), Some(&sytui_protocol::PropertyValue::Integer(2)));
    assert_eq!(
        node.styles().get("background"),
        Some(&sytui_protocol::PropertyValue::Text(text("truecolor:010203"))),
    );
    assert_eq!(
        node.styles().get("emphasis"),
        Some(&sytui_protocol::PropertyValue::Text(text("bold")))
    );

    engine
        .apply_batch(&batch(2, vec![Mutation::SetStyleClasses { handle: root, source: text("") }]))
        .expect("class list clears");
    let node = engine.node(root).expect("root snapshot after clear");
    assert_eq!(
        node.styles().get("background"),
        Some(&sytui_protocol::PropertyValue::Text(text("truecolor:010203")))
    );
    assert!(!node.styles().contains_key("direction"));
    assert!(!node.styles().contains_key("gap"));
    assert!(!node.styles().contains_key("emphasis"));
}

#[test]
fn built_in_class_colors_are_lowered_to_native_color_values() {
    let root = handle(1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::SetStyleClasses { handle: root, source: text("bg-red") },
            ],
        ))
        .expect("class color applies");
    let node = engine.node(root).expect("root snapshot");
    assert!(matches!(
        node.styles().get("background"),
        Some(sytui_protocol::PropertyValue::Text(value)) if value.as_str().starts_with("truecolor:")
    ));
}

#[test]
fn unknown_theme_color_does_not_publish_an_unrenderable_token() {
    let root = handle(1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::SetStyleClasses { handle: root, source: text("bg-surface") },
            ],
        ))
        .expect("class color fallback applies");
    let node = engine.node(root).expect("root snapshot");
    assert_eq!(
        node.styles().get("background"),
        Some(&sytui_protocol::PropertyValue::Text(text("default"))),
    );
}
