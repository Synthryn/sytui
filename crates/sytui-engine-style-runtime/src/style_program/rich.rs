use super::{
    CompiledStyleValue, StyleCatalog, StyleDeclarations, StyleProgram, StyleProgramError,
    StyleProgramWinnerCapture, StylePropertyId, StyleTheme, StyleValueCompilation,
    StyleValueSource, compile_style_program_inner, source_for,
};
use crate::{RichStyleMeasure, RichStyleScope, release_rich, reserve_rich};
use crate::{btree_entry_bytes, is_rich, value_bytes};

impl StyleProgram {
    /// # Errors
    ///
    /// Returns [`StyleProgramError`] when the input or the current state is rejected.
    pub fn compile_with_rich_budget(
        catalog: &StyleCatalog,
        theme: &StyleTheme,
        compilation: &StyleValueCompilation,
        budget: &mut dyn crate::RichStyleBudget,
    ) -> Result<Self, StyleProgramError> {
        Self::compile_scoped(catalog, theme, compilation, false, budget)
    }

    /// Compile with winner capture under the same rich-residency scope.
    pub(crate) fn compile_with_inspection_and_rich_budget(
        catalog: &StyleCatalog,
        theme: &StyleTheme,
        compilation: &StyleValueCompilation,
        budget: &mut dyn crate::RichStyleBudget,
    ) -> Result<Self, StyleProgramError> {
        Self::compile_scoped(catalog, theme, compilation, true, budget)
    }

    fn compile_scoped(
        catalog: &StyleCatalog,
        theme: &StyleTheme,
        compilation: &StyleValueCompilation,
        capture_winners: bool,
        budget: &mut dyn crate::RichStyleBudget,
    ) -> Result<Self, StyleProgramError> {
        let mut parent = Some(budget);
        let mut scope = RichStyleScope::new(&mut parent);
        let result = compile_style_program_inner(
            catalog,
            None,
            theme,
            compilation,
            capture_winners,
            &mut Some(&mut scope),
        );
        let retained = match &result {
            Ok(value) => value.rich_style_bytes(RichStyleMeasure::Resident).ok_or_else(overflow)?,
            Err(_) => 0,
        };
        scope.finish(retained).map_err(StyleProgramError::Resource)?;
        result
    }
}

fn source_bytes(
    value: Option<&StyleValueSource>,
    measure: RichStyleMeasure,
) -> Option<(usize, usize)> {
    match value {
        Some(StyleValueSource::Literal(value)) if is_rich(value) => Some((
            btree_entry_bytes::<StylePropertyId, StyleValueSource>()?,
            value_bytes(value, measure)?,
        )),
        _ => Some((0, 0)),
    }
}

pub(super) fn set_local_source(
    local: &mut StyleDeclarations,
    property: StylePropertyId,
    value: &CompiledStyleValue,
    budget: &mut Option<&mut dyn crate::RichStyleBudget>,
) -> Result<bool, StyleProgramError> {
    let mut before = (0_usize, 0_usize);
    let mut additional = 0;
    if budget.is_some() {
        before =
            source_bytes(local.get(property), RichStyleMeasure::Resident).ok_or_else(overflow)?;
        let next = match value {
            CompiledStyleValue::Static(value) if is_rich(value) => (
                btree_entry_bytes::<StylePropertyId, StyleValueSource>().ok_or_else(overflow)?,
                value_bytes(value, RichStyleMeasure::Clone).ok_or_else(overflow)?,
            ),
            _ => (0, 0),
        };
        additional = next.1.checked_add(next.0.saturating_sub(before.0)).ok_or_else(overflow)?;
        reserve_rich(budget, additional).map_err(StyleProgramError::Resource)?;
    }
    let Some(source) = source_for(value) else {
        return Ok(false);
    };
    let previous = local.set(property, source);
    drop(previous);
    if budget.is_some() {
        let after =
            source_bytes(local.get(property), RichStyleMeasure::Resident).ok_or_else(overflow)?;
        let released = before
            .0
            .checked_add(before.1)
            .and_then(|bytes| bytes.checked_add(additional))
            .and_then(|bytes| bytes.checked_sub(after.0.checked_add(after.1)?))
            .ok_or_else(overflow)?;
        release_rich(budget, released).map_err(StyleProgramError::Resource)?;
    }
    Ok(true)
}

pub(super) fn reserve_compilation_clone(
    compilation: &StyleValueCompilation,
    budget: &mut Option<&mut dyn crate::RichStyleBudget>,
) -> Result<(), StyleProgramError> {
    if budget.is_some() {
        reserve_rich(
            budget,
            compilation.rich_style_bytes(RichStyleMeasure::Clone).ok_or_else(overflow)?,
        )
        .map_err(StyleProgramError::Resource)?;
    }
    Ok(())
}

pub(super) fn reserve_winner(
    property: StylePropertyId,
    value: &CompiledStyleValue,
    capture: &StyleProgramWinnerCapture,
    budget: &mut Option<&mut dyn crate::RichStyleBudget>,
) -> Result<(), StyleProgramError> {
    if budget.is_some()
        && matches!(value, CompiledStyleValue::Static(value) if is_rich(value))
        && !capture.local.contains_key(&property)
    {
        reserve_rich(budget, btree_entry_bytes::<StylePropertyId, usize>().ok_or_else(overflow)?)
            .map_err(StyleProgramError::Resource)?;
    }
    Ok(())
}

fn overflow() -> StyleProgramError {
    StyleProgramError::Resource(crate::EngineError::invalid_input(
        "rich program storage overflowed",
    ))
}
