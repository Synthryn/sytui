use std::collections::BTreeMap;

use super::{expanded_properties, resolution::CascadeWinner};
use crate::{
    EngineError, EngineResult, MAX_MOTION_PROPERTIES, MotionSampleKind, MotionSampledValue,
    StyleCatalog, StylePropertyId, StyleValue,
};

// A shorthand contributes its own identity and at most four physical sides.
// Borrowing the samples avoids a second owned value table before admission.
pub(super) struct Transition<'a> {
    values: [Option<(StylePropertyId, &'a StyleValue)>; MAX_MOTION_PROPERTIES * 5],
    len: usize,
}

impl<'a> Transition<'a> {
    pub(super) fn admit(
        catalog: &StyleCatalog,
        samples: &'a [MotionSampledValue],
    ) -> EngineResult<Option<Self>> {
        if samples.is_empty() {
            return Ok(None);
        }
        if samples.len() > MAX_MOTION_PROPERTIES {
            return Err(EngineError::invalid_input("transition sample property limit exceeded"));
        }
        let mut result = Self { values: [None; MAX_MOTION_PROPERTIES * 5], len: 0 };
        for (index, sample) in samples.iter().enumerate() {
            let property = sample.property();
            if samples[..index].iter().any(|previous| previous.property().id() == property.id()) {
                return Err(EngineError::invalid_input("duplicate transition sample property"));
            }
            let entry = catalog.get(property.id()).ok_or_else(|| {
                EngineError::invalid_input("transition sample property is not in the catalog")
            })?;
            if entry.name() != property.name()
                || entry.value_type() != property.value_type()
                || entry.invalidation() != property.invalidation()
                || matches!(sample.kind(), MotionSampleKind::Unsupported)
            {
                return Err(EngineError::invalid_input("transition sample contract mismatch"));
            }
            let (properties, length) = expanded_properties(catalog, property.id(), entry.name())
                .map_err(|error| EngineError::invalid_input(error.to_string()))?;
            for id in properties.into_iter().take(length) {
                let target = catalog.get(id).ok_or_else(|| {
                    EngineError::invalid_input("transition sample target is not in the catalog")
                })?;
                if !target.is_supported() || !target.is_authorable() {
                    return Err(EngineError::invalid_input(
                        "transition sample target is not authorable",
                    ));
                }
                if crate::style_ir::StyleIR::retained_property_name(target.name()).is_none() {
                    return Err(EngineError::invalid_input(
                        "transition sample target has no retained style representation",
                    ));
                }
                target
                    .validate_value(sample.value())
                    .map_err(|error| EngineError::invalid_input(error.to_string()))?;
                let slot = result.values.get_mut(result.len).ok_or_else(|| {
                    EngineError::invalid_input("transition sample expansion limit exceeded")
                })?;
                *slot = Some((id, sample.value()));
                result.len += 1;
            }
        }
        Ok(Some(result))
    }

    pub(super) fn compose(
        &self,
        values: &mut BTreeMap<StylePropertyId, CascadeWinner<&'a StyleValue, ()>>,
    ) -> EngineResult<()> {
        for (property, value) in self.values[..self.len].iter().flatten() {
            let winner = values.get_mut(property).ok_or_else(|| {
                EngineError::internal("admitted transition property disappeared from the cascade")
            })?;
            // A running transition wins after authored importance. Preserve its
            // underlying source provenance so withdrawal restores that source,
            // without inventing a ninth application layer.
            winner.value = value;
            winner.provenance = winner.provenance.with_transition();
        }
        Ok(())
    }
}
