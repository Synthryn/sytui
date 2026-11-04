#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    Engine, LayoutViewport, StyleCacheContext, StyleCacheNodeIdentity, StyleCapabilityEvidence,
    StyleCapabilityTier, StyleColorDepth, StyleEnvironment, StyleLocalStateKey,
    StyleLocalVariantContext, StyleMotionEvidence, StyleMotionPreference, StyleRouteEvidence,
    StyleRouteKind,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, SessionId, TransactionId,
};

fn handle(node: u64) -> HostHandle {
    handle_with_generation(node, 1)
}

fn handle_with_generation(node: u64, generation: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(generation).expect("generation"),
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

fn color_context(color_depth: StyleColorDepth) -> StyleCacheContext {
    let generation = 1;
    let environment = StyleEnvironment::for_generation(
        generation,
        StyleCapabilityEvidence::new(StyleCapabilityTier::Cell, generation)
            .with_color_depth(color_depth),
        StyleRouteEvidence::new(StyleRouteKind::Local, generation),
        StyleMotionEvidence::new(StyleMotionPreference::Standard, generation),
    );
    StyleCacheContext::new().with_environment(environment)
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
                        "row gap-2 bg-red bold font-bold text-center grow justify-center items-center [pointer-events:none] [glyph-profile:ascii]",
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
        node.styles().get("align"),
        Some(&sytui_protocol::PropertyValue::Text(text("center"))),
    );
    assert_eq!(
        node.styles().get("textAlign"),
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
    assert!(!node.styles().contains_key("textAlign"));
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
        Some(sytui_protocol::PropertyValue::Text(value)) if value.as_str() == "red"
    ));
}

#[test]
fn background_class_values_preserve_transparency_and_terminal_default() {
    for (source, expected) in [
        ("bg-[#aa3300] bg-transparent", "transparent"),
        ("bg-[#aa3300] bg-[#ff000000]", "transparent"),
        ("bg-default", "default"),
        ("bg-[#000000]", "truecolor:000000"),
        // CSS `inherit` is its own literal; the legacy `inherit` marker is not reachable here.
        ("bg-inherit", "css-inherit"),
        ("bg-[#aa3300] bg-inherit", "css-inherit"),
        ("bg-inherit bg-[#aa3300]", "truecolor:aa3300"),
    ] {
        let root = handle(1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(
                1,
                vec![
                    Mutation::CreateRoot { handle: root },
                    Mutation::SetStyleClasses { handle: root, source: text(source) },
                ],
            ))
            .expect("background class applies");
        assert_eq!(
            engine.node(root).expect("root snapshot").styles().get("background"),
            Some(&sytui_protocol::PropertyValue::Text(text(expected))),
            "background semantics changed for {source}",
        );
    }
}

#[test]
fn monochrome_classes_are_inactive_in_truecolor_then_active_in_monochrome() {
    let root = handle(1);
    let source = "bold mono:bg-default mono:justify-center";
    let mut engine =
        Engine::new().with_style_cache_context(color_context(StyleColorDepth::TrueColor));
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::SetStyleClasses { handle: root, source: text(source) },
            ],
        ))
        .expect("known non-matching monochrome classes stay inactive in truecolor");

    let truecolor = engine.node(root).expect("truecolor root snapshot");
    assert!(!truecolor.styles().contains_key("background"));
    assert_eq!(
        truecolor.styles().get("emphasis"),
        Some(&sytui_protocol::PropertyValue::Text(text("bold"))),
    );

    engine.set_style_cache_context(color_context(StyleColorDepth::Monochrome));
    engine
        .apply_batch(&batch(
            2,
            vec![Mutation::SetStyleClasses { handle: root, source: text(source) }],
        ))
        .expect("monochrome classes apply after the color-depth transition");

    let monochrome = engine.node(root).expect("monochrome root snapshot");
    assert_eq!(
        monochrome.styles().get("background"),
        Some(&sytui_protocol::PropertyValue::Text(text("default"))),
    );
    assert_eq!(
        monochrome.styles().get("emphasis"),
        Some(&sytui_protocol::PropertyValue::Text(text("bold"))),
    );
    assert_eq!(
        monochrome.styles().get("justify"),
        Some(&sytui_protocol::PropertyValue::Text(text("center"))),
    );
}

