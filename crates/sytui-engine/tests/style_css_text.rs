//! Typography lowering plus variable resolution, diagnostics and bounds.
#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod style_css_common;

use style_css_common::{TestResult, keys, lower, px, record, value};
use sytui_engine::style_css::{
    Length, LengthExpr, LengthSum, LoweredValue, Reason, lower_programs,
};

fn kw(word: &'static str) -> LoweredValue {
    LoweredValue::Keyword(word)
}

fn em(value: f64) -> LoweredValue {
    LoweredValue::Length(Length::Expr(LengthExpr::Sum(LengthSum {
        em: value,
        ..LengthSum::default()
    })))
}

#[test]
fn text_wrap_and_whitespace_keywords() -> TestResult {
    // fixtures: `text-wrap: wrap` (08), `white-space: nowrap` (09)
    for word in ["wrap", "nowrap", "balance", "pretty"] {
        let set = lower(&[("text-wrap", word)]);
        assert_eq!(
            value(&set, "text-wrap")?,
            &kw(match word {
                "wrap" => "wrap",
                "nowrap" => "nowrap",
                "balance" => "balance",
                _ => "pretty",
            })
        );
    }
    for word in ["normal", "nowrap", "pre", "pre-wrap", "pre-line", "break-spaces"] {
        assert!(lower(&[("white-space", word)]).diagnostics.is_empty(), "{word}");
    }
    let set = lower(&[
        ("overflow-wrap", "anywhere"),
        ("word-wrap", "break-word"),
        ("word-break", "keep-all"),
    ]);
    assert_eq!(value(&set, "overflow-wrap")?, &kw("break-word")); // later declaration wins in `value`
    assert_eq!(set.declarations.iter().filter(|d| d.key == "overflow-wrap").count(), 2);
    assert_eq!(value(&set, "word-break")?, &kw("keep-all"));
    for (property, css) in [
        ("text-wrap", "stable"),
        ("white-space", "wrap"),
        ("overflow-wrap", "break-all"),
        ("word-break", "break-word"),
    ] {
        let set = lower(&[(property, css)]);
        assert_eq!(set.diagnostics.len(), 1, "{property}: {css}");
        assert_eq!(set.diagnostics[0].reason, Reason::UnsupportedValue);
    }
    Ok(())
}

#[test]
fn font_properties_use_theme_variables() -> TestResult {
    // text-sm: font-size var(--text-sm); line-height var(--tw-leading, var(--text-sm--line-height))
    let set = lower(&[
        ("font-size", "var(--text-sm)"),
        ("line-height", "var(--tw-leading, var(--text-sm--line-height))"),
    ]);
    assert_eq!(set.diagnostics, []);
    assert_eq!(value(&set, "font-size")?, &px(14.0));
    let LoweredValue::Number(ratio) = value(&set, "line-height")? else {
        return Err("line-height is not a number".into());
    };
    assert!((ratio - 1.25 / 0.875).abs() < 1e-12);

    let set = lower(&[
        ("--tw-leading", "calc(var(--spacing) * 6)"),
        ("line-height", "var(--tw-leading, 1)"),
    ]);
    assert_eq!(value(&set, "line-height")?, &px(24.0));
    assert_eq!(value(&lower(&[("line-height", "150%")]), "line-height")?, &em(1.5));
    assert_eq!(value(&lower(&[("line-height", "normal")]), "line-height")?, &kw("normal"));
    assert_eq!(value(&lower(&[("line-height", "2")]), "line-height")?, &LoweredValue::Number(2.0));
    for css in ["-1", "-2px", "10%x"] {
        assert_eq!(lower(&[("line-height", css)]).diagnostics.len(), 1, "{css}");
    }

    assert_eq!(
        value(&lower(&[("font-weight", "600")]), "font-weight")?,
        &LoweredValue::Integer(600)
    );
    assert_eq!(
        value(&lower(&[("font-weight", "bold")]), "font-weight")?,
        &LoweredValue::Integer(700)
    );
    assert_eq!(
        value(&lower(&[("font-weight", "normal")]), "font-weight")?,
        &LoweredValue::Integer(400)
    );
    for css in ["0", "1001", "bolder", "600.5"] {
        assert_eq!(lower(&[("font-weight", css)]).diagnostics.len(), 1, "{css}");
    }
    assert_eq!(value(&lower(&[("font-style", "italic")]), "font-style")?, &kw("italic"));
    // tracking-tight: -0.025em stays font-relative
    assert_eq!(value(&lower(&[("letter-spacing", "-0.025em")]), "letter-spacing")?, &em(-0.025));
    assert_eq!(value(&lower(&[("letter-spacing", "normal")]), "letter-spacing")?, &px(0.0));
    assert_eq!(lower(&[("letter-spacing", "5%")]).diagnostics.len(), 1);
    assert_eq!(lower(&[("font-size", "-1px")]).diagnostics.len(), 1);
    assert_eq!(lower(&[("font-size", "large")]).diagnostics[0].reason, Reason::UnsupportedValue);
    Ok(())
}

