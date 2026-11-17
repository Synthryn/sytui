use super::values::{CellGradientFallback, CellOpacityFallback, CellShadowFallback};
use super::*;
use crate::{
    LayoutAxis, LayoutInsets, LayoutLength, LayoutOverflow, NativeTextPolicy, PaintColor,
    PaintPoint, ResolvedStyleLength, StackingMetadata, StyleLength,
};
use sytui_protocol::{StyleGradientStop, StyleGradientValue, StyleShadowValue};

fn stop(position: u16, color: PaintColor) -> StyleGradientStop {
    StyleGradientStop::new(position, color.into()).expect("valid stop")
}

fn gradient() -> StyleGradientValue {
    StyleGradientValue::new(vec![
        stop(0, PaintColor::rgb(1, 2, 3)),
        stop(10_000, PaintColor::rgb(4, 5, 6)),
    ])
    .expect("valid gradient")
}

fn valid_style() -> StyleIR {
    let layout = StyleLayout::try_new(
        LayoutAxis::Row,
        LayoutLength::Fixed(12),
        LayoutLength::Auto,
        1,
        LayoutInsets { top: 1, right: 2, bottom: 3, left: 4 },
    )
    .expect("valid layout");
    let border = StyleBorder::try_new(
        LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 },
        PaintColor::rgb(30, 31, 32),
    )
    .expect("valid border");
    let paint = StylePaint::try_new(
        PaintColor::rgb(10, 11, 12),
        PaintColor::rgb(20, 21, 22),
        border,
        2,
        Some(gradient()),
        None,
        OpacityIntent::group(128),
    )
    .expect("valid paint");
    StyleIR::try_new(
        layout,
        paint,
        LayoutOverflow::Clip,
        StackingMetadata::isolated(4, 7),
        NativeTextPolicy::Preferred,
    )
    .expect("valid style")
}

#[test]
fn defaults_are_admitted_and_cell_complete() {
    let style = StyleIR::default();
    assert_eq!(style, StyleIR::new());
    let rebuilt = StyleIR::try_new(
        style.layout,
        style.paint.clone(),
        style.overflow,
        style.stacking,
        style.text,
    )
    .expect("default style is admitted");
    assert_eq!(style, rebuilt);
    let fallback = style.cell_fallback();
    assert_eq!(fallback.layout(), style.layout);
    assert_eq!(fallback.paint().foreground(), style.paint.foreground);
    assert_eq!(fallback.paint().background(), style.paint.background);
    assert_eq!(fallback.paint().gradient(), CellGradientFallback::None);
    assert_eq!(fallback.paint().shadow(), CellShadowFallback::None);
    assert_eq!(fallback.paint().opacity(), CellOpacityFallback::Opaque);
    assert_eq!(fallback.overflow(), style.overflow);
    assert_eq!(fallback.stacking(), style.stacking);
    assert_eq!(fallback.text(), style.text);
    assert!(fallback.validate().is_ok());
}

#[test]
fn fallback_maps_every_rich_field_without_metadata_loss() {
    let layout = StyleLayout::try_new(
        LayoutAxis::Column,
        LayoutLength::Percent(5_000),
        LayoutLength::Auto,
        0,
        LayoutInsets::default(),
    )
    .expect("valid layout");
    let border = StyleBorder::try_new(
        LayoutInsets { top: 1, right: 2, bottom: 3, left: 4 },
        PaintColor::rgb(7, 8, 9),
    )
    .expect("valid border");
    let shadow = StyleShadowValue::new(1, 1, 2, 0, PaintColor::rgba(1, 2, 3, 128).into())
        .expect("valid shadow");
    let paint = StylePaint::try_new(
        PaintColor::rgb(10, 11, 12),
        PaintColor::rgb(20, 21, 22),
        border,
        3,
        Some(gradient()),
        Some(shadow),
        OpacityIntent::group(128),
    )
    .expect("valid paint");
    let style = StyleIR::try_new(
        layout,
        paint,
        LayoutOverflow::Scroll,
        StackingMetadata::isolated(-3, 9),
        NativeTextPolicy::Required,
    )
    .expect("valid style");
    let fallback = style.cell_fallback();
    assert_eq!(fallback.layout(), layout);
    assert_eq!(fallback.paint().foreground(), PaintColor::rgb(10, 11, 12));
    assert_eq!(fallback.paint().background(), PaintColor::rgb(20, 21, 22));
    assert_eq!(fallback.paint().border(), border);
    assert_eq!(fallback.paint().radius(), 3);
    assert_eq!(
        fallback.paint().gradient(),
        CellGradientFallback::Solid(PaintColor::rgb(20, 21, 22))
    );
    assert_eq!(fallback.paint().shadow(), CellShadowFallback::None);
    assert_eq!(fallback.paint().opacity(), CellOpacityFallback::Preblend(128));
    assert_eq!(fallback.overflow(), LayoutOverflow::Scroll);
    assert_eq!(fallback.stacking(), StackingMetadata::isolated(-3, 9));
    assert_eq!(fallback.text(), NativeTextPolicy::Required);
    assert!(fallback.validate().is_ok());
}

