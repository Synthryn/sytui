#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    CompiledStyleValue, LayoutLength, MAX_STYLE_VALUE_SLOTS, StyleLength, StyleTokenReference,
    StyleValue, StyleValueCompileErrorKind, StyleValueCompiler, StyleValueSlotExpression,
    canonical_style_catalog, compile_style_source, compile_style_utility, parse_utility_token,
    tokenize_utility_list,
};

fn catalog() -> &'static sytui_engine::StyleCatalog {
    canonical_style_catalog().expect("canonical catalog")
}

fn token(source: &str) -> sytui_engine::UtilityToken {
    parse_utility_token(source).expect("utility token")
}

#[test]
fn static_namespaces_compile_to_catalog_typed_values() {
    let direction = compile_style_utility(catalog(), &token("row")).expect("direction");
    assert_eq!(direction.value().static_value(), Some(&StyleValue::enum_member("row")));

    let width = compile_style_utility(catalog(), &token("w-4")).expect("width");
    assert_eq!(width.value().static_value(), Some(&StyleValue::Length(LayoutLength::fixed(4))));

    let opacity = compile_style_utility(catalog(), &token("opacity-50")).expect("opacity");
    assert_eq!(opacity.value().static_value(), Some(&StyleValue::fixed_point(500, 3)));

    let opacity_percent =
        compile_style_utility(catalog(), &token("opacity-[50%]")).expect("opacity percentage");
    assert_eq!(opacity_percent.value().static_value(), Some(&StyleValue::fixed_point(500, 3)));
}

#[test]
fn arbitrary_lengths_and_colors_use_canonical_representations() {
    let percent = compile_style_utility(catalog(), &token("p-[12.5%]")).expect("percentage");
    assert_eq!(
        percent.value().static_value(),
        Some(&StyleValue::Length(LayoutLength::percent(1_250)))
    );

    let viewport = compile_style_utility(catalog(), &token("w-[12vw]")).expect("viewport");
    assert_eq!(viewport.value().style_length(), Some(&StyleLength::viewport_width(1_200)));

    let color = compile_style_utility(catalog(), &token("bg-[#0a141e80]")).expect("color");
    assert_eq!(
        color.value().static_value(),
        Some(&StyleValue::Color(sytui_engine::PaintColor::rgba(10, 20, 30, 128)))
    );
}

#[test]
fn ambiguous_ring_namespace_uses_the_value_type() {
    let width = compile_style_utility(catalog(), &token("ring-2")).expect("ring width");
    assert_eq!(width.value().static_value(), Some(&StyleValue::Length(LayoutLength::fixed(2))));

    let color = compile_style_utility(catalog(), &token("ring-red")).expect("ring color");
    assert_eq!(
        color.value().static_value(),
        Some(&StyleValue::Color(sytui_engine::PaintColor::rgb(128, 0, 0)))
    );
}

#[test]
fn arbitrary_properties_are_checked_against_the_catalog() {
    let overflow = compile_style_utility(catalog(), &token("[overflow:hidden]")).expect("overflow");
    assert_eq!(overflow.value().static_value(), Some(&StyleValue::enum_member("hidden")));

    let list = compile_style_utility(catalog(), &token("[grid-template-columns:repeat(2,1fr)]"))
        .expect("grid list");
    assert_eq!(list.value().static_value(), Some(&StyleValue::text("repeat(2,1fr)")));

    let unknown = compile_style_utility(catalog(), &token("[not-a-property:1]"))
        .expect_err("unknown property");
    assert_eq!(unknown.kind(), StyleValueCompileErrorKind::UnknownProperty);
}

#[test]
fn variables_and_functions_allocate_typed_slots_without_string_reassembly() {
    let variable =
        compile_style_utility(catalog(), &token("w-(--panel-width)")).expect("variable slot");
    let slot = variable.value().slot().expect("length slot");
    assert_eq!(slot.index(), 0);
    assert_eq!(slot.kind(), sytui_engine::StyleValueKind::Length);
    assert_eq!(
        slot.expression(),
        &StyleValueSlotExpression::Variable(
            StyleTokenReference::named("--panel-width").expect("token reference")
        )
    );

    let function =
        compile_style_utility(catalog(), &token("w-[calc(100%-2c)]")).expect("function slot");
    let slot = function.value().slot().expect("function slot");
    assert_eq!(slot.index(), 0);
    assert_eq!(slot.expression().name(), "calc");
    assert_eq!(slot.expression().arguments(), &["100%-2c".to_owned()]);
}

#[test]
fn slots_are_bounded_and_list_compilation_is_transactional() {
    let source = (0..=MAX_STYLE_VALUE_SLOTS)
        .map(|index| format!("w-(--size{index})"))
        .collect::<Vec<_>>()
        .join(" ");
    let mut compiler = StyleValueCompiler::new(catalog());
    let error = compiler.compile_source(&source).expect_err("slot limit");
    assert_eq!(error.kind(), StyleValueCompileErrorKind::LimitExceeded);
    assert!(compiler.slots().is_empty());

    let parsed = tokenize_utility_list("w-1 h-2").expect("list");
    let result = compile_style_source(catalog(), parsed.as_str()).expect("source compilation");
    assert_eq!(result.len(), 2);
    assert_eq!(result.slots().len(), 0);
}

#[test]
fn malformed_values_retain_token_provenance() {
    let error = compile_style_utility(catalog(), &token("w-[999999999999999999999c]"))
        .expect_err("oversized width");
    assert_eq!(error.kind(), StyleValueCompileErrorKind::InvalidValue);
    assert_eq!(error.span(), token("w-[999999999999999999999c]").body_span());
    assert!(error.to_string().contains("bytes"));
}

#[test]
fn context_only_and_unsupported_properties_fail_closed() {
    let context_only =
        compile_style_utility(catalog(), &token("[hover:true]")).expect_err("context property");
    assert_eq!(context_only.kind(), StyleValueCompileErrorKind::ContextOnlyProperty);

    let unsupported =
        compile_style_utility(catalog(), &token("[font-size:12]")).expect_err("unsupported");
    assert_eq!(unsupported.kind(), StyleValueCompileErrorKind::UnsupportedProperty);

    let _ = CompiledStyleValue::Static(StyleValue::Boolean(true));
}
