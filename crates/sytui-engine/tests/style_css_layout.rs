//! Declarations are the ones tailwindcss 4.3.5 emits (see the tailwind-records fixtures).
#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod style_css_common;

use style_css_common::{TestResult, keys, lower, px, record, sum, value};
use sytui_engine::style_css::{
    Length, LengthExpr, LengthSum, LoweredValue, Reason, lower_programs,
};

fn kw(word: &'static str) -> LoweredValue {
    LoweredValue::Keyword(word)
}

fn text(value: &str) -> LoweredValue {
    LoweredValue::Text(value.to_owned())
}

#[test]
fn display_keywords_and_rejections() -> TestResult {
    for (css, expected) in
        [("flex", "flex"), ("grid", "grid"), ("block", "block"), ("none", "none")]
    {
        let set = lower(&[("display", css)]);
        assert_eq!(value(&set, "display")?, &kw(expected), "{css}");
    }
    // Cells have no inline formatting context; the inline boxes keep their name so layout can
    // make them as wide as their content.
    for (css, expected) in [
        ("inline", "block"),
        ("inline-block", "inline-block"),
        ("inline-flex", "inline-flex"),
        ("inline-grid", "inline-grid"),
    ] {
        let set = lower(&[("display", css)]);
        assert_eq!(value(&set, "display")?, &kw(expected), "{css}");
    }
    for css in ["contents", "table"] {
        let set = lower(&[("display", css)]);
        assert!(set.declarations.is_empty(), "{css} must not lower");
        assert_eq!(set.diagnostics[0].reason, Reason::UnsupportedValue);
        assert_eq!(set.diagnostics[0].property, "display");
        assert_eq!(set.diagnostics[0].value, css);
        assert_ne!(set.diagnostics[0].remedy, "");
    }
    Ok(())
}

#[test]
fn line_clamp_companions_lower_to_vertical_block_flow() -> TestResult {
    let set = lower(&[
        ("overflow", "hidden"),
        ("display", "-webkit-box"),
        ("-webkit-box-orient", "vertical"),
        ("-webkit-line-clamp", "3"),
    ]);
    assert!(set.diagnostics.is_empty(), "{:?}", set.diagnostics);
    assert_eq!(value(&set, "display")?, &kw("block"));
    assert_eq!(value(&set, "line-clamp")?, &LoweredValue::Integer(3));
    let horizontal = lower(&[("-webkit-box-orient", "horizontal")]);
    assert_eq!(horizontal.diagnostics[0].reason, Reason::UnsupportedValue);
    let zero = lower(&[("-webkit-line-clamp", "0")]);
    assert_eq!(zero.diagnostics[0].reason, Reason::LimitExceeded);
    Ok(())
}

#[test]
fn flex_shorthand_follows_css_defaults() -> TestResult {
    let cases: [(&str, f64, f64, LoweredValue); 6] = [
        ("1", 1.0, 1.0, sum(0.0, 0.0)),
        ("none", 0.0, 0.0, LoweredValue::Length(Length::Auto)),
        ("auto", 1.0, 1.0, LoweredValue::Length(Length::Auto)),
        ("0 auto", 0.0, 1.0, LoweredValue::Length(Length::Auto)),
        ("2 3 10px", 2.0, 3.0, px(10.0)),
        ("1 1 0%", 1.0, 1.0, sum(0.0, 0.0)),
    ];
    for (css, grow, shrink, basis) in cases {
        let set = lower(&[("flex", css)]);
        assert!(set.diagnostics.is_empty(), "{css}: {:?}", set.diagnostics);
        assert_eq!(value(&set, "flex-grow")?, &LoweredValue::Number(grow), "{css}");
        assert_eq!(value(&set, "flex-shrink")?, &LoweredValue::Number(shrink), "{css}");
        assert_eq!(value(&set, "flex-basis")?, &basis, "{css}");
    }
    let set = lower(&[("flex", "20px 2")]);
    assert_eq!(value(&set, "flex-grow")?, &LoweredValue::Number(2.0));
    assert_eq!(value(&set, "flex-basis")?, &px(20.0));
    let set = lower(&[("flex", "calc(1 / 2 * 100%)")]);
    assert_eq!(value(&set, "flex-basis")?, &sum(0.0, 50.0));
    for css in ["-1", "1 1 1 1", "1 1 10px 3", "1e7", "x"] {
        let set = lower(&[("flex", css)]);
        assert_eq!(set.diagnostics.len(), 1, "{css}");
        assert!(set.declarations.is_empty(), "{css}");
    }
    Ok(())
}

