#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    CompiledStyleValue, LayoutLength, MAX_STYLE_VALUE_SLOTS, STYLE_UTILITY_INVENTORY, StyleLength,
    StyleTokenReference, StyleValue, StyleValueCompileErrorKind, StyleValueCompiler,
    StyleValueSlotExpression, canonical_style_catalog, compile_style_source, compile_style_utility,
    parse_utility_token, tokenize_utility_list,
};

fn catalog() -> &'static sytui_engine::StyleCatalog {
    canonical_style_catalog().expect("canonical catalog")
}

fn token(source: &str) -> sytui_engine::UtilityToken {
    parse_utility_token(source).expect("utility token")
}

fn inventory_sample(pattern: &str) -> String {
    for (placeholder, value) in
        [("<length>", "1"), ("<cells>", "1"), ("<percent>", "50"), ("<color>", "red")]
    {
        if pattern.contains(placeholder) {
            return pattern.replace(placeholder, value);
        }
    }
    pattern.to_owned()
}

fn variant_sample(pattern: &str) -> String {
    pattern
        .replace("<attribute>", "checked")
        .replace("<condition>", "compact")
        .replace("<container-condition>", "sm")
        .replace("<key>", "state")
        .replace("<selector>", r"\[.item\]")
        .replace("<value>", "open")
}

// Generated from `spec/tailwind-terminal-mapping.json`, excluding compound
// registration roots that are not runtime variant inputs.
const MAPPED_UNSUPPORTED_CANONICAL_VARIANTS: &[&str] = &[
    "@",
    "@container-size",
    "@max",
    "@min",
    "*",
    "**",
    "after",
    "any-pointer-coarse",
    "any-pointer-fine",
    "any-pointer-none",
    "aria",
    "aria-busy",
    "aria-checked",
    "aria-disabled",
    "aria-expanded",
    "aria-hidden",
    "aria-pressed",
    "aria-readonly",
    "aria-required",
    "aria-selected",
    "autofill",
    "backdrop",
    "before",
    "contrast-less",
    "contrast-more",
    "dark",
    "data",
    "default",
    "details-content",
    "empty",
    "enabled",
    "even",
    "file",
    "first",
    "first-letter",
    "first-line",
    "first-of-type",
    "forced-colors",
    "group",
    "has",
    "in",
    "in-range",
    "indeterminate",
    "inert",
    "invalid",
    "inverted-colors",
    "landscape",
    "last",
    "last-of-type",
    "ltr",
    "marker",
    "max",
    "min",
    "noscript",
    "nth",
    "nth-last",
    "nth-last-of-type",
    "nth-of-type",
    "odd",
    "only",
    "only-of-type",
    "open",
    "optional",
    "orientation",
    "out-of-range",
    "peer",
    "placeholder",
    "placeholder-shown",
    "pointer-coarse",
    "pointer-fine",
    "pointer-none",
    "portrait",
    "prefers-color-scheme",
    "prefers-contrast",
    "prefers-reduced-motion",
    "print",
    "read-only",
    "required",
    "rtl",
    "scripting",
    "selection",
    "starting",
    "supports",
    "target",
    "user-invalid",
    "user-valid",
    "valid",
    "visited",
];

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
fn every_canonical_utility_contract_has_a_matching_compiler_property() {
    for contract in STYLE_UTILITY_INVENTORY {
        let source = inventory_sample(contract.utility());
        let expected_properties = contract
            .properties()
            .iter()
            .map(|property| {
                catalog()
                    .get_by_name(sytui_engine::STYLE_CORE_NAMESPACE, property)
                    .expect("catalog property")
                    .id()
            })
            .collect::<Vec<_>>();
        if expected_properties.len() > 1 {
            let result = compile_style_source(catalog(), &source).expect("compound utility");
            assert_eq!(
                result
                    .declarations()
                    .iter()
                    .map(|declaration| declaration.property())
                    .collect::<Vec<_>>(),
                expected_properties,
                "{} emitted the wrong property set",
                contract.utility()
            );
        } else {
            let result = compile_style_utility(catalog(), &token(&source));
            assert!(result.is_ok(), "{} rejected", contract.utility());
            let declaration = result.expect("canonical utility");
            assert_eq!(declaration.property(), expected_properties[0], "{}", contract.utility());
        }
    }
}

