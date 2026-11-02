use super::{
    Quota, decode_style_authoring, list, number, record, root_packet, stop, text, theme_packet,
};
use crate::{
    RichStyleBudget, StyleAuthoringContext, StyleCacheContext, StyleLocalStateKey,
    compile_style_authoring,
};
use sytui_protocol::{PropertyValue, StylePaintColor};

fn length(value: f64) -> Vec<u8> {
    record(vec![("kind", text("cells")), ("value", number(value))])
}

#[test]
fn all_original_channels_reach_the_canonical_retained_bridge() {
    let theme_bytes = theme_packet(vec![
        ("tokens", record(vec![("red-500", text("blue"))])),
        (
            "recipes",
            record(vec![(
                "panel",
                record(vec![
                    (
                        "base",
                        record(vec![(
                            "layout",
                            record(vec![("width", length(2.0)), ("height", length(3.0))]),
                        )]),
                    ),
                    (
                        "variants",
                        list(&[record(vec![
                            ("when", record(vec![("state", record(vec![("focus", vec![1])]))])),
                            ("style", record(vec![("layout", record(vec![("gap", number(4.0))]))])),
                        ])]),
                    ),
                    (
                        "compoundVariants",
                        list(&[record(vec![
                            ("when", record(vec![("conditions", list(&[text("compact")]))])),
                            (
                                "style",
                                record(vec![("layout", record(vec![("padding", number(1.0))]))]),
                            ),
                        ])]),
                    ),
                ]),
            )]),
        ),
    ]);
    let node_bytes = root_packet(
        1,
        record(vec![
            ("recipe", text("panel")),
            ("conditions", list(&[text("compact")])),
            (
                "componentVariant",
                record(vec![("paint", record(vec![("borderWidth", number(2.0))]))]),
            ),
            ("classUtilities", text("w-5 bg-red-500 rounded-full")),
            ("utilities", list(&[text("w-6"), text("opacity-50")])),
            (
                "style",
                record(vec![
                    ("layout", record(vec![("width", length(7.0))])),
                    ("paint", record(vec![("foreground", text("green"))])),
                ]),
            ),
        ]),
    );
    let theme = decode_style_authoring(&theme_bytes).expect("theme");
    let node = decode_style_authoring(&node_bytes).expect("node");
    for observed in [false, true] {
        let native = if observed {
            StyleCacheContext::new().with_local_variant_state(StyleLocalStateKey::Focus, false)
        } else {
            StyleCacheContext::new()
        };
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let compiled =
            compile_style_authoring(&node, &theme, StyleAuthoringContext::new(native), &mut quota)
                .expect("native authoring");
        let value = |name| match compiled.styles().get(name) {
            Some(PropertyValue::Text(value)) => Some(value.as_str()),
            _ => None,
        };
        assert_eq!(value("width"), Some("cells:7"));
        assert_eq!(value("height"), Some("cells:3"));
        assert_eq!(value("foreground"), Some("green"));
        assert_eq!(value("background"), Some("truecolor:fb2c36"));
        assert_eq!(
            compiled.styles().get("gap"),
            if observed { Some(&PropertyValue::Integer(4)) } else { None }
        );
        assert_eq!(compiled.styles().get("padding"), Some(&PropertyValue::Integer(1)));
        assert_eq!(compiled.styles().get("borderTopWidth"), Some(&PropertyValue::Integer(2)));
        assert_eq!(compiled.styles().get("radius"), Some(&PropertyValue::Integer(1024)));
        assert_eq!(compiled.styles().get("opacity"), Some(&PropertyValue::Integer(128)));
        assert_eq!(quota.held, compiled.reservation_bytes());
        let (styles, bytes) = compiled.into_parts();
        drop(styles);
        quota.release_after_drop(bytes).expect("retained retirement");
        assert_eq!(quota.held, 0);
    }
}

