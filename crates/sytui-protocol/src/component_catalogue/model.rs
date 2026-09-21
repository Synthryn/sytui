//! Public component metadata model.

/// Recipe metadata shared by all component projections.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ComponentCatalogueRecipes {
    /// First-party recipe selected by the component, when one exists.
    pub default: Option<&'static str>,
    /// Stable override precedence from the default to the most specific part.
    pub precedence: &'static [&'static str],
}

/// Non-executable example metadata for one component.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ComponentCatalogueExample {
    /// Stable example identifier.
    pub id: &'static str,
    /// Human-readable example title.
    pub title: &'static str,
    /// Source spelling shown to catalogue consumers.
    pub source: &'static str,
    /// Canonical JSON props; executable render callbacks are intentionally absent.
    pub props: &'static str,
}

/// Portable metadata for one component; behavior is intentionally absent.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ComponentCatalogueMetadata {
    /// Canonical public component name.
    pub name: &'static str,
    /// Alternate public names accepted by the catalogue.
    pub aliases: &'static [&'static str],
    /// Component group.
    pub group: &'static str,
    /// Human-readable component description.
    pub description: &'static str,
    /// Public input property names.
    pub props: &'static [&'static str],
    /// Declared lifecycle and interaction states.
    pub states: &'static [&'static str],
    /// Stable styleable parts.
    pub parts: &'static [&'static str],
    /// State attributes emitted by the component contract.
    pub data_attributes: &'static [&'static str],
    /// Observable component events.
    pub events: &'static [&'static str],
    /// Semantic roles emitted by the component and its parts.
    pub semantics: &'static [&'static str],
    /// Theme recipe metadata.
    pub recipes: ComponentCatalogueRecipes,
    /// Non-executable examples.
    pub examples: &'static [ComponentCatalogueExample],
}
