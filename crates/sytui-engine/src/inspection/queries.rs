use super::snapshots::helpers::{
    canonical_variant_code, inspect_compiled_value, inspect_order_contexts,
    promotion_fallback_inspections, promotion_inspections, property_inspection,
    property_inspection_typed, resource_for_node, text_source_category,
};
use super::validation::{
    map_paint_error, map_paint_order_error, map_promotion_error, validate_output_bindings,
};
use super::{
    BTreeMap, CURRENT_STYLE_INSPECTION_REVISION, ComputedStyle, CrossPlaneDamagePlan,
    DamageInspection, GraphicsFramePlan, GraphicsInspectionSnapshot,
    MAX_STYLE_INSPECTION_DIAGNOSTICS, MAX_STYLE_INSPECTION_NODES, MAX_STYLE_INSPECTION_PROPERTIES,
    MAX_STYLE_INSPECTION_REGIONS, MAX_STYLE_INSPECTION_VARIANTS, PaintIR, PaintInspectionSnapshot,
    PaintNodeInspection, PaintResourceInspection, RendererBackendPlan, RendererFallbackInspection,
    RendererInspectionSnapshot, RendererNodeInspection, ResolvedStyleInspection,
    StyleCapabilityRequirement, StyleCatalog, StyleCatalogDependency, StyleContextGeneration,
    StyleEnvironment, StyleInspectionDiagnostic, StyleInspectionError, StyleLocalVariantResult,
    StyleProgramSourceInspection, StyleProgramSourceKind, StyleRelationshipEvaluation,
    StyleRelationshipProgram, StyleValueInspection, StyleVariantInspection,
    StyleVariantInspectionSource, StyleVariantReasonCode, StyleWinnerInspection,
    ThemeComputedStyle, TypedComputedStyle, VariantInspectionSnapshot,
};

/// Inspect a canonical cascade result without exposing raw value payloads.
#[must_use]
pub fn inspect_resolved_style(
    catalog: &StyleCatalog,
    style: &ComputedStyle,
) -> ResolvedStyleInspection {
    let mut properties = Vec::new();
    let mut truncated = false;
    for (property, value) in style.values() {
        if properties.len() >= MAX_STYLE_INSPECTION_PROPERTIES {
            truncated = true;
            break;
        }
        let Some(entry) = catalog.get(*property) else {
            truncated = true;
            continue;
        };
        properties.push(property_inspection(
            entry,
            value.value(),
            StyleWinnerInspection::from_cascade(value.provenance()),
        ));
    }
    ResolvedStyleInspection {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        catalog_revision: catalog.revision(),
        registry_revision: catalog.registry_revision(),
        properties,
        diagnostics: Vec::new(),
        truncated,
    }
}

/// Inspect a typed cascade result without exposing token expressions.
#[must_use]
pub fn inspect_typed_style(
    catalog: &StyleCatalog,
    style: &TypedComputedStyle,
) -> ResolvedStyleInspection {
    let mut properties = Vec::new();
    let mut truncated = false;
    for (property, value) in style.values() {
        if properties.len() >= MAX_STYLE_INSPECTION_PROPERTIES {
            truncated = true;
            break;
        }
        let Some(entry) = catalog.get(*property) else {
            truncated = true;
            continue;
        };
        properties.push(property_inspection_typed(
            entry,
            value.value(),
            StyleWinnerInspection {
                token_source: value.token_provenance().is_some(),
                ..StyleWinnerInspection::from_cascade(value.provenance())
            },
        ));
    }
    ResolvedStyleInspection {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        catalog_revision: catalog.revision(),
        registry_revision: catalog.registry_revision(),
        properties,
        diagnostics: Vec::new(),
        truncated,
    }
}

/// Inspect a theme-resolved style, including source origin and fallback state.
#[must_use]
pub fn inspect_theme_style(
    catalog: &StyleCatalog,
    style: &ThemeComputedStyle,
) -> ResolvedStyleInspection {
    let mut properties = Vec::new();
    let mut truncated = false;
    for (property, value) in style.values() {
        if properties.len() >= MAX_STYLE_INSPECTION_PROPERTIES {
            truncated = true;
            break;
        }
        let Some(entry) = catalog.get(*property) else {
            truncated = true;
            continue;
        };
        properties.push(property_inspection(
            entry,
            value,
            StyleWinnerInspection::from_theme(style.provenance(*property)),
        ));
    }
    let mut diagnostics = Vec::new();
    for diagnostic in style.diagnostics().iter().take(MAX_STYLE_INSPECTION_DIAGNOSTICS) {
        diagnostics.push(StyleInspectionDiagnostic::new(diagnostic.code(), diagnostic.property()));
    }
    truncated |= style.diagnostics().len() > diagnostics.len();
    ResolvedStyleInspection {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        catalog_revision: catalog.revision(),
        registry_revision: catalog.registry_revision(),
        properties,
        diagnostics,
        truncated,
    }
}