#[test]
fn flex_longhands_and_order() -> TestResult {
    let set = lower(&[
        ("flex-direction", "column-reverse"),
        ("flex-wrap", "wrap-reverse"),
        ("flex-grow", "2.5"),
        ("flex-shrink", "0"),
        ("flex-basis", "calc(1 / 3 * 100%)"),
        ("order", "-9999"),
    ]);
    assert!(set.diagnostics.is_empty(), "{:?}", set.diagnostics);
    assert_eq!(value(&set, "flex-direction")?, &kw("column-reverse"));
    assert_eq!(value(&set, "flex-wrap")?, &kw("wrap-reverse"));
    assert_eq!(value(&set, "flex-grow")?, &LoweredValue::Number(2.5));
    assert_eq!(value(&set, "order")?, &LoweredValue::Integer(-9999));
    let LoweredValue::Length(Length::Expr(LengthExpr::Sum(basis))) = value(&set, "flex-basis")?
    else {
        return Err("basis is not a sum".into());
    };
    assert!((basis.percent - 100.0 / 3.0).abs() < 1e-9);
    assert_eq!(lower(&[("order", "1.5")]).diagnostics.len(), 1);
    assert_eq!(lower(&[("order", "2000000")]).diagnostics[0].reason, Reason::LimitExceeded);
    assert_eq!(lower(&[("flex-grow", "-1")]).diagnostics.len(), 1);
    Ok(())
}

#[test]
fn alignment_keywords_normalize_to_terminal_vocabulary() -> TestResult {
    let set = lower(&[
        ("justify-content", "flex-start"),
        ("align-items", "flex-end"),
        ("justify-items", "center"),
        ("justify-self", "auto"),
        ("align-self", "baseline"),
        ("align-content", "space-evenly"),
    ]);
    assert!(set.diagnostics.is_empty(), "{:?}", set.diagnostics);
    assert_eq!(value(&set, "justify-content")?, &kw("start"));
    assert_eq!(value(&set, "align-items")?, &kw("end"));
    assert_eq!(value(&set, "justify-items")?, &kw("center"));
    assert_eq!(value(&set, "justify-self")?, &kw("auto"));
    assert_eq!(value(&set, "align-self")?, &kw("baseline"));
    assert_eq!(value(&set, "align-content")?, &kw("space-evenly"));

    // place-* is `<align> <justify>` and a single value sets both
    let set = lower(&[("place-content", "center space-between"), ("place-items", "end")]);
    assert_eq!(value(&set, "align-content")?, &kw("center"));
    assert_eq!(value(&set, "justify-content")?, &kw("space-between"));
    assert_eq!(value(&set, "align-items")?, &kw("end"));
    assert_eq!(value(&set, "justify-items")?, &kw("end"));

    let set = lower(&[("justify-content", "stretch")]);
    assert!(set.diagnostics.is_empty(), "{:?}", set.diagnostics);
    assert_eq!(value(&set, "justify-content")?, &kw("stretch"));

    for (property, css) in [("align-items", "last baseline"), ("align-self", "safe")] {
        assert_eq!(lower(&[(property, css)]).diagnostics.len(), 1, "{property}: {css}");
    }
    Ok(())
}

