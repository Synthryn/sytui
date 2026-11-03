    #[test]
    fn canonical_catalog_covers_every_family_and_is_self_consistent() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        catalog.validate().expect("catalog validation");
        assert_eq!(catalog.len(), STYLE_CATALOG_ENTRY_COUNT);
        assert!(
            StylePropertyFamily::ALL.iter().all(|family| catalog.family(*family).next().is_some())
        );
        assert!(catalog.unsupported().count() >= 10);
        assert_eq!(catalog.registry().entries().len(), catalog.entries().len());
        for (left, right) in catalog.entries().iter().zip(catalog.entries().iter().skip(1)) {
            assert!(left.id() < right.id());
        }
    }

    #[test]
    fn accepted_defaults_inheritance_and_invalidation_are_explicit() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let display = catalog.get_by_name(STYLE_CORE_NAMESPACE, "display").expect("display");
        assert!(display.is_unsupported());
        assert_eq!(display.invalidation(), StyleInvalidation::None);
        assert!(display.unsupported_reason().is_some());
        let position = catalog.get_by_name(STYLE_CORE_NAMESPACE, "position").expect("position");
        assert!(position.is_supported());

        let width = catalog.get_by_name(STYLE_CORE_NAMESPACE, "width").expect("width");
        assert_eq!(width.initial_value(), &StyleValue::Length(LayoutLength::Auto));
        assert_eq!(width.inheritance(), StyleInheritance::NotInherited);
        assert_eq!(width.invalidation(), StyleInvalidation::Layout);
        assert_eq!(
            width.dirty_flags(),
            DirtyFlags::LAYOUT.union(DirtyFlags::PAINT).union(DirtyFlags::HIT_TEST)
        );
        assert!(width.is_supported());

        let text_align =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "text-align").expect("text-align");
        assert_eq!(text_align.inheritance(), StyleInheritance::Inherited);
        assert_eq!(
            text_align.dirty_flags(),
            DirtyFlags::LAYOUT
                .union(DirtyFlags::TEXT)
                .union(DirtyFlags::PAINT)
                .union(DirtyFlags::HIT_TEST)
        );

        let cursor =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "cursor-shape").expect("cursor-shape");
        assert_eq!(cursor.fallback(), StyleFallbackCategory::Cell);
        assert_eq!(cursor.invalidation(), StyleInvalidation::Paint);

        let color = catalog.get_by_name(STYLE_CORE_NAMESPACE, "color").expect("color");
        assert_eq!(
            color.initial_value(),
            &StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault)
        );
        assert_eq!(color.semantic_color(), Some(StyleColor::TerminalDefault));
        assert_eq!(color.inheritance(), StyleInheritance::Inherited);
        let background = catalog
            .get_by_name(STYLE_CORE_NAMESPACE, "background-color")
            .expect("background color");
        assert_eq!(background.semantic_color(), Some(StyleColor::Token("canvas")));

        let z_index = catalog.get_by_name(STYLE_CORE_NAMESPACE, "z-index").expect("z-index");
        assert!(z_index.dirty_flags().contains(DirtyFlags::HIT_TEST));
    }

    #[test]
    fn positioning_catalog_rows_are_accepted_with_bounded_length_values() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        for name in
            ["position", "inset", "inset-inline", "inset-block", "top", "right", "bottom", "left"]
        {
            let entry = catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect(name);
            assert!(entry.is_supported(), "{name}");
            assert!(entry.is_authorable(), "{name}");
            assert_eq!(entry.invalidation(), StyleInvalidation::Layout, "{name}");
        }
        let inset = catalog.get_by_name(STYLE_CORE_NAMESPACE, "inset").expect("inset");
        assert_eq!(inset.value_policy(), StyleCatalogValuePolicy::PositionLength);
        assert!(matches!(inset.value_type(), StyleValueType::Length { max_flex_weight: 0, .. }));
        assert!(inset.validate_authorable_value(&StyleValue::Length(LayoutLength::Auto)).is_ok());
        assert!(
            inset.validate_authorable_value(&StyleValue::Length(LayoutLength::Fixed(2))).is_ok()
        );
        assert!(
            inset
                .validate_authorable_value(&StyleValue::Length(LayoutLength::Percent(2_500)))
                .is_ok()
        );
        assert!(
            inset
                .validate_authorable_value(&StyleValue::Length(LayoutLength::Flex {
                    grow: 1,
                    shrink: 1
                }))
                .is_err()
        );
    }

    #[test]
    fn value_policies_reject_overbroad_lengths_and_grid_syntax() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let gap = catalog.get_by_name(STYLE_CORE_NAMESPACE, "gap").expect("gap");
        assert!(gap.validate_value(&StyleValue::Length(LayoutLength::Auto)).is_err());
        assert!(gap.validate_value(&StyleValue::Length(LayoutLength::Percent(5_000))).is_ok());

        let border =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "border-width").expect("border width");
        assert!(
            border
                .validate_value(&StyleValue::Length(LayoutLength::Flex { grow: 1, shrink: 0 }))
                .is_err()
        );
        assert!(border.validate_value(&StyleValue::Length(LayoutLength::Fixed(1))).is_ok());

        let grid = catalog
            .get_by_name(STYLE_CORE_NAMESPACE, "grid-template-columns")
            .expect("grid columns");
        assert!(grid.validate_value(&StyleValue::text("repeat(2, minmax(8c, 1fr)) 25%")).is_ok());
        assert!(grid.validate_value(&StyleValue::text("browser-css")).is_err());
        assert!(grid.validate_value(&StyleValue::text("repeat(64, repeat(2, 1fr))")).is_err());
        assert!(grid.validate_value(&StyleValue::text("12.5% 1fr")).is_ok());
        assert!(grid.validate_value(&StyleValue::text("12.345% 1fr")).is_err());

        let ratio = catalog.get_by_name(STYLE_CORE_NAMESPACE, "aspect-ratio").expect("ratio");
        assert!(ratio.is_unsupported());
        assert!(ratio.unsupported_reason().is_some());
        assert!(ratio.validate_value(&StyleValue::fraction(0, 1)).is_err());
        assert!(ratio.validate_value(&StyleValue::fraction(16, 9)).is_ok());

        let tab_size = catalog.get_by_name(STYLE_CORE_NAMESPACE, "tab-size").expect("tab size");
        assert_eq!(tab_size.initial_value(), &StyleValue::Integer(4));
        assert!(tab_size.validate_value(&StyleValue::Integer(4)).is_ok());
        assert!(tab_size.validate_value(&StyleValue::Integer(5)).is_err());
    }

    #[test]
    fn utility_inventory_resolves_only_closed_catalog_properties() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        for contract in catalog.utility_contracts() {
            let entry = catalog
                .get_by_name(STYLE_CORE_NAMESPACE, contract.property())
                .expect("utility property");
            assert!(entry.is_supported() && entry.is_authorable());
        }
        assert_eq!(catalog.property_for_utility("row").expect("row").name(), "direction");
        assert_eq!(catalog.property_for_utility("gap-3").expect("gap").name(), "gap");
        assert!(catalog.property_for_utility("gap-").is_none());
        assert!(catalog.property_for_utility("hover").is_none());
        assert!(catalog.property_for_utility("@md").is_none());
        assert!(catalog.property_for_utility("ring-3").is_some());
        assert!(catalog.property_for_utility("ring-red").is_some());
        let justify =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "justify-content").expect("justify-content");
        assert_eq!(
            justify.value_type().enum_values().expect("justify values"),
            ["center", "end", "space-around", "space-between", "space-evenly", "start",]
        );
    }

    #[test]
    fn paint_state_responsive_capability_route_and_motion_contracts_are_explicit() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let paint =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "background-gradient").expect("gradient");
        assert_eq!(paint.capability(), StyleCapabilityRequirement::CompositedMedia);
        assert_eq!(paint.degradation(), StyleFallbackCategory::CompositedMedia);
        assert!(paint.is_supported());
        assert_eq!(paint.degradation_code(), "gradient-cell-background");
        let ring = catalog.get_by_name(STYLE_CORE_NAMESPACE, "outline-width").expect("focus ring");
        assert_eq!(ring.value_policy(), StyleCatalogValuePolicy::FixedLength);
        assert_eq!(ring.fallback(), StyleFallbackCategory::EnhancedCell);

        let hover = catalog.get_by_name(STYLE_CORE_NAMESPACE, "hover").expect("hover");
        assert_eq!(hover.capability(), StyleCapabilityRequirement::Mouse);
        assert_eq!(
            hover.dirty_flags(),
            DirtyFlags::LAYOUT
                .union(DirtyFlags::TEXT)
                .union(DirtyFlags::PAINT)
                .union(DirtyFlags::SEMANTICS)
                .union(DirtyFlags::HIT_TEST)
        );

        let viewport =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "viewport-width").expect("viewport");
        assert_eq!(viewport.family(), StylePropertyFamily::Responsive);
        assert!(viewport.is_context_only());
        assert_eq!(viewport.dependency(), StyleCatalogDependency::Viewport);
        assert_eq!(viewport.unknown_policy(), StyleContextUnknownPolicy::Inactive);
        assert_eq!(viewport.generation(), StyleContextGeneration::Viewport);
        assert!(viewport.validate_authorable_value(&StyleValue::Integer(80)).is_err());
        assert_eq!(viewport.initial_value(), &StyleValue::Integer(0));
        assert!(viewport.validate_value(&StyleValue::Integer(80)).is_ok());
        assert!(viewport.validate_value(&StyleValue::Integer(-1)).is_err());

        let graphics = catalog.get_by_name(STYLE_CORE_NAMESPACE, "graphics").expect("graphics");
        assert_eq!(graphics.family(), StylePropertyFamily::Capability);
        assert_eq!(graphics.degradation(), StyleFallbackCategory::Cell);
        let route = catalog.get_by_name(STYLE_CORE_NAMESPACE, "route").expect("route");
        assert_eq!(route.family(), StylePropertyFamily::Route);
        assert!(route.validate_value(&StyleValue::enum_member("ssh")).is_ok());
        assert!(route.validate_value(&StyleValue::enum_member("kitty")).is_err());

        let motion = catalog
            .get_by_name(STYLE_CORE_NAMESPACE, "transition-property")
            .expect("transition property");
        assert!(motion.is_unsupported());
        assert!(motion.support_reason().is_some());
        let animation =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "animation-name").expect("animation name");
        assert!(animation.is_unsupported());
        assert!(animation.support_reason().is_some());
        let interactive = catalog
            .variant_contracts()
            .iter()
            .find(|variant| variant.prefix() == "interactive-graphics")
            .expect("interactive graphics variant");
        assert!(interactive.is_supported());
        assert!(interactive.requires_exact_tier());
        for prefix in ["group-hover", "peer-focus", "@<container-condition>"] {
            let variant = catalog
                .variant_contracts()
                .iter()
                .find(|variant| variant.prefix() == prefix)
                .expect("relationship or container variant contract");
            assert!(variant.is_supported());
            assert!(variant.support_reason().is_none());
        }
        for prefix in ["group-<selector>", "peer-<selector>"] {
            let variant = catalog
                .variant_contracts()
                .iter()
                .find(|variant| variant.prefix() == prefix)
                .expect("unsupported relationship selector contract");
            assert!(!variant.is_supported());
            assert!(variant.support_reason().is_some());
        }
        let keyframes = catalog
            .variant_contracts()
            .iter()
            .find(|variant| variant.prefix() == "keyframes")
            .expect("unsupported animation variant contract");
        assert!(!keyframes.is_supported());
        assert!(keyframes.support_reason().is_some());
    }

    #[test]
    fn paint_degradation_is_complete_and_conservative() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let mut ids = BTreeMap::new();
        for entry in catalog.entries() {
            assert!(ids.insert(entry.id(), entry.name()).is_none(), "duplicate {}", entry.id());
            let coverage = entry.paint_degradation();
            assert!(!coverage.reason_code().is_empty(), "missing reason code for {}", entry.name());
            if entry.is_supported() && retained_style_lowers_property(entry.name()) {
                assert_eq!(
                    coverage.capability(),
                    entry.capability(),
                    "capability drift for {}",
                    entry.name()
                );
            } else {
                assert_eq!(coverage.capability(), StyleCapabilityRequirement::None);
            }
            if entry.is_unsupported() || !retained_style_lowers_property(entry.name()) {
                assert_eq!(coverage.rich(), StylePaintRichOutcome::Unsupported, "{}", entry.name());
                assert_eq!(coverage.cell(), StylePaintCellOutcome::Unsupported, "{}", entry.name());
            } else {
                assert_ne!(coverage.rich(), StylePaintRichOutcome::Unsupported, "{}", entry.name());
                if !matches!(entry.name(), "opacity" | "box-shadow" | "box-shadow-inset") {
                    assert_ne!(coverage.cell(), StylePaintCellOutcome::Unsupported, "{}", entry.name());
                }
            }
        }
        assert_eq!(ids.len(), STYLE_CATALOG_ENTRY_COUNT);
        assert!(
            catalog
                .entries()
                .iter()
                .all(|entry| matches!(entry.name(), "opacity" | "background-gradient" | "background-gradient-direction" | "background-gradient-shape" | "gradient-from-color" | "gradient-via-color" | "gradient-to-color" | "box-shadow" | "box-shadow-inset") || !entry.paint_degradation().rich().is_graphics())
        );

        let radius = catalog.get_by_name(STYLE_CORE_NAMESPACE, "border-radius").expect("radius");
        assert_eq!(radius.rich_outcome(), StylePaintRichOutcome::EnhancedCell);
        assert_eq!(radius.cell_outcome(), StylePaintCellOutcome::Approximation);
        assert_eq!(radius.degradation_code(), "rounded-cell-approximation");

        let opacity = catalog.get_by_name(STYLE_CORE_NAMESPACE, "opacity").expect("opacity");
        assert_eq!(opacity.capability(), StyleCapabilityRequirement::CompositedMedia);
        assert_eq!(opacity.rich_outcome(), StylePaintRichOutcome::CompositedMedia);
        assert_eq!(opacity.cell_outcome(), StylePaintCellOutcome::Unsupported);
        assert_eq!(opacity.degradation_code(), "opacity-cell-unsupported");
        assert!(opacity
            .degradation_reason()
            .contains("ANSI cells reject opacity below 100%"));

        let gradient = catalog.get_by_name(STYLE_CORE_NAMESPACE, "background-gradient").expect("gradient");
        assert_eq!(gradient.rich_outcome(), StylePaintRichOutcome::CompositedMedia);
        assert_eq!(gradient.cell_outcome(), StylePaintCellOutcome::Approximation);
        assert_eq!(gradient.degradation_code(), "gradient-cell-background");
        let shadow = catalog.get_by_name(STYLE_CORE_NAMESPACE, "box-shadow").expect("shadow");
        assert_eq!(shadow.rich_outcome(), StylePaintRichOutcome::CompositedMedia);
        assert_eq!(shadow.capability(), StyleCapabilityRequirement::CompositedMedia);
        assert_eq!(shadow.cell_outcome(), StylePaintCellOutcome::Unsupported);
        assert_eq!(shadow.degradation_code(), "shadow-cell-omitted");
        for (name, code) in [
            ("transform", "transform-unavailable"),
            ("animation-name", "animation-unavailable"),
        ] {
            let entry = catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect(name);
            assert_eq!(entry.rich_outcome(), StylePaintRichOutcome::Unsupported, "{name}");
            assert_eq!(entry.cell_outcome(), StylePaintCellOutcome::Unsupported, "{name}");
            assert_eq!(entry.degradation_code(), code, "{name}");
        }
    }

    #[test]
    fn non_default_catalog_values_have_an_observable_lowering_or_reject() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let default_style = crate::style_ir::StyleIR::default();
        for entry in catalog.entries() {
            let value = non_default_value(entry);
            let layer = if entry.is_context_only() {
                crate::StyleCascadeLayer::State
            } else {
                crate::StyleCascadeLayer::Inline
            };
            let input =
                crate::StyleCascadeInput::from_declarations([crate::StyleCascadeDeclaration::new(
                    layer,
                    entry.id(),
                    value,
                )])
                .expect("declaration input");
            let cascade = crate::StyleCascade::new(&catalog).resolve(&input);
            if !entry.is_supported() {
                assert!(cascade.is_err(), "{} must reject in cascade", entry.name());
                continue;
            }
            let cascade = cascade.expect("accepted declaration");
            let style = crate::style_ir::StyleIR::try_from_cascade(&catalog, &cascade);
            if style_ir_lowers_property(entry.name()) {
                let style = style.expect("implemented StyleIR lowering");
                assert_ne!(
                    style.canonical_bytes(),
                    default_style.canonical_bytes(),
                    "{} must affect StyleIR",
                    entry.name()
                );
                crate::cell_lowering::lower_style(&style).expect("cell lowering");
            } else if matches!(
                entry.name(),
                "background-gradient-direction"
                    | "background-gradient-shape"
                    | "gradient-from-color"
                    | "gradient-via-color"
                    | "gradient-to-color"
            ) {
                // Composed into one retained gradient; no single property is
                // observable alone. The class runtime contract covers the composition.
                style.expect("retained property lowering");
            } else if retained_style_lowers_property(entry.name()) {
                let style = style.expect("retained property lowering");
                let properties = std::collections::BTreeSet::from([entry.id()]);
                let retained = style.retained_styles(&catalog,|property|cascade.value(property),properties.iter().copied(),crate::StyleColorDepth::TrueColor).expect("retained value");
                let defaults = crate::StyleCascade::new(&catalog).resolve(&crate::StyleCascadeInput::new()).expect("defaults");
                let initial = default_style.retained_styles(&catalog,|property|defaults.value(property),properties.iter().copied(),crate::StyleColorDepth::TrueColor).expect("initial retained value");
                assert_ne!(retained,initial,"{} must affect retained output",entry.name());
            } else {
                assert!(style.is_err(), "{} must reject without a StyleIR lowering", entry.name());
            }
        }
    }

    fn non_default_value(entry: &StyleCatalogEntry) -> StyleValue {
        match entry.initial_value() {
            StyleValue::Gradient(_) => StyleValue::Gradient(Some(crate::StyleGradient::try_new(vec![
                crate::StyleGradientStop::try_new(0, PaintColor::rgb(1, 2, 3).into()).expect("gradient stop"),
            ]).expect("gradient"))),
            StyleValue::Shadow(_) => StyleValue::Shadow(Some(crate::StyleShadow::try_new(crate::PaintPoint::new(1, 1), 0, 0, PaintColor::rgb(1, 2, 3).into()).expect("shadow"))),
            StyleValue::Boolean(value) => StyleValue::Boolean(!value),
            StyleValue::Integer(_) if entry.name() == "tab-size" => StyleValue::Integer(4),
            StyleValue::Integer(_) if entry.name() == "font-weight" => StyleValue::Integer(700),
            StyleValue::Integer(_) if entry.name() == "font-size" => StyleValue::Integer(2),
            StyleValue::Integer(_) if entry.name() == "flex-shrink" => StyleValue::Integer(0),
            StyleValue::Integer(_) => StyleValue::Integer(1),
            StyleValue::FixedPoint { scale, .. } => {
                StyleValue::fixed_point(if *scale == 3 { 500 } else { 200 }, *scale)
            }
            StyleValue::Fraction { .. } => StyleValue::fraction(2, 1),
            StyleValue::Length(_) => StyleValue::Length(LayoutLength::Fixed(1)),
            StyleValue::Color(_) | StyleValue::SemanticColor(_) => {
                StyleValue::Color(PaintColor::rgb(1, 2, 3))
            }
            StyleValue::Text(_) if entry.name().starts_with("grid-") => StyleValue::text("1c"),
            StyleValue::Text(_) if entry.name() == "background-gradient-shape" => {
                StyleValue::text("radial")
            }
            StyleValue::Text(_) => StyleValue::text("changed"),
            StyleValue::Bytes(_) => StyleValue::bytes([1]),
            StyleValue::Enum(value) => entry
                .value_type()
                .enum_values()
                .and_then(|values| values.iter().find(|candidate| *candidate != value))
                .map_or_else(
                    || StyleValue::enum_member(value.clone()),
                    |value| StyleValue::enum_member(value.clone()),
                ),
        }
    }

    #[test]
    fn paint_schemas_reject_backend_strings_and_keep_typed_bounds() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let gradient =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "background-gradient").expect("gradient");
        assert!(gradient.validate_value(&StyleValue::text("linear-gradient(red, blue)")).is_err());
        assert_eq!(gradient.value_type(), &StyleValueType::Gradient);
        assert_eq!(gradient.initial_value(), &StyleValue::Gradient(None));
        gradient.validate_authorable_value(&non_default_value(gradient)).expect("typed gradient");
        assert!(
            gradient
                .validate_authorable_value(&StyleValue::text("linear-gradient(red, blue)"))
                .is_err()
        );
        assert!(gradient.validate_value(&StyleValue::text("radial-gradient(red, blue)")).is_err());
        assert!(gradient.validate_value(&StyleValue::text("\\e[31mred")).is_err());
        assert!(gradient.validate_value(&StyleValue::text("url(image.png)")).is_err());

        let opacity = catalog.get_by_name(STYLE_CORE_NAMESPACE, "opacity").expect("opacity");
        assert!(opacity.validate_value(&StyleValue::fixed_point(0, 3)).is_ok());
        assert!(opacity.validate_value(&StyleValue::fixed_point(1_000, 3)).is_ok());
        assert!(opacity.validate_value(&StyleValue::fixed_point(1_001, 3)).is_err());

        let transform = catalog.get_by_name(STYLE_CORE_NAMESPACE, "transform").expect("transform");
        assert!(transform.is_unsupported());
        assert!(transform.support_reason().is_some());
        assert!(transform.validate_value(&StyleValue::text("\\e[2J")).is_err());
        let shadow = catalog.get_by_name(STYLE_CORE_NAMESPACE, "box-shadow").expect("shadow");
        assert!(shadow.is_supported());
        assert_eq!(shadow.value_type(), &StyleValueType::Shadow);
        assert_eq!(shadow.initial_value(), &StyleValue::Shadow(None));
        shadow.validate_authorable_value(&non_default_value(shadow)).expect("typed shadow");
        assert!(shadow.validate_value(&StyleValue::text("1px 1px red")).is_err());
    }

    #[test]
    fn context_predicates_preserve_unknown_policy_and_generation_without_setters() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        for name in
            ["hover", "viewport-width", "container-width", "color-depth", "route", "reduced-motion"]
        {
            let entry = catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect(name);
            assert!(entry.is_context_only(), "{name}");
            assert!(entry.metadata().is_context_only(), "{name}");
            assert_eq!(entry.unknown_policy(), StyleContextUnknownPolicy::Inactive, "{name}");
            assert_ne!(entry.dependency(), StyleCatalogDependency::None, "{name}");
            assert_ne!(entry.generation(), StyleContextGeneration::Static, "{name}");
            assert!(entry.validate_authorable_value(entry.initial_value()).is_err(), "{name}");
        }
        let disabled = catalog.get_by_name(STYLE_CORE_NAMESPACE, "disabled").expect("disabled");
        assert!(disabled.is_authorable());
        assert!(disabled.validate_authorable_value(&StyleValue::Boolean(true)).is_ok());
        let disabled_variant = catalog
            .variant_contracts()
            .iter()
            .find(|variant| variant.prefix() == "disabled")
            .expect("disabled variant");
        assert_eq!(disabled_variant.dependency(), StyleCatalogDependency::State);
        assert!(disabled_variant.is_supported());
        for name in ["width", "color", "container-type", "outline-width"] {
            let entry = catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect(name);
            assert!(entry.is_authorable(), "{name}");
            assert_eq!(entry.unknown_policy(), StyleContextUnknownPolicy::NotApplicable, "{name}");
            assert_eq!(entry.dependency(), StyleCatalogDependency::None, "{name}");
            assert_eq!(entry.generation(), StyleContextGeneration::Static, "{name}");
            assert!(entry.validate_authorable_value(entry.initial_value()).is_ok(), "{name}");
        }
        let context_flags = DirtyFlags::LAYOUT
            .union(DirtyFlags::TEXT)
            .union(DirtyFlags::PAINT)
            .union(DirtyFlags::SEMANTICS)
            .union(DirtyFlags::HIT_TEST);
        for name in
            ["hover", "viewport-width", "container-width", "color-depth", "route", "reduced-motion"]
        {
            let entry = catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect(name);
            assert_eq!(entry.invalidation(), StyleInvalidation::AllContext, "{name}");
            assert_eq!(entry.dirty_flags(), context_flags, "{name}");
        }
    }

    #[test]
    fn metric_text_properties_close_over_layout_text_paint_and_hit_test() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let required = DirtyFlags::LAYOUT
            .union(DirtyFlags::TEXT)
            .union(DirtyFlags::PAINT)
            .union(DirtyFlags::HIT_TEST);
        for name in [
            "font-weight",
            "font-style",
            "font-family",
            "font-size",
            "line-height",
            "letter-spacing",
            "text-align",
            "text-wrap",
            "white-space",
            "text-overflow",
            "text-transform",
            "vertical-align",
            "tab-size",
            "word-break",
            "overflow-wrap",
            "glyph-profile",
            "unicode-width",
        ] {
            assert_eq!(
                catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect(name).dirty_flags(),
                required,
                "{name}"
            );
        }
        let selectable =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "selectable").expect("selectable");
        assert_eq!(selectable.dirty_flags(), DirtyFlags::SEMANTICS.union(DirtyFlags::HIT_TEST));
    }

    #[test]
    fn unsupported_browser_semantics_are_not_silent_fallbacks() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        for name in ["float", "font-feature-settings", "font-variant", "content", "cursor"] {
            let entry = catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect(name);
            assert!(entry.is_unsupported());
            assert_eq!(entry.fallback(), StyleFallbackCategory::Unsupported);
            assert_eq!(entry.invalidation(), StyleInvalidation::None);
            assert!(entry.unsupported_reason().is_some());
        }
    }

    #[test]
    fn retained_parity_properties_have_bounded_defaults_and_inheritance() {
        let catalog = StyleCatalog::canonical().expect("catalog");
        let scrollbar = catalog.get_by_name(STYLE_CORE_NAMESPACE, "scrollbar-width").expect("scrollbar");
        assert_eq!(scrollbar.initial_value(), &StyleValue::Integer(0));
        assert_eq!(scrollbar.inheritance(), StyleInheritance::NotInherited);
        assert!(scrollbar.validate_value(&StyleValue::Integer(0)).is_ok());
        assert!(scrollbar.validate_value(&StyleValue::Integer(i64::from(crate::style_ir::MAX_STYLE_DIMENSION))).is_ok());
        assert!(scrollbar.validate_value(&StyleValue::Integer(-1)).is_err());
        assert!(scrollbar.validate_value(&StyleValue::Integer(i64::from(crate::style_ir::MAX_STYLE_DIMENSION) + 1)).is_err());
        for name in ["text-intensity", "text-inverse"] {
            let entry = catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect("emphasis");
            assert_eq!(entry.initial_value(), &StyleValue::enum_member("normal"));
            assert_eq!(entry.inheritance(), StyleInheritance::Inherited);
        }
    }

    #[test]
    fn decoration_admission_refuses_attributes_without_a_terminal_carrier() {
        let catalog = StyleCatalog::try_canonical().expect("catalogue");
        let entry = catalog.get_by_name(STYLE_CORE_NAMESPACE,"text-decoration").expect("decoration");
        assert_eq!(entry.value_type().enum_values().expect("vocabulary"),["none","underline"]);
        for value in ["line-through","overline"] {
            let error = entry.validate_authorable_value(&StyleValue::enum_member(value)).expect_err("unimplemented decoration");
            assert_eq!(error.kind(),crate::StyleRegistryErrorKind::SchemaMismatch);
        }
    }
