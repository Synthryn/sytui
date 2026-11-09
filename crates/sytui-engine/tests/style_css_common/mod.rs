//! Shared builders for the CSS lowering tests. Defaults are copied from the real
//! tailwindcss 4.3.5 fixtures (`packages/sytui/test/fixtures/tailwind-records`).
#![allow(dead_code, reason = "each test binary uses a subset of the helpers")]
use sytui_engine::style_css::{
    Color, Length, LengthExpr, LengthSum, LoweredSet, LoweredValue, Rgba,
    contract::{Condition, CustomPropertyDefault, Declaration, ProgramRecord, Source, Subject},
    lower_programs,
};

pub(crate) type TestResult = Result<(), Box<dyn std::error::Error>>;

pub(crate) const DEFAULTS: &[(&str, &str)] = &[
    ("--color-red-500", "oklch(63.7% 0.237 25.331)"),
    ("--color-blue-500", "oklch(62.3% 0.214 259.815)"),
    ("--spacing", "0.25rem"),
    ("--tw-gradient-position", "initial"),
    ("--tw-gradient-from", "#0000"),
    ("--tw-gradient-via", "#0000"),
    ("--tw-gradient-to", "#0000"),
    ("--tw-gradient-stops", "initial"),
    ("--tw-gradient-via-stops", "initial"),
    ("--tw-gradient-from-position", "0%"),
    ("--tw-gradient-via-position", "50%"),
    ("--tw-gradient-to-position", "100%"),
    ("--tw-shadow", "0 0 #0000"),
    ("--tw-shadow-color", "initial"),
    ("--tw-shadow-alpha", "100%"),
    ("--tw-inset-shadow", "0 0 #0000"),
    ("--tw-inset-shadow-color", "initial"),
    ("--tw-inset-shadow-alpha", "100%"),
    ("--tw-ring-color", "initial"),
    ("--tw-ring-shadow", "0 0 #0000"),
    ("--tw-inset-ring-color", "initial"),
    ("--tw-inset-ring-shadow", "0 0 #0000"),
    ("--tw-ring-inset", "initial"),
    ("--tw-ring-offset-width", "0px"),
    ("--tw-ring-offset-color", "#fff"),
    ("--tw-ring-offset-shadow", "0 0 #0000"),
    ("--tw-border-style", "solid"),
    ("--tw-leading", "initial"),
    ("--text-sm", "0.875rem"),
    ("--text-sm--line-height", "calc(1.25 / 0.875)"),
];

pub(crate) fn record<'a>(id: u32, declarations: &[(&'a str, &'a str)]) -> ProgramRecord<'a> {
    ProgramRecord {
        program_id: id,
        origin: "class",
        candidate: "test",
        declarations: declarations
            .iter()
            .enumerate()
            .map(|(order, (property, value))| Declaration {
                property,
                value,
                important: false,
                css_layer: "utilities",
                specificity: [0, 1, 0],
                rule_order: 4 + u32::try_from(order).unwrap_or(0),
            })
            .collect(),
        conditions: Condition::And(Vec::new()),
        subject: Subject::Own,
        filter: Condition::And(Vec::new()),
        custom_property_defaults: DEFAULTS
            .iter()
            .map(|(name, value)| CustomPropertyDefault { name, value, inherits: false })
            .collect(),
        source: Source { compiler: "tailwindcss@4.3.5", stylesheet: "test", selector: ".test" },
    }
}

pub(crate) fn lower(declarations: &[(&str, &str)]) -> LoweredSet {
    let program = record(1, declarations);
    lower_programs(&[&program], None)
}

pub(crate) fn value<'a>(set: &'a LoweredSet, key: &str) -> Result<&'a LoweredValue, String> {
    set.declarations
        .iter()
        .rev()
        .find(|declaration| declaration.key == key)
        .map(|declaration| &declaration.value)
        .ok_or_else(|| format!("no `{key}` in {set:?}"))
}

pub(crate) fn keys(set: &LoweredSet) -> Vec<&'static str> {
    set.declarations.iter().map(|declaration| declaration.key).collect()
}

pub(crate) fn sum(px: f64, percent: f64) -> LoweredValue {
    LoweredValue::Length(Length::Expr(LengthExpr::Sum(LengthSum {
        px,
        percent,
        ..LengthSum::default()
    })))
}

pub(crate) fn px(px: f64) -> LoweredValue {
    sum(px, 0.0)
}

pub(crate) fn rgba(color: &LoweredValue) -> Result<Rgba, String> {
    match color {
        LoweredValue::Color(Color::Rgba(rgba)) => Ok(*rgba),
        other => Err(format!("not an rgba colour: {other:?}")),
    }
}

pub(crate) fn assert_close(actual: Rgba, expected: [u8; 4], tolerance: u8) {
    let got = [actual.r, actual.g, actual.b, actual.a];
    for (a, e) in got.iter().zip(expected) {
        assert!(a.abs_diff(e) <= tolerance, "{got:?} vs {expected:?} (tolerance {tolerance})");
    }
}

/// One lowered colour from `color: <css>`.
pub(crate) fn color(css: &str) -> Result<Rgba, String> {
    let set = lower(&[("color", css)]);
    if let Some(diagnostic) = set.diagnostics.first() {
        return Err(format!("{diagnostic:?}"));
    }
    rgba(value(&set, "color")?)
}