#[test]
fn grid_templates_are_canonical_and_bounded() -> TestResult {
    let cases = [
        ("repeat(3, minmax(0, 1fr))", "repeat(3, minmax(0px, 1fr))"),
        ("1fr 2fr", "1fr 2fr"),
        ("none", "none"),
        ("auto 10rem 25% min-content max-content", "auto 160px 25% min-content max-content"),
        ("repeat(2, 1fr 50px) minmax(100px, auto)", "repeat(2, 1fr 50px) minmax(100px, auto)"),
        ("calc(var(--spacing) * 10) 1.5fr", "40px 1.5fr"),
        ("12ch minmax(4ch, 1fr)", "12ch minmax(4ch, 1fr)"),
        ("repeat(256, 1fr)", "repeat(256, 1fr)"),
    ];
    for (css, expected) in cases {
        let set = lower(&[("grid-template-columns", css), ("grid-template-rows", css)]);
        assert!(set.diagnostics.is_empty(), "{css}: {:?}", set.diagnostics);
        assert_eq!(value(&set, "grid-template-columns")?, &text(expected), "{css}");
        assert_eq!(value(&set, "grid-template-rows")?, &text(expected), "{css}");
    }
    let rejected = [
        ("repeat(257, 1fr)", Reason::LimitExceeded),
        ("repeat(200, 1fr 1fr)", Reason::LimitExceeded),
        ("repeat(0, 1fr)", Reason::LimitExceeded),
        ("repeat(auto-fill, 1fr)", Reason::InvalidValue),
        ("repeat(2, repeat(2, 1fr))", Reason::InvalidValue),
        ("-1fr", Reason::InvalidValue),
        ("0fr", Reason::InvalidValue),
        ("minmax(1fr, 2fr)", Reason::InvalidValue),
        ("minmax(1px)", Reason::InvalidValue),
        ("-10px", Reason::InvalidValue),
        ("calc(100% - 10px)", Reason::UnsupportedValue),
        ("calc(4ch + 10px)", Reason::UnsupportedValue),
        ("minmax(1px, fit-content(10px))", Reason::InvalidValue),
        ("subgrid", Reason::UnsupportedValue),
        ("foo", Reason::UnsupportedValue),
    ];
    for (css, reason) in rejected {
        let set = lower(&[("grid-template-columns", css)]);
        assert!(set.declarations.is_empty(), "{css}");
        assert_eq!(set.diagnostics.len(), 1, "{css}");
        assert_eq!(set.diagnostics[0].reason, reason, "{css}: {}", set.diagnostics[0].detail);
    }
    Ok(())
}

#[test]
fn implicit_tracks_forbid_repeat_and_none() {
    assert_eq!(
        value(&lower(&[("grid-auto-rows", "min-content 1fr")]), "grid-auto-rows"),
        Ok(&text("min-content 1fr"))
    );
    for css in ["repeat(2, 1fr)", "none"] {
        assert_eq!(lower(&[("grid-auto-columns", css)]).diagnostics.len(), 1, "{css}");
    }
}

#[test]
fn grid_auto_flow_and_placement() -> TestResult {
    for (css, expected) in [
        ("row", "row"),
        ("column", "column"),
        ("dense", "row dense"),
        ("column dense", "column dense"),
        ("dense row", "row dense"),
    ] {
        assert_eq!(
            value(&lower(&[("grid-auto-flow", css)]), "grid-auto-flow")?,
            &text(expected),
            "{css}"
        );
    }
    assert_eq!(lower(&[("grid-auto-flow", "row column")]).diagnostics.len(), 1);

    let set = lower(&[("grid-column", "span 2 / span 2")]);
    assert_eq!(value(&set, "grid-column-start")?, &text("span 2"));
    assert_eq!(value(&set, "grid-column-end")?, &text("span 2"));
    let set = lower(&[("grid-row", "1 / -1")]);
    assert_eq!(value(&set, "grid-row-start")?, &text("1"));
    assert_eq!(value(&set, "grid-row-end")?, &text("-1"));
    let set = lower(&[("grid-column", "3")]);
    assert_eq!(value(&set, "grid-column-end")?, &text("auto"));
    let set = lower(&[("grid-column", "auto")]);
    assert_eq!(value(&set, "grid-column-start")?, &text("auto"));
    let set = lower(&[("grid-column-start", "2"), ("grid-row-end", "span 3")]);
    assert_eq!(value(&set, "grid-column-start")?, &text("2"));
    assert_eq!(value(&set, "grid-row-end")?, &text("span 3"));

    for css in ["0", "span 0", "257", "-257", "span 257", "1.5", "span auto", "1 / 2 / 3", "span"] {
        let set = lower(&[("grid-column", css)]);
        assert_eq!(set.diagnostics.len(), 1, "{css}");
        assert!(set.declarations.is_empty(), "{css}");
    }
    Ok(())
}

