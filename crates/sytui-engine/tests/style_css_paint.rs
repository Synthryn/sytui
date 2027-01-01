//! Expected colours come from lightningcss's CSS Color 4 conversion, not from the engine.
mod style_css_common;

use style_css_common::{
    TestResult, assert_close, color, keys, lower, px, record, rgba, sum, value,
};
use sytui_engine::style_css::{
    Color, Gradient, GradientKind, InterpolationSpace, Length, LinearDirection, LoweredDeclaration,
    LoweredValue, RadialRadius, RadialShape, Reason, Rgba, lower_programs, stops_on_line,
    transition_sample,
};

#[test]
fn oklch_theme_colours_match_independent_conversion() -> TestResult {
    assert_close(color("oklch(63.7% 0.237 25.331)")?, [0xfb, 0x2c, 0x36, 255], 1);
    // blue-500 lies slightly outside sRGB; CSS Color 4 chroma-reduction mapping gives the
    // published Tailwind v4 sRGB value #2b7fff (a plain clip, as in lightningcss, gives #3080ff)
    assert_close(color("oklch(62.3% 0.214 259.815)")?, [0x2b, 0x7f, 0xff, 255], 1);
    assert_close(color("oklch(62.3% 0.214 259.815 / 0.3)")?, [0x2b, 0x7f, 0xff, 0x4d], 1);
    assert_close(color("oklab(0.5 0.1 -0.1)")?, [0x81, 0x45, 0x9a, 255], 1);
    assert_close(color("oklch(100% 0 0)")?, [255, 255, 255, 255], 0);
    assert_close(color("oklch(0 0 0)")?, [0, 0, 0, 255], 0);
    Ok(())
}

#[test]
fn out_of_gamut_colours_are_mapped_into_srgb_not_wrapped() -> TestResult {
    for (css, lch) in [
        ("oklch(0.7 0.3 150)", [0.7, 0.3, 150.0]),
        ("oklch(0.5 0.4 30)", [0.5, 0.4, 30.0]),
        ("oklch(0.99 0.2 100)", [0.99, 0.2, 100.0]),
        ("oklch(0.2 0.4 300)", [0.2, 0.4, 300.0]),
    ] {
        let got = color(css)?;
        let (l, a, b) = oklab_of(got);
        assert!((l - lch[0]).abs() < 0.04, "{css}: lightness {l}");
        let want_a = lch[1] * lch[2].to_radians().cos();
        let want_b = lch[1] * lch[2].to_radians().sin();
        let hue = b.atan2(a).to_degrees().rem_euclid(360.0);
        assert!((hue - lch[2]).abs() < 8.0, "{css}: hue {hue}");
        assert!(a.hypot(b) < want_a.hypot(want_b), "{css}: chroma must shrink into gamut");
    }
    assert_close(color("oklch(1.5 0.4 30)")?, [255, 255, 255, 255], 0);
    assert_close(color("oklch(0 0.4 30)")?, [0, 0, 0, 255], 0);
    Ok(())
}

/// Test-side `OKLab` of an sRGB colour (Ottosson's reference definition, independent of the engine).
#[expect(
    clippy::many_single_char_names,
    clippy::unreadable_literal,
    reason = "published OKLab matrices"
)]
fn oklab_of(color: Rgba) -> (f64, f64, f64) {
    let lin = |v: u8| {
        let v = f64::from(v) / 255.0;
        if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
    };
    let (r, g, b) = (lin(color.r), lin(color.g), lin(color.b));
    let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
    (
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    )
}

#[test]
fn legacy_and_modern_srgb_syntaxes() -> TestResult {
    assert_close(color("#abc")?, [0xaa, 0xbb, 0xcc, 255], 0);
    assert_close(color("#ABCD")?, [0xaa, 0xbb, 0xcc, 0xdd], 0);
    assert_close(color("#12345678")?, [0x12, 0x34, 0x56, 0x78], 0);
    assert_close(color("#0000")?, [0, 0, 0, 0], 0);
    assert_close(color("rebeccapurple")?, [0x66, 0x33, 0x99, 255], 0);
    assert_close(color("TRANSPARENT")?, [0, 0, 0, 0], 0);
    assert_close(color("rgb(10% 20% 30% / 50%)")?, [0x1a, 0x33, 0x4d, 0x80], 1);
    assert_close(color("rgb(255, 128, 0)")?, [255, 128, 0, 255], 0);
    assert_close(color("rgba(255, 128, 0, 0.25)")?, [255, 128, 0, 64], 0);
    assert_close(color("rgb(300 -5 0)")?, [255, 0, 0, 255], 0);
    assert_close(color("hsl(210 50% 40%)")?, [0x33, 0x66, 0x99, 255], 1);
    assert_close(color("hsl(120deg 100% 25% / 0.5)")?, [0, 0x80, 0, 0x80], 1);
    assert_close(color("hsla(0.5turn, 100%, 50%, 1)")?, [0, 255, 255, 255], 1);
    Ok(())
}

