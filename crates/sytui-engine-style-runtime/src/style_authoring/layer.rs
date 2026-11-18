use std::collections::BTreeMap;

use super::{AuthoringError, AuthoringResult};
use crate::{
    RichStyleBudget, STYLE_CORE_NAMESPACE, StyleCascadeInput, StyleCascadeLayer, StyleCatalog,
    StylePropertyId, StyleValue,
};
use crate::{RichStyleMeasure, RichStyleScope};
use crate::{btree_entry_bytes, owned_value_bytes};

struct Entry {
    value: StyleValue,
    order: usize,
}

// Compact equal-priority writes within one source layer. Cross-layer and CSS
// precedence still belong to the canonical cascade.
pub(super) struct Layer<'a> {
    catalog: &'a StyleCatalog,
    pub(super) kind: StyleCascadeLayer,
    values: BTreeMap<StylePropertyId, Entry>,
    next_order: usize,
}

impl<'a> Layer<'a> {
    pub(super) fn new(catalog: &'a StyleCatalog, kind: StyleCascadeLayer) -> Self {
        Self { catalog, kind, values: BTreeMap::new(), next_order: 0 }
    }

    pub(super) fn set(
        &mut self,
        name: &str,
        value: StyleValue,
        budget: &mut RichStyleScope<'_, '_>,
    ) -> AuthoringResult<()> {
        let property = self
            .catalog
            .get_by_name(STYLE_CORE_NAMESPACE, name)
            .ok_or(AuthoringError::invalid("canonical property"))?
            .id();
        self.set_property(property, value, budget)
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn set_property(
        &mut self,
        property: StylePropertyId,
        value: StyleValue,
        budget: &mut RichStyleScope<'_, '_>,
    ) -> AuthoringResult<()> {
        let entry =
            self.catalog.get(property).ok_or(AuthoringError::invalid("canonical property"))?;
        entry
            .validate_authorable_value(&value)
            .map_err(|_| AuthoringError::invalid("canonical property value"))?;
        let order = self.next_order;
        self.next_order = order.checked_add(1).ok_or_else(overflow)?;
        if !self.values.contains_key(&property) {
            budget.reserve(btree_entry_bytes::<StylePropertyId, Entry>().ok_or_else(overflow)?)?;
        }
        if let Some(previous) = self.values.insert(property, Entry { value, order }) {
            let bytes = owned_value_bytes(&previous.value, RichStyleMeasure::Resident)
                .ok_or_else(overflow)?;
            drop(previous);
            budget.release_after_drop(bytes)?;
        }
        Ok(())
    }

    pub(super) fn append_to(
        self,
        input: &mut StyleCascadeInput,
        budget: &mut RichStyleScope<'_, '_>,
    ) -> AuthoringResult<()> {
        let count = self.values.len();
        let backing = count
            .checked_mul(core::mem::size_of::<(StylePropertyId, Entry)>())
            .ok_or_else(overflow)?;
        budget.reserve(backing)?;
        let mut values = Vec::with_capacity(count);
        values.extend(self.values);
        budget.release_after_drop(
            count
                .checked_mul(btree_entry_bytes::<StylePropertyId, Entry>().ok_or_else(overflow)?)
                .ok_or_else(overflow)?,
        )?;
        // Orders are unique, so unstable sorting preserves every authored tie
        // without a second sort buffer or a value clone.
        values.sort_unstable_by_key(|(_, entry)| entry.order);
        for (property, entry) in values {
            input.push_with_budget(self.kind, property, entry.value, budget)?;
        }
        budget.release_after_drop(backing)?;
        Ok(())
    }
}

pub(super) fn enumeration(
    value: &str,
    budget: &mut dyn RichStyleBudget,
) -> AuthoringResult<StyleValue> {
    budget.reserve(value.len())?;
    Ok(StyleValue::Enum(value.to_owned()))
}
fn overflow() -> crate::EngineError {
    crate::EngineError::invalid_input("authoring layer storage overflowed")
}