/// Inspect a compiled style program using its captured producer decisions.
///
/// The program must have been compiled with winner capture enabled. This
/// projection reuses its existing theme resolution, diagnostics, and bounded
/// value summary; it does not resolve style a second time.
///
/// # Errors
///
/// Returns an error when capture is disabled or the program belongs to a
/// different catalog.
pub fn inspect_style_program(
    catalog: &StyleCatalog,
    program: &crate::StyleProgram,
) -> Result<ResolvedStyleInspection, StyleInspectionError> {
    if program.catalog_identity() != crate::StyleCatalogIdentity::from_catalog(catalog) {
        return Err(StyleInspectionError::invalid(
            "style program catalog does not match inspection catalog",
        ));
    }
    let Some(capture) = program.winner_capture() else {
        return Err(StyleInspectionError::invalid(
            "style program was not compiled with winner capture",
        ));
    };
    let mut inspection = inspect_theme_style(catalog, program.computed());
    for property in &mut inspection.properties {
        let id = property.property;
        let selected = capture.local.get(&id).copied();
        property.winner.selected_declaration_index = selected;
        property.winner.program_source = capture
            .parameter
            .get(&id)
            .copied()
            .map(|index| {
                StyleProgramSourceInspection::new(StyleProgramSourceKind::Parameter, index, None)
            })
            .or_else(|| {
                capture.contextual_length.get(&id).copied().map(|index| {
                    if program.retained_contextual_length(catalog, id).is_none() {
                        return StyleProgramSourceInspection::new(
                            StyleProgramSourceKind::UnsupportedContextualLength,
                            index,
                            None,
                        );
                    }
                    match program
                        .declarations()
                        .get(index)
                        .filter(|declaration| declaration.property() == id)
                        .map(|declaration| inspect_compiled_value(declaration.value()))
                    {
                        Some(StyleValueInspection::Length(length)) => {
                            StyleProgramSourceInspection::new(
                                StyleProgramSourceKind::ContextualLength,
                                index,
                                Some(length),
                            )
                        }
                        Some(_) | None => StyleProgramSourceInspection::new(
                            StyleProgramSourceKind::Unresolved,
                            index,
                            None,
                        ),
                    }
                })
            })
            .or_else(|| {
                selected.map(|index| {
                    StyleProgramSourceInspection::new(StyleProgramSourceKind::Local, index, None)
                })
            })
            .or_else(|| {
                capture.unresolved.get(&id).copied().map(|index| {
                    StyleProgramSourceInspection::new(
                        StyleProgramSourceKind::Unresolved,
                        index,
                        None,
                    )
                })
            });
    }
    Ok(inspection)
}

/// Compatibility spelling for callers that name this projection `inspect_style`.
#[must_use]
pub fn inspect_style(catalog: &StyleCatalog, style: &ComputedStyle) -> ResolvedStyleInspection {
    inspect_resolved_style(catalog, style)
}

/// Resolve and inspect one untyped cascade input.
///
/// # Errors
///
/// Returns an error when the cascade input is rejected by the canonical
/// catalog. The projection itself never copies rejected values.
pub fn inspect_style_cascade(
    catalog: &StyleCatalog,
    input: &crate::StyleCascadeInput,
) -> Result<ResolvedStyleInspection, StyleInspectionError> {
    let resolved = crate::StyleCascade::new(catalog)
        .resolve(input)
        .map_err(|error| StyleInspectionError::invalid(error.to_string()))?;
    Ok(inspect_resolved_style(catalog, &resolved))
}

/// Resolve and inspect one typed cascade input.
///
/// # Errors
///
/// Returns an error when the typed cascade input or its runtime slots is
/// rejected by the canonical catalog. Slot expressions remain redacted.
pub fn inspect_typed_cascade(
    catalog: &StyleCatalog,
    input: &crate::StyleCascadeTypedInput,
) -> Result<ResolvedStyleInspection, StyleInspectionError> {
    let resolved = crate::StyleCascade::new(catalog)
        .resolve_typed(input)
        .map_err(|error| StyleInspectionError::invalid(error.to_string()))?;
    Ok(inspect_typed_style(catalog, &resolved))
}