#[test]
fn color_mix_premultiplies_alpha_and_normalizes_percentages() -> TestResult {
    assert_close(
        color("color-mix(in srgb, oklch(63.7% 0.237 25.331) 50%, transparent)")?,
        [0xfb, 0x2c, 0x36, 0x80],
        1,
    );
    assert_close(
        color("color-mix(in oklab, oklch(63.7% 0.237 25.331) 50%, transparent)")?,
        [0xfb, 0x2c, 0x36, 0x80],
        1,
    );
    assert_close(color("color-mix(in oklab, red 25%, blue)")?, [0x51, 0x47, 0xd2, 255], 1);
    assert_close(color("color-mix(in srgb, red, blue)")?, [0x80, 0x00, 0x80, 255], 1);
    // Out of gamut: the engines' mappings differ slightly, hence the tolerance.
    assert_close(color("color-mix(in oklch, red 30%, blue)")?, [0x86, 0x00, 0xe4, 255], 6);
    // CSS Color 5 hue methods, mixing hues 20deg and 80deg.
    for (method, hue) in
        [("", 50), ("longer hue", 230), ("increasing hue", 50), ("decreasing hue", 230)]
    {
        let mixed =
            color(&format!("color-mix(in oklch {method}, oklch(0.6 0.1 20), oklch(0.6 0.1 80))"))?;
        let direct = color(&format!("oklch(0.6 0.1 {hue})"))?;
        assert_close(mixed, [direct.r, direct.g, direct.b, 255], 1);
    }
    // percentages that sum below 100% scale alpha, e.g. 30% + 30% of opaque => alpha 0.6
    assert_close(color("color-mix(in srgb, white 30%, black 30%)")?, [0x80, 0x80, 0x80, 0x99], 1);
    // the second percentage is the complement when omitted
    assert_close(color("color-mix(in srgb, white, black 25%)")?, [0xbf, 0xbf, 0xbf, 255], 1);
    let set = lower(&[(
        "background-color",
        "color-mix(in oklab, var(--color-red-500) 50%, transparent)",
    )]);
    assert_close(rgba(value(&set, "background-color")?)?, [0xfb, 0x2c, 0x36, 0x80], 1);
    Ok(())
}

#[test]
fn current_color_and_its_alpha_modifier() -> TestResult {
    assert_eq!(
        value(&lower(&[("color", "currentColor")]), "color")?,
        &LoweredValue::Color(Color::CurrentColor { alpha: 255 })
    );
    assert_eq!(
        value(
            &lower(&[("background-color", "color-mix(in oklab, currentcolor 50%, transparent)")]),
            "background-color"
        )?,
        &LoweredValue::Color(Color::CurrentColor { alpha: 128 })
    );
    assert_eq!(
        value(
            &lower(&[("background-color", "color-mix(in srgb, transparent, currentcolor 25%)")]),
            "background-color"
        )?,
        &LoweredValue::Color(Color::CurrentColor { alpha: 64 })
    );
    // an unresolvable blend of currentColor with a real colour is refused, not guessed
    let set = lower(&[("color", "color-mix(in srgb, currentcolor, red)")]);
    assert_eq!(set.diagnostics[0].reason, Reason::UnsupportedValue);
    Ok(())
}

#[test]
fn colour_rejections() {
    let rejected = [
        ("lab(50% 40 59.5)", Reason::UnsupportedValue),
        ("lch(50% 40 59.5)", Reason::UnsupportedValue),
        ("hwb(90 0% 0%)", Reason::UnsupportedValue),
        ("color(display-p3 1 0 0)", Reason::UnsupportedValue),
        ("notacolour", Reason::UnsupportedValue),
        ("#12", Reason::InvalidValue),
        ("#12345", Reason::InvalidValue),
        ("#ggg", Reason::InvalidValue),
        ("rgb(1 2)", Reason::InvalidValue),
        ("rgb(1, 2 3)", Reason::InvalidValue),
        ("rgb(1 2 3 / 0.5 / 0.5)", Reason::InvalidValue),
        ("rgb(1 2 3 / red)", Reason::InvalidValue),
        ("oklch(0.5 0.1)", Reason::InvalidValue),
        ("oklch(50% 0.1 20px)", Reason::InvalidValue),
        ("color-mix(in srgb, red)", Reason::InvalidValue),
        ("color-mix(red, blue)", Reason::InvalidValue),
        ("color-mix(in lab, red, blue)", Reason::UnsupportedValue),
        ("color-mix(in srgb, red 120%, blue)", Reason::InvalidValue),
        ("color-mix(in srgb, red 0%, blue 0%)", Reason::InvalidValue),
        ("color-mix(in oklab shorter hue, red, blue)", Reason::InvalidValue),
        ("red blue", Reason::InvalidValue),
        ("", Reason::InvalidValue),
    ];
    for (css, reason) in rejected {
        let set = lower(&[("color", css)]);
        assert!(set.declarations.is_empty(), "{css}");
        assert_eq!(set.diagnostics.len(), 1, "{css}");
        assert_eq!(set.diagnostics[0].reason, reason, "{css}: {}", set.diagnostics[0].detail);
        assert_eq!(set.diagnostics[0].property, "color");
    }
}

