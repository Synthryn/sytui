#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    Engine, StyleCacheContext, StyleCapabilityEvidence, StyleCapabilityTier, StyleColorDepth,
    StyleEnvironment, StyleMotionEvidence, StyleMotionPreference, StyleRouteEvidence,
    StyleRouteKind,
};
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
                Mutation::SetStyleClasses {
                    handle: root,
                    source: text(
                        "row gap-2 bg-red bold grow justify-center [pointer-events:none] [glyph-profile:ascii]",
                    ),
                },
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
    assert_eq!(node.styles().get("flex-grow"), Some(&sytui_protocol::PropertyValue::Integer(1)));
    assert_eq!(
        node.styles().get("justify"),
        Some(&sytui_protocol::PropertyValue::Text(text("center"))),
    );
    assert_eq!(
        node.styles().get("pointerEvents"),
        Some(&sytui_protocol::PropertyValue::Text(text("none"))),
    );
    assert_eq!(
        node.styles().get("glyphProfile"),
        Some(&sytui_protocol::PropertyValue::Text(text("ascii"))),
    );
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
fn unknown_theme_color_publishes_the_canonical_styleir_fallback() {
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
        Some(&sytui_protocol::PropertyValue::Text(text("truecolor:000000"))),
    );
}

#[test]
fn valid_but_unrepresentable_class_declarations_are_rejected_atomically() {
    let source = "[border-width:1]";
    sytui_engine::compile_style_program_source(
        sytui_engine::canonical_style_catalog().expect("catalog"),
        &sytui_engine::StyleTheme::new(),
        source,
    )
    .expect("class source is canonical and valid");
    let root = handle(1);
    let mut engine = Engine::new();
    let result = engine.apply_batch(&batch(
        1,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetStyleClasses { handle: root, source: text(source) },
        ],
    ));
    assert!(result.is_err(), "accepted unrepresentable class {source:?}");
    assert!(engine.node(root).is_err(), "partial class state published for {source:?}");
}

#[test]
fn discarded_border_geometry_classes_are_rejected_atomically() {
    for source in ["border-2", "divide-x-2", "ring-2", "rounded-t-xl"] {
        let root = handle(1);
        let mut engine = Engine::new();
        let result = engine.apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::SetStyleClasses { handle: root, source: text(source) },
            ],
        ));
        assert!(result.is_err(), "discarded class unexpectedly applied: {source:?}");
        assert!(engine.node(root).is_err(), "partial state published for {source:?}");
    }
}

#[test]
fn generic_tree_rejects_responsive_and_unsupported_dark_variants() {
    for source in ["dark:bg-red"] {
        let root = handle(1);
        let mut engine = Engine::new();
        let result = engine.apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::SetStyleClasses { handle: root, source: text(source) },
            ],
        ));
        assert!(result.is_err(), "generic tree accepted unsupported variant {source:?}");
        assert!(engine.node(root).is_err(), "unsupported variant published {source:?}");
    }

    let root = handle(1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::SetStyleClasses { handle: root, source: text("sm:bg-red") },
            ],
        ))
        .expect("responsive variant remains inactive without viewport evidence");
    assert!(
        !engine.node(root).expect("responsive root snapshot").styles().contains_key("background")
    );
}

#[test]
fn generic_tree_keeps_environment_variants_inactive_without_evidence() {
    let root = handle(1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::SetStyleClasses {
                    handle: root,
                    source: text("bg-blue motion-reduce:bg-red media:bg-green"),
                },
            ],
        ))
        .expect("unknown environment variants remain inactive");
    let node = engine.node(root).expect("root snapshot");
    assert_eq!(
        node.styles().get("background"),
        Some(&sytui_protocol::PropertyValue::Text(text("truecolor:000080"))),
    );
}

#[test]
fn generic_tree_publishes_environment_variants_only_with_matching_evidence() {
    let root = handle(1);
    let environment = StyleEnvironment::for_generation(
        1,
        StyleCapabilityEvidence::new(StyleCapabilityTier::Media, 1)
            .with_color_depth(StyleColorDepth::TrueColor),
        StyleRouteEvidence::new(StyleRouteKind::Local, 1),
        StyleMotionEvidence::new(StyleMotionPreference::Reduced, 1),
    );
    let mut engine = Engine::new()
        .with_style_cache_context(StyleCacheContext::new().with_environment(environment));
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::SetStyleClasses {
                    handle: root,
                    source: text("motion-reduce:bg-red media:bg-green"),
                },
            ],
        ))
        .expect("matching environment variants apply");
    let node = engine.node(root).expect("root snapshot");
    assert_eq!(
        node.styles().get("background"),
        Some(&sytui_protocol::PropertyValue::Text(text("truecolor:008000"))),
    );
}
