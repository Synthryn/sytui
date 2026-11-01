//! Canonical, versioned metadata for `StyleIR` properties.
//!
//! Rust owns property identity and admission metadata. Frontends consume the
//! generated declaration text; they do not define property values or
//! fallback behavior.

mod catalog;
mod codec;
mod entry;
mod io;
mod metadata;
mod registry;
pub(crate) mod rich_codec;
mod rich_values;
mod validation;
mod values;

#[cfg(test)]
mod tests;

pub use catalog::{
    CURRENT_STYLE_REGISTRY_REVISION, MAX_STYLE_ENUM_BYTES, MAX_STYLE_ENUM_VALUES,
    MAX_STYLE_EXTENSION_RANGES, MAX_STYLE_FRONTEND_METADATA_BYTES, MAX_STYLE_INITIAL_BYTES,
    MAX_STYLE_INITIAL_VALUE_BYTES, MAX_STYLE_NAMESPACE_BYTES, MAX_STYLE_PROPERTY_NAME_BYTES,
    MAX_STYLE_REGISTRY_BYTES, MAX_STYLE_REGISTRY_ENTRIES, STYLE_CORE_NAMESPACE,
    STYLE_PROPERTY_ID_CORE_MAX, STYLE_PROPERTY_ID_EXTENSION_MIN, STYLE_PROPERTY_ID_MAX,
    STYLE_PROPERTY_ID_MIN, STYLE_REGISTRY_MAGIC, STYLE_REGISTRY_MANIFEST_DIGEST,
    StyleCatalogAccess, StyleCatalogDependency, StyleContextGeneration, StyleContextUnknownPolicy,
    StyleExtensionRange, StylePropertyId, StyleRegistryError, StyleRegistryErrorKind,
    StyleSemanticColor,
};
pub use entry::{StyleFallbackCategory, StyleInheritance, StyleRegistryEntry};
pub use registry::StyleRegistry;
pub use rich_values::{StyleGradient, StyleGradientStop, StylePaintColor, StyleShadow};
pub(crate) use values::terminal_color_identity;
pub use values::{StyleValue, StyleValueKind, StyleValueType};