/// Inspect capability, route, and motion variant prefixes in input order.
///
/// Prefix text is used only to select canonical inventory metadata and is not
/// copied into the result. Unknown prefixes become the stable `unknown` code.
#[must_use]
pub fn inspect_environment_variants(
    environment: StyleEnvironment,
    prefixes: &[&str],
) -> VariantInspectionSnapshot {
    let mut variants = Vec::new();
    let mut truncated = false;
    for (ordinal, prefix) in prefixes.iter().enumerate() {
        if variants.len() >= MAX_STYLE_INSPECTION_VARIANTS {
            truncated = true;
            break;
        }
        let decision = environment.evaluate(prefix);
        let contract = crate::STYLE_VARIANT_INVENTORY
            .iter()
            .copied()
            .find(|contract| contract.prefix() == *prefix);
        variants.push(StyleVariantInspection::new(
            StyleVariantInspectionSource::Environment,
            ordinal,
            contract.map(|_| ordinal as u64),
            contract.map_or("unknown", crate::StyleVariantContract::prefix),
            decision.is_active(),
            decision.dependency(),
            decision.generation(),
            contract.map_or(
                StyleCapabilityRequirement::None,
                crate::StyleVariantContract::required_capability,
            ),
            decision.reason().map(StyleVariantReasonCode::as_str),
            usize::from(contract.is_some()),
        ));
    }
    VariantInspectionSnapshot {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        source: StyleVariantInspectionSource::Environment,
        variants,
        truncated,
    }
}

/// Inspect local interaction/data predicates and their activation decisions.
#[must_use]
pub fn inspect_local_variants(
    classes: &crate::ParsedUtilityList,
    result: &StyleLocalVariantResult,
) -> VariantInspectionSnapshot {
    let mut variants = Vec::new();
    let mut truncated = false;
    for (ordinal, token) in classes.iter().enumerate() {
        if variants.len() >= MAX_STYLE_INSPECTION_VARIANTS {
            truncated = true;
            break;
        }
        let active = result.token_is_active(ordinal).unwrap_or(false);
        let codes = token
            .prefixes()
            .iter()
            .map(|prefix| canonical_variant_code(&prefix.unescaped()))
            .collect::<Vec<_>>();
        let code = codes.first().copied().unwrap_or("local");
        variants.push(StyleVariantInspection::new(
            StyleVariantInspectionSource::Local,
            ordinal,
            Some(ordinal as u64),
            code,
            active,
            if token.prefixes().is_empty() {
                StyleCatalogDependency::None
            } else {
                StyleCatalogDependency::State
            },
            if token.prefixes().is_empty() {
                StyleContextGeneration::Static
            } else {
                StyleContextGeneration::Frame
            },
            StyleCapabilityRequirement::None,
            (!active && !token.prefixes().is_empty()).then_some("predicate-inactive"),
            token.prefixes().len(),
        ));
    }
    VariantInspectionSnapshot {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        source: StyleVariantInspectionSource::Local,
        variants,
        truncated,
    }
}

/// Inspect viewport/container responsive variants and active IDs.
#[must_use]
pub fn inspect_responsive_variants(
    program: &crate::ResponsiveVariantProgram,
    evaluation: &crate::ResponsiveVariantEvaluation,
) -> VariantInspectionSnapshot {
    let mut variants = Vec::new();
    let mut truncated = false;
    for (ordinal, variant) in program.variants().iter().enumerate() {
        if variants.len() >= MAX_STYLE_INSPECTION_VARIANTS {
            truncated = true;
            break;
        }
        let (dependency, generation, code, predicate_count) =
            match (&variant.viewport, &variant.container) {
                (_, Some(_)) => (
                    StyleCatalogDependency::Container,
                    StyleContextGeneration::Container,
                    "container",
                    usize::from(variant.viewport.is_some()) + 1,
                ),
                (Some(_), None) => (
                    StyleCatalogDependency::Viewport,
                    StyleContextGeneration::Viewport,
                    "viewport",
                    1,
                ),
                (None, None) => {
                    (StyleCatalogDependency::None, StyleContextGeneration::Static, "responsive", 0)
                }
            };
        let active = evaluation.is_active(variant.id);
        variants.push(StyleVariantInspection::new(
            StyleVariantInspectionSource::Responsive,
            ordinal,
            Some(variant.id),
            code,
            active,
            dependency,
            generation,
            StyleCapabilityRequirement::None,
            (!active && predicate_count != 0).then_some("predicate-inactive"),
            predicate_count,
        ));
    }
    VariantInspectionSnapshot {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        source: StyleVariantInspectionSource::Responsive,
        variants,
        truncated,
    }
}

