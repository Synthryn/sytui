#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Rust class runtime parity with the TypeScript compiler for Tailwind
//! gradients, shadow presets and side/corner radii.
//!
//! Expectations restate the TypeScript contract (`style-utility-background`,
//! `utility-effects`, `style-utility-borders`): Tailwind radius scale in logical
//! pixels, directed gradients with opaque from/via/to stops at 0/50/100%,
//! elevation presets with a flag-only inset, and unsupported spellings failing
//! the whole class list with no partial state.

use std::collections::BTreeMap;

use sytui_engine::Engine;
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, StyleGradientStop, StyleGradientValue,
    StylePaintColor, StyleShadowValue, TransactionId,
};

fn root() -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(1).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn apply(source: &str) -> Result<BTreeMap<String, PropertyValue>, String> {
    let mut engine = Engine::new();
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root() },
            Mutation::SetStyleClasses {
                handle: root(),
                source: BoundedText::try_from_str(source, MAX_TEXT_BYTES).expect("text"),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    match engine.apply_batch(&batch) {
        Ok(_) => Ok(engine.node(root()).expect("node").styles().clone()),
        Err(error) => {
            assert!(engine.node(root()).is_err(), "partial state published for {source:?}");
            Err(error.to_string())
        }
    }
}

fn styles(source: &str) -> BTreeMap<String, PropertyValue> {
    apply(source).expect(source)
}

fn rgb(red: u8, green: u8, blue: u8) -> StylePaintColor {
    StylePaintColor::Rgba { red, green, blue, alpha: 255 }
}

fn gradient(stops: &[(u16, StylePaintColor)]) -> PropertyValue {
    PropertyValue::Gradient(Some(
        StyleGradientValue::new(
            stops
                .iter()
                .map(|(position, color)| StyleGradientStop::new(*position, *color).expect("stop"))
                .collect(),
        )
        .expect("gradient"),
    ))
}

fn direction(value: &str) -> PropertyValue {
    PropertyValue::Text(BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text"))
}

fn radii(source: &str) -> BTreeMap<&'static str, i64> {
    let styles = styles(source);
    ["radius", "radiusTopLeft", "radiusTopRight", "radiusBottomRight", "radiusBottomLeft"]
        .into_iter()
        .filter_map(|key| match styles.get(key) {
            Some(PropertyValue::Integer(value)) => Some((key, *value)),
            _ => None,
        })
        .collect()
}

#[test]
fn side_and_corner_radii_map_to_the_tailwind_scale_and_logical_corners() {
    let (tl, tr, br, bl) =
        ("radiusTopLeft", "radiusTopRight", "radiusBottomRight", "radiusBottomLeft");
    for (source, expected) in [
        ("rounded-t-xl", vec![(tl, 12), (tr, 12)]),
        ("rounded-r-lg", vec![(tr, 8), (br, 8)]),
        ("rounded-b-sm", vec![(br, 2), (bl, 2)]),
        ("rounded-l-md", vec![(tl, 6), (bl, 6)]),
        ("rounded-s-2xl", vec![(tl, 16), (bl, 16)]),
        ("rounded-e-3xl", vec![(tr, 24), (br, 24)]),
        ("rounded-tl-full", vec![(tl, 1024)]),
        ("rounded-tr-none", vec![]),
        ("rounded-br", vec![(br, 4)]),
        ("rounded-bl-5", vec![(bl, 5)]),
        ("rounded-ss-[7]", vec![(tl, 7)]),
        ("rounded-se-md", vec![(tr, 6)]),
        ("rounded-ee-lg", vec![(br, 8)]),
        ("rounded-es-xl", vec![(bl, 12)]),
        ("rounded-t", vec![(tl, 4), (tr, 4)]),
    ] {
        assert_eq!(radii(source), expected.into_iter().collect(), "{source}");
    }
}

#[test]
fn shared_radius_resets_corner_overrides_and_corners_override_in_source_order() {
    let (tl, tr, br, bl) =
        ("radiusTopLeft", "radiusTopRight", "radiusBottomRight", "radiusBottomLeft");
    // A shared radius replaces every earlier corner, as the CSS shorthand resets longhands.
    assert_eq!(radii("rounded-t-xl rounded-lg"), BTreeMap::from([("radius", 8)]));
    assert_eq!(
        radii("rounded-lg rounded-t-xl"),
        BTreeMap::from([("radius", 8), (tl, 12), (tr, 12)])
    );
    assert_eq!(
        radii("rounded-md rounded-s-none rounded-ee-3xl"),
        BTreeMap::from([("radius", 6), (tl, 0), (bl, 0), (br, 24)])
    );
    // Later corner utilities win over earlier ones on the same corner.
    assert_eq!(radii("rounded-t-xl rounded-tl-none"), BTreeMap::from([(tr, 12)]));
    assert_eq!(radii("rounded-tl-none rounded-t-xl"), BTreeMap::from([(tl, 12), (tr, 12)]));
}