#[test]
fn colour_properties_and_borders() -> TestResult {
    assert_close(color("rebeccapurple")?, [0x66, 0x33, 0x99, 255], 0);
    let set = lower(&[("background-color", "red"), ("outline-color", "#00f")]);
    assert_close(rgba(value(&set, "background-color")?)?, [255, 0, 0, 255], 0);
    assert_close(rgba(value(&set, "outline-color")?)?, [0, 0, 255, 255], 0);

    let set = lower(&[("border-style", "var(--tw-border-style)"), ("border-width", "1px")]);
    assert_eq!(set.diagnostics, []);
    assert_eq!(set.declarations.len(), 8);
    for side in ["top", "right", "bottom", "left"] {
        assert_eq!(value(&set, &format!("border-{side}-style"))?, &LoweredValue::Keyword("solid"));
        assert_eq!(value(&set, &format!("border-{side}-width"))?, &px(1.0));
    }
    let set = lower(&[("border-color", "red blue"), ("border-top-color", "#fff")]);
    assert_close(rgba(value(&set, "border-left-color")?)?, [0, 0, 255, 255], 0);
    assert_close(rgba(value(&set, "border-bottom-color")?)?, [255, 0, 0, 255], 0);
    assert_close(rgba(value(&set, "border-top-color")?)?, [255, 255, 255, 255], 0);
    let set = lower(&[("border-inline-width", "2px"), ("border-inline-start-style", "dashed")]);
    assert_eq!(keys(&set), ["border-left-width", "border-right-width", "border-left-style"]);
    assert_eq!(value(&set, "border-left-style")?, &LoweredValue::Keyword("dashed"));
    assert_eq!(value(&lower(&[("border-width", "thick")]), "border-top-width")?, &px(5.0));
    for (property, css) in [
        ("border-width", "-1px"),
        ("border-width", "50%"),
        ("border-width", "1px 2px 3px 4px 5px"),
        ("border-style", "groove"),
        ("border-left-style", "solid dashed"),
        ("border-color", "nope"),
        ("outline-width", "-1px"),
        ("outline-style", "wavy"),
    ] {
        assert_eq!(lower(&[(property, css)]).diagnostics.len(), 1, "{property}: {css}");
    }
    assert_eq!(value(&lower(&[("outline-offset", "-2px")]), "outline-offset")?, &px(-2.0));
    Ok(())
}

#[test]
fn radius_forms() -> TestResult {
    let set = lower(&[("border-radius", "calc(infinity * 1px)")]);
    assert_eq!(
        keys(&set),
        [
            "border-top-left-radius",
            "border-top-right-radius",
            "border-bottom-right-radius",
            "border-bottom-left-radius"
        ]
    );
    for key in keys(&set) {
        assert_eq!(value(&set, key)?, &LoweredValue::Length(Length::Full));
    }
    let set = lower(&[("border-radius", "0.5rem")]);
    assert_eq!(value(&set, "border-bottom-left-radius")?, &px(8.0));
    let set = lower(&[("border-radius", "1px 2px 3px 4px")]);
    assert_eq!(value(&set, "border-top-left-radius")?, &px(1.0));
    assert_eq!(value(&set, "border-top-right-radius")?, &px(2.0));
    assert_eq!(value(&set, "border-bottom-right-radius")?, &px(3.0));
    assert_eq!(value(&set, "border-bottom-left-radius")?, &px(4.0));
    let set = lower(&[("border-radius", "1px 2px")]);
    assert_eq!(value(&set, "border-bottom-right-radius")?, &px(1.0));
    assert_eq!(value(&set, "border-bottom-left-radius")?, &px(2.0));
    let set = lower(&[("border-radius", "1px 2px 3px")]);
    assert_eq!(value(&set, "border-bottom-left-radius")?, &px(2.0));
    let set = lower(&[
        ("border-start-start-radius", "4px"),
        ("border-end-end-radius", "calc(infinity * 1px)"),
    ]);
    assert_eq!(value(&set, "border-top-left-radius")?, &px(4.0));
    assert_eq!(value(&set, "border-bottom-right-radius")?, &LoweredValue::Length(Length::Full));
    assert_eq!(
        value(&lower(&[("border-top-left-radius", "50%")]), "border-top-left-radius")?,
        &sum(0.0, 50.0)
    );
    for (css, reason) in [
        ("10px / 20px", Reason::UnsupportedValue),
        ("-1px", Reason::InvalidValue),
        ("1px 2px 3px 4px 5px", Reason::InvalidValue),
        ("calc(infinity * -1px)", Reason::LimitExceeded),
        ("auto", Reason::UnsupportedValue),
    ] {
        let set = lower(&[("border-radius", css)]);
        assert_eq!(set.diagnostics.len(), 1, "{css}");
        assert_eq!(set.diagnostics[0].reason, reason, "{css}: {}", set.diagnostics[0].detail);
    }
    let set = lower(&[("border-top-left-radius", "1px 2px")]);
    assert_eq!(set.diagnostics[0].reason, Reason::UnsupportedValue);
    Ok(())
}

#[test]
fn opacity_accepts_numbers_percentages_and_clamps() -> TestResult {
    for (css, expected) in
        [("0.5", 0.5), ("50%", 0.5), ("1.5", 1.0), ("-1", 0.0), ("calc(1 / 4)", 0.25), ("0", 0.0)]
    {
        assert_eq!(
            value(&lower(&[("opacity", css)]), "opacity")?,
            &LoweredValue::Number(expected),
            "{css}"
        );
    }
    for css in ["50px", "half", "calc(1px)"] {
        assert_eq!(lower(&[("opacity", css)]).diagnostics.len(), 1, "{css}");
    }
    Ok(())
}

fn black(alpha: u8) -> Color {
    Color::Rgba(Rgba { r: 0, g: 0, b: 0, a: alpha })
}

