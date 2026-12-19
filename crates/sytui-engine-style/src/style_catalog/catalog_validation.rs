//! Validation of catalog support, inventories and the digest that pins its contents.

use super::{
    STYLE_CATALOG_ENTRY_COUNT, STYLE_CATALOG_ID_NAME_LOCK, STYLE_CORE_NAMESPACE,
    STYLE_UTILITY_INVENTORY, STYLE_VARIANT_INVENTORY, StyleCatalog, StyleCatalogAccess,
    StyleCatalogDependency, StyleCatalogEntry, StyleContextUnknownPolicy, StyleFallbackCategory,
    StyleRegistry, StyleRegistryError, StyleSupport, paint_degradation_for,
};

pub(super) fn validate_catalog_support(
    entry: &StyleCatalogEntry,
) -> Result<(), StyleRegistryError> {
    if entry.is_supported() && matches!(entry.name(), "background-gradient" | "box-shadow") {
        let matches = matches!(
            (entry.name(), entry.value_type()),
            ("background-gradient", crate::StyleValueType::Gradient)
                | ("box-shadow", crate::StyleValueType::Shadow)
        );
        if !matches {
            return Err(StyleRegistryError::new_for_catalog(
                "supported rich paint requires its typed value schema",
            ));
        }
    }
    match entry.support() {
        StyleSupport::Accepted if entry.fallback() == StyleFallbackCategory::Unsupported => {
            Err(StyleRegistryError::new_for_catalog(
                "accepted style catalog entry cannot use unsupported fallback",
            ))
        }
        StyleSupport::Unsupported(reason) if reason.is_empty() => {
            Err(StyleRegistryError::new_for_catalog(
                "unsupported style catalog entry must include a reason",
            ))
        }
        StyleSupport::Unsupported(_) if entry.fallback() != StyleFallbackCategory::Unsupported => {
            Err(StyleRegistryError::new_for_catalog(
                "unsupported style catalog entry must use unsupported fallback",
            ))
        }
        StyleSupport::Unsupported(_) if !entry.dirty_flags().is_empty() => {
            Err(StyleRegistryError::new_for_catalog(
                "unsupported style catalog entry cannot invalidate retained work",
            ))
        }
        _ => Ok(()),
    }
}

pub(super) fn validate_paint_degradation(
    entry: &StyleCatalogEntry,
) -> Result<(), StyleRegistryError> {
    let expected =
        paint_degradation_for(entry.name(), entry.support(), entry.fallback(), entry.capability());
    if entry.paint_degradation() != expected {
        return Err(StyleRegistryError::new_for_catalog(
            "style-to-paint degradation metadata does not match the canonical property contract",
        ));
    }
    Ok(())
}

pub(super) fn validate_catalog_context(
    entry: &StyleCatalogEntry,
) -> Result<(), StyleRegistryError> {
    match entry.access() {
        StyleCatalogAccess::Authorable
            if entry.dependency() != StyleCatalogDependency::None
                || entry.unknown_policy() != StyleContextUnknownPolicy::NotApplicable =>
        {
            Err(StyleRegistryError::new_for_catalog(
                "authorable catalog entry cannot depend on runtime context",
            ))
        }
        StyleCatalogAccess::ContextOnly
            if entry.dependency() == StyleCatalogDependency::None
                || entry.unknown_policy() != StyleContextUnknownPolicy::Inactive =>
        {
            Err(StyleRegistryError::new_for_catalog(
                "context-only catalog entry must preserve dependency and unknown policy",
            ))
        }
        _ => Ok(()),
    }
}

pub(super) fn validate_variant_inventory(catalog: &StyleCatalog) -> Result<(), StyleRegistryError> {
    for variant in STYLE_VARIANT_INVENTORY {
        if variant.is_supported() && variant.property().is_empty() {
            // Environment variants (colour scheme, direction, supported properties) read
            // the host environment directly and have no catalogue property to target.
            if variant.support_reason().is_some() {
                return Err(StyleRegistryError::new_for_catalog(
                    "supported style variant cannot carry an unsupported reason",
                ));
            }
        } else if variant.is_supported() {
            let Some(entry) = catalog.get_by_name(STYLE_CORE_NAMESPACE, variant.property()) else {
                return Err(StyleRegistryError::new_for_catalog(
                    "supported style variant must name a catalog property",
                ));
            };
            if !entry.is_context_only()
                && variant.prefix() != "disabled"
                && !variant.prefix().ends_with("-disabled")
            {
                return Err(StyleRegistryError::new_for_catalog(
                    "supported style variant must target a context-only property",
                ));
            }
            if variant.support_reason().is_some() {
                return Err(StyleRegistryError::new_for_catalog(
                    "supported style variant cannot carry an unsupported reason",
                ));
            }
        } else if variant.property() != "" || variant.support_reason().is_none_or(str::is_empty) {
            return Err(StyleRegistryError::new_for_catalog(
                "unsupported style variant must carry only an explicit reason",
            ));
        }
    }
    Ok(())
}

