//! Accounting of the rich style storage the tree retains per node.

use std::collections::BTreeMap;

use sytui_protocol::{PropertyValue, StyleGradientStop};

use crate::{BTREE_NODE_ALLOCATION_FLOOR, RichStyleMeasure};
use crate::{EngineError, EngineResult, RichStyleBudget};
use crate::{release_rich, reserve_rich};

use super::{Engine, EngineState};

impl Engine {
    pub(super) fn update_rich_candidate(
        &mut self,
        mut budget: Option<&mut dyn RichStyleBudget>,
        operation: impl for<'scope> FnOnce(
            &mut EngineState,
            &mut Option<&'scope mut dyn RichStyleBudget>,
        ) -> EngineResult<()>,
    ) -> EngineResult<()> {
        #[cfg(feature = "unsent-mutations")]
        if budget.is_none() && self.state.authoring.theme.is_some() {
            return Err(super::authoring::missing_budget());
        }
        let previous_bytes = if budget.is_some() { self.rich_style_resident_bytes()? } else { 0 };
        let clone_bytes = if budget.is_some() { self.rich_style_clone_reservation()? } else { 0 };
        reserve_rich(&mut budget, clone_bytes)?;
        super::record_engine_state_clone_for_test();
        let mut candidate = self.state.clone();
        let result = if budget.is_some() {
            let owned = candidate.rich_style_bytes(RichStyleMeasure::Resident)?;
            let mut scope = crate::RichStyleScope::with_existing(&mut budget, owned);
            let result = operation(&mut candidate, &mut Some(&mut scope));
            let retained = candidate.rich_style_bytes(RichStyleMeasure::Resident)?;
            scope.finish(retained)?;
            result
        } else {
            operation(&mut candidate, &mut budget)
        };
        if let Err(error) = result {
            let bytes = if budget.is_some() {
                candidate.rich_style_bytes(RichStyleMeasure::Resident)?
            } else {
                0
            };
            drop(candidate);
            release_rich(&mut budget, bytes)?;
            return Err(error);
        }
        let previous = core::mem::replace(&mut self.state, candidate);
        drop(previous);
        release_rich(&mut budget, previous_bytes)
    }

    /// Mutate this engine directly, sparing the second clone `update_rich_candidate` holds. A
    /// failed operation may leave it partly applied, so the caller must then discard it.
    pub(super) fn update_rich_in_place(
        &mut self,
        budget: &mut dyn RichStyleBudget,
        operation: impl for<'scope> FnOnce(
            &mut EngineState,
            &mut Option<&'scope mut dyn RichStyleBudget>,
        ) -> EngineResult<()>,
    ) -> EngineResult<()> {
        let mut budget = Some(budget);
        let owned = self.rich_style_resident_bytes()?;
        let mut scope = crate::RichStyleScope::with_existing(&mut budget, owned);
        let result = operation(&mut self.state, &mut Some(&mut scope));
        let retained = self.state.rich_style_bytes(RichStyleMeasure::Resident)?;
        scope.finish(retained)?;
        result
    }

    /// Measure owned rich values without encoding or copying them.
    ///
    /// # Errors
    /// Refuses arithmetic overflow in the resident charge.
    pub fn rich_style_resident_bytes(&self) -> EngineResult<usize> {
        self.state.rich_style_bytes(RichStyleMeasure::Resident)
    }

    /// Measure the new ownership created by a deep engine clone.
    ///
    /// # Errors
    /// Refuses arithmetic overflow in the clone charge.
    pub fn rich_style_clone_reservation(&self) -> EngineResult<usize> {
        self.state.rich_style_bytes(RichStyleMeasure::Clone)
    }

    /// Reserve rich ownership, then clone. The caller holds the charge as long as the clone.
    ///
    /// # Errors
    /// Refuses quota exhaustion or unrepresentable ownership before allocation.
    pub fn try_clone_rich(&self, budget: &mut dyn RichStyleBudget) -> EngineResult<Self> {
        budget.reserve(self.rich_style_clone_reservation()?)?;
        Ok(self.clone())
    }

    /// [`Self::try_clone_rich`] for a clone that will replace this engine: the retained layout
    /// tree moves into the clone, so a failed commit leaves this engine to rebuild it.
    ///
    /// # Errors
    /// Refuses quota exhaustion or unrepresentable ownership before allocation.
    pub fn try_fork_rich_for_commit(
        &mut self,
        budget: &mut dyn RichStyleBudget,
    ) -> EngineResult<Self> {
        budget.reserve(self.rich_style_clone_reservation()?)?;
        Ok(self.fork_for_commit())
    }
}

