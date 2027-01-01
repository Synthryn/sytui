use sytui_protocol::PropertyValue;

use crate::project_winners;
use crate::style_css::{
    Color, FilterList, Gradient, GradientKind, GradientStop, InterpolationSpace, Length,
    LengthExpr, LengthSum, LinearDirection, LoweredDeclaration, LoweredValue, RadialShape, Rgba,
    Shadow,
};

fn declaration(key: &'static str, value: LoweredValue) -> LoweredDeclaration {
    LoweredDeclaration {
        program_id: 7,
        inline: false,
        key,
        value,
        important: false,
        css_layer: String::new(),
        specificity: [0, 1, 0],
        rule_order: 0,
        order: 0,
    }
}

fn px(value: f64) -> LoweredValue {
    LoweredValue::Length(Length::Expr(LengthExpr::Sum(LengthSum {
        px: value,
        ..LengthSum::default()
    })))
}

fn rgba(r: u8, g: u8, b: u8, a: u8) -> Color {
    Color::Rgba(Rgba { r, g, b, a })
}

fn text(projection: &crate::Projection, key: &str) -> Option<String> {
    match projection.styles.get(key)? {
        PropertyValue::Text(value) => Some(value.as_str().to_owned()),
        other => panic!("{key} is not text: {other:?}"),
    }
}

#[test]
fn equal_corner_radii_collapse_to_the_shared_radius_and_full_clamps() {
    let md = [
        declaration("border-top-left-radius", px(6.0)),
        declaration("border-top-right-radius", px(6.0)),
        declaration("border-bottom-right-radius", px(6.0)),
        declaration("border-bottom-left-radius", px(6.0)),
    ];
    let projection = project_winners(md.iter());
    assert_eq!(projection.styles.get("radius"), Some(&PropertyValue::Integer(6)));
    assert_eq!(projection.unretained.len(), 0);

    // `rounded-t-lg` only rounds the top corners.
    let top = [
        declaration("border-top-left-radius", px(8.0)),
        declaration("border-top-right-radius", px(8.0)),
    ];
    let projection = project_winners(top.iter());
    assert_eq!(projection.styles.get("radiusTopLeft"), Some(&PropertyValue::Integer(8)));
    assert_eq!(projection.styles.get("radiusTopRight"), Some(&PropertyValue::Integer(8)));
    assert!(!projection.styles.contains_key("radius"));

    let full = [
        declaration("border-top-left-radius", LoweredValue::Length(Length::Full)),
        declaration("border-top-right-radius", LoweredValue::Length(Length::Full)),
        declaration("border-bottom-right-radius", LoweredValue::Length(Length::Full)),
        declaration("border-bottom-left-radius", LoweredValue::Length(Length::Full)),
    ];
    let projection = project_winners(full.iter());
    assert_eq!(projection.styles.get("radius"), Some(&PropertyValue::Integer(32_768)));
}

#[test]
fn a_percentage_radius_is_retained_for_layout_and_a_mixed_sum_is_reported() {
    let radius = |px| {
        declaration(
            "border-top-left-radius",
            LoweredValue::Length(Length::Expr(LengthExpr::Sum(LengthSum {
                px,
                percent: 50.0,
                ..LengthSum::default()
            }))),
        )
    };
    let projection = project_winners([&radius(0.0)].into_iter());
    assert_eq!(text(&projection, "radiusTopLeft").as_deref(), Some("50%"));

    let projection = project_winners([&radius(4.0)].into_iter());
    assert!(projection.styles.is_empty());
    assert_eq!(projection.unretained.len(), 1);
    assert_eq!(projection.unretained[0].1, "border-top-left-radius");
}