#[test]
fn rich_none_and_removed_source_are_distinct_while_owners_overlap() {
    let theme_bytes = theme_packet(vec![("tokens", record(vec![("red", text("blue"))]))]);
    let theme = decode_style_authoring(&theme_bytes).expect("theme");
    let rich_bytes = root_packet(
        1,
        record(vec![(
            "style",
            record(vec![(
                "paint",
                record(vec![(
                    "gradient",
                    record(vec![(
                        "stops",
                        list(&[stop(0.0, "red"), stop(10_000.0, "ansi256-12")]),
                    )]),
                )]),
            )]),
        )]),
    );
    let rich = decode_style_authoring(&rich_bytes).expect("rich source");
    let context = StyleAuthoringContext::default();
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let old = compile_style_authoring(&rich, &theme, context, &mut quota).expect("rich output");
    let Some(PropertyValue::Gradient(Some(gradient))) = old.styles().get("gradient") else {
        panic!("typed gradient")
    };
    assert_eq!(
        gradient.stops().iter().map(|stop| (stop.position(), stop.color())).collect::<Vec<_>>(),
        [(0, StylePaintColor::Ansi16(1)), (10_000, StylePaintColor::Ansi256(12))]
    );
    let mut output_only = Quota { held: 0, limit: old.reservation_bytes() };
    assert!(
        compile_style_authoring(&rich, &theme, context, &mut output_only).is_err(),
        "temporary and clone owners must be admitted too"
    );
    assert_eq!(output_only.held, 0);
    let none_bytes =
        root_packet(1, record(vec![("utilities", text("[background-gradient:none]"))]));
    let none = decode_style_authoring(&none_bytes).expect("none source");
    let next = compile_style_authoring(&none, &theme, context, &mut quota).expect("explicit none");
    assert_eq!(next.styles().get("gradient"), Some(&PropertyValue::Gradient(None)));
    let invalid_bytes = root_packet(
        1,
        record(vec![("style", record(vec![("paint", record(vec![("gradient", vec![1])]))]))]),
    );
    let invalid = decode_style_authoring(&invalid_bytes).expect("valid envelope, invalid gradient");
    let held = quota.held;
    assert!(compile_style_authoring(&invalid, &theme, context, &mut quota).is_err());
    assert_eq!(quota.held, held, "rejection cannot retire existing output owners");
    let empty_bytes = root_packet(1, record(vec![]));
    let empty = decode_style_authoring(&empty_bytes).expect("empty source");
    let removed =
        compile_style_authoring(&empty, &theme, context, &mut quota).expect("removed source");
    assert!(removed.styles().is_empty());
    assert_eq!(removed.reservation_bytes(), 0);
    assert_eq!(quota.held, old.reservation_bytes() + next.reservation_bytes());
    for output in [old, next, removed] {
        let (styles, bytes) = output.into_parts();
        drop(styles);
        quota.release_after_drop(bytes).expect("owner retirement");
    }
    assert_eq!(quota.held, 0);
}

#[test]
fn growth_and_ascii_policy_preserve_final_authoring_semantics() {
    let theme_bytes = theme_packet(vec![]);
    let theme = decode_style_authoring(&theme_bytes).expect("theme");
    for (utilities, property, expected) in [
        ("grow", "height", "fraction:1"),
        ("flex-row grow", "width", "fraction:1"),
        ("grow h-4", "height", "cells:4"),
    ] {
        let bytes = root_packet(
            1,
            record(vec![
                ("utilities", text(utilities)),
                ("style", record(vec![("glyphProfile", text("unicode"))])),
            ]),
        );
        let node = decode_style_authoring(&bytes).expect("source");
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let output = compile_style_authoring(
            &node,
            &theme,
            StyleAuthoringContext::default().with_ascii(true),
            &mut quota,
        )
        .expect("final authoring profile");
        let Some(PropertyValue::Text(value)) = output.styles().get(property) else {
            panic!("growth dimension")
        };
        assert_eq!(value.as_str(), expected);
        let Some(PropertyValue::Text(value)) = output.styles().get("glyphProfile") else {
            panic!("glyph policy")
        };
        assert_eq!(value.as_str(), "ascii");
        assert!(
            !output.styles().contains_key("flex-grow"),
            "legacy grow does not also apply CSS parent-axis growth"
        );
        let (styles, bytes) = output.into_parts();
        drop(styles);
        quota.release_after_drop(bytes).expect("retirement");
        assert_eq!(quota.held, 0);
    }
}