impl EngineState {
    pub(super) fn rich_style_bytes(&self, measure: RichStyleMeasure) -> EngineResult<usize> {
        let mut total = self.nodes.rich_bytes(measure)?;
        total = total
            .checked_add(self.style_theme.rich_style_bytes(measure).ok_or_else(overflow)?)
            .ok_or_else(overflow)?;
        #[cfg(feature = "unsent-mutations")]
        {
            total = total.checked_add(self.compiled_style_bytes(measure)?).ok_or_else(overflow)?;
        }
        for program in self.style_programs.values() {
            let bytes = program.rich_style_bytes(measure).ok_or_else(overflow)?;
            if bytes != 0 {
                total = total
                    .checked_add(bytes)
                    .and_then(|value| {
                        value.checked_add(crate::btree_entry_bytes::<
                            crate::StyleProgramId,
                            crate::StyleProgram,
                        >()?)
                    })
                    .ok_or_else(overflow)?;
            }
        }
        Ok(total)
    }
}

/// What class compilation and style authoring retain beside the nodes: the authored theme, the
/// compiler cache and the captured program.
#[cfg(feature = "unsent-mutations")]
impl EngineState {
    fn compiled_style_bytes(&self, measure: RichStyleMeasure) -> EngineResult<usize> {
        let mut total = 0_usize;
        if let Some(theme) = &self.authoring.theme {
            total = total
                .checked_add(crate::StyleAuthoringTheme::source_bytes(&theme.source)?)
                .ok_or_else(overflow)?;
        }
        if let Some(compiler) = &self.style_compiler {
            total = total
                .checked_add(compiler.cache().rich_style_bytes(measure).ok_or_else(overflow)?)
                .ok_or_else(overflow)?;
        }
        if let Some(capture) = &self.style_capture {
            total = total
                .checked_add(capture.rich_style_bytes(measure).ok_or_else(overflow)?)
                .ok_or_else(overflow)?;
        }
        Ok(total)
    }
}

pub(super) fn rich_node_bytes(
    node: &crate::node::RetainedNode,
    measure: RichStyleMeasure,
) -> EngineResult<usize> {
    let mut total = 0_usize;
    for map in [&node.properties, &node.inline_styles, &node.class_styles] {
        total = total.checked_add(rich_map_bytes(map, measure)?).ok_or_else(overflow)?;
    }
    #[cfg(feature = "unsent-mutations")]
    if let Some(authoring) = &node.authoring {
        return total.checked_add(authoring.owned_bytes()?).ok_or_else(overflow);
    }
    total.checked_add(rich_map_bytes(&node.styles, measure)?).ok_or_else(overflow)
}

pub(super) fn rich_map_bytes(
    values: &BTreeMap<String, PropertyValue>,
    measure: RichStyleMeasure,
) -> EngineResult<usize> {
    let mut total = 0_usize;
    for (name, value) in values {
        let entry = rich_entry_bytes(measure.count(name.len(), name.capacity()), value, measure)?;
        total = total.checked_add(entry).ok_or_else(overflow)?;
    }
    Ok(total)
}