#[test]
fn border_colour_is_shared_styles_hide_or_keep_their_line_and_a_none_side_has_no_width() {
    let red = rgba(0xfb, 0x2c, 0x36, 255);
    let winners = [
        declaration("border-top-color", LoweredValue::Color(red)),
        declaration("border-right-color", LoweredValue::Color(red)),
        declaration("border-bottom-color", LoweredValue::Color(rgba(0, 0, 255, 255))),
        declaration("border-top-style", LoweredValue::Keyword("solid")),
        declaration("border-left-style", LoweredValue::Keyword("none")),
        declaration("border-right-style", LoweredValue::Keyword("dashed")),
        declaration("border-top-width", px(2.0)),
        declaration("border-left-width", px(2.0)),
    ];
    let projection = project_winners(winners.iter());
    assert_eq!(text(&projection, "border").as_deref(), Some("truecolor:fb2c36"));
    // The one retained colour is the first side's; the differing side is reported.
    let limits: Vec<_> = projection.limits.iter().map(|entry| (entry.1, entry.2.id)).collect();
    assert_eq!(limits, [("border-bottom-color", "SYTUI_LIMIT_CELL_BORDER_COLOR")]);
    // A `none` side has no width whatever it was given; solid sets nothing; a dashed side
    // keeps its line style (CSS `border-style: dashed`) and is not reported.
    assert_eq!(text(&projection, "border-left-width").as_deref(), Some("sum(0,0,0,0,0,0)"));
    assert_eq!(text(&projection, "border-top-width").as_deref(), Some("sum(2,0,0,0,0,0)"));
    assert_eq!(text(&projection, "border-right-style").as_deref(), Some("dashed"));
    assert!(!projection.styles.contains_key("border-top-style"));
    assert!(!projection.styles.contains_key("border-left-style"));
    assert!(projection.unretained.iter().all(|entry| !entry.1.ends_with("-style")));
}

#[test]
fn gradients_project_stops_direction_and_shape() {
    let stops = vec![
        GradientStop { color: rgba(255, 0, 0, 255), position: 0.0 },
        GradientStop { color: rgba(0, 0, 255, 255), position: 100.0 },
    ];
    let linear = Gradient {
        kind: GradientKind::Linear(LinearDirection::Corner("top-right")),
        space: InterpolationSpace::Srgb,
        stops: stops.clone(),
        lengths: None,
    };
    let winner = declaration("background-image", LoweredValue::Gradient(Some(linear)));
    let projection = project_winners([&winner].into_iter());
    let Some(PropertyValue::Gradient(Some(value))) = projection.styles.get("gradient") else {
        panic!("typed gradient: {:?}", projection.styles);
    };
    assert_eq!(value.stops().len(), 2);
    assert_eq!(value.stops()[1].position(), 10_000);
    assert_eq!(text(&projection, "gradientDirection").as_deref(), Some("to top right"));
    assert_eq!(text(&projection, "gradientShape").as_deref(), Some("linear"));

    let radial = |at| Gradient {
        kind: GradientKind::Radial(RadialShape {
            circle: false,
            extent: "farthest-corner",
            size: None,
            at,
        }),
        space: InterpolationSpace::Srgb,
        stops: stops.clone(),
        lengths: None,
    };
    let centred =
        declaration("background-image", LoweredValue::Gradient(Some(radial((50.0, 50.0)))));
    let projection = project_winners([&centred].into_iter());
    assert_eq!(text(&projection, "gradientShape").as_deref(), Some("radial"));
    assert!(!projection.styles.contains_key("gradientDirection"));
    // Off centre draws around the centre and says so, instead of drawing nothing.
    let off = declaration("background-image", LoweredValue::Gradient(Some(radial((0.0, 0.0)))));
    let projection = project_winners([&off].into_iter());
    assert_eq!(text(&projection, "gradientShape").as_deref(), Some("radial"));
    assert_eq!(projection.unretained, [] as [(u32, &str, String); 0]);
    assert_eq!(projection.limits[0].2.id, "SYTUI_LIMIT_ENGINE_GRADIENT_CENTER");

    // A circle or a side extent is retained; the default ellipse to the corners needs nothing.
    for (circle, extent, size) in [
        (true, "farthest-corner", Some("circle farthest-corner")),
        (false, "closest-side", Some("ellipse closest-side")),
        (false, "closest-corner", None),
    ] {
        let mut gradient = radial((50.0, 50.0));
        gradient.kind =
            GradientKind::Radial(RadialShape { circle, extent, size: None, at: (50.0, 50.0) });
        let declared = declaration("background-image", LoweredValue::Gradient(Some(gradient)));
        let projection = project_winners([&declared].into_iter());
        assert_eq!(text(&projection, "gradientRadius").as_deref(), size);
    }

    let none = declaration("background-image", LoweredValue::Gradient(None));
    let projection = project_winners([&none].into_iter());
    assert_eq!(projection.styles.get("gradient"), Some(&PropertyValue::Gradient(None)));
}

