use super::{
    StyleComputedStyle, StyleDependencySet, StylePropertyId, StyleThemeDiagnostic,
    StyleTokenReference, StyleValueProvenance,
};
use crate::style_value_residency::{btree_entry_bytes, is_rich, property_map_bytes, string_bytes};
use crate::{RichStyleMeasure, vector_bytes};

impl StyleTokenReference {
    pub(crate) fn rich_storage_bytes(&self, measure: RichStyleMeasure) -> Option<usize> {
        string_bytes(&self.namespace.0, measure).checked_add(string_bytes(&self.name, measure))
    }
}

pub(super) fn token_vector_bytes(
    values: &Vec<StyleTokenReference>,
    measure: RichStyleMeasure,
) -> Option<usize> {
    values.iter().try_fold(vector_bytes(values, measure)?, |bytes, value| {
        bytes.checked_add(value.rich_storage_bytes(measure)?)
    })
}

impl StyleDependencySet {
    pub(crate) fn rich_storage_bytes(&self, measure: RichStyleMeasure) -> Option<usize> {
        self.tokens.iter().try_fold(0_usize, |bytes, value| {
            bytes
                .checked_add(btree_entry_bytes::<StyleTokenReference, ()>()?)?
                .checked_add(value.rich_storage_bytes(measure)?)
        })
    }
}

impl StyleComputedStyle {
    /// Return the bytes of rich style storage the computed values retain, or `None` on overflow.
    #[must_use]
    pub fn rich_style_bytes(&self, measure: RichStyleMeasure) -> Option<usize> {
        let mut bytes = property_map_bytes(&self.values, measure)?;
        if bytes == 0 {
            return Some(0);
        }
        for (property, _) in self.values.iter().filter(|(_, value)| is_rich(value)) {
            if let Some(provenance) = self.provenance.get(property) {
                bytes = bytes
                    .checked_add(btree_entry_bytes::<StylePropertyId, StyleValueProvenance>()?)?
                    .checked_add(token_vector_bytes(&provenance.token_chain, measure)?)?;
            }
            if let Some(dependencies) = self.property_dependencies.get(property) {
                bytes = bytes
                    .checked_add(btree_entry_bytes::<StylePropertyId, StyleDependencySet>()?)?
                    .checked_add(dependencies.rich_storage_bytes(measure)?)?;
            }
        }
        for token in &self.dependencies.tokens {
            if self.property_dependencies.iter().any(|(property, dependencies)| {
                self.values.get(property).is_some_and(is_rich)
                    && dependencies.tokens.contains(token)
            }) {
                bytes = bytes
                    .checked_add(btree_entry_bytes::<StyleTokenReference, ()>()?)?
                    .checked_add(token.rich_storage_bytes(measure)?)?;
            }
        }
        let rich_diagnostic = |diagnostic: &&StyleThemeDiagnostic| {
            diagnostic
                .property
                .is_some_and(|property| self.values.get(&property).is_some_and(is_rich))
        };
        if self.diagnostics.iter().any(|diagnostic| rich_diagnostic(&diagnostic)) {
            bytes = bytes.checked_add(vector_bytes(&self.diagnostics, measure)?)?;
        }
        for diagnostic in self.diagnostics.iter().filter(rich_diagnostic) {
            bytes = bytes
                .checked_add(string_bytes(&diagnostic.message, measure))?
                .checked_add(token_vector_bytes(&diagnostic.provenance, measure)?)?;
            if let Some(token) = &diagnostic.token {
                bytes = bytes.checked_add(token.rich_storage_bytes(measure)?)?;
            }
        }
        Some(bytes)
    }
}