/// Inspect relationship variant activation decisions.
#[must_use]
pub fn inspect_relationship_variants(
    program: &StyleRelationshipProgram,
    evaluation: &StyleRelationshipEvaluation,
) -> VariantInspectionSnapshot {
    let mut variants = Vec::new();
    let mut truncated = false;
    for (ordinal, variant) in program.variants().iter().enumerate() {
        if variants.len() >= MAX_STYLE_INSPECTION_VARIANTS {
            truncated = true;
            break;
        }
        let active = evaluation.is_active(ordinal);
        let code = variant
            .predicates()
            .first()
            .map_or("relationship", |predicate| predicate.kind().as_str());
        variants.push(StyleVariantInspection::new(
            StyleVariantInspectionSource::Relationship,
            ordinal,
            Some(variant.token_index() as u64),
            code,
            active,
            StyleCatalogDependency::State,
            StyleContextGeneration::Frame,
            StyleCapabilityRequirement::None,
            (!active && !variant.predicates().is_empty()).then_some("predicate-inactive"),
            variant.predicates().len(),
        ));
    }
    VariantInspectionSnapshot {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        source: StyleVariantInspectionSource::Relationship,
        variants,
        truncated,
    }
}

/// Compatibility spelling for environment predicate inspection.
#[must_use]
pub fn inspect_variants(
    environment: StyleEnvironment,
    prefixes: &[&str],
) -> VariantInspectionSnapshot {
    inspect_environment_variants(environment, prefixes)
}

/// Inspect a `PaintIR` with promotion and stacking metadata.
///
/// # Errors
///
/// Returns an error when validation, stacking analysis, or promotion planning
/// cannot produce a bounded projection.
pub fn inspect_paint_ir(paint: &PaintIR) -> Result<PaintInspectionSnapshot, StyleInspectionError> {
    inspect_paint_ir_with_outputs(paint, None, None)
}

/// Compatibility spelling for `PaintIR` inspection.
///
/// # Errors
///
/// Returns an error when validation, stacking analysis, or promotion planning
/// cannot produce a bounded projection.
pub fn inspect_paint(paint: &PaintIR) -> Result<PaintInspectionSnapshot, StyleInspectionError> {
    inspect_paint_ir(paint)
}