#[test]
fn shadows_project_the_first_layer_and_none_clears_it() {
    let layer = |y, blur, spread, inset| Shadow {
        inset,
        x: 0.0,
        y,
        blur,
        spread,
        color: rgba(0, 0, 0, 26),
    };
    let md = declaration(
        "box-shadow",
        LoweredValue::Shadows(vec![layer(4.0, 6.0, -1.0, false), layer(2.0, 4.0, -2.0, false)]),
    );
    let projection = project_winners([&md].into_iter());
    let Some(PropertyValue::Shadow(Some(shadow))) = projection.styles.get("shadow") else {
        panic!("typed shadow: {:?}", projection.styles);
    };
    assert_eq!((shadow.offset_y(), shadow.blur_radius(), shadow.spread()), (4, 6, -1));
    assert_eq!(projection.styles.get("shadowInset"), Some(&PropertyValue::Bool(false)));

    let inset = declaration("box-shadow", LoweredValue::Shadows(vec![layer(1.0, 2.0, 0.0, true)]));
    let projection = project_winners([&inset].into_iter());
    assert_eq!(projection.styles.get("shadowInset"), Some(&PropertyValue::Bool(true)));

    let none = declaration("box-shadow", LoweredValue::Shadows(Vec::new()));
    let projection = project_winners([&none].into_iter());
    assert_eq!(projection.styles.get("shadow"), Some(&PropertyValue::Shadow(None)));
}

#[test]
fn drop_shadows_take_the_layers_after_the_box_shadows() {
    let layer =
        |y, blur| Shadow { inset: false, x: 0.0, y, blur, spread: 0.0, color: rgba(0, 0, 0, 31) };
    let drop = declaration(
        "filter",
        LoweredValue::Filter(FilterList {
            drop_shadows: vec![layer(3.0, 3.0)],
            ..Default::default()
        }),
    );
    let alone = project_winners([&drop].into_iter());
    let Some(PropertyValue::Shadow(Some(shadow))) = alone.styles.get("shadow") else {
        panic!("a drop shadow alone fills the first layer: {:?}", alone.styles);
    };
    assert_eq!((shadow.offset_y(), shadow.blur_radius()), (3, 3));
    assert!(!alone.styles.contains_key("filter"), "no colour function: no retained filter");

    let md = declaration("box-shadow", LoweredValue::Shadows(vec![layer(4.0, 6.0)]));
    let both = project_winners([&drop, &md].into_iter());
    let layers: Vec<_> = ["shadow", "shadow-layer-1"]
        .map(|key| match both.styles.get(key) {
            Some(PropertyValue::Shadow(Some(shadow))) => shadow.offset_y(),
            other => panic!("{key}: {other:?}"),
        })
        .into();
    assert_eq!(layers, [4, 3], "the box shadow keeps its layer, the drop shadow follows");
}

#[test]
fn text_shadow_retains_its_first_layer_and_none_clears_it() {
    let layer =
        |y| Shadow { inset: false, x: 1.0, y, blur: 2.0, spread: 0.0, color: rgba(0, 0, 0, 38) };
    let sm = declaration("text-shadow", LoweredValue::Shadows(vec![layer(1.0), layer(2.0)]));
    let projection = project_winners([&sm].into_iter());
    let Some(PropertyValue::Shadow(Some(shadow))) = projection.styles.get("textShadow") else {
        panic!("typed text shadow: {:?}", projection.styles);
    };
    assert_eq!((shadow.offset_x(), shadow.offset_y()), (1, 1));
    assert!(!projection.styles.contains_key("shadow"), "a glyph shadow is not a box shadow");

    let none = declaration("text-shadow", LoweredValue::Shadows(Vec::new()));
    let projection = project_winners([&none].into_iter());
    assert_eq!(projection.styles.get("textShadow"), Some(&PropertyValue::Shadow(None)));
}

#[test]
fn values_without_a_retained_field_are_still_reported() {
    let winners = [declaration("outline-offset", LoweredValue::Length(Length::Auto))];
    let projection = project_winners(winners.iter());
    let keys: Vec<_> = projection.unretained.iter().map(|entry| entry.1).collect();
    assert_eq!(keys, ["outline-offset"]);
}

#[test]
fn caret_color_retains_an_explicit_colour_and_nothing_for_currentcolor() {
    let explicit = declaration("caret-color", LoweredValue::Color(rgba(0xff, 0x88, 0x00, 255)));
    let projection = project_winners([&explicit].into_iter());
    assert_eq!(text(&projection, "caret-color").as_deref(), Some("truecolor:ff8800"));
    assert_eq!(projection.unretained.len(), 0);

    let current =
        declaration("caret-color", LoweredValue::Color(Color::CurrentColor { alpha: u8::MAX }));
    let projection = project_winners([&current].into_iter());
    assert!(!projection.styles.contains_key("caret-color"));
    assert_eq!(projection.unretained.len(), 0);
}