#[test]
fn shadow_md_resolves_atomically_and_drops_transparent_layers() -> TestResult {
    let set = lower(&[
        (
            "--tw-shadow",
            "0 4px 6px -1px var(--tw-shadow-color, rgb(0 0 0 / 0.1)), 0 2px 4px -2px var(--tw-shadow-color, rgb(0 0 0 / 0.1))",
        ),
        (
            "box-shadow",
            "var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)",
        ),
    ]);
    assert_eq!(set.diagnostics, []);
    let LoweredValue::Shadows(shadows) = value(&set, "box-shadow")? else {
        return Err("not shadows".into());
    };
    assert_eq!(shadows.len(), 2, "the four `0 0 #0000` defaults have no visual effect");
    assert_eq!(
        (shadows[0].x, shadows[0].y, shadows[0].blur, shadows[0].spread),
        (0.0, 4.0, 6.0, -1.0)
    );
    assert_eq!(
        (shadows[1].x, shadows[1].y, shadows[1].blur, shadows[1].spread),
        (0.0, 2.0, 4.0, -2.0)
    );
    assert!(!shadows[0].inset);
    assert_eq!(shadows[0].color, black(26)); // 0.1 * 255 = 25.5 -> 26
    assert_eq!(shadows[1].color, black(26));
    Ok(())
}

#[test]
fn shadow_colour_override_and_alpha_variable() -> TestResult {
    let set = lower(&[
        ("--tw-shadow", "0 1px 2px var(--tw-shadow-color, #000)"),
        (
            "--tw-shadow-color",
            "color-mix(in oklab, var(--color-red-500) var(--tw-shadow-alpha), transparent)",
        ),
        ("box-shadow", "var(--tw-shadow)"),
    ]);
    assert_eq!(set.diagnostics, []);
    let LoweredValue::Shadows(shadows) = value(&set, "box-shadow")? else {
        return Err("not shadows".into());
    };
    assert_eq!(shadows.len(), 1);
    let Color::Rgba(color) = shadows[0].color else { return Err("not rgba".into()) };
    assert_close(color, [0xfb, 0x2c, 0x36, 255], 1);
    Ok(())
}

#[test]
fn ring_shadow_inset_toggle_and_current_color_default() -> TestResult {
    let ring = "var(--tw-ring-inset,) 0 0 0 calc(2px + var(--tw-ring-offset-width)) var(--tw-ring-color, currentcolor)";
    let set = lower(&[("--tw-ring-shadow", ring), ("box-shadow", "var(--tw-ring-shadow)")]);
    let LoweredValue::Shadows(shadows) = value(&set, "box-shadow")? else {
        return Err("not shadows".into());
    };
    assert_eq!(shadows.len(), 1);
    assert!(!shadows[0].inset);
    assert_eq!(shadows[0].spread.to_bits(), 2.0_f64.to_bits());
    assert_eq!(shadows[0].color, Color::CurrentColor { alpha: 255 });
    let set = lower(&[
        ("--tw-ring-inset", "inset"),
        ("--tw-ring-shadow", ring),
        ("box-shadow", "var(--tw-ring-shadow)"),
    ]);
    let LoweredValue::Shadows(shadows) = value(&set, "box-shadow")? else {
        return Err("not shadows".into());
    };
    assert!(shadows[0].inset);
    Ok(())
}

#[test]
fn shadow_grammar_rejections() -> TestResult {
    assert_eq!(
        value(&lower(&[("box-shadow", "none")]), "box-shadow")?,
        &LoweredValue::Shadows(Vec::new())
    );
    let inset = lower(&[("box-shadow", "inset 1px 2px red")]);
    let LoweredValue::Shadows(shadows) = value(&inset, "box-shadow")? else {
        return Err("not shadows".into());
    };
    assert!(shadows[0].inset);
    assert_eq!(shadows[0].color, Color::Rgba(Rgba { r: 255, g: 0, b: 0, a: 255 }));
    assert_eq!(shadows[0].blur.to_bits(), 0.0_f64.to_bits());
    for (css, reason) in [
        ("1px", Reason::InvalidValue),
        ("1px 2px -3px", Reason::InvalidValue),
        ("1px 2px 3px 4px 5px", Reason::InvalidValue),
        ("1px 2px red blue", Reason::InvalidValue),
        ("inset inset 1px 1px", Reason::InvalidValue),
        ("1px 2px 10%", Reason::InvalidValue),
        ("1em 2px", Reason::UnsupportedValue),
        ("1px 2px,", Reason::InvalidValue),
        ("", Reason::InvalidValue),
    ] {
        let set = lower(&[("box-shadow", css)]);
        assert_eq!(set.diagnostics.len(), 1, "{css}");
        assert_eq!(set.diagnostics[0].reason, reason, "{css}: {}", set.diagnostics[0].detail);
    }
    let many = vec!["0 0 1px red"; 17].join(", ");
    assert_eq!(lower(&[("box-shadow", &many)]).diagnostics[0].reason, Reason::LimitExceeded);
    Ok(())
}

fn grad(set: &sytui_engine::style_css::LoweredSet) -> Result<&Gradient, String> {
    match value(set, "background-image")? {
        LoweredValue::Gradient(Some(gradient)) => Ok(gradient),
        other => Err(format!("not a gradient: {other:?}")),
    }
}