#[test]
fn hard_shadow_and_opacity_normalization_are_deterministic() {
    let shadow =
        StyleShadowValue::new(1, 1, 0, 0, PaintColor::rgb(1, 2, 3).into()).expect("valid shadow");
    let paint = StylePaint::try_new(
        PaintColor::default(),
        PaintColor::default(),
        StyleBorder::none(),
        0,
        None,
        Some(shadow),
        OpacityIntent::alpha(u8::MAX),
    )
    .expect("valid paint");
    assert_eq!(paint.opacity(), OpacityIntent::Opaque);
    assert!(!paint.opacity().requires_compositing());
    assert_eq!(
        paint.cell_fallback().shadow(),
        CellShadowFallback::Hard { offset: PaintPoint::new(1, 1), color: PaintColor::rgb(1, 2, 3) }
    );

    assert_eq!(OpacityIntent::alpha(0), OpacityIntent::Transparent);
    assert_eq!(OpacityIntent::group(u8::MAX), OpacityIntent::Opaque);
}

#[test]
fn typed_lengths_survive_style_ir_and_resolve_at_the_boundary() {
    let layout = StyleLayout::try_new(
        LayoutAxis::Row,
        LayoutLength::Auto,
        LayoutLength::Auto,
        0,
        LayoutInsets::default(),
    )
    .expect("valid layout");
    let style = StyleIR::try_new_with_lengths(
        layout,
        StyleLength::viewport_width(5_000),
        StyleLength::pixel_logical(16),
        StylePaint::default(),
        LayoutOverflow::Visible,
        StackingMetadata::default(),
        NativeTextPolicy::default(),
    )
    .expect("typed style");
    assert_eq!(style.typed_width(), Some(&StyleLength::viewport_width(5_000)));
    assert_eq!(style.typed_height(), Some(&StyleLength::pixel_logical(16)));

    let context = crate::StyleResolutionContext::with_sizes(
        crate::LayoutSize { width: 20, height: 10 },
        crate::LayoutViewport { columns: 80, rows: 24 },
    )
    .with_pixel_metrics(crate::PixelDimensions::try_new(8, 16).expect("pixel metrics"));
    let cells = style
        .resolve_layout_lengths(&context, crate::StyleResolutionTarget::Cell)
        .expect("cell lengths");
    assert_eq!(cells.width(), ResolvedStyleLength::Cells(40));
    assert_eq!(cells.height(), ResolvedStyleLength::Cells(1));

    let native = style
        .resolve_layout_lengths(&context, crate::StyleResolutionTarget::Native)
        .expect("native lengths");
    assert_eq!(native.width(), ResolvedStyleLength::Pixels(320));
    assert_eq!(native.height(), ResolvedStyleLength::Pixels(16));
}

#[test]
fn canonical_bytes_keep_revisioned_little_endian_scalar_prefix() {
    let style = valid_style();
    let bytes = style.canonical_bytes();
    assert_eq!(&bytes[..4], b"SIR\x02");
    assert_eq!(bytes[4], 0); // row
    assert_eq!(bytes[5], 0); // fixed-length tag
    assert_eq!(&bytes[6..10], 12_u32.to_le_bytes());
}

#[test]
fn canonical_rich_identity_distinguishes_default_palette_and_rgba() {
    let bytes = |color| {
        let mut style = StyleIR::default();
        style.paint.gradient = Some(
            StyleGradientValue::new(vec![StyleGradientStop::new(0, color).expect("stop")])
                .expect("gradient"),
        );
        (style.canonical_bytes(), style.stable_hash())
    };
    let default = bytes(sytui_protocol::StylePaintColor::TerminalDefault);
    let transparent = bytes(PaintColor::default().into());
    let palette = bytes(sytui_protocol::StylePaintColor::Ansi16(12));
    let rgb = bytes(PaintColor::rgb(59, 142, 234).into());
    assert_eq!(&default.0[..4], b"SIR\x02");
    assert_ne!(default.0, transparent.0);
    assert_ne!(default.1, transparent.1);
    assert_ne!(palette.0, rgb.0);
    assert_ne!(palette.1, rgb.1);
}

