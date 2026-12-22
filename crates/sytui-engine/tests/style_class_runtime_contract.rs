#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

mod style_class_runtime_common;
use style_class_runtime_common::*;

use sytui_engine::{
    Engine, StyleCacheContext, StyleCapabilityEvidence, StyleCapabilityTier, StyleColorDepth,
    StyleEnvironment, StyleMotionEvidence, StyleMotionPreference, StyleRouteEvidence,
    StyleRouteKind,
};
use sytui_protocol::Mutation;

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
                Mutation::SetStyle {
                    handle: root,
                    name: text("width"),
                    value: sytui_protocol::PropertyValue::Integer(20),
                },
                Mutation::SetStyle {
                    handle: root,
                    name: text("height"),
                    value: sytui_protocol::PropertyValue::Integer(3),
                },
                Mutation::SetStyleClasses {
                    handle: root,
                    source: text("border border-blue bg-red"),
                },
            ],
        ))
        .expect("border paint classes apply");

    engine.layout(sytui_engine::LayoutViewport { columns: 20, rows: 3 }).expect("layout");
    let frame = engine.commit_frame(20).expect("border paint reaches the frame pipeline");
    assert_eq!(frame.screen().text_at(0, 0), Some("┌"));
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