#[test]
fn spacing_resolves_theme_variable_unquantized() -> TestResult {
    let set = lower(&[("padding", "calc(var(--spacing) * 4)")]);
    assert_eq!(keys(&set), ["padding-top", "padding-right", "padding-bottom", "padding-left"]);
    for key in keys(&set) {
        assert_eq!(value(&set, key)?, &px(16.0));
    }
    let set = lower(&[("margin-inline", "calc(var(--spacing) * -2)")]);
    assert_eq!(keys(&set), ["margin-left", "margin-right"]);
    assert_eq!(value(&set, "margin-left")?, &px(-8.0));
    assert_eq!(value(&set, "margin-right")?, &px(-8.0));
    Ok(())
}

#[test]
fn box_shorthands_follow_css_side_order() -> TestResult {
    let set = lower(&[("padding", "1px 2px 3px")]);
    let sides: Vec<_> = ["padding-top", "padding-right", "padding-bottom", "padding-left"]
        .into_iter()
        .map(|key| value(&set, key).cloned())
        .collect::<Result<_, _>>()?;
    assert_eq!(sides, [px(1.0), px(2.0), px(3.0), px(2.0)]);
    let set = lower(&[("margin", "1px 2px 3px 4px")]);
    assert_eq!(value(&set, "margin-left")?, &px(4.0));
    assert_eq!(value(&set, "margin-bottom")?, &px(3.0));
    let set = lower(&[("padding-block", "1px 2px"), ("padding-inline-start", "5px")]);
    assert_eq!(value(&set, "padding-top")?, &px(1.0));
    assert_eq!(value(&set, "padding-bottom")?, &px(2.0));
    assert_eq!(value(&set, "padding-left")?, &px(5.0));
    let set = lower(&[("inset", "0"), ("top", "-50%"), ("inset-inline", "auto 4px")]);
    assert_eq!(value(&set, "bottom")?, &px(0.0));
    assert_eq!(value(&set, "top")?, &sum(0.0, -50.0));
    assert_eq!(value(&set, "left")?, &LoweredValue::Length(Length::Auto));
    assert_eq!(value(&set, "right")?, &px(4.0));
    Ok(())
}

#[test]
fn margins_allow_auto_and_negative_but_padding_does_not() -> TestResult {
    let set = lower(&[("margin", "0 auto"), ("margin-top", "-1rem")]);
    assert_eq!(value(&set, "margin-left")?, &LoweredValue::Length(Length::Auto));
    assert_eq!(value(&set, "margin-bottom")?, &px(0.0));
    assert_eq!(value(&set, "margin-top")?, &px(-16.0));
    for (property, css) in [
        ("padding", "-1px"),
        ("padding-left", "auto"),
        ("padding", "1px 2px 3px 4px 5px"),
        ("margin", ""),
        ("margin", "1px 2parsec"),
        ("padding-top", "calc(1px * 2px)"),
    ] {
        let set = lower(&[(property, css)]);
        assert_eq!(set.diagnostics.len(), 1, "{property}: {css}");
        assert!(set.declarations.is_empty(), "{property}: {css}");
    }
    Ok(())
}