#[test]
fn compound_border_contracts_encode_both_physical_edges() {
    for (utility, expected) in [
        ("border-x-4", ["border-left-width", "border-right-width"].as_slice()),
        ("border-y-8", ["border-top-width", "border-bottom-width"].as_slice()),
    ] {
        let contract = catalog()
            .utility_contracts()
            .iter()
            .find(|contract| contract.utility() == utility)
            .expect("compound utility contract");
        assert_eq!(contract.properties(), expected, "{utility}");
        let source = compile_style_source(catalog(), utility).expect("compound utility source");
        assert_eq!(
            source
                .declarations()
                .iter()
                .map(|declaration| catalog().get(declaration.property()).expect("property").name())
                .collect::<Vec<_>>(),
            expected,
            "{utility} emitted the wrong property set"
        );
    }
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
fn variants_use_catalog_admission_for_data_viewport_and_rejected_conditions() {
    let viewport = compile_style_utility(catalog(), &token("@compact:bg-red"))
        .expect("named viewport condition");
    assert_eq!(viewport.provenance().prefixes().len(), 1);

    let data = compile_style_utility(catalog(), &token(r"data-\[state\=open\]:bg-red"))
        .expect("data condition");
    assert_eq!(data.provenance().prefixes().len(), 1);

    for source in ["@container:bg-red", "@container-sm:bg-red"] {
        let error =
            compile_style_utility(catalog(), &token(source)).expect_err("unsupported condition");
        assert_eq!(error.kind(), StyleValueCompileErrorKind::InvalidVariant, "{source}");
    }
    assert!(compile_style_utility(catalog(), &token("group-hover:bg-red")).is_ok());
}

#[test]
fn mapped_unsupported_variants_use_the_stable_property_diagnostic() {
    for contract in catalog().variant_contracts().iter().filter(|contract| !contract.is_supported())
    {
        let source = format!("{}:bg-red", variant_sample(contract.prefix()));
        let error = match compile_style_utility(catalog(), &token(&source)) {
            Ok(_) => panic!("mapped unsupported variant unexpectedly compiled: {source}"),
            Err(error) => error,
        };
        assert_eq!(
            error.kind(),
            StyleValueCompileErrorKind::UnsupportedProperty,
            "{}",
            contract.prefix()
        );
        assert_eq!(error.code(), "SYTUI_STYLE_UNSUPPORTED_PROPERTY", "{source}");
    }
}

#[test]
fn final_mapping_unsupported_variants_use_the_stable_property_diagnostic() {
    for name in MAPPED_UNSUPPORTED_CANONICAL_VARIANTS {
        let source = format!("{name}:bg-red");
        let error = compile_style_utility(catalog(), &token(&source))
            .expect_err("mapped unsupported variant unexpectedly compiled");
        assert_eq!(error.kind(), StyleValueCompileErrorKind::UnsupportedProperty, "{source}");
        assert_eq!(error.code(), "SYTUI_STYLE_UNSUPPORTED_PROPERTY", "{source}");
    }
}

#[test]
fn noncanonical_variant_syntax_remains_invalid() {
    for source in [
        "1:bg-red",
        "11:bg-red",
        "@container:bg-red",
        "unknown:bg-red",
        "first-letter-extra:bg-red",
        "not:bg-red",
        "not-unknown:bg-red",
        "placeholder-red:bg-red",
    ] {
        let error = compile_style_utility(catalog(), &token(source))
            .expect_err("noncanonical variant must remain invalid");
        assert_eq!(error.kind(), StyleValueCompileErrorKind::InvalidVariant, "{source}");
        assert_eq!(error.code(), "SYTUI_STYLE_INVALID_VARIANT", "{source}");
    }
}

#[test]
fn concrete_not_variants_are_well_formed_but_runtime_unsupported() {
    let error = compile_style_utility(catalog(), &token("not-hover:bg-red"))
        .expect_err("compound not variant unexpectedly compiled");
    assert_eq!(error.kind(), StyleValueCompileErrorKind::UnsupportedProperty);
    assert_eq!(error.code(), "SYTUI_STYLE_UNSUPPORTED_PROPERTY");
}

#[test]
fn custom_property_names_share_one_bounded_var_grammar() {
    let direct = compile_style_utility(catalog(), &token("w-(--panel-width)"))
        .expect("direct custom property");
    assert_eq!(direct.value().slot().expect("slot").expression().name(), "--panel-width");

    for source in ["w-(--)", "w-[var(--)]", "w-[var(foo)]", "w-[var(--bad:name)]"] {
        let error = compile_style_utility(catalog(), &token(source)).expect_err("invalid variable");
        assert_eq!(error.kind(), StyleValueCompileErrorKind::InvalidVariable, "{source}");
    }

    let theme = compile_style_utility(catalog(), &token("w-[theme(--)]"))
        .expect("theme token keeps its general grammar");
    assert_eq!(theme.value().slot().expect("slot").expression().name(), "--");
}

#[test]
fn alpha_decimal_bounds_are_checked_before_channel_rounding() {
    for source in ["bg-[rgba(1,2,3,-0.001)]", "bg-[rgba(1,2,3,1.001)]"] {
        let error = compile_style_utility(catalog(), &token(source)).expect_err("alpha bounds");
        assert_eq!(error.kind(), StyleValueCompileErrorKind::InvalidValue, "{source}");
    }
    let rounded =
        compile_style_utility(catalog(), &token("bg-[rgba(1,2,3,0.001)]")).expect("in-range alpha");
    assert_eq!(
        rounded.value().static_value(),
        Some(&StyleValue::Color(sytui_engine::PaintColor::rgba(1, 2, 3, 0)))
    );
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

#[test]
fn unsupported_visibility_and_display_fail_before_variant_evaluation() {
    for source in
        ["md:block", "md:visible", "md:absolute", "md:[display:grid]", "md:[visibility:hidden]"]
    {
        let error = compile_style_utility(catalog(), &token(source)).expect_err("unsupported");
        assert_eq!(error.kind(), StyleValueCompileErrorKind::UnsupportedProperty, "{source}");
    }

    let position = compile_style_utility(catalog(), &token("md:[position:absolute]"))
        .expect("retained position semantics");
    assert_eq!(position.property().get(), 31);
}

#[test]
fn invalid_prefixes_win_before_unsupported_layout_bodies() {
    for source in ["unknown:block", "unknown:visible", "unknown:absolute", "unknown:[display:grid]"]
    {
        let error = compile_style_utility(catalog(), &token(source)).expect_err("invalid prefix");
        assert_eq!(error.kind(), StyleValueCompileErrorKind::InvalidVariant, "{source}");
    }
}