/// Inspect `PaintIR` together with optional graphics and backend projections.
///
/// # Errors
///
/// Returns an error when validation, stacking analysis, or promotion planning
/// cannot produce a bounded projection.
pub fn inspect_paint_ir_with_outputs(
    paint: &PaintIR,
    graphics: Option<&GraphicsFramePlan>,
    backend: Option<&RendererBackendPlan>,
) -> Result<PaintInspectionSnapshot, StyleInspectionError> {
    validate_output_bindings(paint, graphics, backend)?;
    paint.validate().map_err(|error| map_paint_error(error.kind(), error.message()))?;
    let order = paint
        .analyze_stacking()
        .map_err(|error| map_paint_order_error(error.kind(), error.message()))?;
    let planned_promotion = paint
        .plan_raster_promotions()
        .map_err(|error| map_promotion_error(error.kind(), error.message()))?;
    let promotion = graphics
        .filter(|plan| plan.paint().is_some_and(|value| value == paint))
        .and_then(GraphicsFramePlan::promotion)
        .unwrap_or(&planned_promotion);
    let mut promotions = promotion_inspections(promotion);
    let mut promotion_fallbacks = promotion_fallback_inspections(promotion);
    let mut reasons_by_order = BTreeMap::<usize, Vec<&'static str>>::new();
    for item in &promotions {
        reasons_by_order.insert(item.source_order, item.reasons.clone());
    }
    for fallback in &promotion_fallbacks {
        reasons_by_order.entry(fallback.source_order()).or_default();
    }
    let mut nodes = Vec::new();
    let mut truncated = false;
    for event in paint.events().filter(|event| event.is_enter()) {
        if nodes.len() >= MAX_STYLE_INSPECTION_NODES {
            truncated = true;
            break;
        }
        let node = event.node();
        let resource = resource_for_node(node).map(PaintResourceInspection::from_ref);
        let text_source = node.text_source().map(text_source_category);
        let promotion_reasons =
            reasons_by_order.get(&event.source_order()).cloned().unwrap_or_default();
        nodes.push(PaintNodeInspection {
            source_order: event.source_order(),
            depth: event.depth(),
            kind: node.kind(),
            bounds: node.bounds(),
            resource,
            text_source,
            promotion_reasons,
            stacking: node.stacking(),
        });
    }
    let contexts = inspect_order_contexts(&order, &mut truncated);
    if promotions.len() > MAX_STYLE_INSPECTION_NODES {
        promotions.truncate(MAX_STYLE_INSPECTION_NODES);
        truncated = true;
    }
    if promotion_fallbacks.len() > MAX_STYLE_INSPECTION_NODES {
        promotion_fallbacks.truncate(MAX_STYLE_INSPECTION_NODES);
        truncated = true;
    }
    let graphics = graphics.map(inspect_graphics_frame);
    let backend = backend.map(inspect_renderer_backend);
    Ok(PaintInspectionSnapshot {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        nodes,
        contexts,
        promotions,
        promotion_fallbacks,
        effective_bounds: paint.effective_bounds(),
        node_count: paint.node_count(),
        resource_count: paint.resource_count(),
        truncated,
        graphics,
        backend,
    })
}
pub fn inspect_graphics_frame(plan: &GraphicsFramePlan) -> GraphicsInspectionSnapshot {
    let damage_plan = plan.damage_plan().copied();
    let all = damage_plan.map_or_else(
        || DamageInspection::from_regions(plan.damage()),
        |value| DamageInspection::from_damage(value.all()),
    );
    let category_regions = damage_plan.map_or(0, |value| {
        [value.cell(), value.raster(), value.effect_outset(), value.placement(), value.cleanup()]
            .into_iter()
            .map(|damage| damage.regions().len())
            .sum::<usize>()
    });
    let promotion = plan.promotion();
    GraphicsInspectionSnapshot {
        revision: plan.revision(),
        geometry_bound: plan.geometry().is_some(),
        cell: damage_plan.map_or_else(
            || DamageInspection::from_regions(&[]),
            |value| DamageInspection::from_damage(value.cell()),
        ),
        raster: damage_plan.map_or_else(
            || DamageInspection::from_regions(&[]),
            |value| DamageInspection::from_damage(value.raster()),
        ),
        effect_outset: damage_plan.map_or_else(
            || DamageInspection::from_regions(&[]),
            |value| DamageInspection::from_damage(value.effect_outset()),
        ),
        placement: damage_plan.map_or_else(
            || DamageInspection::from_regions(&[]),
            |value| DamageInspection::from_damage(value.placement()),
        ),
        cleanup: damage_plan.map_or_else(
            || DamageInspection::from_regions(&[]),
            |value| DamageInspection::from_damage(value.cleanup()),
        ),
        all,
        resources_changed: damage_plan.is_some_and(CrossPlaneDamagePlan::resources_changed),
        full_viewport: damage_plan.is_some_and(CrossPlaneDamagePlan::is_full_viewport),
        viewport: damage_plan.and_then(CrossPlaneDamagePlan::viewport),
        resource_count: plan.resources().len(),
        surface_count: plan.surface_count(),
        placement_count: plan.placements().len(),
        damage_region_count: plan.damage().len(),
        promotion_count: promotion.map_or(0, |value| value.promotions().len()),
        promotion_fallback_count: promotion.map_or(0, |value| value.fallbacks().len()),
        truncated: plan.damage().len() > MAX_STYLE_INSPECTION_REGIONS
            || category_regions > MAX_STYLE_INSPECTION_REGIONS,
    }
}

/// Inspect backend selection and per-node lowering.
#[must_use]
pub fn inspect_renderer_backend(plan: &RendererBackendPlan) -> RendererInspectionSnapshot {
    let nodes = plan
        .node_results()
        .iter()
        .take(MAX_STYLE_INSPECTION_NODES)
        .map(|node| RendererNodeInspection {
            source_order: node.source_order(),
            kind: node.kind(),
            outcome: node.outcome(),
        })
        .collect::<Vec<_>>();
    let fallbacks = plan
        .fallbacks()
        .iter()
        .take(MAX_STYLE_INSPECTION_NODES)
        .map(|fallback| RendererFallbackInspection {
            source_order: fallback.source_order(),
            node_kind: fallback.node_kind(),
            from: fallback.from(),
            target: fallback.target(),
            reason: fallback.reason(),
        })
        .collect::<Vec<_>>();
    let truncated =
        plan.node_results().len() > nodes.len() || plan.fallbacks().len() > fallbacks.len();
    RendererInspectionSnapshot {
        revision: plan.revision(),
        requested: plan.requested_backend(),
        selected: plan.selected_backend(),
        fallback: plan.is_fallback(),
        graphics_cleanup: plan.requires_graphics_cleanup(),
        nodes,
        fallbacks,
        cell_nodes: plan.cell().nodes().len(),
        resource_requests: plan.resource_requests().len(),
        graphics_resource_requests: plan
            .resource_requests()
            .iter()
            .filter(|request| request.class() == crate::RendererResourceClass::Graphics)
            .count(),
        placement_commands: plan.placement_commands().len(),
        truncated,
    }
}
