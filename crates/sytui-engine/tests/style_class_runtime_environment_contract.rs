#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! Part of the `style_class_runtime_contract` contract, group `environment`; shared fixtures live in `style_class_runtime_common`.

mod style_class_runtime_common;
use style_class_runtime_common::*;

use sytui_engine::{
    Engine, LayoutViewport, StyleCacheContext, StyleCacheNodeIdentity, StyleCapabilityEvidence,
    StyleCapabilityTier, StyleColorDepth, StyleEnvironment, StyleLocalStateKey,
    StyleLocalVariantContext, StyleMotionEvidence, StyleMotionPreference, StyleRouteEvidence,
    StyleRouteKind,
};
use sytui_protocol::{Mutation, TransactionId};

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
    let projection_plan = class.projection_plan().expect("plan");
    let projection = class.build_projection(projection_plan).expect("projection");
    assert_eq!(projection.checked_heap_bytes(), Some(projection_plan.heap_bytes()));
    assert!(
        class.assignments().entry("gap").is_some_and(sytui_engine::StyleAssignmentEntry::is_known)
    );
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