#[test]
fn outlines_retain_style_whole_pixel_width_signed_offset_and_explicit_colour() {
    let winners = [
        declaration("outline-style", LoweredValue::Keyword("dashed")),
        declaration("outline-width", px(2.0)),
        declaration("outline-offset", px(-4.0)),
        declaration("outline-color", LoweredValue::Color(rgba(0x2b, 0x7f, 0xff, 255))),
    ];
    let projection = project_winners(winners.iter());
    assert_eq!(text(&projection, "outline-style").as_deref(), Some("dashed"));
    assert_eq!(projection.styles.get("outline-width"), Some(&PropertyValue::Integer(2)));
    assert_eq!(projection.styles.get("outline-offset"), Some(&PropertyValue::Integer(-4)));
    assert_eq!(text(&projection, "outline-color").as_deref(), Some("truecolor:2b7fff"));
    assert_eq!(projection.unretained.len(), 0);

    // `currentcolor` is the default and retains nothing; a negative width is invalid.
    let current =
        declaration("outline-color", LoweredValue::Color(Color::CurrentColor { alpha: u8::MAX }));
    let negative = declaration("outline-width", px(-1.0));
    let projection = project_winners([&current, &negative].into_iter());
    assert!(!projection.styles.contains_key("outline-color"));
    assert_eq!(projection.unretained.len(), 1);
    assert_eq!(projection.unretained[0].1, "outline-width");
}

#[test]
fn text_transform_is_retained_for_layout_and_paint() {
    let upper = declaration("text-transform", LoweredValue::Keyword("uppercase"));
    let projection = project_winners([&upper].into_iter());
    assert_eq!(text(&projection, "text-transform").as_deref(), Some("uppercase"));
    assert_eq!(projection.unretained.len(), 0);
}

#[test]
fn inline_origin_precedes_selector_specificity_but_not_importance() {
    let mut class = declaration("opacity", LoweredValue::Number(0.5));
    class.specificity = [65535; 3];
    class.css_layer = "utilities".to_owned();
    let mut inline = declaration("opacity", LoweredValue::Number(0.75));
    inline.inline = true;
    inline.specificity = [0; 3];
    assert!(crate::cascade_rank(&inline, 0) > crate::cascade_rank(&class, 1));
    class.important = true;
    assert!(crate::cascade_rank(&class, 0) > crate::cascade_rank(&inline, 1));
    inline.important = true;
    assert!(crate::cascade_rank(&inline, 0) > crate::cascade_rank(&class, 1));
}

#[test]
fn font_size_and_family_project_onto_the_display_size_and_the_bundled_face() {
    // Tailwind: text-xl 20px, text-2xl 24px, text-3xl 30px, text-9xl 128px.
    for (pixels, cells) in
        [(16.0, 1), (18.0, 2), (20.0, 2), (24.0, 2), (30.0, 2), (47.0, 3), (128.0, 8)]
    {
        let projection = project_winners([declaration("font-size", px(pixels))].iter());
        assert_eq!(
            projection.styles.get("fontSize"),
            Some(&PropertyValue::Integer(cells)),
            "{pixels}px"
        );
    }
    // Every size keeps its pixels for the pixel route.
    for (pixels, retained) in [(12.0, 12), (16.0, 16), (20.0, 20), (48.0, 48)] {
        let projection = project_winners([declaration("font-size", px(pixels))].iter());
        assert_eq!(
            projection.styles.get("fontPx"),
            Some(&PropertyValue::Integer(retained)),
            "{pixels}px"
        );
    }
    for (list, face) in [
        ("ui-monospace, SFMono-Regular, Menlo, \"Courier New\", monospace", "mono"),
        ("ui-sans-serif, system-ui, sans-serif, \"Apple Color Emoji\"", "sans"),
        ("Fraunces", "Fraunces"),
    ] {
        let family = declaration("font-family", LoweredValue::Text(list.to_owned()));
        let projection = project_winners([family].iter());
        assert_eq!(text(&projection, "fontFamily").as_deref(), Some(face), "{list}");
    }
}