#[test]
fn directed_gradients_compose_opaque_stops_in_source_order() {
    let red = rgb(255, 0, 0);
    let blue = rgb(0, 0, 255);
    let green = rgb(0, 255, 0);
    let expected_two = gradient(&[(0, red), (10_000, blue)]);
    for (source, direction_text) in [
        ("bg-gradient-to-t", "to top"),
        ("bg-gradient-to-tr", "to top right"),
        ("bg-gradient-to-r", "to right"),
        ("bg-gradient-to-br", "to bottom right"),
        ("bg-gradient-to-b", "to bottom"),
        ("bg-gradient-to-bl", "to bottom left"),
        ("bg-gradient-to-l", "to left"),
        ("bg-gradient-to-tl", "to top left"),
        ("bg-linear-to-r", "to right"),
        ("bg-linear", "to bottom"),
        ("bg-linear-45", "45deg"),
        ("bg-linear-[90deg]", "90deg"),
        ("-bg-linear-45", "-45deg"),
    ] {
        let styles = styles(&format!("{source} from-[#ff0000] to-[#0000ff]"));
        assert_eq!(styles.get("gradient"), Some(&expected_two), "{source}");
        assert_eq!(styles.get("gradientDirection"), Some(&direction(direction_text)), "{source}");
    }
    // Stops and direction compose independently of their order.
    assert_eq!(
        styles("to-[#0000ff] from-[#ff0000] bg-gradient-to-r").get("gradient"),
        Some(&expected_two)
    );
    // `via` sits at 50%; the last utility of one role wins.
    assert_eq!(
        styles("bg-gradient-to-r from-[#ff0000] via-[#00ff00] to-[#0000ff] from-[#0000ff]")
            .get("gradient"),
        Some(&gradient(&[(0, blue), (5_000, green), (10_000, blue)]))
    );
    // A direction without stops, or stops without a direction, draws nothing.
    assert!(styles("bg-gradient-to-r").is_empty());
    assert!(styles("from-[#ff0000] to-[#0000ff]").is_empty());
}

#[test]
fn shadow_presets_use_the_elevation_scale_and_only_inner_is_inset() {
    let shadow = |y: i32, blur: u32, alpha: u8| {
        PropertyValue::Shadow(Some(
            StyleShadowValue::new(
                0,
                y,
                blur,
                0,
                StylePaintColor::Rgba { red: 0, green: 0, blue: 0, alpha },
            )
            .expect("shadow"),
        ))
    };
    for (source, expected, inset) in [
        ("shadow-2xs", shadow(1, 0, 0x4d), false),
        ("shadow-xs", shadow(1, 2, 0x59), false),
        ("shadow-sm", shadow(1, 3, 0x66), false),
        ("shadow", shadow(2, 6, 0x73), false),
        ("shadow-md", shadow(4, 8, 0x73), false),
        ("shadow-lg", shadow(8, 16, 0x80), false),
        ("shadow-xl", shadow(12, 24, 0x8c), false),
        ("shadow-2xl", shadow(20, 40, 0x99), false),
        ("shadow-inner", shadow(2, 4, 0x66), true),
    ] {
        let styles = styles(source);
        assert_eq!(styles.get("shadow"), Some(&expected), "{source}");
        assert_eq!(
            styles.get("shadowInset"),
            inset.then_some(&PropertyValue::Bool(true)),
            "{source}"
        );
    }
    // Every preset replaces the whole shadow, including the inset flag.
    let replaced = styles("shadow-inner shadow-md");
    assert_eq!(replaced.get("shadow"), Some(&shadow(4, 8, 0x73)));
    assert!(!replaced.contains_key("shadowInset"));
    let cleared = styles("shadow-inner shadow-none");
    assert_eq!(cleared.get("shadow"), Some(&PropertyValue::Shadow(None)));
    assert!(!cleared.contains_key("shadowInset"));
}

#[test]
fn undrawable_stops_and_unsupported_spellings_reject_the_whole_class_list() {
    let unsupported = [
        // Stops without an opaque rich literal.
        "bg-gradient-to-r from-current",
        "bg-gradient-to-r from-inherit",
        "bg-gradient-to-r from-transparent",
        "bg-gradient-to-r from-[transparent]",
        "bg-gradient-to-r from-red-500/50",
        "bg-gradient-to-r from-[#ff000080]",
        "bg-gradient-to-r from-[rgb(1,2,3)]",
        "via-none",
        // Gradient shapes and modifiers the renderer cannot draw.
        "bg-linear-45.5 from-[#ff0000]",
        "bg-linear-1000000 from-[#ff0000]",
        "bg-gradient-to-r/oklch from-[#ff0000]",
        "bg-linear-45/srgb from-[#ff0000]",
        "bg-radial-[at_50%_50%] from-[#ff0000]",
        "bg-radial-sm from-[#ff0000]",
        "bg-conic from-[#ff0000]",
        "bg-gradient-to-x from-[#ff0000]",
        // Shadow spellings outside the presets.
        "shadow-outline",
        "shadow-black",
        "inset-shadow-sm",
    ];
    for source in unsupported {
        let error = apply(source).expect_err(source);
        assert!(error.contains("SYTUI_STYLE_UNSUPPORTED_PROPERTY"), "{source}: {error}");
    }
    // Atomic: one bad stop discards the valid utilities beside it.
    assert!(apply("rounded-lg bg-gradient-to-r from-current").is_err());
    for source in ["rounded-t-banana", "rounded-t-", "rounded-zz-xl"] {
        assert!(apply(source).is_err(), "{source}");
    }
}