#[test]
fn font_family_lists_are_canonical_and_bounded() -> TestResult {
    let set = lower(&[(
        "font-family",
        "ui-sans-serif, system-ui, 'Apple Color Emoji', Segoe  UI, sans-serif",
    )]);
    assert_eq!(
        value(&set, "font-family")?,
        &LoweredValue::Text(
            "ui-sans-serif, system-ui, \"Apple Color Emoji\", segoe ui, sans-serif".to_owned()
        )
    );
    for css in ["", "a,", "1px", "\"\""] {
        assert_eq!(lower(&[("font-family", css)]).diagnostics.len(), 1, "{css:?}");
    }
    let long = format!("\"{}\"", "x".repeat(600));
    assert_eq!(lower(&[("font-family", &long)]).diagnostics[0].reason, Reason::LimitExceeded);
    Ok(())
}

#[test]
fn alignment_decoration_and_transform() -> TestResult {
    for (css, expected) in [
        ("left", "start"),
        ("start", "start"),
        ("center", "center"),
        ("right", "end"),
        ("end", "end"),
    ] {
        assert_eq!(value(&lower(&[("text-align", css)]), "text-align")?, &kw(expected), "{css}");
    }
    assert_eq!(lower(&[("text-align", "justify")]).diagnostics.len(), 1);
    for (css, expected) in [
        ("none", "none"),
        ("underline", "underline"),
        ("line-through underline", "underline line-through"),
        ("overline underline line-through", "underline line-through overline"),
    ] {
        let set = lower(&[("text-decoration-line", css)]);
        assert_eq!(value(&set, "text-decoration")?, &kw(expected), "{css}");
    }
    for css in ["underline wavy", "red", "none underline", "blink"] {
        assert_eq!(lower(&[("text-decoration", css)]).diagnostics.len(), 1, "{css}");
    }
    for word in ["none", "uppercase", "lowercase", "capitalize"] {
        assert!(lower(&[("text-transform", word)]).diagnostics.is_empty(), "{word}");
    }
    assert_eq!(lower(&[("text-transform", "full-width")]).diagnostics.len(), 1);
    Ok(())
}

#[test]
fn translate_and_scale_lower_to_canonical_numbers() -> TestResult {
    let text = |word: &str| LoweredValue::Text(word.to_owned());
    assert_eq!(value(&lower(&[("translate", "8px 50%")]), "translate")?, &text("8 0 0 0 50 0"));
    assert_eq!(value(&lower(&[("translate", "2ch")]), "translate")?, &text("0 0 2 0 0 0"));
    assert_eq!(value(&lower(&[("translate", "none")]), "translate")?, &text("0 0 0 0 0 0"));
    assert_eq!(value(&lower(&[("scale", "105%")]), "scale")?, &text("1.05 1.05"));
    assert_eq!(value(&lower(&[("scale", "1 0.5")]), "scale")?, &text("1 0.5"));
    for (property, css) in [("translate", "1px 2px 3px"), ("scale", "wide")] {
        assert_eq!(lower(&[(property, css)]).diagnostics.len(), 1, "{property}: {css}");
    }
    Ok(())
}

