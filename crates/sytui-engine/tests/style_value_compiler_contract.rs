#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    ByteSpan, CompiledStyleValue, LayoutLength, MAX_CLASS_NAME_LENGTH,
    MAX_STYLE_VALUE_FUNCTION_DEPTH, MAX_STYLE_VALUE_SLOTS, STYLE_CORE_NAMESPACE,
    STYLE_UTILITY_INVENTORY, StyleLength, StylePropertyId, StyleTokenReference, StyleValue,
    StyleValueCompileErrorKind, StyleValueCompiler, StyleValueSlotExpression,
    canonical_style_catalog, compile_style_source, compile_style_utility, parse_utility_token,
    tokenize_utility_list,
};

fn catalog() -> &'static sytui_engine::StyleCatalog {
    canonical_style_catalog().expect("canonical catalog")
}

fn token(source: &str) -> sytui_engine::UtilityToken {
    parse_utility_token(source).expect("utility token")
}

fn property(name: &str) -> StylePropertyId {
    catalog().get_by_name(STYLE_CORE_NAMESPACE, name).expect("catalog property").id()
}

fn inventory_sample(pattern: &str) -> String {
    for (placeholder, value) in [
        ("<length>", "1"),
        ("<integer>", "1"),
        ("<cells>", "1"),
        ("<percent>", "50"),
        ("<color>", "red"),
        ("<angle>", "45"),
    ] {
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

// Mirrors `packages/sytui/test/fixtures/tailwind/variants.json`, excluding compound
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
fn direct_property_values_preserve_canonical_types() {
    let mut compiler = StyleValueCompiler::new(catalog());
    for (name, raw, utility, expected) in [
        ("width", "12.5%", "w-[12.5%]", StyleValue::Length(LayoutLength::percent(1_250))),
        (
            "color",
            "#0a141e80",
            "fg-[#0a141e80]",
            StyleValue::Color(sytui_engine::PaintColor::rgba(10, 20, 30, 128)),
        ),
    ] {
        let span = ByteSpan::new(40, 40 + raw.len()).expect("source span");
        let direct = compiler.compile_property_value(property(name), raw, span).expect("value");
        assert_eq!(direct.static_value(), Some(&expected));
        let utility = compile_style_utility(catalog(), &token(utility)).expect("utility");
        assert_eq!(utility.value().static_value(), Some(&expected));
    }
    let viewport = compiler
        .compile_property_value(property("width"), "12vw", ByteSpan::new(90, 94).expect("span"))
        .expect("viewport length");
    assert_eq!(viewport.style_length(), Some(&StyleLength::viewport_width(1_200)));
}

#[test]
fn direct_property_refusals_preserve_caller_source_coordinates() {
    let mut compiler = StyleValueCompiler::new(catalog());
    for (property, raw, kind) in [
        (property("hover"), "true", StyleValueCompileErrorKind::ContextOnlyProperty),
        (property("font-variant"), "12c", StyleValueCompileErrorKind::UnsupportedProperty),
        (
            StylePropertyId::new(u32::MAX).expect("valid absent identifier"),
            "1",
            StyleValueCompileErrorKind::UnknownProperty,
        ),
        (property("width"), "not-a-length", StyleValueCompileErrorKind::InvalidValue),
    ] {
        let span = ByteSpan::new(200, 200 + raw.len()).expect("caller coordinates");
        let error = compiler.compile_property_value(property, raw, span).expect_err("refusal");
        assert_eq!(error.kind(), kind);
        assert_eq!(error.span(), span);
    }
}

#[test]
fn direct_property_input_keeps_the_source_byte_boundary() {
    let mut compiler = StyleValueCompiler::new(catalog());
    let mut raw = " ".repeat(MAX_CLASS_NAME_LENGTH - 2);
    raw.push_str("1c");
    let span = ByteSpan::new(7, 7 + raw.len()).expect("span");
    let value = compiler.compile_property_value(property("width"), &raw, span).expect("bound");
    assert_eq!(value.static_value(), Some(&StyleValue::Length(LayoutLength::fixed(1))));
    raw.push(' ');
    let span = ByteSpan::new(7, 7 + raw.len()).expect("oversized span");
    let error = compiler.compile_property_value(property("width"), &raw, span).expect_err("limit");
    assert_eq!(error.kind(), StyleValueCompileErrorKind::LimitExceeded);
    assert_eq!(error.span(), span);
}

#[test]
fn direct_property_depth_cannot_bypass_function_admission() {
    let mut raw = "1c".to_owned();
    for _ in 0..=MAX_STYLE_VALUE_FUNCTION_DEPTH {
        raw = format!("minmax(1c,{raw})");
    }
    let mut compiler = StyleValueCompiler::new(catalog());
    let span = ByteSpan::new(20, 20 + raw.len()).expect("nested source span");
    let error = compiler.compile_property_value(property("width"), &raw, span).expect_err("depth");
    assert_eq!(error.kind(), StyleValueCompileErrorKind::LimitExceeded);
    assert_eq!(error.span(), span);
    let shallow = compiler
        .compile_property_value(property("width"), "minmax(1c,2c)", span)
        .expect_err("unsupported scalar function");
    assert_eq!(shallow.kind(), StyleValueCompileErrorKind::UnsupportedFunction);
    let length = compiler.compile_property_value(property("width"), "12c", span).expect("length");
    assert_eq!(length.static_value(), Some(&StyleValue::Length(LayoutLength::fixed(12))));
}

#[test]
fn rejected_direct_values_preserve_existing_dynamic_slots() {
    let mut compiler = StyleValueCompiler::new(catalog());
    let first = compiler
        .compile_property_value(
            property("width"),
            "var(--first)",
            ByteSpan::new(100, 112).expect("first span"),
        )
        .expect("first slot");
    assert_eq!(first.slot().expect("slot").index(), 0);
    let before = compiler.slots().to_vec();
    let error = compiler
        .compile_property_value(
            property("width"),
            "var(foo)",
            ByteSpan::new(200, 208).expect("rejected span"),
        )
        .expect_err("invalid variable");
    assert_eq!(error.kind(), StyleValueCompileErrorKind::InvalidVariable);
    assert_eq!(compiler.slots(), before.as_slice());
    let next = compiler
        .compile_property_value(
            property("width"),
            "var(--second)",
            ByteSpan::new(300, 313).expect("second span"),
        )
        .expect("second slot");
    assert_eq!(next.slot().expect("slot").index(), 1);
    assert_eq!(&compiler.slots()[0], &before[0]);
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
                    .map(sytui_engine::CompiledStyleDeclaration::property)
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
    compile_style_utility(catalog(), &token("group-hover:bg-red")).unwrap();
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
        compile_style_utility(catalog(), &token("[font-variant:12]")).expect_err("unsupported");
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

#[test]
fn retained_parity_properties_compile_utilities_and_raw_values() {
    for (name, utility, raw, expected) in [
        ("scrollbar-width", "scrollbar-width-3", "3", StyleValue::Integer(3)),
        ("text-intensity", "dim", "dim", StyleValue::enum_member("dim")),
        ("text-inverse", "inverse", "inverse", StyleValue::enum_member("inverse")),
    ] {
        let declaration = compile_style_utility(catalog(), &token(utility)).expect("utility");
        assert_eq!(declaration.property(), property(name));
        assert_eq!(declaration.value(), &CompiledStyleValue::Static(expected.clone()));
        let mut compiler = StyleValueCompiler::new(catalog());
        assert_eq!(
            compiler
                .compile_property_value(
                    property(name),
                    raw,
                    ByteSpan::new(0, raw.len()).expect("span")
                )
                .expect("raw"),
            CompiledStyleValue::Static(expected)
        );
    }
}

#[test]
fn color_modifiers_remain_flat_theme_references() {
    use sytui_engine::{
        PaintColor, StyleCache, StyleCacheContext, StyleSemanticColor, StyleTheme, StyleToken,
        StyleTokenValue,
    };
    for (source, name, target) in [
        ("text-red-500/100", "red-500/100", "color"),
        ("border-red-500/100%", "red-500/100%", "border-color"),
        ("fg-brand/path", "brand/path", "color"),
    ] {
        let declaration =
            compile_style_utility(catalog(), &token(source)).expect("reference compilation");
        assert_eq!(
            declaration.value().static_value(),
            Some(&StyleValue::SemanticColor(StyleSemanticColor::Token(name.to_owned())))
        );
        let expected = StyleValue::Color(PaintColor::rgb(12, 34, 56));
        let theme = StyleTheme::new()
            .with_token(
                StyleToken::named(name, StyleTokenValue::Literal(expected.clone()))
                    .expect("flat token"),
            )
            .expect("theme");
        let mut cache = StyleCache::new(catalog());
        let program =
            cache.program(source, &theme, StyleCacheContext::new()).expect("resolved reference");
        assert_eq!(program.value(property(target)), Some(&expected));
    }
}

#[test]
fn pixel_alias_preserves_contextual_units_until_authoring_projection() {
    let declaration = compile_style_utility(catalog(), &token("w-px")).expect("pixel alias");
    assert_eq!(declaration.value(), &CompiledStyleValue::Length(StyleLength::PixelLogical(1)));
}

#[test]
fn size_compounds_and_radius_resets_share_the_canonical_cascade() {
    use sytui_engine::{StyleCache, StyleCacheContext, StyleTheme};
    let theme = StyleTheme::new();
    let mut cache = StyleCache::new(catalog());
    let program = cache
        .program("size-1/3 width-7 rounded-full rounded-none", &theme, StyleCacheContext::new())
        .expect("compound and source-order overrides");
    assert_eq!(program.value(property("width")), Some(&StyleValue::Length(LayoutLength::Fixed(7))));
    assert_eq!(
        program.value(property("height")),
        Some(&StyleValue::Length(LayoutLength::Percent(3333)))
    );
    assert_eq!(program.value(property("border-radius")), Some(&StyleValue::Integer(0)));
    let full = cache
        .program("size-full rounded-full", &theme, StyleCacheContext::new())
        .expect("full aliases");
    assert_eq!(
        full.value(property("width")),
        Some(&StyleValue::Length(LayoutLength::Percent(10000)))
    );
    assert_eq!(
        full.value(property("height")),
        Some(&StyleValue::Length(LayoutLength::Percent(10000)))
    );
    assert_eq!(full.value(property("border-radius")), Some(&StyleValue::Integer(1024)));
}