#[test]
fn empty_source_does_not_skip_theme_admission_or_consume_style_owners() {
    let node_bytes = root_packet(1, record(vec![]));
    let node = decode_style_authoring(&node_bytes).expect("node");
    let theme_bytes = theme_packet(vec![]);
    let theme = decode_style_authoring(&theme_bytes).expect("theme");
    let mut quota = Quota { held: 0, limit: 0 };
    let output =
        compile_style_authoring(&node, &theme, StyleAuthoringContext::default(), &mut quota)
            .expect("empty source");
    assert!(output.styles().is_empty());
    assert_eq!(quota.held, 0);
    let invalid_bytes = theme_packet(vec![("mode", text("unknown-mode"))]);
    let invalid = decode_style_authoring(&invalid_bytes).expect("valid envelope");
    assert!(
        compile_style_authoring(&node, &invalid, StyleAuthoringContext::default(), &mut quota)
            .is_err()
    );
    assert_eq!(quota.held, 0);
}

#[test]
fn adaptive_theme_preferences_do_not_override_explicit_modes() {
    let node_bytes = root_packet(
        1,
        record(vec![(
            "style",
            record(vec![("paint", record(vec![("foreground", text("brand"))]))]),
        )]),
    );
    let node = decode_style_authoring(&node_bytes).expect("node");
    for (mode, light, expected) in [
        ("adaptive", false, "red"),
        ("adaptive", true, "green"),
        ("dark", true, "red"),
        ("light", false, "green"),
    ] {
        let theme_bytes = theme_packet(vec![
            ("mode", text(mode)),
            (
                "branches",
                record(vec![
                    ("dark", record(vec![("tokens", record(vec![("brand", text("red"))]))])),
                    ("light", record(vec![("tokens", record(vec![("brand", text("green"))]))])),
                ]),
            ),
        ]);
        let theme = decode_style_authoring(&theme_bytes).expect("theme");
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let output = compile_style_authoring(
            &node,
            &theme,
            StyleAuthoringContext::default().with_light_theme(light),
            &mut quota,
        )
        .expect("theme branch");
        let Some(PropertyValue::Text(color)) = output.styles().get("foreground") else {
            panic!("foreground")
        };
        assert_eq!(color.as_str(), expected);
        let (styles, bytes) = output.into_parts();
        drop(styles);
        quota.release_after_drop(bytes).expect("retirement");
        assert_eq!(quota.held, 0);
    }
}

#[test]
fn terminal_named_alias_cycles_refuse_before_activation_or_monochrome_lowering() {
    let node_bytes = root_packet(1, record(vec![("utilities", text("hover:fg-red"))]));
    let node = decode_style_authoring(&node_bytes).expect("node");
    for (depth, active) in [("truecolor", false), ("truecolor", true), ("monochrome", true)] {
        let native = if active {
            StyleCacheContext::new()
                .with_local_variant_state(StyleLocalStateKey::Hover, true)
                .with_local_mouse(true)
        } else {
            StyleCacheContext::new()
        };
        let context = StyleAuthoringContext::new(native);
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let valid_bytes = theme_packet(vec![
            ("colorDepth", text(depth)),
            ("tokenAliases", record(vec![("red", text("blue"))])),
        ]);
        let valid = decode_style_authoring(&valid_bytes).expect("valid theme packet");
        let output = compile_style_authoring(&node, &valid, context, &mut quota)
            .expect("terminal alias without cycle");
        let (styles, bytes) = output.into_parts();
        drop(styles);
        quota.release_after_drop(bytes).expect("valid owner retirement");
        let cyclic_bytes = theme_packet(vec![
            ("colorDepth", text(depth)),
            ("tokenAliases", record(vec![("red", text("red"))])),
        ]);
        let cyclic = decode_style_authoring(&cyclic_bytes).expect("cyclic theme packet");
        compile_style_authoring(&node, &cyclic, context, &mut quota)
            .expect_err("referenced alias cycle must refuse independently of activation and depth");
        assert_eq!(quota.held, 0, "cycle refusal retires every temporary owner");
    }
}