#[test]
fn rich_retained_depth_lowering_matches_terminal_identity_and_keeps_alpha() {
    use crate::StyleColorDepth;
    use sytui_protocol::StylePaintColor as Color;
    let rgb = Color::Rgba { red: 18, green: 52, blue: 86, alpha: 255 };
    let gradient = StyleGradientValue::new(vec![
        StyleGradientStop::new(0, rgb).expect("rgb"),
        StyleGradientStop::new(5_000, Color::Ansi256(200)).expect("indexed"),
        StyleGradientStop::new(10_000, Color::TerminalDefault).expect("default"),
    ])
    .expect("gradient");
    let shadow = StyleShadowValue::new(-2, 1, 3, 4, rgb).expect("shadow");
    for (depth, first, second) in [
        (StyleColorDepth::TrueColor, rgb, Color::Ansi256(200)),
        (StyleColorDepth::Ansi256, Color::Ansi256(23), Color::Ansi256(200)),
        (StyleColorDepth::Ansi16, Color::Ansi16(4), Color::Ansi16(13)),
        (StyleColorDepth::Monochrome, Color::TerminalDefault, Color::TerminalDefault),
        (StyleColorDepth::Unknown, rgb, Color::Ansi256(200)),
    ] {
        let lowered = super::rich::retained_gradient(Some(&gradient), depth)
            .expect("lower")
            .expect("present");
        assert_eq!(
            lowered.stops(),
            &[
                StyleGradientStop::new(0, first).expect("first"),
                StyleGradientStop::new(5_000, second).expect("second"),
                StyleGradientStop::new(10_000, Color::TerminalDefault).expect("default"),
            ]
        );
        let lowered_shadow =
            super::rich::retained_shadow(Some(shadow), depth).expect("shadow lower");
        assert_eq!(
            lowered_shadow,
            Some(StyleShadowValue::new(-2, 1, 3, 4, first).expect("shadow"))
        );
        assert_eq!(super::rich::retained_gradient(None, depth).expect("absent"), None);
    }
    let alpha =
        StyleShadowValue::new(0, 0, 0, 0, Color::Rgba { red: 18, green: 52, blue: 86, alpha: 128 })
            .expect("alpha");
    assert_eq!(
        super::rich::retained_shadow(Some(alpha), StyleColorDepth::Ansi16).expect("alpha lower"),
        Some(
            StyleShadowValue::new(
                0,
                0,
                0,
                0,
                Color::Rgba { red: 36, green: 114, blue: 200, alpha: 128 }
            )
            .expect("projected alpha")
        )
    );
    let unresolved = crate::StyleGradient::try_new(vec![
        crate::StyleGradientStop::try_new(
            0,
            crate::StyleSemanticColor::token("accent").expect("token").into(),
        )
        .expect("stop"),
    ])
    .expect("source");
    assert!(super::rich::canonical_gradient(Some(&unresolved)).is_err());
}

#[test]
fn scalar_semantic_names_survive_the_retained_handoff() {
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    let color = catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, "color").expect("color").id();
    let mut input = crate::StyleCascadeInput::new();
    input
        .push(
            crate::StyleCascadeLayer::Inline,
            color,
            crate::StyleValue::SemanticColor(
                crate::StyleSemanticColor::token("dark-text").expect("semantic name"),
            ),
        )
        .expect("declaration");
    let computed = crate::StyleCascade::new(catalog).resolve(&input).expect("cascade");
    let style = StyleIR::try_from_cascade(catalog, &computed).expect("style");
    let properties = std::collections::BTreeSet::from([color]);
    let retained = style
        .retained_styles(
            catalog,
            |property| computed.value(property),
            properties.iter().copied(),
            crate::StyleColorDepth::TrueColor,
        )
        .expect("retained");
    let Some(sytui_protocol::PropertyValue::Text(value)) = retained.get("foreground") else {
        panic!("foreground text");
    };
    assert_eq!(value.as_str(), "dark-text");
}

#[test]
fn retained_depth_preserves_authoring_bright_blue_selection() {
    use sytui_protocol::StylePaintColor as Color;
    for (source, expected) in [
        (Color::Rgba { red: 0, green: 0, blue: 255, alpha: 255 }, Color::Ansi16(4)),
        (Color::Ansi256(12), Color::Ansi16(12)),
    ] {
        let gradient =
            StyleGradientValue::new(vec![StyleGradientStop::new(0, source).expect("stop")])
                .expect("gradient");
        let lowered =
            super::rich::retained_gradient(Some(&gradient), crate::StyleColorDepth::Ansi16)
                .expect("lower")
                .expect("present");
        assert_eq!(lowered.stops()[0].color(), expected);
    }
}