#[test]
fn unknown_monochrome_class_leaves_are_rejected_atomically() {
    for source in ["mono:not-a-real-utility", "unknown:bg-default"] {
        let root = handle(1);
        let mut engine =
            Engine::new().with_style_cache_context(color_context(StyleColorDepth::Monochrome));
        let result = engine.apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::SetStyleClasses { handle: root, source: text(source) },
            ],
        ));
        assert!(result.is_err(), "invalid class source unexpectedly applied: {source:?}");
        assert!(engine.node(root).is_err(), "partial class state published for {source:?}");
    }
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
    let source = "[border-style:solid]";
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
    for source in ["divide-x-2", "ring-2"] {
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
fn canonical_border_width_classes_lower_to_retained_physical_edges() {
    let root = handle(1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::SetStyleClasses {
                    handle: root,
                    source: text("border-2 border-x-4 border-t-8"),
                },
            ],
        ))
        .expect("border classes apply");
    let node = engine.node(root).expect("border root snapshot");
    assert_eq!(node.styles().get("borderWidth"), Some(&sytui_protocol::PropertyValue::Integer(2)));
    assert_eq!(
        node.styles().get("borderTopWidth"),
        Some(&sytui_protocol::PropertyValue::Integer(8))
    );
    assert_eq!(
        node.styles().get("borderRightWidth"),
        Some(&sytui_protocol::PropertyValue::Integer(4))
    );
    assert_eq!(
        node.styles().get("borderBottomWidth"),
        Some(&sytui_protocol::PropertyValue::Integer(2))
    );
    assert_eq!(
        node.styles().get("borderLeftWidth"),
        Some(&sytui_protocol::PropertyValue::Integer(4))
    );
}

#[test]
fn border_width_classes_survive_layout_and_frame_lowering() {
    let root = handle(1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::SetStyleClasses {
                    handle: root,
                    source: text("border border-blue bg-red"),
                },
            ],
        ))
        .expect("border paint classes apply");

    engine.layout(sytui_engine::LayoutViewport { columns: 20, rows: 3 }).expect("layout");
    engine.commit_frame(20).expect("border paint reaches the frame pipeline");
}

#[test]
fn uniform_border_width_classes_follow_per_edge_authored_order() {
    for (source, expected) in [
        ("border-t-8 border-2", [2, 2, 2, 2]),
        ("border-2 border-t-8", [8, 2, 2, 2]),
        ("border-t-8 border-0", [0, 0, 0, 0]),
        ("border-0 border-t-8", [8, 0, 0, 0]),
        ("border-x-4 border-2", [2, 2, 2, 2]),
        ("border-2 border-x-4", [2, 4, 2, 4]),
    ] {
        let root = handle(1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(
                1,
                vec![
                    Mutation::CreateRoot { handle: root },
                    Mutation::SetStyleClasses { handle: root, source: text(source) },
                ],
            ))
            .expect("border classes apply");
        let node = engine.node(root).expect("border root snapshot");
        let actual = ["borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"]
            .map(|name| match node.styles().get(name) {
                Some(sytui_protocol::PropertyValue::Integer(value)) => *value,
                value => panic!("{name} must be an integer, got {value:?}"),
            });
        assert_eq!(actual, expected, "{source}");
    }
}

#[test]
fn inline_border_width_overrides_class_edges_without_reintroducing_uniform_fallback() {
    let root = handle(1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::SetStyleClasses { handle: root, source: text("border-2") },
                Mutation::SetStyle {
                    handle: root,
                    name: text("borderTopWidth"),
                    value: sytui_protocol::PropertyValue::Integer(8),
                },
            ],
        ))
        .expect("class and inline border styles apply");
    let node = engine.node(root).expect("border root snapshot");
    assert_eq!(
        node.styles().get("borderTopWidth"),
        Some(&sytui_protocol::PropertyValue::Integer(8))
    );
    assert_eq!(
        node.styles().get("borderRightWidth"),
        Some(&sytui_protocol::PropertyValue::Integer(2))
    );
}