#[test]
fn sizing_lengths_stay_unquantized() -> TestResult {
    let cases = [
        ("calc(1 / 2 * 100%)", sum(0.0, 50.0)),
        ("20px", px(20.0)),
        ("1.5rem", px(24.0)),
        ("calc(100% - 20px)", sum(-20.0, 100.0)),
        ("calc(100% - 20px + 5px)", sum(-15.0, 100.0)),
        ("calc((10px + 2rem) * 2)", px(84.0)),
        ("calc(100% / 4)", sum(0.0, 25.0)),
        ("1in", px(96.0)),
        ("0", px(0.0)),
    ];
    for (css, expected) in cases {
        let set = lower(&[("width", css)]);
        assert!(set.diagnostics.is_empty(), "{css}: {:?}", set.diagnostics);
        assert_eq!(value(&set, "width")?, &expected, "{css}");
    }
    let set = lower(&[("height", "100dvh"), ("min-width", "50vw")]);
    assert_eq!(
        value(&set, "height")?,
        &LoweredValue::Length(Length::Expr(LengthExpr::Sum(LengthSum {
            vh: 100.0,
            ..LengthSum::default()
        })))
    );
    assert_eq!(
        value(&set, "min-width")?,
        &LoweredValue::Length(Length::Expr(LengthExpr::Sum(LengthSum {
            vw: 50.0,
            ..LengthSum::default()
        })))
    );
    for (css, expected) in [
        ("auto", Length::Auto),
        ("min-content", Length::MinContent),
        ("max-content", Length::MaxContent),
        ("fit-content", Length::FitContent),
    ] {
        assert_eq!(value(&lower(&[("width", css)]), "width")?, &LoweredValue::Length(expected));
    }
    assert_eq!(
        value(&lower(&[("max-width", "none")]), "max-width")?,
        &LoweredValue::Length(Length::None)
    );
    Ok(())
}

#[test]
fn logical_size_properties_alias_physical_axes() -> TestResult {
    let set = lower(&[
        ("inline-size", "10px"),
        ("block-size", "20px"),
        ("min-inline-size", "1px"),
        ("max-block-size", "30px"),
    ]);
    assert_eq!(value(&set, "width")?, &px(10.0));
    assert_eq!(value(&set, "height")?, &px(20.0));
    assert_eq!(value(&set, "min-width")?, &px(1.0));
    assert_eq!(value(&set, "max-height")?, &px(30.0));
    Ok(())
}

#[test]
fn math_functions_fold_when_decidable_and_stay_trees_otherwise() -> TestResult {
    assert_eq!(value(&lower(&[("width", "min(10px, 20px)")]), "width")?, &px(10.0));
    assert_eq!(value(&lower(&[("width", "max(1rem, 10px)")]), "width")?, &px(16.0));
    assert_eq!(value(&lower(&[("width", "clamp(10px, 5px, 20px)")]), "width")?, &px(10.0));
    assert_eq!(value(&lower(&[("width", "clamp(10px, 50px, 20px)")]), "width")?, &px(20.0));
    assert_eq!(value(&lower(&[("width", "clamp(10px, 15px, 20px)")]), "width")?, &px(15.0));
    assert_eq!(value(&lower(&[("width", "min(30%, 50%)")]), "width")?, &sum(0.0, 30.0));

    // mixed units cannot be decided before layout
    let set = lower(&[("width", "min(100%, 20rem)")]);
    assert_eq!(
        value(&set, "width")?,
        &LoweredValue::Length(Length::Expr(LengthExpr::Min(vec![
            LengthExpr::Sum(LengthSum { percent: 100.0, ..LengthSum::default() }),
            LengthExpr::Sum(LengthSum { px: 320.0, ..LengthSum::default() }),
        ])))
    );
    // clamp(a, b, c) = max(a, min(b, c))
    let set = lower(&[("width", "clamp(1rem, 50%, 3rem)")]);
    let LoweredValue::Length(Length::Expr(LengthExpr::Max(items))) = value(&set, "width")? else {
        return Err("clamp is not a max tree".into());
    };
    assert_eq!(items.len(), 2);
    assert!(matches!(items[1], LengthExpr::Min(_)));
    // addition distributes over the tree: calc(min(50%, 20px) + 4px)
    let set = lower(&[("width", "calc(min(50%, 20px) + 4px)")]);
    assert_eq!(
        value(&set, "width")?,
        &LoweredValue::Length(Length::Expr(LengthExpr::Min(vec![
            LengthExpr::Sum(LengthSum { px: 4.0, percent: 50.0, ..LengthSum::default() }),
            LengthExpr::Sum(LengthSum { px: 24.0, ..LengthSum::default() }),
        ])))
    );
    Ok(())
}

