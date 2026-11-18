//! Admission of single compiled utilities and the storage bounds of compilations.

use super::{
    CompiledStyleDeclaration, CompiledStyleValue, StyleValueCompilation, StyleValueCompiler,
    StyleValueSlot, StyleValueSlotExpression,
};
use crate::style_value_residency::owned_value_bytes;
use crate::{
    ByteSpan, EngineError, EngineResult, RichStyleBudget, StyleCatalog, StyleLength,
    StylePropertyId, StyleValueType,
};
use crate::{RichStyleMeasure, RichStyleScope};

/// # Errors
///
/// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub fn compile_single_admitted(
    catalog: &StyleCatalog,
    source: &str,
    budget: &mut RichStyleScope<'_, '_>,
) -> EngineResult<StyleValueCompilation> {
    if source.is_empty()
        || source.len() > crate::MAX_UTILITY_LENGTH
        || source.chars().any(char::is_whitespace)
    {
        return Err(EngineError::invalid_input("expanded utility must be one bounded token"));
    }
    let checkpoint = budget.checkpoint();
    budget.reserve(single_compilation_bound(catalog, source.len()).ok_or_else(overflow)?)?;
    let result = (|| {
        let parsed = crate::tokenize_utility_list(source)
            .map_err(|_| EngineError::invalid_input("invalid expanded utility syntax"))?;
        if parsed.len() != 1 {
            return Err(EngineError::invalid_input("expanded utility must be one token"));
        }
        StyleValueCompiler::new(catalog)
            .compile_list(&parsed)
            .map_err(|error| EngineError::invalid_input(error.code()))
    })();
    let retained = result.as_ref().ok().map_or(Some(0), StyleValueCompilation::owned_storage_bytes);
    let Some(retained) = retained else {
        drop(result);
        budget.settle_since(checkpoint, 0)?;
        return Err(overflow());
    };
    budget.settle_since(checkpoint, retained)?;
    result
}

// Admit the complete bounded parser phase before it allocates. A single token
// can expand through one catalogue contract or one shorthand; extensions are
// deliberately not installed here. Returned owners settle to their capacities.
fn single_compilation_bound(catalog: &StyleCatalog, source: usize) -> Option<usize> {
    let contracts = catalog.utility_contracts().len();
    let targets = catalog
        .utility_contracts()
        .iter()
        .map(|entry| entry.properties().len())
        .max()
        .unwrap_or(1)
        .max(5);
    let target_capacity = targets.max(4).checked_next_power_of_two()?;
    let argument_capacity = source.checked_add(1)?.max(4).checked_next_power_of_two()?;
    let candidate_capacity = contracts.max(4).checked_next_power_of_two()?;
    let schema = catalog.entries().iter().try_fold(0_usize, |largest, entry| {
        Some(largest.max(schema_bytes(entry.value_type(), RichStyleMeasure::Clone)?))
    })?;
    let arguments = argument_capacity
        .checked_mul(core::mem::size_of::<String>())?
        .checked_add(source.checked_mul(2)?)?;
    // Slot definitions can coexist in the parser, declaration, compiler slot
    // store and returned slot store. Nested length/function scratch is bounded
    // by source characters and the existing function-depth limit.
    let per_value = schema
        .checked_add(arguments)?
        .checked_mul(4)?
        .checked_add(source.checked_mul(2 * core::mem::size_of::<StyleLength>())?)?
        .checked_add(source.checked_mul(super::MAX_STYLE_VALUE_FUNCTION_DEPTH.checked_add(4)?)?)?;
    let declarations = target_capacity
        .checked_mul(3)?
        .checked_mul(core::mem::size_of::<CompiledStyleDeclaration>())?;
    let slots =
        target_capacity.checked_mul(3)?.checked_mul(core::mem::size_of::<StyleValueSlot>())?;
    let prefixes = targets
        .checked_mul(crate::MAX_VARIANT_PREFIXES)?
        .checked_mul(core::mem::size_of::<ByteSpan>())?;
    let candidates = candidate_capacity
        .checked_mul(3)?
        .checked_mul(core::mem::size_of::<(&str, StylePropertyId, String)>())?
        .checked_add(contracts.checked_mul(source.max(16))?.checked_mul(2)?)?;
    crate::style_utility::single_token_storage_bound(source)?
        .checked_add(declarations)?
        .checked_add(slots)?
        .checked_add(prefixes)?
        .checked_add(candidates)?
        .checked_add(per_value.checked_mul(targets)?)?
        .checked_add(source.max(16).checked_mul(8)?)
}

