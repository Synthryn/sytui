//! The canonical `StyleIR` property vocabulary.
//!
//! [`StyleRegistry`](crate::StyleRegistry) owns the wire-level property
//! metadata. This module adds the authoring-facing catalog metadata that is
//! specific to each accepted `StyleIR` family: family, invalidation, capability
//! requirement, lower-tier degradation, and explicit support boundaries.

use sytui_protocol::Revision;

use crate::{
    CURRENT_STYLE_REGISTRY_REVISION, DirtyFlags, LayoutLength, MAX_STYLE_FRONTEND_METADATA_BYTES,
    MAX_STYLE_REGISTRY_ENTRIES, PaintColor, STYLE_CORE_NAMESPACE, StyleFallbackCategory,
    StyleInheritance, StylePropertyId, StyleRegistry, StyleRegistryEntry, StyleRegistryError,
    StyleValue, StyleValueType,
};

pub use crate::style_registry::{
    StyleCatalogAccess, StyleCatalogDependency, StyleContextGeneration, StyleContextUnknownPolicy,
    StyleSemanticColor,
};

mod builder;
mod canonical;
mod catalog;
mod catalog_validation;
mod constants;
pub(crate) use constants::CSS_INHERIT_BACKGROUND;
mod contracts;
mod entry;
mod metadata;
mod push_helpers;
mod shorthands;
mod utilities;
mod value_validation;
mod variants;

pub use canonical::{canonical_style_catalog, canonical_style_registry};
pub use catalog::StyleCatalog;
pub use constants::{
    CURRENT_STYLE_CATALOG_REVISION, STYLE_CATALOG_ENTRY_COUNT, STYLE_CATALOG_ID_NAME_LOCK,
    STYLE_CATALOG_MANIFEST_DIGEST,
};
pub use contracts::{StyleUtilityContract, StyleVariantContract};
pub use entry::StyleCatalogEntry;
pub use metadata::{
    StyleCapability, StyleCapabilityRequirement, StyleCatalogValuePolicy, StyleCellOutcome,
    StyleColor, StyleDegradationCategory, StyleInvalidation, StyleInvalidationClass,
    StylePaintCellOutcome, StylePaintCoverage, StylePaintDegradation, StylePaintReasonCode,
    StylePaintRichOutcome, StylePropertyFamily, StyleRichOutcome, StyleSupport,
};
pub use utilities::STYLE_UTILITY_INVENTORY;
pub use variants::STYLE_VARIANT_INVENTORY;

use builder::{
    CatalogBuilder, access_for, capability_for, degradation_reason_for, generation_for,
    paint_degradation_for, push_entry, utility_matches_pattern, value_policy_for,
};
pub(crate) use builder::{retained_style_lowers_property, style_ir_lowers_property};
use catalog_validation::{
    catalog_content_digest, validate_catalog_context, validate_catalog_support,
    validate_paint_degradation, validate_utility_inventory, validate_variant_inventory,
};
use push_helpers::{
    push_bool, push_color, push_enum, push_fixed_point, push_integer, push_length,
    push_position_length, push_semantic_color, push_text, unsupported_enum, unsupported_fraction,
    unsupported_integer, unsupported_text,
};
use value_validation::{
    invalidation_flag, validate_animation_name, validate_grid_track_list, validate_paint_text,
    validate_transition_property,
};

pub(crate) use shorthands::shorthand_properties;

#[cfg(test)]
fn json_string(value: &str) -> String {
    push_helpers::json_string(value)
}

#[cfg(test)]
mod tests {
    use std::fmt::Write as _;

    const MANIFEST: &str = include_str!("../../../spec/sytui/styleir-layout-catalog.json");

    include!("style_catalog/tests/support.rs");
    include!("style_catalog/tests/catalog.rs");
    include!("style_catalog/tests/manifest.rs");
}