#[test]
fn math_rejections_cover_type_errors_and_bounds() {
    let rejected = [
        ("calc(1px * 2px)", Reason::UnsupportedValue),
        ("calc(10px / 0)", Reason::InvalidValue),
        ("calc(10px + 5)", Reason::InvalidValue),
        ("calc(1px +)", Reason::InvalidValue),
        ("calc(1px 2px)", Reason::InvalidValue),
        ("calc(10px / 2px)", Reason::UnsupportedValue),
        ("calc(1px + min(1%, 2px) + min(3%, 4px))", Reason::UnsupportedValue),
        ("min()", Reason::InvalidValue),
        ("clamp(1px, 2px)", Reason::InvalidValue),
        ("min(1px, 2)", Reason::InvalidValue),
        ("calc(10px * 1e9)", Reason::LimitExceeded),
        ("20000000px", Reason::LimitExceeded),
        ("calc(infinity * 1px)", Reason::LimitExceeded),
        ("sin(1)", Reason::InvalidValue),
        ("5", Reason::InvalidValue),
        ("-5px", Reason::InvalidValue),
        ("10 px", Reason::InvalidValue),
        ("10furlongs", Reason::UnsupportedValue),
        ("stretch", Reason::UnsupportedValue),
        ("calc(", Reason::InvalidValue),
        ("calc(1px))", Reason::InvalidValue),
    ];
    for (css, reason) in rejected {
        let set = lower(&[("width", css)]);
        assert!(set.declarations.is_empty(), "{css}: {:?}", set.declarations);
        assert_eq!(set.diagnostics.len(), 1, "{css}");
        assert_eq!(set.diagnostics[0].reason, reason, "{css}: {}", set.diagnostics[0].detail);
        assert_eq!(set.diagnostics[0].value, css);
    }
}

#[test]
fn math_tree_depth_and_node_bounds() {
    let deep = "min(1%, 1px)".to_owned();
    let mut nested = deep;
    for _ in 0..6 {
        nested = format!("min(2%, max(3px, {nested}))");
    }
    let set = lower(&[("width", &nested)]);
    assert_eq!(set.diagnostics.len(), 1);
    assert_eq!(set.diagnostics[0].reason, Reason::LimitExceeded);
    let wide =
        format!("min({})", (0..40).map(|i| format!("{i}% + {i}px")).collect::<Vec<_>>().join(", "));
    let set = lower(&[("width", &wide)]);
    assert_eq!(set.diagnostics[0].reason, Reason::LimitExceeded);
}

#[test]
fn position_and_inset() -> TestResult {
    for word in ["static", "relative", "absolute", "fixed", "sticky"] {
        assert_eq!(value(&lower(&[("position", word)]), "position")?, &kw(word));
    }
    assert_eq!(value(&lower(&[("z-index", "auto")]), "z-index")?, &kw("auto"));
    assert_eq!(value(&lower(&[("z-index", "-3")]), "z-index")?, &LoweredValue::Integer(-3));
    assert_eq!(
        value(&lower(&[("z-index", "calc(2 * 5)")]), "z-index")?,
        &LoweredValue::Integer(10)
    );
    for css in ["1.5", "1000001", "10px"] {
        assert_eq!(lower(&[("z-index", css)]).diagnostics.len(), 1, "{css}");
    }
    Ok(())
}

