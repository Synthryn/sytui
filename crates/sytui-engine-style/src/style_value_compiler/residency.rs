use super::model::{CompiledStyleDeclaration, CompiledStyleValue};
use crate::{EngineError, EngineResult, RichStyleBudget, StylePropertyId, UtilityToken};
use crate::{RichStyleMeasure, release_rich, reserve_rich, reserve_rich_vector};

pub(super) struct DeclarationBuffer {
    pub(super) values: Vec<CompiledStyleDeclaration>,
    rich: bool,
    charged: usize,
}

impl DeclarationBuffer {
    pub(super) fn new(capacity: usize) -> Self {
        Self { values: Vec::with_capacity(capacity), rich: false, charged: 0 }
    }

    pub(super) fn push(
        &mut self,
        property: StylePropertyId,
        value: CompiledStyleValue,
        token: &UtilityToken,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<()> {
        let rich = budget.is_some()
            && matches!(&value, CompiledStyleValue::Static(value) if crate::style_value_residency::is_rich(value));
        if rich {
            // Rich utility syntax currently emits absence, not an owned payload.
            // Its declaration and source-prefix vector still acquire ownership.
            let bytes = token
                .prefixes()
                .len()
                .checked_mul(core::mem::size_of::<crate::ByteSpan>())
                .ok_or_else(overflow)?;
            reserve_rich(budget, bytes)?;
        }
        if rich || self.rich {
            if let Some(owner) = budget.as_mut() {
                reserve_rich_vector(&mut self.values, 1, &mut self.charged, *owner)?;
            }
            self.rich = true;
        }
        self.values.push(CompiledStyleDeclaration {
            property,
            value,
            provenance: token.provenance(),
        });
        Ok(())
    }

    pub(super) fn extend(
        &mut self,
        other: Self,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<()> {
        if self.rich || other.rich {
            if let Some(owner) = budget.as_mut() {
                reserve_rich_vector(
                    &mut self.values,
                    other.values.len(),
                    &mut self.charged,
                    *owner,
                )?;
            }
            self.rich = true;
        }
        let previous = other.charged;
        self.values.extend(other.values);
        release_rich(budget, previous)
    }

    pub(super) fn truncate(
        &mut self,
        length: usize,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<()> {
        let mut released = 0_usize;
        if self.rich {
            for declaration in &self.values[length..] {
                if let CompiledStyleValue::Static(value) = &declaration.value {
                    if crate::style_value_residency::is_rich(value) {
                        released = released
                            .checked_add(
                                crate::style_value_residency::value_bytes(
                                    value,
                                    RichStyleMeasure::Resident,
                                )
                                .ok_or_else(overflow)?,
                            )
                            .and_then(|bytes| {
                                bytes.checked_add(
                                    declaration
                                        .provenance
                                        .rich_storage_bytes(RichStyleMeasure::Resident)?,
                                )
                            })
                            .ok_or_else(overflow)?;
                    }
                }
            }
        }
        self.values.truncate(length);
        if self.rich && !self.values.iter().any(|declaration| matches!(&declaration.value, CompiledStyleValue::Static(value) if crate::style_value_residency::is_rich(value))) {
            released = released.checked_add(self.charged).ok_or_else(overflow)?;
            self.rich = false;
            self.charged = 0;
        }
        release_rich(budget, released)
    }
}

fn overflow() -> EngineError {
    EngineError::invalid_input("rich declaration storage overflowed")
}

pub(super) fn budget_error(
    error: EngineError,
    span: crate::ByteSpan,
    property: Option<StylePropertyId>,
) -> super::model::StyleValueCompileError {
    super::validation::compile_error(
        super::model::StyleValueCompileErrorKind::LimitExceeded,
        span,
        property,
        "rich style storage",
        error.to_string(),
    )
}

impl super::compilation::StyleValueCompiler<'_> {
    /// # Errors
    ///
    /// Returns [`StyleValueCompileError`] when the input or the current state is rejected.
    pub fn compile_list_with_rich_budget(
        &mut self,
        parsed: &crate::ParsedUtilityList,
        active: Option<&[bool]>,
        budget: &mut dyn RichStyleBudget,
    ) -> Result<super::model::StyleValueCompilation, super::model::StyleValueCompileError> {
        let mut parent = Some(budget);
        let mut scope = crate::RichStyleScope::new(&mut parent);
        let result = self.compile_list_inner(parsed, active, &mut Some(&mut scope));
        let retained = match &result {
            Ok(value) => value
                .rich_style_bytes(RichStyleMeasure::Resident)
                .ok_or_else(|| budget_error(overflow(), parsed.span(), None))?,
            Err(_) => 0,
        };
        scope.finish(retained).map_err(|error| budget_error(error, parsed.span(), None))?;
        result
    }
}
