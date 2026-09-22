mod lowering;
mod model;
mod registration;
mod validation;

#[cfg(test)]
mod tests;

pub(crate) use model::ResolvedStyleUtility;
pub use model::{
    CURRENT_STYLE_EXTENSION_REVISION, CURRENT_STYLE_EXTENSIONS_REVISION, MAX_STYLE_EXTENSION_BYTES,
    MAX_STYLE_EXTENSION_EXPANSION_BYTES, MAX_STYLE_EXTENSION_NAME_BYTES,
    MAX_STYLE_EXTENSION_NAMESPACE_BYTES, MAX_STYLE_EXTENSION_RECURSION,
    MAX_STYLE_EXTENSION_SELECTOR_DEPTH, MAX_STYLE_EXTENSION_UTILITIES,
    MAX_STYLE_EXTENSION_VALUE_BYTES, MAX_STYLE_EXTENSION_VALUES, MAX_STYLE_EXTENSION_VARIANTS,
    STYLE_EXTENSION_CONTRACT_ID, STYLE_EXTENSION_MAGIC, STYLE_EXTENSIONS_CONTRACT_ID,
    StyleExtensionDefinition, StyleExtensionError, StyleExtensionErrorKind, StyleExtensionIdentity,
    StyleExtensionProperty, StyleExtensionRegistry, StyleExtensionUtility,
    StyleExtensionUtilityContract, StyleExtensionVariant, StyleExtensionVariantContract,
    StyleUtilityDefinition, StyleUtilityExtension, StyleVariantDefinition, StyleVariantExtension,
    StyleVariantSource,
};
