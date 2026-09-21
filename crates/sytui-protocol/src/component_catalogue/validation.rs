//! Name matching and lookup validation for catalogue metadata.

use super::{canonicalization::COMPONENT_CATALOGUE, model::ComponentCatalogueMetadata};

impl ComponentCatalogueMetadata {
    /// Return whether the canonical name or one of its aliases matches `name`.
    #[must_use]
    pub fn matches(&self, name: &str) -> bool {
        self.name == name || self.aliases.contains(&name)
    }
}

/// Find one component by canonical name or alias.
#[must_use]
pub fn component_catalogue_entry(name: &str) -> Option<&'static ComponentCatalogueMetadata> {
    COMPONENT_CATALOGUE.iter().find(|entry| entry.matches(name))
}