pub(super) fn validate_utility_inventory(catalog: &StyleCatalog) -> Result<(), StyleRegistryError> {
    for (index, contract) in STYLE_UTILITY_INVENTORY.iter().enumerate() {
        if contract.utility().is_empty() || contract.properties().is_empty() {
            return Err(StyleRegistryError::new_for_catalog(
                "style utility contract must include a utility and emitted property set",
            ));
        }
        if STYLE_UTILITY_INVENTORY[..index]
            .iter()
            .any(|candidate| candidate.utility() == contract.utility())
        {
            return Err(StyleRegistryError::new_for_catalog(
                "style utility inventory contains a duplicate utility",
            ));
        }
        for (property_index, property) in contract.properties().iter().enumerate() {
            if property.is_empty()
                || contract.properties()[..property_index]
                    .iter()
                    .any(|candidate| candidate == property)
            {
                return Err(StyleRegistryError::new_for_catalog(
                    "style utility contract contains a duplicate or empty property",
                ));
            }
            let Some(entry) = catalog.get_by_name(STYLE_CORE_NAMESPACE, property) else {
                return Err(StyleRegistryError::new_for_catalog(
                    "style utility contract property is absent from the catalog",
                ));
            };
            if !entry.is_supported() || !entry.is_authorable() {
                return Err(StyleRegistryError::new_for_catalog(
                    "style utility contract property must be supported and authorable",
                ));
            }
        }
    }
    Ok(())
}

pub(super) fn validate_id_name_lock(
    entries: &[StyleCatalogEntry],
) -> Result<(), StyleRegistryError> {
    if entries.len() != STYLE_CATALOG_ENTRY_COUNT
        || entries.len() != STYLE_CATALOG_ID_NAME_LOCK.len()
    {
        return Err(StyleRegistryError::new_for_catalog(
            "canonical style catalog row count differs from its ID lock",
        ));
    }
    if entries
        .iter()
        .zip(STYLE_CATALOG_ID_NAME_LOCK)
        .any(|(entry, (id, name))| entry.id().get() != *id || entry.name() != *name)
    {
        return Err(StyleRegistryError::new_for_catalog(
            "canonical style catalog ID/name compatibility lock differs",
        ));
    }
    Ok(())
}

pub(super) fn catalog_content_digest(
    registry: &StyleRegistry,
    entries: &[StyleCatalogEntry],
) -> Result<u64, StyleRegistryError> {
    let mut bytes = registry.canonical_bytes()?;
    for entry in entries {
        bytes.extend_from_slice(&entry.id().get().to_le_bytes());
        for value in [
            entry.family().as_str(),
            entry.invalidation().as_str(),
            entry.value_policy().as_str(),
            entry.capability().as_str(),
            entry.support().as_str(),
            entry.degradation().as_str(),
            entry.rich_outcome().as_str(),
            entry.cell_outcome().as_str(),
            entry.degradation_code(),
        ] {
            bytes.extend_from_slice(&u32::try_from(value.len()).unwrap_or(u32::MAX).to_le_bytes());
            bytes.extend_from_slice(value.as_bytes());
        }
        if let Some(reason) = entry.support_reason() {
            bytes.push(1);
            bytes.extend_from_slice(&u32::try_from(reason.len()).unwrap_or(u32::MAX).to_le_bytes());
            bytes.extend_from_slice(reason.as_bytes());
        } else {
            bytes.push(0);
        }
    }
    Ok(stable_digest(&bytes))
}

pub(super) fn stable_digest(bytes: &[u8]) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    for byte in bytes {
        hash = (hash ^ u64::from(*byte)).wrapping_mul(1_099_511_628_211);
    }
    hash
}