#[test]
fn unsupported_properties_produce_complete_diagnostics() {
    for (property, css) in [
        ("cursor", "pointer"),
        ("transform", "translateX(1px)"),
        ("rotate", "45deg"),
        ("clip-path", "circle(50%)"),
        ("font-variant-numeric", "tabular-nums"),
        ("-webkit-font-smoothing", "antialiased"),
        ("background", "red"),
    ] {
        let set = lower(&[(property, css)]);
        assert!(set.declarations.is_empty(), "{property}");
        assert_eq!(set.diagnostics.len(), 1, "{property}");
        let d = &set.diagnostics[0];
        assert_eq!((d.property.as_str(), d.value.as_str()), (property, css));
        assert_eq!(d.reason, Reason::UnsupportedProperty);
        assert_eq!(d.reason.code(), "SYTUI_CSS_UNSUPPORTED_PROPERTY");
        assert!(d.detail.contains(property), "{}", d.detail);
        assert!(!d.remedy.is_empty());
        assert_eq!(d.program_id, 1);
    }
}

#[test]
fn css_wide_keywords_are_refused_not_silently_accepted() {
    for word in ["inherit", "initial", "unset", "revert", "revert-layer"] {
        let set = lower(&[("width", word)]);
        assert_eq!(set.diagnostics.len(), 1, "{word}");
        assert_eq!(set.diagnostics[0].reason, Reason::UnsupportedValue);
        assert!(set.diagnostics[0].detail.contains("CSS-wide"));
    }
}

#[test]
fn every_declaration_is_lowered_or_diagnosed_and_custom_properties_are_environment_only() {
    let set = lower(&[
        ("--my-var", "3px"),
        ("display", "flex"),
        ("cursor", "pointer"),
        ("width", "var(--missing)"),
        ("height", "var(--my-var)"),
    ]);
    assert_eq!(keys(&set), ["display", "height"]);
    let properties: Vec<_> = set.diagnostics.iter().map(|d| d.property.as_str()).collect();
    assert_eq!(properties, ["cursor", "width"]);
}

#[test]
fn variable_fallbacks_initial_and_empty_values() -> TestResult {
    // `initial` is the guaranteed-invalid value: var() takes its fallback
    let set = lower(&[("width", "var(--tw-gradient-stops, 5px)")]);
    assert_eq!(value(&set, "width")?, &px(5.0));
    // an explicit empty fallback is valid and vanishes
    let set = lower(&[("padding", "var(--nope,) 1px")]);
    assert_eq!(value(&set, "padding-left")?, &px(1.0));
    // nested fallback chain
    let set = lower(&[("width", "var(--a, var(--b, calc(var(--spacing) * 3)))")]);
    assert_eq!(value(&set, "width")?, &px(12.0));
    // declared custom properties may reference each other in any order
    let set = lower(&[
        ("width", "var(--outer)"),
        ("--outer", "calc(var(--inner) * 2)"),
        ("--inner", "5px"),
    ]);
    assert_eq!(value(&set, "width")?, &px(10.0));
    // a custom property whose own var() is unresolved is guaranteed-invalid: the fallback applies
    let set = lower(&[("--broken", "var(--also-missing)"), ("width", "var(--broken, 7px)")]);
    assert_eq!(value(&set, "width")?, &px(7.0));
    Ok(())
}

#[test]
fn unresolved_and_cyclic_variables_are_distinct_diagnostics() {
    let set = lower(&[("width", "var(--nope)")]);
    assert_eq!(set.diagnostics[0].reason, Reason::UnresolvedVariable);
    assert!(set.diagnostics[0].detail.contains("--nope"));
    let set = lower(&[("width", "var(--tw-gradient-stops)")]);
    assert_eq!(set.diagnostics[0].reason, Reason::UnresolvedVariable, "`initial` has no value");
    let set = lower(&[("width", "var(--a)"), ("--a", "var(--b)"), ("--b", "var(--a)")]);
    assert_eq!(set.diagnostics[0].reason, Reason::VariableCycle);
    let set = lower(&[("width", "var(--a)"), ("--a", "calc(var(--a) + 1px)")]);
    assert_eq!(set.diagnostics[0].reason, Reason::VariableCycle);
    // a cycle with a fallback resolves through the fallback, like CSS
    let set = lower(&[("width", "var(--a, 3px)"), ("--a", "var(--a)")]);
    assert!(set.diagnostics.is_empty(), "{:?}", set.diagnostics);
    for css in ["var()", "var(width)", "var(--a b)"] {
        assert_eq!(lower(&[("width", css)]).diagnostics[0].reason, Reason::InvalidValue, "{css}");
    }
}