fn rich_backing(value: &PropertyValue, measure: RichStyleMeasure) -> EngineResult<Option<usize>> {
    Ok(match value {
        PropertyValue::Gradient(Some(gradient)) => Some(match measure {
            RichStyleMeasure::Resident => gradient.owned_capacity_bytes(),
            RichStyleMeasure::Clone => gradient
                .stops()
                .len()
                .checked_mul(core::mem::size_of::<StyleGradientStop>())
                .ok_or_else(overflow)?,
        }),
        PropertyValue::Gradient(None) | PropertyValue::Shadow(_) => Some(0),
        _ => None,
    })
}

fn rich_entry_bytes(
    name_bytes: usize,
    value: &PropertyValue,
    measure: RichStyleMeasure,
) -> EngineResult<usize> {
    let Some(backing) = rich_backing(value, measure)? else {
        return Ok(0);
    };
    rich_entry_storage(name_bytes, backing)
}

pub(super) fn rich_entry_storage(name_bytes: usize, backing: usize) -> EngineResult<usize> {
    BTREE_NODE_ALLOCATION_FLOOR
        .checked_add(core::mem::size_of::<(String, PropertyValue)>())
        .and_then(|bytes| bytes.checked_add(name_bytes))
        .and_then(|bytes| bytes.checked_add(backing))
        .ok_or_else(overflow)
}

pub(super) fn insert_style_value(
    map: &mut BTreeMap<String, PropertyValue>,
    name: &str,
    value: &PropertyValue,
    budget: &mut Option<&mut dyn RichStyleBudget>,
) -> EngineResult<()> {
    if map.get(name) == Some(value) {
        return Ok(());
    }
    let mut before = 0;
    let mut additional = 0;
    if budget.is_some() {
        let existing = map.get_key_value(name);
        let (old_backing, key_capacity) = match existing {
            Some((key, previous)) => {
                before = rich_entry_bytes(key.capacity(), previous, RichStyleMeasure::Resident)?;
                (rich_backing(previous, RichStyleMeasure::Resident)?.unwrap_or(0), key.capacity())
            }
            None => (0, name.len()),
        };
        let new_backing = rich_backing(value, RichStyleMeasure::Clone)?.unwrap_or(0);
        let after = rich_entry_bytes(key_capacity, value, RichStyleMeasure::Clone)?;
        let old_metadata = before.checked_sub(old_backing).ok_or_else(overflow)?;
        let new_metadata = after.checked_sub(new_backing).ok_or_else(overflow)?;
        additional = new_backing
            .checked_add(new_metadata.saturating_sub(old_metadata))
            .ok_or_else(overflow)?;
        reserve_rich(budget, additional)?;
    }
    if let Some(previous) = map.get_mut(name) {
        *previous = value.clone();
    } else {
        map.insert(name.to_owned(), value.clone());
    }
    if budget.is_some() {
        let (key, current) = map
            .get_key_value(name)
            .ok_or_else(|| EngineError::internal("inserted style value disappeared"))?;
        let after = rich_entry_bytes(key.capacity(), current, RichStyleMeasure::Resident)?;
        let released = before
            .checked_add(additional)
            .and_then(|live| live.checked_sub(after))
            .ok_or_else(overflow)?;
        release_rich(budget, released)?;
    }
    Ok(())
}

#[cfg(feature = "unsent-mutations")]
pub(super) fn remove_style_value(
    map: &mut BTreeMap<String, PropertyValue>,
    name: &str,
    budget: &mut Option<&mut dyn RichStyleBudget>,
) -> EngineResult<bool> {
    let bytes = if budget.is_some() {
        map.get_key_value(name)
            .map(|(key, value)| rich_entry_bytes(key.capacity(), value, RichStyleMeasure::Resident))
            .transpose()?
            .unwrap_or(0)
    } else {
        0
    };
    let removed = map.remove(name).is_some();
    release_rich(budget, bytes)?;
    Ok(removed)
}

pub(super) fn overflow() -> EngineError {
    EngineError::invalid_input("rich style resident-byte accounting overflowed")
}