#[test]
fn overflow_shorthand_axes_and_visibility() -> TestResult {
    let set =
        lower(&[("overflow", "hidden"), ("text-overflow", "ellipsis"), ("white-space", "nowrap")]);
    assert_eq!(value(&set, "overflow-x")?, &kw("hidden"));
    assert_eq!(value(&set, "overflow-y")?, &kw("hidden"));
    assert_eq!(value(&set, "text-overflow")?, &kw("ellipsis"));
    assert_eq!(value(&set, "white-space")?, &kw("nowrap"));
    let set = lower(&[("overflow", "clip auto")]);
    assert_eq!(value(&set, "overflow-x")?, &kw("clip"));
    assert_eq!(value(&set, "overflow-y")?, &kw("scroll"));
    assert_eq!(value(&lower(&[("overflow-y", "visible")]), "overflow-y")?, &kw("visible"));
    assert_eq!(value(&lower(&[("visibility", "hidden")]), "visibility")?, &kw("hidden"));
    for (property, css) in [
        ("overflow", "overlay"),
        ("overflow", "a b c"),
        ("visibility", "collapse"),
        ("text-overflow", "\"..\""),
    ] {
        assert_eq!(lower(&[(property, css)]).diagnostics.len(), 1, "{property}: {css}");
    }
    Ok(())
}

#[test]
fn gap_shorthand_and_longhands() -> TestResult {
    let set = lower(&[("gap", "calc(var(--spacing) * 2) 10px")]);
    assert_eq!(value(&set, "row-gap")?, &px(8.0));
    assert_eq!(value(&set, "column-gap")?, &px(10.0));
    let set = lower(&[("column-gap", "normal"), ("row-gap", "25%")]);
    assert_eq!(value(&set, "column-gap")?, &px(0.0));
    assert_eq!(value(&set, "row-gap")?, &sum(0.0, 25.0));
    assert_eq!(lower(&[("gap", "-1px")]).diagnostics.len(), 1);
    assert_eq!(lower(&[("gap", "1px 2px 3px")]).diagnostics.len(), 1);
    Ok(())
}

#[test]
fn box_sizing_container_and_transition_markers() -> TestResult {
    let set = lower(&[
        ("box-sizing", "border-box"),
        ("container-type", "inline-size"),
        ("transition-property", "none"),
    ]);
    assert!(set.diagnostics.is_empty(), "{:?}", set.diagnostics);
    assert_eq!(value(&set, "box-sizing")?, &kw("border-box"));
    assert_eq!(value(&set, "container-type")?, &kw("inline-size"));
    assert_eq!(value(&set, "transition-property")?, &kw("none"));
    assert_eq!(
        value(&lower(&[("container-name", "sidebar")]), "container-name")?,
        &text("sidebar")
    );
    let motion = lower(&[("transition-property", "opacity")]);
    assert!(motion.diagnostics.is_empty(), "{:?}", motion.diagnostics);
    assert_eq!(value(&motion, "transition-property")?, &text("opacity"));
    for (property, css) in [("box-sizing", "padding-box"), ("container-type", "style")] {
        assert_eq!(lower(&[(property, css)]).diagnostics.len(), 1, "{property}: {css}");
    }
    Ok(())
}

#[test]
fn cascade_metadata_is_carried_through_shorthand_expansion() {
    let mut program = record(7, &[("padding", "calc(var(--spacing) * 4)")]);
    program.declarations[0].important = true;
    program.declarations[0].rule_order = 42;
    program.declarations[0].specificity = [1, 2, 3];
    let set = lower_programs(&[&program], None);
    assert_eq!(set.declarations.len(), 4);
    for declaration in &set.declarations {
        assert_eq!(declaration.program_id, 7);
        assert!(declaration.important);
        assert_eq!(declaration.css_layer, "utilities");
        assert_eq!(declaration.specificity, [1, 2, 3]);
        assert_eq!(declaration.rule_order, 42);
    }
    let orders: Vec<_> = set.declarations.iter().map(|d| d.order).collect();
    assert_eq!(orders, [0, 1, 2, 3]);
}

