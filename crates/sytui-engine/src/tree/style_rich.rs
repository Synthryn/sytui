use super::rich_residency::{rich_entry_storage, rich_map_bytes};
use crate::rich_style_budget::{RichStyleMeasure, RichStyleScope, release_rich, reserve_rich};
use crate::style_ir::StyleIR;
use crate::{
    EngineError, EngineResult, RichStyleBudget, StyleCacheContext, StyleCatalog, StyleColorDepth,
    StyleDynamicClassCompiler, StyleProgram, StylePropertyId, StyleTheme, StyleValue,
};
use std::collections::{BTreeMap, BTreeSet};
use sytui_protocol::PropertyValue;

pub(super) fn compile_values(
    compiler: &mut StyleDynamicClassCompiler<'_>,
    theme: &StyleTheme,
    source: &str,
    context: StyleCacheContext,
    budget: &mut Option<&mut dyn RichStyleBudget>,
) -> EngineResult<BTreeMap<String, PropertyValue>> {
    let program = match budget.as_mut() {
        Some(owner) => compiler.compile_with_rich_budget(source, theme, context, *owner),
        None => compiler.compile(source, theme, context),
    }
    .map_err(|error| {
        EngineError::invalid_input(format!("style class compilation failed: {error}"))
    })?;
    let bytes = if budget.is_some() {
        program.rich_style_bytes(RichStyleMeasure::Resident).ok_or_else(overflow)?
    } else {
        0
    };
    let result = super::validation::style_program_values(
        compiler.catalog(),
        &program,
        context.rich_color_depth(),
        budget,
    );
    drop(program);
    release_rich(budget, bytes)?;
    result
}

/// Retained values plus the captured program and its assignment evidence.
pub(super) struct CapturedValues {
    pub(super) styles: BTreeMap<String, PropertyValue>,
    pub(super) program: StyleProgram,
    pub(super) assignments: crate::StyleAssignmentInspection,
}

/// Compile one class source through the inspection-enabled path and return its
/// retained values together with the captured program, which the caller keeps
/// (and therefore must not release from the rich budget).
pub(super) fn compile_values_captured(
    compiler: &mut StyleDynamicClassCompiler<'_>,
    theme: &StyleTheme,
    source: &str,
    context: StyleCacheContext,
    budget: &mut Option<&mut dyn RichStyleBudget>,
) -> EngineResult<CapturedValues> {
    let program = match budget.as_mut() {
        Some(owner) => compiler.compile_captured_with_rich_budget(source, theme, context, *owner),
        None => compiler.compile_captured(source, theme, context),
    }
    .map_err(|error| {
        EngineError::invalid_input(format!("style class compilation failed: {error}"))
    })?;
    let bytes = if budget.is_some() {
        program.rich_style_bytes(RichStyleMeasure::Resident).ok_or_else(overflow)?
    } else {
        0
    };
    let mut recorder = crate::inspection::StyleAssignmentRecorder::default();
    match project_values(
        compiler.catalog(),
        &program,
        context.rich_color_depth(),
        budget,
        Some(&mut recorder),
    ) {
        Ok(styles) => Ok(CapturedValues { styles, program, assignments: recorder.finish() }),
        Err(error) => {
            drop(program);
            release_rich(budget, bytes)?;
            Err(error)
        }
    }
}

pub(super) fn project_values(
    catalog: &StyleCatalog,
    program: &StyleProgram,
    depth: StyleColorDepth,
    budget: &mut Option<&mut dyn RichStyleBudget>,
    recorder: Option<&mut crate::inspection::StyleAssignmentRecorder>,
) -> EngineResult<BTreeMap<String, PropertyValue>> {
    if budget.is_none() {
        return super::validation::style_program_values_inner(
            catalog, program, depth, budget, recorder,
        );
    }
    let mut scope = RichStyleScope::new(budget);
    let result = super::validation::style_program_values_inner(
        catalog,
        program,
        depth,
        &mut Some(&mut scope),
        recorder,
    );
    let retained = match &result {
        Ok(values) => rich_map_bytes(values, RichStyleMeasure::Resident)?,
        Err(_) => 0,
    };
    scope.finish(retained)?;
    result
}

pub(super) fn reserve_selection(
    properties: &BTreeSet<StylePropertyId>,
    property: StylePropertyId,
    name: &str,
    budget: &mut Option<&mut dyn RichStyleBudget>,
) -> EngineResult<()> {
    if budget.is_some()
        && matches!(name, "background-gradient" | "box-shadow")
        && !properties.contains(&property)
    {
        reserve_rich(
            budget,
            crate::style_value_residency::btree_entry_bytes::<StylePropertyId, ()>()
                .ok_or_else(overflow)?,
        )?;
    }
    Ok(())
}

pub(super) fn reserve_ir(
    catalog: &StyleCatalog,
    program: &StyleProgram,
    budget: &mut Option<&mut dyn RichStyleBudget>,
) -> EngineResult<()> {
    if budget.is_none() {
        return Ok(());
    }
    let mut bytes = 0_usize;
    for (property, value) in program.computed().values() {
        if catalog
            .get(*property)
            .is_some_and(|entry| entry.is_supported() && entry.name() == "background-gradient")
        {
            if let StyleValue::Gradient(Some(value)) = value {
                bytes = bytes
                    .checked_add(
                        value
                            .stops()
                            .len()
                            .checked_mul(core::mem::size_of::<sytui_protocol::StyleGradientStop>())
                            .ok_or_else(overflow)?,
                    )
                    .ok_or_else(overflow)?;
            }
        }
    }
    reserve_rich(budget, bytes)
}

pub(super) fn reserve_projection(
    catalog: &StyleCatalog,
    properties: &BTreeSet<StylePropertyId>,
    style: &StyleIR,
    budget: &mut Option<&mut dyn RichStyleBudget>,
) -> EngineResult<()> {
    if budget.is_none() {
        return Ok(());
    }
    let mut bytes = 0_usize;
    let mut composes_gradient = false;
    for property in properties {
        let Some(entry) = catalog.get(*property) else { continue };
        composes_gradient |= matches!(
            entry.name(),
            "gradient-from-color" | "gradient-via-color" | "gradient-to-color"
        );
        let entry = match entry.name() {
            "background-gradient" => rich_entry_storage(
                8,
                style
                    .paint()
                    .gradient()
                    .map_or(Some(0), |value| {
                        value
                            .stops()
                            .len()
                            .checked_mul(core::mem::size_of::<sytui_protocol::StyleGradientStop>())
                    })
                    .ok_or_else(overflow)?,
            )?,
            "box-shadow" => rich_entry_storage(6, 0)?,
            _ => 0,
        };
        bytes = bytes.checked_add(entry).ok_or_else(overflow)?;
    }
    if composes_gradient {
        // Stop utilities compose a retained `gradient` entry of at most from/via/to; reserve
        // that bound, and `project_values` releases whatever the final value does not keep.
        let stops = 3 * core::mem::size_of::<sytui_protocol::StyleGradientStop>();
        bytes = bytes.checked_add(rich_entry_storage(8, stops)?).ok_or_else(overflow)?;
    }
    reserve_rich(budget, bytes)
}

fn overflow() -> EngineError {
    EngineError::invalid_input("rich retained conversion storage overflowed")
}
