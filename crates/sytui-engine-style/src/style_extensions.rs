//! Declarative extensions for the style utility grammar: data only, with no callbacks, executable
//! expressions or terminal output hooks.
mod lowering;
mod model;
mod registration;
mod validation;

#[cfg(test)]
mod tests;

pub(crate) use lowering::stable_digest;
pub(crate) use model::ResolvedStyleUtility;
pub use model::{
    CURRENT_STYLE_EXTENSION_REVISION, MAX_STYLE_EXTENSION_BYTES,
    MAX_STYLE_EXTENSION_EXPANSION_BYTES, MAX_STYLE_EXTENSION_NAME_BYTES,
    MAX_STYLE_EXTENSION_NAMESPACE_BYTES, MAX_STYLE_EXTENSION_RECURSION,
    MAX_STYLE_EXTENSION_SELECTOR_DEPTH, MAX_STYLE_EXTENSION_UTILITIES,
    MAX_STYLE_EXTENSION_VALUE_BYTES, MAX_STYLE_EXTENSION_VALUES, MAX_STYLE_EXTENSION_VARIANTS,
    STYLE_EXTENSION_CONTRACT_ID, STYLE_EXTENSION_MAGIC, StyleExtensionError,
    StyleExtensionErrorKind, StyleExtensionIdentity, StyleExtensionProperty,
    StyleExtensionRegistry, StyleExtensionVariantContract, StyleUtilityDefinition,
    StyleVariantDefinition, StyleVariantSource,
};