#[test]
fn generic_tree_rejects_responsive_and_unsupported_dark_variants() {
    let source = "dark:bg-red";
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
        Some(&sytui_protocol::PropertyValue::Text(text("blue"))),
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
        Some(&sytui_protocol::PropertyValue::Text(text("green"))),
    );
}

#[test]
fn unchanged_local_class_programs_re_evaluate_false_transitions() {
    let root = handle(1);
    let child = handle(2);
    let mut engine = Engine::new().with_style_cache_context(
        StyleCacheContext::new()
            .with_local_mouse(true)
            .with_viewport(sytui_engine::LayoutViewport { columns: 80, rows: 4 }, 1),
    );
    engine
        .set_style_state_evidence(&[(
            StyleCacheNodeIdentity::new(2, 1),
            StyleLocalVariantContext::new().with_focus(true),
        )])
        .expect("state evidence");
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateText { handle: child, parent: root, text: text("focused") },
                Mutation::SetStyleClasses { handle: child, source: text("focus:bg-red") },
                Mutation::Append { parent: root, child },
            ],
        ))
        .expect("focused class applies");
    assert!(engine.node(child).expect("focused node").styles().contains_key("background"));

    engine
        .set_style_state_evidence(&[(
            StyleCacheNodeIdentity::new(2, 1),
            StyleLocalVariantContext::new().with_focus(false),
        )])
        .expect("false state evidence");
    engine.apply_batch(&batch(2, Vec::new())).expect("false transition commits");
    assert!(!engine.node(child).expect("unfocused node").styles().contains_key("background"));
}

#[test]
fn all_supported_local_keys_round_trip_true_and_false_evidence() {
    let root = handle(1);
    let child = handle(2);
    let source = "hover:bg-red focus:bg-blue focus-visible:bg-green focus-within:bg-yellow active:bg-red disabled:bg-blue selected:bg-green checked:bg-yellow expanded:bg-red";
    let mut active = StyleLocalVariantContext::new().with_mouse(true);
    for key in StyleLocalStateKey::ALL {
        active.set_state(key, Some(true));
    }
    let mut engine =
        Engine::new().with_style_cache_context(StyleCacheContext::new().with_local_mouse(true));
    engine
        .set_style_state_evidence(&[(StyleCacheNodeIdentity::new(2, 1), active)])
        .expect("all local state evidence");
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateText { handle: child, parent: root, text: text("states") },
                Mutation::SetStyleClasses { handle: child, source: text(source) },
                Mutation::Append { parent: root, child },
            ],
        ))
        .expect("all local keys apply");
    let node = engine.node(child).expect("active local node");
    assert!(node.styles().contains_key("background"));

    let mut inactive = StyleLocalVariantContext::new().with_mouse(true);
    for key in StyleLocalStateKey::ALL {
        inactive.set_state(key, Some(false));
    }
    engine
        .set_style_state_evidence(&[(StyleCacheNodeIdentity::new(2, 1), inactive)])
        .expect("all local false evidence");
    engine.apply_batch(&batch(2, Vec::new())).expect("all local false transition");
    assert!(!engine.node(child).expect("inactive local node").styles().contains_key("background"));
}

#[test]
fn same_id_replacement_keeps_next_generation_style_evidence() {
    let root = handle(1);
    let old_child = handle(2);
    let new_child = handle_with_generation(2, 2);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateText { handle: old_child, parent: root, text: text("old") },
                Mutation::Append { parent: root, child: old_child },
            ],
        ))
        .expect("initial node");
    engine
        .set_style_state_evidence(&[(
            StyleCacheNodeIdentity::new(2, 2),
            StyleLocalVariantContext::new().with_focus(true),
        )])
        .expect("next generation evidence");
    engine
        .apply_batch(&batch(
            2,
            vec![
                Mutation::Delete { handle: old_child },
                Mutation::CreateText { handle: new_child, parent: root, text: text("new") },
                Mutation::SetStyleClasses { handle: new_child, source: text("focus:bg-red") },
                Mutation::Append { parent: root, child: new_child },
            ],
        ))
        .expect("same-id replacement");
    assert!(engine.node(new_child).expect("replacement node").styles().contains_key("background"));
}