#[test]
fn expansion_and_size_bounds() {
    // exponential var() expansion is refused by the token budget
    let mut declarations = vec![("--v0".to_owned(), "1px 1px 1px 1px 1px 1px 1px 1px".to_owned())];
    for i in 1..8 {
        let previous = format!("var(--v{})", i - 1);
        declarations.push((format!("--v{i}"), vec![previous; 8].join(" ")));
    }
    declarations.push(("margin".to_owned(), "var(--v7)".to_owned()));
    let borrowed: Vec<(&str, &str)> =
        declarations.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let set = lower(&borrowed);
    assert_eq!(set.diagnostics.len(), 1);
    assert_eq!(set.diagnostics[0].reason, Reason::LimitExceeded);

    let long = "1px ".repeat(3000);
    assert_eq!(lower(&[("margin", &long)]).diagnostics[0].reason, Reason::LimitExceeded);
    let nested = format!("{}1px{}", "calc(".repeat(40), ")".repeat(40));
    assert_eq!(lower(&[("width", &nested)]).diagnostics[0].reason, Reason::LimitExceeded);
    let deep_var = format!("{}1px{}", "var(--z, ".repeat(40), ")".repeat(40));
    assert_eq!(lower(&[("width", &deep_var)]).diagnostics[0].reason, Reason::LimitExceeded);
}

#[test]
fn lexical_errors_are_invalid_values() {
    for css in ["1px /* open", "1px }", "\"open", "10px #", "1px @x", "1px\\2"] {
        let set = lower(&[("width", css)]);
        assert_eq!(set.diagnostics.len(), 1, "{css}");
        assert_eq!(set.diagnostics[0].reason, Reason::InvalidValue, "{css}");
    }
    // comments are whitespace
    let set = lower(&[("width", "1/* c */px")]);
    assert_eq!(set.diagnostics.len(), 1, "a comment splits the dimension");
    assert_eq!(value(&lower(&[("width", "/* c */ 3px /* d */")]), "width"), Ok(&px(3.0)));
}

#[test]
fn external_theme_values_override_defaults_but_not_the_candidate_set() -> TestResult {
    let program = record(
        1,
        &[("padding-left", "var(--spacing)"), ("margin-left", "var(--local)"), ("--local", "9px")],
    );
    let theme = |name: &str| match name {
        "--spacing" => Some("0.5rem".to_owned()),
        "--local" => Some("1px".to_owned()),
        _ => None,
    };
    let set = lower_programs(&[&program], Some(&theme));
    assert_eq!(value(&set, "padding-left")?, &px(8.0), "live theme value replaces the default");
    assert_eq!(
        value(&set, "margin-left")?,
        &px(9.0),
        "the set's own declaration wins over the theme"
    );
    // late-bound theme variables with no default are resolved from the theme as well
    let program = record(1, &[("width", "var(--brand-width)")]);
    let theme = |name: &str| (name == "--brand-width").then(|| "12rem".to_owned());
    let set = lower_programs(&[&program], Some(&theme));
    assert_eq!(value(&set, "width")?, &px(192.0));
    // without the theme the same candidate set reports the missing variable
    let set = lower_programs(&[&program], None);
    assert_eq!(set.diagnostics[0].reason, Reason::UnresolvedVariable);
    Ok(())
}

#[test]
fn lowering_is_deterministic_and_ordered_by_program() -> TestResult {
    let first = record(10, &[("display", "flex"), ("width", "10px")]);
    let second = record(20, &[("display", "grid")]);
    let a = lower_programs(&[&first, &second], None);
    let b = lower_programs(&[&first, &second], None);
    assert_eq!(a, b);
    let ids: Vec<_> = a.declarations.iter().map(|d| (d.program_id, d.key)).collect();
    assert_eq!(ids, [(10, "display"), (10, "width"), (20, "display")]);
    assert_eq!(a.declarations[2].order, 0, "order restarts per program");
    Ok(())
}