#[test]
fn tailwind_gradient_candidate_set_resolves_variables_across_programs() -> TestResult {
    let utility = record(
        1,
        &[
            ("--tw-gradient-position", "to right"),
            ("background-image", "linear-gradient(var(--tw-gradient-stops))"),
        ],
    );
    let oklab = record(2, &[("--tw-gradient-position", "to right in oklab")]);
    let from = record(
        3,
        &[
            ("--tw-gradient-from", "var(--color-red-500)"),
            (
                "--tw-gradient-stops",
                "var(--tw-gradient-via-stops, var(--tw-gradient-position), var(--tw-gradient-from) var(--tw-gradient-from-position), var(--tw-gradient-to) var(--tw-gradient-to-position))",
            ),
        ],
    );
    let to = record(
        4,
        &[
            ("--tw-gradient-to", "var(--color-blue-500)"),
            (
                "--tw-gradient-stops",
                "var(--tw-gradient-via-stops, var(--tw-gradient-position), var(--tw-gradient-from) var(--tw-gradient-from-position), var(--tw-gradient-to) var(--tw-gradient-to-position))",
            ),
        ],
    );
    let mut oklab = oklab;
    oklab.declarations[0].rule_order = 100; // the supports branch is emitted later and wins
    let set = lower_programs(&[&utility, &oklab, &from, &to], None, false);
    assert_eq!(set.diagnostics, []);
    let gradient = grad(&set)?;
    assert_eq!(gradient.kind, GradientKind::Linear(LinearDirection::Angle(90.0)));
    assert_eq!(gradient.space, InterpolationSpace::Oklab);
    // The oklab mix is baked: the two named stops at the ends and the steps between them.
    assert_eq!(gradient.stops.len(), 9);
    let [first, .., last] = gradient.stops.as_slice() else { return Err("stops".into()) };
    assert_eq!((first.position.to_bits(), last.position), (0.0_f64.to_bits(), 100.0));
    let (Color::Rgba(first), Color::Rgba(last)) = (first.color, last.color) else {
        return Err("stop colours".into());
    };
    assert_close(first, [0xfb, 0x2c, 0x36, 255], 1);
    assert_close(last, [0x2b, 0x7f, 0xff, 255], 1);

    let set = lower_programs(&[&utility, &from, &to], None, false);
    assert_eq!(grad(&set)?.space, InterpolationSpace::Srgb);

    let set = lower_programs(&[&utility, &to], None, false);
    let gradient = grad(&set)?;
    // A transparent start takes the visible hue, as a premultiplied mix does.
    assert_eq!(gradient.stops[0].color, Color::Rgba(Rgba { r: 0x2b, g: 0x7f, b: 0xff, a: 0 }));
    Ok(())
}

#[test]
fn cascade_winner_decides_custom_property_value() -> TestResult {
    let mut a = record(1, &[("--x", "10px"), ("width", "var(--x)")]);
    let mut b = record(2, &[("--x", "20px")]);
    b.declarations[0].rule_order = 50;
    let set = lower_programs(&[&a, &b], None, false);
    assert_eq!(value(&set, "width")?, &px(20.0));
    b.declarations[0].rule_order = 1;
    let set = lower_programs(&[&a, &b], None, false);
    assert_eq!(value(&set, "width")?, &px(10.0));
    a.declarations[0].important = true;
    b.declarations[0].rule_order = 90;
    let set = lower_programs(&[&a, &b], None, false);
    assert_eq!(value(&set, "width")?, &px(10.0));
    a.declarations[0].important = false;
    b.declarations[0].css_layer = "";
    a.declarations[0].rule_order = 99;
    let set = lower_programs(&[&a, &b], None, false);
    assert_eq!(value(&set, "width")?, &px(20.0), "unlayered normal declarations beat layered ones");
    Ok(())
}

#[test]
fn explicit_gradients_cover_directions_spaces_and_stop_resolution() -> TestResult {
    let set = lower(&[("background-image", "linear-gradient(45deg, red, blue 50%, green)")]);
    let g = grad(&set)?;
    assert_eq!(g.kind, GradientKind::Linear(LinearDirection::Angle(45.0)));
    assert_eq!(g.space, InterpolationSpace::Srgb);
    assert_eq!(g.stops.iter().map(|s| s.position).collect::<Vec<_>>(), [0.0, 50.0, 100.0]);

    let set = lower(&[("background-image", "linear-gradient(red, yellow, lime, blue)")]);
    let positions: Vec<f64> = grad(&set)?.stops.iter().map(|s| s.position).collect();
    for (got, want) in positions.iter().zip([0.0, 100.0 / 3.0, 200.0 / 3.0, 100.0]) {
        assert!((got - want).abs() < 1e-9, "{positions:?}");
    }
    let set = lower(&[("background-image", "linear-gradient(red 60%, blue 20%)")]);
    assert_eq!(grad(&set)?.kind, GradientKind::Linear(LinearDirection::Angle(180.0)));
    assert_eq!(grad(&set)?.stops[1].position.to_bits(), 60.0_f64.to_bits());
    let set = lower(&[("background-image", "linear-gradient(red 10% 30%, blue)")]);
    assert_eq!(grad(&set)?.stops.len(), 3);
    let set = lower(&[("background-image", "linear-gradient(to left top, red, blue)")]);
    assert_eq!(grad(&set)?.kind, GradientKind::Linear(LinearDirection::Corner("top-left")));
    let set = lower(&[("background-image", "linear-gradient(0.25turn in oklch, red, blue)")]);
    assert_eq!(grad(&set)?.kind, GradientKind::Linear(LinearDirection::Angle(90.0)));
    assert_eq!(grad(&set)?.space, InterpolationSpace::Oklch);
    let set = lower(&[("background-image", "linear-gradient(-90deg, red, blue)")]);
    assert_eq!(grad(&set)?.kind, GradientKind::Linear(LinearDirection::Angle(270.0)));
    let set = lower(&[("background-image", "radial-gradient(circle at top left, red, blue)")]);
    assert_eq!(
        grad(&set)?.kind,
        GradientKind::Radial(RadialShape {
            circle: true,
            extent: "farthest-corner",
            size: None,
            at: (0.0, 0.0)
        })
    );
    let set = lower(&[("background-image", "radial-gradient(closest-side at 25% 75%, red, blue)")]);
    assert_eq!(
        grad(&set)?.kind,
        GradientKind::Radial(RadialShape {
            circle: false,
            extent: "closest-side",
            size: None,
            at: (25.0, 75.0)
        })
    );
    assert_eq!(
        value(&lower(&[("background-image", "none")]), "background-image")?,
        &LoweredValue::Gradient(None)
    );
    Ok(())
}