#[test]
fn local_data_predicate_re_evaluates_true_to_false() {
    let root = handle(1);
    let child = handle(2);
    let active =
        StyleLocalVariantContext::new().with_data_state("state", "open").expect("local data state");
    let mut engine = Engine::new();
    engine
        .set_style_state_evidence(&[(StyleCacheNodeIdentity::new(2, 1), active)])
        .expect("local data evidence");
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateText { handle: child, parent: root, text: text("data") },
                Mutation::SetStyleClasses {
                    handle: child,
                    source: text(r"data-\[state\=open\]:bg-red"),
                },
                Mutation::Append { parent: root, child },
            ],
        ))
        .expect("local data class applies");
    assert!(
        engine.node(child).expect("active local data node").styles().contains_key("background")
    );

    let inactive = StyleLocalVariantContext::new()
        .with_data_state("state", "closed")
        .expect("local data false state");
    engine
        .set_style_state_evidence(&[(StyleCacheNodeIdentity::new(2, 1), inactive)])
        .expect("local data false evidence");
    engine.apply_batch(&batch(2, Vec::new())).expect("local data false transition");
    assert!(
        !engine.node(child).expect("inactive local data node").styles().contains_key("background")
    );
}

#[test]
fn relationship_class_programs_use_node_local_ancestor_and_peer_evidence() {
    let root = handle(1);
    let group = handle(2);
    let peer = handle(3);
    let target = handle(4);
    let mut engine =
        Engine::new().with_style_cache_context(StyleCacheContext::new().with_local_mouse(true));
    engine
        .set_style_state_evidence(&[
            (
                StyleCacheNodeIdentity::new(2, 1),
                StyleLocalVariantContext::new()
                    .with_hover(true)
                    .with_data_state("state", "open")
                    .expect("group data state"),
            ),
            (StyleCacheNodeIdentity::new(3, 1), StyleLocalVariantContext::new().with_focus(true)),
        ])
        .expect("relationship state evidence");
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: group, parent: root },
                Mutation::CreateView { handle: peer, parent: group },
                Mutation::CreateText { handle: target, parent: group, text: text("target") },
                Mutation::SetStyleClasses {
                    handle: target,
                    source: text(
                        r"group-hover:bg-red group-data-\[state\=open\]:bg-blue peer-focus:text-blue",
                    ),
                },
                Mutation::Append { parent: root, child: group },
                Mutation::Append { parent: group, child: peer },
                Mutation::Append { parent: group, child: target },
            ],
        ))
        .expect("relationship classes apply");
    let node = engine.node(target).expect("relationship target");
    assert!(node.styles().contains_key("background"));
    assert!(node.styles().contains_key("foreground"));

    engine
        .set_style_state_evidence(&[
            (
                StyleCacheNodeIdentity::new(2, 1),
                StyleLocalVariantContext::new()
                    .with_hover(false)
                    .with_data_state("state", "closed")
                    .expect("group data state"),
            ),
            (StyleCacheNodeIdentity::new(3, 1), StyleLocalVariantContext::new().with_focus(false)),
        ])
        .expect("relationship false evidence");
    engine.apply_batch(&batch(2, Vec::new())).expect("relationship false transition commits");
    let node = engine.node(target).expect("relationship target after transition");
    assert!(!node.styles().contains_key("background"));
    assert!(!node.styles().contains_key("foreground"));
}

#[test]
fn native_parity_classes_keep_uniform_and_explicit_width_evidence() {
    let root = handle(1);
    let mut engine = Engine::new();
    engine.apply_batch(&batch(1, vec![
        Mutation::CreateRoot { handle: root },
        Mutation::SetStyleClasses { handle: root, source: text("p-2 [padding-top:5] border-2 border-t-4 scrollbar-width-3 dim inverse [disabled:true] [focusable:true] fg-bright-blue bg-[ansi256:12]") },
    ])).expect("classes");
    let node = engine.node(root).expect("root");
    for (key, value) in [
        ("padding", 2),
        ("padding-top", 5),
        ("borderWidth", 2),
        ("borderTopWidth", 4),
        ("borderRightWidth", 2),
        ("scrollbarWidth", 3),
    ] {
        assert_eq!(
            node.styles().get(key),
            Some(&sytui_protocol::PropertyValue::Integer(value)),
            "{key}"
        );
    }
    assert_eq!(
        node.styles().get("borderWidthsExplicit"),
        Some(&sytui_protocol::PropertyValue::Bool(true))
    );
    for (key, value) in
        [("foreground", "bright-blue"), ("background", "ansi256:12"), ("emphasis", "dim inverse")]
    {
        assert_eq!(
            node.styles().get(key),
            Some(&sytui_protocol::PropertyValue::Text(text(value))),
            "{key}"
        );
    }
}