#[test]
fn line_height_units_lower_to_one_row_each() -> TestResult {
    for (css, rows) in
        [("2lh", "32px"), ("1rlh", "1rem"), ("calc(100% - 3lh)", "calc(100% - 3rem)")]
    {
        let set = lower(&[("height", css)]);
        assert!(set.diagnostics.is_empty(), "{css}: {:?}", set.diagnostics);
        assert_eq!(value(&set, "height")?, value(&lower(&[("height", rows)]), "height")?, "{css}");
    }
    assert_eq!(value(&lower(&[("justify-content", "normal")]), "justify-content")?, &kw("stretch"));
    Ok(())
}

#[test]
fn grid_names_areas_and_auto_repeat_lower() -> TestResult {
    let set = lower(&[("grid-template-columns", "[edge] repeat(auto-fill, [col] 100px) [end]")]);
    assert_eq!(
        value(&set, "grid-template-columns")?,
        &text("[edge] repeat(auto-fill, [col] 100px) [end]")
    );
    let set = lower(&[("grid-template-areas", "'head head' 'side .'")]);
    assert_eq!(value(&set, "grid-template-areas")?, &text("\"head head\" \"side .\""));
    let set = lower(&[("grid-area", "main")]);
    for key in ["grid-row-start", "grid-column-start", "grid-row-end", "grid-column-end"] {
        assert_eq!(value(&set, key)?, &text("main"), "{key}");
    }
    let set = lower(&[("grid-column", "col 2 / span 2 col")]);
    assert_eq!(value(&set, "grid-column-start")?, &text("col 2"));
    assert_eq!(value(&set, "grid-column-end")?, &text("span 2 col"));
    let set = lower(&[("grid-template", "[top] 'head head' 32px 'side .' [end] / 64px 1fr")]);
    assert_eq!(value(&set, "grid-template-rows")?, &text("[top] 32px auto [end]"));
    assert_eq!(value(&set, "grid-template-columns")?, &text("64px 1fr"));
    assert_eq!(value(&set, "grid-template-areas")?, &text("\"head head\" \"side .\""));
    let set = lower(&[("grid-template", "32px 1fr / fit-content(64px) 10vw")]);
    assert_eq!(value(&set, "grid-template-rows")?, &text("32px 1fr"));
    assert_eq!(value(&set, "grid-template-columns")?, &text("fit-content(64px) 10vw"));
    assert_eq!(value(&set, "grid-template-areas")?, &text("none"));
    for areas in ["'a b' 'b a'", "'a' 'a a'"] {
        assert_eq!(lower(&[("grid-template-areas", areas)]).diagnostics.len(), 1, "{areas}");
    }
    Ok(())
}

#[test]
fn safe_alignment_and_first_baseline_lower_and_last_baseline_is_named() -> TestResult {
    for (property, css, lowered) in [
        ("justify-content", "safe center", "safe center"),
        ("align-items", "safe flex-end", "safe end"),
        ("align-self", "safe start", "start"),
        ("justify-items", "unsafe center", "center"),
        ("align-items", "first baseline", "baseline"),
    ] {
        assert_eq!(value(&lower(&[(property, css)]), property)?, &kw(lowered), "{property}: {css}");
    }
    let set = lower(&[("place-items", "safe center end")]);
    assert_eq!(value(&set, "align-items")?, &kw("safe center"));
    assert_eq!(value(&set, "justify-items")?, &kw("end"));
    let set = lower(&[("align-items", "last baseline")]);
    assert!(set.diagnostics[0].detail.contains("last baseline"), "{:?}", set.diagnostics);
    Ok(())
}

#[test]
fn vmin_and_vmax_take_the_smaller_and_the_larger_side() -> TestResult {
    for (css, same) in [
        ("10vmin", "min(10vw, 10vh)"),
        ("10vmax", "max(10vw, 10vh)"),
        ("calc(100vmin - 1rem)", "min(100vw - 1rem, 100vh - 1rem)"),
    ] {
        let set = lower(&[("width", css)]);
        assert!(set.diagnostics.is_empty(), "{css}: {:?}", set.diagnostics);
        assert_eq!(value(&set, "width")?, value(&lower(&[("width", same)]), "width")?, "{css}");
    }
    Ok(())
}
