#![expect(
    clippy::expect_used,
    clippy::panic,
    reason = "Contract fixture failures should identify the invalid equivalence setup."
)]

use sytui_engine::{CompiledStyleValue, StyleValue, canonical_style_catalog, compile_style_source};

fn canonical_values(source: &str) -> Vec<(u32, StyleValue)> {
    let catalog = canonical_style_catalog().expect("catalog");
    let compilation = compile_style_source(catalog, source).expect("style source");
    let mut values = compilation
        .declarations()
        .iter()
        .map(|declaration| {
            let value = match declaration.value() {
                CompiledStyleValue::Static(value) => value.clone(),
                CompiledStyleValue::Length(_) | CompiledStyleValue::Slot(_) => {
                    panic!("equivalence fixture must contain static values")
                }
            };
            (declaration.property().get(), value)
        })
        .collect::<Vec<_>>();
    values.sort_by_key(|(property, _)| *property);
    values
}

#[test]
fn typed_inline_builder_source_matches_utility_values() {
    let inline = "[background-color:surface] [color:text] [direction:row] [gap:2c] [width:20c]";
    let utilities = "bg-surface fg-text row gap-2 w-20";

    assert_eq!(canonical_values(inline), canonical_values(utilities));
}
