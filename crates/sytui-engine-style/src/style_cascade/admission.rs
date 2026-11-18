//! Admission of cascade input and the storage bounds of computed styles.

use std::collections::BTreeMap;

use super::{
    ComputedStyle, StyleCascade, StyleCascadeDeclaration, StyleCascadeInput, StyleCascadeLayer,
    StyleCascadeValue, ensure_source_declaration_bound,
    resolution::{CascadeCandidate, CascadeWinner},
};
use crate::style_value_residency::{btree_entry_bytes, owned_value_bytes};
use crate::{EngineError, EngineResult, RichStyleBudget, StylePropertyId, StyleValue};
use crate::{RichStyleMeasure, RichStyleScope, reserve_rich_vector};

fn overflow() -> EngineError {
    EngineError::invalid_input("authoring cascade storage overflowed")
}

impl StyleCascadeInput {
    // The caller admits each value before transferring it and uses this path for
    // every insertion, so the existing vector backing is already charged.
    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn push_with_budget(
        &mut self,
        layer: StyleCascadeLayer,
        property: StylePropertyId,
        value: StyleValue,
        budget: &mut dyn RichStyleBudget,
    ) -> EngineResult<()> {
        ensure_source_declaration_bound(self.len().checked_add(1).ok_or_else(overflow)?)
            .map_err(|error| EngineError::invalid_input(error.to_string()))?;
        let mut charged = self
            .declarations
            .capacity()
            .checked_mul(core::mem::size_of::<StyleCascadeDeclaration>())
            .ok_or_else(overflow)?;
        reserve_rich_vector(&mut self.declarations, 1, &mut charged, budget)?;
        self.push(layer, property, value)
            .map_err(|error| EngineError::invalid_input(error.to_string()))
    }

    /// Return the heap bytes the declarations own, or `None` on overflow.
    #[must_use]
    pub fn owned_storage_bytes(&self) -> Option<usize> {
        self.declarations.iter().try_fold(
            self.declarations
                .capacity()
                .checked_mul(core::mem::size_of::<StyleCascadeDeclaration>())?,
            |bytes, declaration| {
                bytes.checked_add(owned_value_bytes(
                    declaration.value(),
                    RichStyleMeasure::Resident,
                )?)
            },
        )
    }
}

impl ComputedStyle {
    /// Return the heap bytes the computed values own, or `None` on overflow.
    #[must_use]
    pub fn owned_storage_bytes(&self) -> Option<usize> {
        self.values.values().try_fold(
            self.values
                .len()
                .checked_mul(btree_entry_bytes::<StylePropertyId, StyleCascadeValue>()?)?,
            |bytes, value| {
                bytes.checked_add(owned_value_bytes(value.value(), RichStyleMeasure::Resident)?)
            },
        )
    }
}

impl StyleCascade<'_> {
    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn resolve_with_budget(
        &self,
        input: &StyleCascadeInput,
        transition: &[crate::MotionSampledValue],
        budget: &mut dyn RichStyleBudget,
    ) -> EngineResult<ComputedStyle> {
        let mut parent = Some(budget);
        let mut scope = RichStyleScope::new(&mut parent);
        let result = self.resolve_admitted(input, transition, &mut scope);
        let retained = result
            .as_ref()
            .ok()
            .map_or(Some(0), ComputedStyle::owned_storage_bytes)
            .ok_or_else(overflow)?;
        scope.finish(retained)?;
        result
    }

    fn resolve_admitted(
        &self,
        input: &StyleCascadeInput,
        transition: &[crate::MotionSampledValue],
        budget: &mut RichStyleScope<'_, '_>,
    ) -> EngineResult<ComputedStyle> {
        ensure_source_declaration_bound(input.len())
            .map_err(|error| EngineError::invalid_input(error.to_string()))?;
        let transition = super::transition::Transition::admit(self.catalog, transition)?;
        let checkpoint = budget.checkpoint();
        let borrowed_map = self
            .catalog
            .len()
            .checked_mul(
                btree_entry_bytes::<StylePropertyId, CascadeWinner<&StyleValue, ()>>()
                    .ok_or_else(overflow)?,
            )
            .ok_or_else(overflow)?;
        let candidates = candidate_capacity_bound(self, input)?;
        // BTreeMap collection may hold its input vector and stable-sort scratch
        // before building nodes. Both buffers are bounded by the entry count.
        let collect = self
            .catalog
            .len()
            .checked_mul(
                2 * core::mem::size_of::<(StylePropertyId, CascadeWinner<&StyleValue, ()>)>(),
            )
            .ok_or_else(overflow)?;
        budget.reserve(
            borrowed_map
                .checked_add(candidates)
                .and_then(|bytes| bytes.checked_add(collect))
                .ok_or_else(overflow)?,
        )?;
        let mut values = self
            .resolve_borrowed(input)
            .map_err(|error| EngineError::invalid_input(error.to_string()))?;
        budget.settle_since(checkpoint, borrowed_map)?;
        if let Some(transition) = transition {
            transition.compose(&mut values)?;
        }
        let map = values
            .len()
            .checked_mul(
                btree_entry_bytes::<StylePropertyId, StyleCascadeValue>().ok_or_else(overflow)?,
            )
            .ok_or_else(overflow)?;
        let payload = values
            .values()
            .try_fold(0_usize, |bytes, winner| {
                bytes.checked_add(owned_value_bytes(winner.value, RichStyleMeasure::Clone)?)
            })
            .ok_or_else(overflow)?;
        let collect = values
            .len()
            .checked_mul(2 * core::mem::size_of::<(StylePropertyId, StyleCascadeValue)>())
            .ok_or_else(overflow)?;
        budget.reserve(
            map.checked_add(payload)
                .and_then(|bytes| bytes.checked_add(collect))
                .ok_or_else(overflow)?,
        )?;
        let values = values
            .into_iter()
            .map(|(property, winner)| {
                (
                    property,
                    StyleCascadeValue {
                        value: winner.value.clone(),
                        provenance: winner.provenance,
                        priority: winner.priority,
                    },
                )
            })
            .collect::<BTreeMap<_, _>>();
        Ok(ComputedStyle { values })
    }
}

fn candidate_capacity_bound(
    cascade: &StyleCascade<'_>,
    input: &StyleCascadeInput,
) -> EngineResult<usize> {
    let count = input
        .declarations()
        .iter()
        .try_fold(input.len(), |count, declaration| {
            let additional = cascade
                .catalog
                .get(declaration.property())
                .map_or(0, |entry| crate::style_catalog::shorthand_properties(entry.name()).len());
            count.checked_add(additional)
        })
        .ok_or_else(overflow)?;
    let mut capacity = input.len();
    let mut previous = 0;
    while capacity < count {
        previous = capacity;
        capacity = capacity.checked_mul(2).ok_or_else(overflow)?.max(4);
    }
    capacity
        .checked_add(previous)
        .and_then(|count| {
            count.checked_mul(core::mem::size_of::<CascadeCandidate<&StyleValue, ()>>())
        })
        .ok_or_else(overflow)
}