impl StyleValueCompilation {
    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn into_declarations_admitted(
        self,
        budget: &mut dyn RichStyleBudget,
    ) -> EngineResult<Vec<CompiledStyleDeclaration>> {
        let slots_bytes = self
            .slots
            .iter()
            .try_fold(
                self.slots
                    .capacity()
                    .checked_mul(core::mem::size_of::<StyleValueSlot>())
                    .ok_or_else(overflow)?,
                |bytes, slot| bytes.checked_add(slot_bytes(slot, RichStyleMeasure::Resident)?),
            )
            .ok_or_else(overflow)?;
        let Self { declarations, slots, .. } = self;
        drop(slots);
        budget.release_after_drop(slots_bytes)?;
        Ok(declarations)
    }

    /// Return the heap bytes the compiled declarations own, or `None` on overflow.
    #[must_use]
    pub fn owned_storage_bytes(&self) -> Option<usize> {
        let mut bytes = self
            .declarations
            .capacity()
            .checked_mul(core::mem::size_of::<CompiledStyleDeclaration>())?
            .checked_add(
                self.slots.capacity().checked_mul(core::mem::size_of::<StyleValueSlot>())?,
            )?;
        for declaration in &self.declarations {
            bytes = bytes
                .checked_add(compiled_bytes(&declaration.value, RichStyleMeasure::Resident)?)?
                .checked_add(
                    declaration.provenance.rich_storage_bytes(RichStyleMeasure::Resident)?,
                )?;
        }
        for slot in &self.slots {
            bytes = bytes.checked_add(slot_bytes(slot, RichStyleMeasure::Resident)?)?;
        }
        Some(bytes)
    }
}
impl CompiledStyleDeclaration {
    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn into_value_admitted(
        self,
        budget: &mut dyn RichStyleBudget,
    ) -> EngineResult<(StylePropertyId, CompiledStyleValue)> {
        let bytes =
            self.provenance.rich_storage_bytes(RichStyleMeasure::Resident).ok_or_else(overflow)?;
        let Self { property, value, provenance } = self;
        drop(provenance);
        budget.release_after_drop(bytes)?;
        Ok((property, value))
    }
}

/// Return the bytes a compiled value retains under the given measure, or `None` on overflow.
#[must_use]
pub fn compiled_bytes(value: &CompiledStyleValue, measure: RichStyleMeasure) -> Option<usize> {
    match value {
        CompiledStyleValue::Static(value) => owned_value_bytes(value, measure),
        CompiledStyleValue::Length(value) => length_bytes(value),
        CompiledStyleValue::Slot(value) => slot_bytes(value, measure),
    }
}
fn length_bytes(value: &StyleLength) -> Option<usize> {
    match value {
        StyleLength::MinMax { minimum, maximum } => core::mem::size_of::<StyleLength>()
            .checked_mul(2)?
            .checked_add(length_bytes(minimum)?)?
            .checked_add(length_bytes(maximum)?),
        _ => Some(0),
    }
}
fn schema_bytes(value: &StyleValueType, measure: RichStyleMeasure) -> Option<usize> {
    match value {
        StyleValueType::Enum { values } => values.iter().try_fold(
            measure
                .count(values.len(), values.capacity())
                .checked_mul(core::mem::size_of::<String>())?,
            |bytes, value| bytes.checked_add(measure.count(value.len(), value.capacity())),
        ),
        _ => Some(0),
    }
}
fn slot_bytes(value: &StyleValueSlot, measure: RichStyleMeasure) -> Option<usize> {
    let expression = match &value.expression {
        StyleValueSlotExpression::Variable(reference) => reference.rich_storage_bytes(measure)?,
        StyleValueSlotExpression::Function { name, arguments } => arguments.iter().try_fold(
            measure.count(name.len(), name.capacity()).checked_add(
                measure
                    .count(arguments.len(), arguments.capacity())
                    .checked_mul(core::mem::size_of::<String>())?,
            )?,
            |bytes, value| bytes.checked_add(measure.count(value.len(), value.capacity())),
        )?,
    };
    schema_bytes(&value.value_type, measure)?.checked_add(expression)
}
fn overflow() -> EngineError {
    EngineError::invalid_input("authoring utility storage overflowed")
}