#[test]
fn gradient_rejections() {
    for (css, reason) in [
        ("repeating-linear-gradient(red 0%, blue 0.1%)", Reason::LimitExceeded),
        ("url(\"a.png\")", Reason::RouteLimited),
        ("linear-gradient(red)", Reason::InvalidValue),
        ("linear-gradient(red, blue 10vw)", Reason::UnsupportedValue),
        ("conic-gradient(red, blue 10px)", Reason::InvalidValue),
        ("linear-gradient(red, 30%, blue)", Reason::UnsupportedValue),
        ("linear-gradient(to middle, red, blue)", Reason::InvalidValue),
        ("linear-gradient(to top top, red, blue)", Reason::InvalidValue),
        ("linear-gradient(in lab, red, blue)", Reason::UnsupportedValue),
        ("linear-gradient(red 1% 2% 3%, blue)", Reason::InvalidValue),
        ("linear-gradient(nope, blue)", Reason::UnsupportedValue),
        ("radial-gradient(circle 10px 20px, red, blue)", Reason::InvalidValue),
        ("radial-gradient(circle 50%, red, blue)", Reason::InvalidValue),
        ("radial-gradient(at 10px 10px, red, blue)", Reason::UnsupportedValue),
        ("red, blue", Reason::UnsupportedValue),
    ] {
        let set = lower(&[("background-image", css)]);
        assert!(set.declarations.is_empty(), "{css}");
        assert_eq!(set.diagnostics.len(), 1, "{css}");
        assert_eq!(set.diagnostics[0].reason, reason, "{css}: {}", set.diagnostics[0].detail);
    }
    let stops = (0..257).map(|i| format!("red {i}%")).collect::<Vec<_>>().join(", ");
    let set = lower(&[("background-image", &format!("linear-gradient({stops})"))]);
    assert_eq!(set.diagnostics[0].reason, Reason::LimitExceeded);
}

#[test]
fn conic_gradient_lowers_angle_centre_and_angular_stops() -> TestResult {
    let set = lower(&[(
        "background-image",
        "conic-gradient(from 90deg at 50% 50%, red 0deg, blue 180deg, red)",
    )]);
    assert_eq!(set.diagnostics, []);
    let LoweredValue::Gradient(Some(gradient)) = value(&set, "background-image")? else {
        return Err("not a gradient".into());
    };
    let GradientKind::Conic(shape) = gradient.kind else { return Err("not conic".into()) };
    assert_eq!((shape.from, shape.at), (90.0, (50.0, 50.0)));
    let positions: Vec<f64> = gradient.stops.iter().map(|stop| stop.position).collect();
    assert_close_f(positions[1], 50.0);
    assert_close_f(positions[2], 100.0);
    Ok(())
}

fn assert_close_f(got: f64, want: f64) {
    assert!((got - want).abs() < 1e-9, "{got} != {want}");
}

#[test]
fn filters_lower_colour_functions_and_report_route_limited_effects() -> TestResult {
    let set = lower(&[("filter", "brightness(50%) blur(4px)")]);
    assert!(
        matches!(value(&set, "filter")?, LoweredValue::Filter(list) if list.functions.len() == 1)
    );
    assert_eq!(set.diagnostics.len(), 1);
    assert_eq!(set.diagnostics[0].reason.code(), "SYTUI_STYLE_ROUTE_LIMITED");
    let set = lower(&[("filter", "drop-shadow(0 3px 3px rgb(0 0 0 / .12))")]);
    assert_eq!(set.diagnostics.len(), 0);
    assert!(
        matches!(value(&set, "filter")?, LoweredValue::Filter(list) if list.drop_shadows.len() == 1)
    );
    for (property, css) in [("backdrop-filter", "blur(12px)"), ("mix-blend-mode", "multiply")] {
        let set = lower(&[(property, css)]);
        assert!(set.declarations.is_empty(), "{property}");
        assert_eq!(set.diagnostics[0].reason, Reason::RouteLimited, "{property}");
    }
    let set = lower(&[("mix-blend-mode", "normal")]);
    assert!(set.declarations.is_empty() && set.diagnostics.is_empty());
    for (css, layers) in [("0 1px 1px red", 1), ("none", 0)] {
        let set = lower(&[("text-shadow", css)]);
        assert!(set.diagnostics.is_empty(), "{css}");
        assert!(
            matches!(value(&set, "text-shadow")?, LoweredValue::Shadows(list) if list.len() == layers),
            "{css}"
        );
    }
    assert_eq!(lower(&[("isolation", "isolate")]).diagnostics.len(), 0);
    let set = lower(&[("background-image", "url(/x.png)")]);
    assert!(set.declarations.is_empty(), "dropped");
    assert_eq!(set.diagnostics[0].reason, Reason::RouteLimited);
    // `allow-discrete` is not executed, so it is reported; the initial `normal` is not.
    let set = lower(&[("transition-behavior", "allow-discrete")]);
    assert!(set.declarations.is_empty(), "dropped");
    assert_eq!(set.diagnostics[0].reason, Reason::RouteLimited);
    assert_eq!(set.diagnostics[0].property, "transition-behavior");
    let set = lower(&[("transition-behavior", "normal")]);
    assert!(set.declarations.is_empty() && set.diagnostics.is_empty());
    Ok(())
}