#[test]
fn pointer_events_keywords_are_retained_for_hit_testing() {
    let winners = [declaration("pointer-events", LoweredValue::Keyword("none"))];
    let projection = project_winners(winners.iter());
    assert_eq!(text(&projection, "pointer-events").as_deref(), Some("none"));
    assert_eq!(projection.unretained.len(), 0);
}

#[test]
fn cursor_keywords_are_retained_for_the_pointer_shape() {
    let winners = [declaration("cursor", LoweredValue::Keyword("not-allowed"))];
    let projection = project_winners(winners.iter());
    assert_eq!(text(&projection, "cursor").as_deref(), Some("not-allowed"));
    assert_eq!(projection.unretained.len(), 0);
    assert_eq!(projection.limits.len(), 0);
}

/// The limitation ids a projection raises for declarations the page lists.
fn limit_ids(declarations: &[LoweredDeclaration]) -> Vec<&'static str> {
    project_winners(declarations.iter()).limits.iter().map(|(_, _, limit)| limit.id).collect()
}

#[test]
fn declarations_a_limitation_keeps_from_acting_raise_its_id() {
    let layer =
        Shadow { inset: false, x: 1.0, y: 1.0, blur: 2.0, spread: 0.0, color: rgba(0, 0, 0, 38) };
    assert_eq!(
        limit_ids(&[declaration("text-shadow", LoweredValue::Shadows(vec![layer]))]),
        ["SYTUI_LIMIT_CELL_SHADOW_TEXT"]
    );
    assert_eq!(
        limit_ids(&[declaration("text-shadow", LoweredValue::Shadows(Vec::new()))]).len(),
        0
    );
    assert_eq!(
        limit_ids(&[declaration("letter-spacing", px(1.0))]),
        ["SYTUI_LIMIT_CELL_TEXT_STYLE"]
    );
    assert_eq!(
        limit_ids(&[declaration("accent-color", px(1.0))]),
        ["SYTUI_LIMIT_UNKNOWN_COLOR_UTILITIES"]
    );
    assert_eq!(
        limit_ids(&[declaration("caret-color", LoweredValue::Color(rgba(0xff, 0x88, 0x00, 255)))]),
        Vec::<&str>::new()
    );
    assert_eq!(
        limit_ids(&[declaration(
            "caret-color",
            LoweredValue::Color(Color::CurrentColor { alpha: u8::MAX })
        )]),
        Vec::<&str>::new()
    );
    let viewport = LoweredValue::Length(Length::Expr(LengthExpr::Sum(LengthSum {
        vw: 5.0,
        ..LengthSum::default()
    })));
    // A font size that needs the viewport is a limitation, not an unretained key.
    let projection = project_winners([declaration("font-size", viewport)].iter());
    assert_eq!(projection.unretained.len(), 0);
    assert_eq!(projection.limits[0].2.id, "SYTUI_LIMIT_ENGINE_FONT_SIZE_UNIT");
    // A size the engine resolves raises nothing.
    assert_eq!(limit_ids(&[declaration("font-size", px(24.0))]).len(), 0);
}

fn sum(px: f64, set: impl FnOnce(&mut LengthSum)) -> LengthExpr {
    let mut sum = LengthSum { px, ..LengthSum::default() };
    set(&mut sum);
    LengthExpr::Sum(sum)
}

fn font_size(expr: LengthExpr) -> LoweredValue {
    LoweredValue::Length(Length::Expr(expr))
}

#[test]
fn font_sizes_in_rem_and_resolvable_functions_resolve_and_the_rest_warn() {
    // 1.5rem is 24px by lowering: text-2xl, two rows.
    let projection = project_winners([declaration("font-size", px(24.0))].iter());
    assert_eq!(projection.styles.get("fontSize"), Some(&PropertyValue::Integer(2)));
    // min(20px, 30px) is 20px and max(12px, 14px) is 14px.
    for (expr, wanted) in [
        (LengthExpr::Min(vec![sum(20.0, |_| {}), sum(30.0, |_| {})]), 20),
        (LengthExpr::Max(vec![sum(12.0, |_| {}), sum(14.0, |_| {})]), 14),
    ] {
        let projection = project_winners([declaration("font-size", font_size(expr))].iter());
        assert_eq!(projection.styles.get("fontPx"), Some(&PropertyValue::Integer(wanted)));
        assert_eq!(projection.limits.len(), 0);
    }
    // A term that needs the parent, the viewport or the cell size is never read as px alone.
    let unresolvable = [
        sum(0.0, |s| s.percent = 50.0),
        sum(0.0, |s| s.vw = 5.0),
        sum(0.0, |s| s.vh = 2.0),
        sum(0.0, |s| s.ch = 3.0),
        LengthExpr::Max(vec![sum(16.0, |_| {}), sum(0.0, |s| s.vw = 2.0)]),
        LengthExpr::Min(vec![sum(32.0, |_| {}), sum(0.0, |s| s.ch = 1.0)]),
    ];
    for expr in unresolvable {
        let projection = project_winners([declaration("font-size", font_size(expr))].iter());
        assert_eq!(projection.styles.get("fontSize"), None);
        assert_eq!(projection.styles.get("fontPx"), None);
        assert_eq!(projection.limits[0].2.id, "SYTUI_LIMIT_ENGINE_FONT_SIZE_UNIT");
    }
}