/// The TypeScript compiler lowers Tailwind palette colors to opaque truecolor
/// literals (`style-utility-paint.test.ts`, `style-utility-background.test.ts`);
/// the Rust class runtime must produce the identical values from its default
/// theme.
#[test]
fn tailwind_palette_utilities_match_the_typescript_truecolor_literals() {
    for (source, key, literal) in [
        ("bg-red-500", "background", "truecolor:fb2c36"),
        ("text-red-500", "foreground", "truecolor:fb2c36"),
        ("border-blue-500", "border", "truecolor:2b7fff"),
    ] {
        let styles = styles(source);
        assert_eq!(
            styles.get(key),
            Some(&PropertyValue::Text(
                BoundedText::try_from_str(literal, MAX_TEXT_BYTES).expect("text")
            )),
            "{source}"
        );
    }
    assert_eq!(
        styles("bg-gradient-to-r from-red-500 to-blue-500").get("gradient"),
        Some(&gradient(&[(0, rgb(0xfb, 0x2c, 0x36)), (10_000, rgb(0x2b, 0x7f, 0xff))])),
    );
}

fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text"))
}

#[test]
fn radial_gradients_retain_a_shape_instead_of_a_direction_and_the_last_shape_wins() {
    let red = rgb(255, 0, 0);
    let blue = rgb(0, 0, 255);
    let stops = gradient(&[(0, red), (10_000, blue)]);
    let radial = styles("bg-radial from-[#ff0000] to-[#0000ff]");
    assert_eq!(radial.get("gradient"), Some(&stops));
    assert_eq!(radial.get("gradientShape"), Some(&text("radial")));
    assert_eq!(radial.get("gradientDirection"), None);
    // Stops compose independently of order; palette stops resolve as in TypeScript.
    let palette = styles("to-blue-500 from-red-500 bg-radial");
    assert_eq!(
        palette.get("gradient"),
        Some(&gradient(&[(0, rgb(0xfb, 0x2c, 0x36)), (10_000, rgb(0x2b, 0x7f, 0xff))]))
    );
    assert_eq!(palette.get("gradientShape"), Some(&text("radial")));
    // The later of bg-radial and bg-linear-* decides the shape; the loser leaves no key.
    let radial_last = styles("bg-linear-to-r bg-radial from-[#ff0000] to-[#0000ff]");
    assert_eq!(radial_last.get("gradientShape"), Some(&text("radial")));
    assert_eq!(radial_last.get("gradientDirection"), None);
    for (source, expected) in [
        ("bg-radial bg-linear-to-r", "to right"),
        ("bg-radial bg-linear-45", "45deg"),
        ("bg-radial -bg-linear-45", "-45deg"),
    ] {
        let linear = styles(&format!("{source} from-[#ff0000] to-[#0000ff]"));
        assert_eq!(linear.get("gradient"), Some(&stops), "{source}");
        assert_eq!(linear.get("gradientDirection"), Some(&direction(expected)), "{source}");
        assert_eq!(linear.get("gradientShape"), None, "{source}");
    }
    // A shape without stops draws nothing.
    assert!(styles("bg-radial").is_empty());
    assert!(styles("bg-radial bg-linear-to-r").is_empty());
}

/// Unshaded `red`/`green`/`yellow`/`blue`/`magenta`/`cyan`/`gray` are terminal
/// slots in every namespace (Tailwind defines no such utilities); other CSS names
/// such as `fuchsia` are truecolor. The TypeScript compiler agrees (`tailwindColorToTerminalLiteral`).
#[test]
fn unshaded_color_names_bind_to_terminal_slots_in_every_namespace() {
    for (source, key, value) in [
        ("bg-blue", "background", "blue"),
        ("text-red", "foreground", "red"),
        ("border-green", "border", "green"),
        ("bg-white", "background", "white"),
        ("text-black", "foreground", "black"),
        ("bg-gray", "background", "bright-black"),
        ("text-fuchsia", "foreground", "truecolor:ff00ff"),
    ] {
        assert_eq!(styles(source).get(key), Some(&text(value)), "{source}");
    }
    let ansi = |index| StylePaintColor::Ansi16(index);
    assert_eq!(
        styles("bg-linear-to-r from-red via-gray to-white").get("gradient"),
        Some(&gradient(&[(0, ansi(1)), (5_000, ansi(8)), (10_000, ansi(7))])),
    );
}