#[test]
fn gradient_mixes_like_a_browser_and_is_cut_at_the_ends_of_its_line() -> TestResult {
    type Stops = Vec<(u8, u8, u8, u8, f64)>;
    let stops = |css: &str| -> Result<Stops, Box<dyn std::error::Error>> {
        let set = lower(&[("background-image", css)]);
        Ok(grad(&set)?
            .stops
            .iter()
            .filter_map(|stop| match stop.color {
                Color::Rgba(c) => Some((c.r, c.g, c.b, c.a, stop.position)),
                Color::CurrentColor { .. } => None,
            })
            .collect())
    };
    // Plain sRGB between opaque colours needs no extra stops.
    assert_eq!(stops("linear-gradient(red, blue)")?.len(), 2);
    // Fading out keeps the hue all the way.
    let fade = stops("linear-gradient(red, transparent)")?;
    assert!(fade.iter().all(|s| s.0 == 255 && s.1 == 0 && s.2 == 0), "{fade:?}");
    assert_eq!(fade.last().map(|s| (s.3, s.4)), Some((0, 100.0)));
    // In oklab the middle of black to white is darker than the sRGB grey of 128.
    let grey = stops("linear-gradient(in oklab, black, white)")?;
    assert_eq!(grey.iter().find(|s| (s.4 - 50.0).abs() < 0.1).map(|s| s.0), Some(99));
    // The long way round from red to blue passes green.
    let long = stops("linear-gradient(in hsl longer hue, red, blue)")?;
    assert!(long.iter().any(|s| s.0 == 0 && s.1 == 255), "{long:?}");
    // Equal colours the long way go the whole circle, through pure yellow, green and blue.
    let wheel = stops("conic-gradient(in hsl longer hue, red, red)")?;
    for colour in [(255, 255, 0), (0, 255, 0), (0, 0, 255)] {
        assert!(wheel.iter().any(|s| (s.0, s.1, s.2) == colour), "{colour:?} in {wheel:?}");
    }
    let cut = stops("linear-gradient(black -100%, white 100%)")?;
    assert_eq!((cut[0].0, cut[0].4), (128, 0.0));
    // Tailwind writes negative angles as `calc(45deg * -1)`.
    let set = lower(&[("background-image", "linear-gradient(calc(45deg * -1), red, blue)")]);
    assert_eq!(grad(&set)?.kind, GradientKind::Linear(LinearDirection::Angle(315.0)));
    Ok(())
}

#[test]
fn transition_shorthand_gives_each_property_its_own_timing() {
    let set = lower(&[("transition", "color 200ms linear, opacity 200ms linear 0ms")]);
    let values: Vec<_> = set.declarations.iter().map(|d| (d.key, d.value.clone())).collect();
    assert_eq!(
        values,
        [
            ("transition-property", LoweredValue::Text("color,opacity".to_owned())),
            ("transition-duration", LoweredValue::Integer(200)),
            ("transition-delay", LoweredValue::Integer(0)),
            ("transition-timing-function", LoweredValue::Text("linear".to_owned())),
        ]
    );
    let fields = |css: (&str, &str)| -> Vec<(&str, LoweredValue)> {
        lower(&[css]).declarations.into_iter().map(|d| (d.key, d.value)).collect()
    };
    let text = |value: &str| LoweredValue::Text(value.to_owned());
    assert_eq!(
        fields(("transition", "color 100ms, opacity 400ms steps(2, jump-both) 50ms")),
        [
            ("transition-property", text("color,opacity")),
            ("transition-duration", text("100,400")),
            ("transition-delay", text("0,50")),
            ("transition-timing-function", text("ease;steps(2,both)")),
        ]
    );
    assert_eq!(
        fields(("transition", "color 100ms -50ms")),
        [
            ("transition-property", text("color")),
            ("transition-duration", LoweredValue::Integer(100)),
            ("transition-delay", LoweredValue::Integer(-50)),
            ("transition-timing-function", text("ease")),
        ]
    );
    assert_eq!(fields(("transition-delay", "-.1s, 50ms")), [("transition-delay", text("-100,50"))]);
    assert!(fields(("transition-duration", "-100ms")).is_empty(), "no duration is negative");
    assert_eq!(
        fields(("transition-duration", "100ms, .4s")),
        [("transition-duration", text("100,400"))]
    );
    // Missing positions spread evenly, and a second percentage holds the output.
    assert_eq!(
        fields(("transition-timing-function", "linear(0, 0.5 25% 75%, 1), linear(0, 0.2, 1)")),
        [(
            "transition-timing-function",
            text("linear(0 0,0.5 0.25,0.5 0.75,1 1);linear(0 0,0.2 0.5,1 1)")
        )]
    );
    assert_eq!(
        lower(&[("transition-timing-function", "steps(1, jump-none)")]).declarations,
        [] as [LoweredDeclaration; 0]
    );
    // An invalid curve drops its whole list, so no curve moves to another property.
    assert_eq!(
        lower(&[("transition-timing-function", "cubic-bezier(2, 0, 1, 1), linear")]).declarations,
        [] as [LoweredDeclaration; 0]
    );
}