#[test]
fn a_decoration_line_the_terminal_cannot_draw_is_reported() {
    let line = |words| {
        project_winners([declaration("text-decoration", LoweredValue::Keyword(words))].iter())
    };
    for words in ["overline", "underline line-through overline"] {
        let projection = line(words);
        assert_eq!(
            projection.unretained.iter().map(|entry| entry.1).collect::<Vec<_>>(),
            ["text-decoration"],
            "{words}"
        );
    }
    for words in ["none", "underline", "underline line-through"] {
        assert_eq!(line(words).unretained.len(), 0, "{words}");
    }
}

#[test]
fn a_decoration_style_shapes_the_underline_and_draws_no_line_of_its_own() {
    let emphasis = |winners: &[(&'static str, &'static str)]| {
        let winners: Vec<_> = winners
            .iter()
            .map(|(key, word)| declaration(key, LoweredValue::Keyword(word)))
            .collect();
        text(&project_winners(winners.iter()), "emphasis")
    };
    let line = ("text-decoration", "underline");
    for (style, word) in [
        ("solid", "underline"),
        ("double", "underline-double"),
        ("wavy", "underline-wavy"),
        ("dotted", "underline-dotted"),
        ("dashed", "underline-dashed"),
    ] {
        let style = ("text-decoration-style", style);
        assert_eq!(emphasis(&[line, style]).as_deref(), Some(word));
        assert_eq!(emphasis(&[style]), None, "{word}");
    }
}

#[test]
fn clip_text_keeps_gradient_headings_readable() {
    let gradient = Gradient {
        kind: GradientKind::Linear(LinearDirection::Angle(90.0)),
        space: InterpolationSpace::Srgb,
        stops: vec![
            GradientStop { color: rgba(255, 0, 0, 255), position: 0.0 },
            GradientStop { color: rgba(0, 0, 255, 255), position: 100.0 },
        ],
        lengths: None,
    };
    let winners = [
        declaration("background-image", LoweredValue::Gradient(Some(gradient))),
        declaration("background-clip", LoweredValue::Keyword("text")),
        declaration("color", LoweredValue::Color(rgba(0, 0, 0, 0))),
    ];
    let projection = project_winners(winners.iter());
    assert!(!projection.styles.contains_key("gradient"), "no block behind the words");
    assert_eq!(text(&projection, "foreground").as_deref(), Some("truecolor:ff0000"));
    assert_eq!(projection.limits[0].2.id, "SYTUI_LIMIT_ENGINE_CLIP_TEXT");
}

#[test]
fn clip_text_over_a_solid_colour_paints_the_text_in_it_and_no_block() {
    let winners = [
        declaration("background-color", LoweredValue::Color(rgba(255, 0, 0, 255))),
        declaration("background-clip", LoweredValue::Keyword("text")),
        declaration("color", LoweredValue::Color(rgba(0, 0, 0, 0))),
    ];
    let projection = project_winners(winners.iter());
    assert!(!projection.styles.contains_key("background"));
    assert_eq!(text(&projection, "foreground").as_deref(), Some("truecolor:ff0000"));
    assert_eq!(projection.limits[0].2.id, "SYTUI_LIMIT_ENGINE_CLIP_TEXT");
}

#[test]
fn the_caret_shape_of_css_is_retained() {
    let block = declaration("caret-shape", LoweredValue::Keyword("block"));
    let projection = project_winners([&block].into_iter());
    assert_eq!(text(&projection, "caret-shape").as_deref(), Some("block"));
    assert_eq!(projection.unretained.len(), 0);
}