#[test]
fn authored_typography_classes_reach_retained_styles_with_cell_degradation() {
    let root = handle(1);
    let mut engine = Engine::new();
    let apply = |engine: &mut Engine, transaction: u64, classes: &str| {
        engine
            .apply_batch(&batch(
                transaction,
                vec![
                    Mutation::CreateRoot { handle: root },
                    Mutation::SetStyleClasses { handle: root, source: text(classes) },
                ],
            ))
            .expect("typography classes apply");
    };
    apply(&mut engine, 1, "font-semibold font-mono italic text-3xl");
    let styles = engine.node(root).expect("root").styles().clone();
    let integer = sytui_protocol::PropertyValue::Integer;
    assert_eq!(styles.get("fontWeight"), Some(&integer(600)));
    assert_eq!(styles.get("fontSize"), Some(&integer(3)));
    assert_eq!(styles.get("fontFamily"), Some(&sytui_protocol::PropertyValue::Text(text("mono"))));
    // Cells render display typography at 1x: layout accepts it unchanged.
    engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("typography layout");
    // Cells degrade semibold and heavier to bold and italic to SGR italic.
    assert_eq!(
        styles.get("emphasis"),
        Some(&sytui_protocol::PropertyValue::Text(text("bold italic")))
    );

    let mut light = Engine::new();
    apply(&mut light, 1, "font-light not-italic");
    let styles = light.node(root).expect("root").styles().clone();
    assert_eq!(styles.get("fontWeight"), Some(&integer(300)));
    assert_eq!(styles.get("emphasis"), Some(&sytui_protocol::PropertyValue::Text(text(""))));
}

#[test]
fn selected_node_class_capture_is_opt_in_current_and_does_not_change_lowered_styles() {
    let (root, child) = (handle(1), handle(2));
    let scene = || {
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            Mutation::SetStyleClasses { handle: child, source: text("gap-2 bg-red") },
        ]
    };
    let mut plain = Engine::new();
    plain.apply_batch(&batch(1, scene())).expect("plain scene");

    let mut engine = Engine::new();
    engine.apply_batch(&batch(1, scene())).expect("scene");
    assert!(engine.style_class_capture().is_none(), "capture is off by default");

    engine.select_style_class_capture(Some(child)).expect("select");
    assert!(engine.style_class_capture().is_none(), "selection is not retroactive");
    engine
        .apply_batch(&batch(
            2,
            vec![Mutation::SetStyleClasses { handle: child, source: text("gap-2 bg-red") }],
        ))
        .expect("equal-value lowering");
    let capture = engine.style_class_capture().expect("captured on the next lowering");
    let class = capture.class().expect("class record");
    assert_eq!((capture.handle(), class.transaction()), (child, TransactionId::new(2).ok()));
    let plan = class.projection_plan().expect("plan");
    let projection = class.build_projection(plan).expect("projection");
    assert_eq!(projection.checked_heap_bytes(), Some(plan.heap_bytes()));
    assert!(class.assignments().entry("gap").is_some_and(|entry| entry.is_known()));
    assert_eq!(
        engine.node(child).expect("child").styles(),
        plain.node(child).expect("child").styles(),
        "capture must not change the lowered styles"
    );

    assert!(engine.select_style_class_capture(Some(handle_with_generation(2, 9))).is_err());
    assert_eq!(engine.style_class_capture_target(), Some(child), "refusal keeps the selection");
    engine.select_style_class_capture(None).expect("disable");
    assert!(engine.style_class_capture().is_none());
}