#[test]
fn shorthands_reset_their_delay_and_keep_their_names_next_to_keywords() {
    let fields = |css: (&str, &str)| -> Vec<(&str, LoweredValue)> {
        lower(&[css]).declarations.into_iter().map(|d| (d.key, d.value)).collect()
    };
    assert_eq!(
        fields(("animation", "pulse 1s linear infinite")),
        [
            ("animation", LoweredValue::Text("pulse|1000|linear|0".to_owned())),
            ("animation-delay", LoweredValue::Integer(0)),
        ]
    );
    let set = lower(&[("transition", "opacity 200ms allow-discrete, color 200ms normal")]);
    assert_eq!(set.declarations[0].value, LoweredValue::Text("opacity,color".to_owned()));
    assert_eq!(set.diagnostics[0].property, "transition-behavior");
    assert_eq!(set.diagnostics[0].reason, Reason::RouteLimited);
}

#[test]
fn a_repeating_gradient_tiles_its_period_over_the_line() -> Result<(), String> {
    let set = lower(&[("background-image", "repeating-linear-gradient(red 0% 25%, blue 25% 50%)")]);
    let stops = &grad(&set)?.stops;
    let red = stops[0].color;
    let blue = stops[stops.len() - 1].color;
    assert_ne!(red, blue);
    // The colour just inside each band, and the hard edges between them.
    for (start, color) in [(0.0, red), (25.0, blue), (50.0, red), (75.0, blue)] {
        for at in [start, start + 25.0] {
            assert!(
                stops
                    .iter()
                    .any(|stop| stop.position.total_cmp(&at).is_eq() && stop.color == color),
                "{at} {stops:?}"
            );
        }
    }
    Ok(())
}

#[test]
fn stop_lengths_are_placed_once_the_line_is_known() -> TestResult {
    let on = |css: &str, line: f64| -> Result<Vec<f64>, String> {
        let set = lower(&[("background-image", css)]);
        let text = grad(&set)?.lengths.clone().ok_or_else(|| format!("{css} has no lengths"))?;
        let stops = stops_on_line(&text, line).ok_or_else(|| format!("unread: {text}"))?;
        Ok(stops.iter().map(|stop| stop.position).collect())
    };
    let inset = "linear-gradient(red 20px, blue calc(100% - 20px))";
    assert_eq!(on(inset, 200.0)?, [10.0, 90.0]);
    assert_eq!(on(inset, 80.0)?, [25.0, 75.0]);
    // No stop stands before the one it follows.
    assert_eq!(on("linear-gradient(red 2rem, blue 50%)", 40.0)?[0], 80.0);
    let stripes = "repeating-linear-gradient(red 0 10px, blue 10px 20px)";
    assert_eq!(on(stripes, 40.0)?, [0.0, 25.0, 25.0, 50.0, 50.0, 75.0, 75.0, 100.0]);
    // More stripes than one gradient holds are wider, and reach the end of the line.
    let long = on(stripes, 20_000.0)?;
    assert!(long.len() <= 256 && long.last() == Some(&100.0), "{long:?}");
    assert!(
        grad(&lower(&[("background-image", "linear-gradient(red 5%, blue)")]))?.lengths.is_none()
    );
    Ok(())
}

#[test]
fn a_radial_gradient_takes_an_explicit_size() -> Result<(), String> {
    for (css, size) in [
        ("radial-gradient(40px, red, blue)", [RadialRadius::Px(40.0); 2]),
        ("radial-gradient(circle 2rem, red, blue)", [RadialRadius::Px(32.0); 2]),
        (
            "radial-gradient(ellipse 50% 8px, red, blue)",
            [RadialRadius::Percent(50.0), RadialRadius::Px(8.0)],
        ),
    ] {
        let set = lower(&[("background-image", css)]);
        let GradientKind::Radial(shape) = grad(&set)?.kind else {
            return Err(format!("{css} is not radial"));
        };
        assert_eq!(shape.size, Some(size), "{css}");
    }
    Ok(())
}

#[test]
fn a_negative_scale_is_refused_instead_of_shrinking_the_box_away() {
    let set = lower(&[("scale", "-1 1")]);
    assert_eq!(set.diagnostics.len(), 1);
    assert_eq!(set.diagnostics[0].reason, Reason::UnsupportedValue);
}

#[test]
fn a_colour_fading_in_keeps_its_hue_and_an_overshoot_stays_a_colour() -> TestResult {
    let clear = Rgba { r: 0, g: 0, b: 0, a: 0 };
    let orange = Rgba { r: 240, g: 120, b: 20, a: 255 };
    for (from, to) in [(clear, orange), (orange, clear)] {
        assert_close(transition_sample(from, to, 0.5), [240, 120, 20, 128], 1);
    }
    let (black, grey) = (Rgba { a: 255, ..clear }, Rgba { r: 99, g: 99, b: 99, a: 255 });
    assert!(transition_sample(black, grey, 1.1).r > 99, "follows the curve past its end");
    assert_close(transition_sample(grey, black, 1.1), [0, 0, 0, 255], 1);
    Ok(())
}
