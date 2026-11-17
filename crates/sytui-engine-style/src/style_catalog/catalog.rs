use std::fmt::Write as _;

use super::push_helpers::json_string;
use super::{
    MAX_STYLE_FRONTEND_METADATA_BYTES, MAX_STYLE_REGISTRY_ENTRIES, Revision,
    STYLE_CATALOG_MANIFEST_DIGEST, STYLE_CORE_NAMESPACE, STYLE_UTILITY_INVENTORY,
    STYLE_VARIANT_INVENTORY, StyleCatalogEntry, StyleFallbackCategory, StylePropertyFamily,
    StylePropertyId, StyleRegistry, StyleRegistryError, StyleUtilityContract, StyleVariantContract,
    catalog_content_digest, utility_matches_pattern, validate_catalog_context,
    validate_catalog_support, validate_paint_degradation, validate_utility_inventory,
    validate_variant_inventory,
};

/// Canonical collection of `StyleIR` properties.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleCatalog {
    revision: Revision,
    registry_revision: Revision,
    content_digest: u64,
    registry: StyleRegistry,
    entries: Vec<StyleCatalogEntry>,
}

impl StyleCatalog {
    /// Construct and validate a catalog over one registry revision.
    ///
    /// # Errors
    ///
    /// Returns an error when registry identities, schemas, or catalog metadata
    /// do not agree.
    pub fn new<I>(revision: Revision, entries: I) -> Result<Self, StyleRegistryError>
    where
        I: IntoIterator<Item = StyleCatalogEntry>,
    {
        Self::new_with_registry_revision(revision, revision, entries)
    }

    /// Construct a catalog with independent catalog and registry revisions.
    ///
    /// # Errors
    ///
    /// Returns an error when registry identities, schemas, or catalog metadata
    /// do not agree.
    pub fn new_with_registry_revision<I>(
        revision: Revision,
        registry_revision: Revision,
        entries: I,
    ) -> Result<Self, StyleRegistryError>
    where
        I: IntoIterator<Item = StyleCatalogEntry>,
    {
        Self::new_with_registry_revision_and_ranges(
            revision,
            registry_revision,
            entries,
            std::iter::empty(),
        )
    }

    /// Construct a catalog with explicit extension-property ranges.
    ///
    /// Extension entries remain subject to the same typed schemas, access
    /// modes, and registry ownership checks as core entries.
    ///
    /// # Errors
    ///
    /// Returns an error when entries or extension ranges conflict or exceed
    /// registry/catalog bounds.
    pub fn new_with_registry_revision_and_ranges<I, R>(
        revision: Revision,
        registry_revision: Revision,
        entries: I,
        extension_ranges: R,
    ) -> Result<Self, StyleRegistryError>
    where
        I: IntoIterator<Item = StyleCatalogEntry>,
        R: IntoIterator<Item = crate::StyleExtensionRange>,
    {
        let mut iterator = entries.into_iter();
        let mut entries = Vec::new();
        for _ in 0..MAX_STYLE_REGISTRY_ENTRIES {
            let Some(entry) = iterator.next() else { break };
            entries.push(entry);
        }
        if iterator.next().is_some() {
            return Err(StyleRegistryError::new_for_catalog("style catalog entry limit exceeded"));
        }
        for entry in &entries {
            if revision.major() == 0
                && revision.minor() < 13
                && matches!(
                    entry.value_type(),
                    crate::StyleValueType::Gradient | crate::StyleValueType::Shadow
                )
            {
                return Err(StyleRegistryError::new_for_catalog(
                    "rich value schemas require catalogue revision 0.13",
                ));
            }
            validate_catalog_support(entry)?;
            validate_catalog_context(entry)?;
            validate_paint_degradation(entry)?;
            entry.validate_value(entry.initial_value())?;
        }
        let registry = StyleRegistry::new(
            registry_revision,
            entries.iter().map(|entry| entry.metadata.clone()),
            extension_ranges,
        )?;
        entries.sort_unstable_by_key(StyleCatalogEntry::id);
        if entries.len() != registry.entries().len()
            || entries
                .iter()
                .zip(registry.entries())
                .any(|(catalog, metadata)| catalog.metadata() != metadata)
        {
            return Err(StyleRegistryError::new_for_catalog(
                "catalog metadata does not match its canonical registry",
            ));
        }
        let content_digest = catalog_content_digest(&registry, &entries)?;
        let catalog = Self { revision, registry_revision, content_digest, registry, entries };
        validate_utility_inventory(&catalog)?;
        validate_variant_inventory(&catalog)?;
        Ok(catalog)
    }

    /// Add extension-owned catalog entries while retaining this catalog's
    /// revisions and canonical core metadata.
    ///
    /// # Errors
    ///
    /// Returns an error when entries or extension ranges conflict or exceed
    /// registry/catalog bounds.
    pub fn with_extensions<I, R>(
        &self,
        entries: I,
        extension_ranges: R,
    ) -> Result<Self, StyleRegistryError>
    where
        I: IntoIterator<Item = StyleCatalogEntry>,
        R: IntoIterator<Item = crate::StyleExtensionRange>,
    {
        let mut combined = self.entries.clone();
        combined.extend(entries);
        let ranges = self.registry.extension_ranges().iter().cloned().chain(extension_ranges);
        Self::new_with_registry_revision_and_ranges(
            self.revision,
            self.registry_revision,
            combined,
            ranges,
        )
    }

    /// Return the catalog revision.
    #[must_use]
    pub const fn revision(&self) -> Revision {
        self.revision
    }

    /// Return the registry wire revision emitted for this catalog.
    #[must_use]
    pub const fn registry_revision(&self) -> Revision {
        self.registry_revision
    }

    /// Return the canonical digest of registry bytes and catalog metadata.
    #[must_use]
    pub const fn content_digest(&self) -> u64 {
        self.content_digest
    }

    /// Alias for [`Self::content_digest`].
    #[must_use]
    pub const fn digest(&self) -> u64 {
        self.content_digest()
    }

    /// Return the underlying canonical registry.
    #[must_use]
    pub const fn registry(&self) -> &StyleRegistry {
        &self.registry
    }

    /// Return entries in ascending stable identifier order.
    #[must_use]
    pub fn entries(&self) -> &[StyleCatalogEntry] {
        &self.entries
    }

    /// Alias for [`Self::entries`] used by registry consumers.
    #[must_use]
    pub fn properties(&self) -> &[StyleCatalogEntry] {
        self.entries()
    }

    /// Return the number of catalog entries.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether the catalog has no entries.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Look up a property by stable identifier.
    pub fn get(&self, id: StylePropertyId) -> Option<&StyleCatalogEntry> {
        self.entries
            .binary_search_by_key(&id, StyleCatalogEntry::id)
            .ok()
            .map(|index| &self.entries[index])
    }

    /// Look up a property by namespace and name.
    #[must_use]
    pub fn get_by_name(&self, namespace: &str, name: &str) -> Option<&StyleCatalogEntry> {
        self.entries.iter().find(|entry| entry.namespace() == namespace && entry.name() == name)
    }

    /// Return entries in one property family.
    pub fn family(&self, family: StylePropertyFamily) -> impl Iterator<Item = &StyleCatalogEntry> {
        self.entries.iter().filter(move |entry| entry.family() == family)
    }

    /// Alias for [`Self::family`] used by catalog inspection callers.
    pub fn entries_in_family(
        &self,
        family: StylePropertyFamily,
    ) -> impl Iterator<Item = &StyleCatalogEntry> {
        self.family(family)
    }

    /// Return only supported properties that may be set by a frontend.
    pub fn authorable_properties(&self) -> impl Iterator<Item = &StyleCatalogEntry> {
        self.entries.iter().filter(|entry| entry.is_supported() && entry.is_authorable())
    }

    /// Return read-only runtime context properties.
    pub fn context_properties(&self) -> impl Iterator<Item = &StyleCatalogEntry> {
        self.entries.iter().filter(|entry| entry.is_context_only())
    }

    /// Return the exact accepted utility inventory for this catalog revision.
    #[must_use]
    pub fn utility_contracts(&self) -> &'static [StyleUtilityContract] {
        STYLE_UTILITY_INVENTORY
    }

    /// Resolve a utility spelling to its canonical property entry.
    #[must_use]
    pub fn property_for_utility(&self, utility: &str) -> Option<&StyleCatalogEntry> {
        let contract = STYLE_UTILITY_INVENTORY.iter().find(|contract| {
            contract.utility == utility || utility_matches_pattern(contract.utility, utility)
        })?;
        self.get_by_name(STYLE_CORE_NAMESPACE, contract.property())
            .filter(|entry| entry.is_supported() && entry.is_authorable())
    }

    /// Return the exact variant-prefix inventory and dependency contracts.
    #[must_use]
    pub fn variant_contracts(&self) -> &'static [StyleVariantContract] {
        STYLE_VARIANT_INVENTORY
    }

    /// Return explicitly unsupported entries.
    pub fn unsupported(&self) -> impl Iterator<Item = &StyleCatalogEntry> {
        self.entries.iter().filter(|entry| entry.is_unsupported())
    }

    /// Validate the catalog and its registry without mutating it.
    ///
    /// # Errors
    ///
    /// Returns an error when a registry entry or its catalog metadata is
    /// malformed or inconsistent.
    pub fn validate(&self) -> Result<(), StyleRegistryError> {
        self.registry.validate()?;
        if self.registry.revision() != self.registry_revision {
            return Err(StyleRegistryError::new_for_catalog(
                "catalog registry revision differs from its registry",
            ));
        }
        for entry in &self.entries {
            if self.revision.major() == 0
                && self.revision.minor() < 13
                && matches!(
                    entry.value_type(),
                    crate::StyleValueType::Gradient | crate::StyleValueType::Shadow
                )
            {
                return Err(StyleRegistryError::new_for_catalog(
                    "rich value schemas require catalogue revision 0.13",
                ));
            }
            validate_catalog_support(entry)?;
            validate_catalog_context(entry)?;
            validate_paint_degradation(entry)?;
            entry.validate_value(entry.initial_value())?;
        }
        if self.entries.len() != self.registry.entries().len()
            || self
                .entries
                .iter()
                .zip(self.registry.entries())
                .any(|(catalog, metadata)| catalog.metadata() != metadata)
        {
            return Err(StyleRegistryError::new_for_catalog(
                "catalog metadata does not match its canonical registry",
            ));
        }
        if self.content_digest != catalog_content_digest(&self.registry, &self.entries)? {
            return Err(StyleRegistryError::new_for_catalog(
                "catalog content digest does not match its canonical metadata",
            ));
        }
        validate_utility_inventory(self)?;
        validate_variant_inventory(self)?;
        Ok(())
    }

    /// Return the canonical registry binary payload.
    ///
    /// # Errors
    ///
    /// Returns an error when registry validation or its byte budget fails.
    pub fn canonical_bytes(&self) -> Result<Vec<u8>, StyleRegistryError> {
        self.registry.canonical_bytes()
    }

    /// Generate deterministic frontend declarations including catalog fields.
    ///
    /// # Errors
    ///
    /// Returns an error when registry validation or the generated metadata
    /// budget fails.
    #[expect(
        clippy::too_many_lines,
        reason = "The generated declaration keeps every closed metadata field in one deterministic block."
    )]
    pub fn frontend_metadata(&self) -> Result<String, StyleRegistryError> {
        self.validate()?;
        let mut output = self.registry.frontend_metadata()?;
        #[expect(
            clippy::let_underscore_must_use,
            reason = "formatting into an in-memory buffer cannot fail"
        )]
        let _ = writeln!(
            output,
            "export const STYLE_CATALOG_REVISION = {:?} as const;",
            self.revision.to_string()
        );
        #[expect(
            clippy::let_underscore_must_use,
            reason = "formatting into an in-memory buffer cannot fail"
        )]
        let _ = writeln!(
            output,
            "export const STYLE_CATALOG_MANIFEST_DIGEST = {STYLE_CATALOG_MANIFEST_DIGEST:?} as const;"
        );
        output.push_str("export type StyleCatalogFamily = \"sizing\" | \"flow\" | \"grid\" | \"spacing\" | \"overflow\" | \"typography\" | \"terminal-cell\" | \"border\" | \"cursor\" | \"paint\" | \"interaction\" | \"responsive\" | \"capability\" | \"route\" | \"motion\";\n");
        output.push_str("export type StyleCatalogInvalidation = \"none\" | \"layout\" | \"text\" | \"paint\" | \"layout-text\" | \"layout-paint\" | \"text-paint\" | \"semantics-hit-test\" | \"paint-semantics-hit-test\" | \"layout-text-paint\" | \"layout-text-paint-semantics-hit-test\";\n");
        output.push_str("export type StyleCatalogInvalidationFlag = \"structural\" | \"layout\" | \"text\" | \"paint\" | \"semantics\" | \"hit-test\";\n");
        output.push_str("export type StyleCatalogValuePolicy = \"registry\" | \"fixed-percent-length\" | \"position-length\" | \"fixed-length\" | \"grid-track-list\" | \"positive-fraction\" | \"gradient\" | \"shadow\" | \"transform\" | \"transition-property\" | \"animation-name\";\n");
        output.push_str("export type StyleCatalogCapability = \"none\" | \"truecolor\" | \"mouse\" | \"pixel-geometry\" | \"synchronized-output\" | \"media\" | \"composited-media\" | \"interactive-graphics\" | \"remote-session\";\n");
        output.push_str("export type StyleCatalogDegradation = \"cell\" | \"enhanced-cell\" | \"media\" | \"composited-media\" | \"unsupported\";\n");
        output.push_str("export type StyleCatalogRichOutcome = \"cell\" | \"enhanced-cell\" | \"media\" | \"composited-media\" | \"interactive-graphics\" | \"unsupported\";\n");
        output.push_str("export type StyleCatalogCellOutcome = \"direct\" | \"approximation\" | \"unsupported\";\n");
        output.push_str("export type StyleCatalogDegradationCode = \"direct-cell\" | \"rounded-cell-approximation\" | \"opacity-cell-approximation\" | \"opacity-cell-unsupported\" | \"text-cell-approximation\" | \"focus-ring-cell-approximation\" | \"gradient-unavailable\" | \"shadow-unavailable\" | \"transform-unavailable\" | \"animation-unavailable\" | \"unsupported-property\"");
        if self.revision.minor() >= 13 {
            output.push_str(" | \"gradient-cell-background\" | \"shadow-cell-omitted\"");
        }
        output.push_str(";\n");
        output.push_str("export type StyleCatalogAccess = \"authorable\" | \"context-only\";\n");
        output.push_str("export type StyleCatalogDependency = \"none\" | \"state\" | \"viewport\" | \"container\" | \"capability\" | \"route\" | \"reduced-motion\";\n");
        output.push_str(
            "export type StyleCatalogUnknownPolicy = \"inactive\" | \"not-applicable\";\n",
        );
        output.push_str("export type StyleCatalogGeneration = \"static\" | \"frame\" | \"viewport\" | \"container\" | \"capability-profile\" | \"route-session\";\n");
        output.push_str(
            "export type StyleCatalogSemanticColor = \"terminal-default\" | `token:${string}`;\n",
        );
        output.push_str("export type StyleCatalogSupport = { readonly support: \"accepted\"; readonly unsupportedReason?: never } | { readonly support: \"unsupported\"; readonly unsupportedReason: string };\n");
        output.push_str("export type StyleCatalogPropertyMetadata = { readonly id: number; readonly name: string; readonly family: StyleCatalogFamily; readonly invalidation: StyleCatalogInvalidation; readonly invalidationFlags: readonly StyleCatalogInvalidationFlag[]; readonly valuePolicy: StyleCatalogValuePolicy; readonly capability: StyleCatalogCapability; readonly degradation: StyleCatalogDegradation; readonly degradationReason: string; readonly richOutcome: StyleCatalogRichOutcome; readonly cellOutcome: StyleCatalogCellOutcome; readonly degradationCode: StyleCatalogDegradationCode; readonly access: StyleCatalogAccess; readonly dependency: StyleCatalogDependency; readonly unknownPolicy: StyleCatalogUnknownPolicy; readonly generation: StyleCatalogGeneration; readonly semanticColor?: StyleCatalogSemanticColor } & StyleCatalogSupport;\n");
        output.push_str("export interface StyleUtilityContract { readonly utility: string; readonly properties: readonly string[]; readonly values: readonly string[] }\n");
        output.push_str("export interface StyleVariantContract { readonly prefix: string; readonly property: string; readonly dependency: StyleCatalogDependency; readonly requiredCapability: StyleCatalogCapability; readonly exactTier: boolean; readonly unknownPolicy: StyleCatalogUnknownPolicy; readonly generation: StyleCatalogGeneration; readonly supported: boolean; readonly supportReason?: string; readonly dependencies: readonly string[] }\n");
        output.push_str("export const STYLE_CATALOG_PROPERTIES = [\n");
        for entry in &self.entries {
            output.push_str("  { id: ");
            output.push_str(&entry.id().get().to_string());
            output.push_str(", name: ");
            output.push_str(&json_string(entry.name()));
            output.push_str(", family: \"");
            output.push_str(entry.family().as_str());
            output.push_str("\", invalidation: \"");
            output.push_str(entry.invalidation().as_str());
            output.push_str("\", invalidationFlags: [");
            output.push_str(
                &entry.invalidation_flags().map(json_string).collect::<Vec<_>>().join(", "),
            );
            output.push_str("], valuePolicy: \"");
            output.push_str(entry.value_policy().as_str());
            output.push_str("\", capability: \"");
            output.push_str(entry.capability().as_str());
            output.push_str("\", degradation: \"");
            output.push_str(match entry.degradation() {
                StyleFallbackCategory::CompositedMedia => "composited-media",
                StyleFallbackCategory::Media => "media",
                StyleFallbackCategory::EnhancedCell => "enhanced-cell",
                StyleFallbackCategory::Cell => "cell",
                StyleFallbackCategory::Unsupported => "unsupported",
            });
            output.push_str("\", degradationReason: ");
            output.push_str(&json_string(entry.degradation_reason()));
            output.push_str(", richOutcome: \"");
            output.push_str(entry.rich_outcome().as_str());
            output.push_str("\", cellOutcome: \"");
            output.push_str(entry.cell_outcome().as_str());
            output.push_str("\", degradationCode: \"");
            output.push_str(entry.degradation_code());
            output.push_str("\", access: \"");
            output.push_str(entry.access().as_str());
            output.push_str("\", dependency: \"");
            output.push_str(entry.dependency().as_str());
            output.push_str("\", unknownPolicy: \"");
            output.push_str(entry.unknown_policy().as_str());
            output.push_str("\", generation: \"");
            output.push_str(entry.generation().as_str());
            if let Some(color) = entry.semantic_color() {
                output.push_str("\", semanticColor: \"");
                output.push_str(&color.manifest_value());
            }
            output.push_str("\", support: \"");
            output.push_str(entry.support().as_str());
            if let Some(reason) = entry.unsupported_reason() {
                output.push_str("\", unsupportedReason: ");
                output.push_str(&json_string(reason));
            } else {
                output.push('"');
            }
            output.push_str(" },\n");
        }
        output.push_str("] as const;\n");
        output.push_str("export type StyleCatalogPropertyId = typeof STYLE_CATALOG_PROPERTIES[number][\"id\"];\n");
        output.push_str("export type StyleCatalogPropertyName = typeof STYLE_CATALOG_PROPERTIES[number][\"name\"];\n");
        output.push_str("export const STYLE_UTILITY_INVENTORY = [\n");
        for contract in STYLE_UTILITY_INVENTORY {
            output.push_str("  { utility: ");
            output.push_str(&json_string(contract.utility()));
            output.push_str(", properties: [");
            output.push_str(
                &contract
                    .properties()
                    .iter()
                    .map(|property| json_string(property))
                    .collect::<Vec<_>>()
                    .join(", "),
            );
            output.push_str(", values: [");
            output.push_str(
                &contract
                    .values()
                    .iter()
                    .map(|value| json_string(value))
                    .collect::<Vec<_>>()
                    .join(", "),
            );
            output.push_str("] },\n");
        }
        output.push_str("] as const;\n");
        output.push_str("export type StyleCatalogUtilityName = typeof STYLE_UTILITY_INVENTORY[number][\"utility\"];\n");
        output.push_str("export type StyleCatalogUtilityProperty = typeof STYLE_UTILITY_INVENTORY[number][\"property\"];\n");
        output.push_str("export type StyleCatalogUtilityValue = typeof STYLE_UTILITY_INVENTORY[number][\"values\"][number];\n");
        output.push_str("export const STYLE_VARIANT_INVENTORY = [\n");
        for variant in STYLE_VARIANT_INVENTORY {
            output.push_str("  { prefix: ");
            output.push_str(&json_string(variant.prefix()));
            output.push_str(", property: ");
            output.push_str(&json_string(variant.property()));
            output.push_str(", dependency: \"");
            output.push_str(variant.dependency().as_str());
            output.push_str("\", requiredCapability: \"");
            output.push_str(variant.required_capability().as_str());
            output.push_str("\", exactTier: ");
            output.push_str(if variant.requires_exact_tier() { "true" } else { "false" });
            output.push_str(", unknownPolicy: \"");
            output.push_str(variant.unknown_policy().as_str());
            output.push_str("\", generation: \"");
            output.push_str(variant.generation().as_str());
            output.push_str("\", supported: ");
            output.push_str(if variant.is_supported() { "true" } else { "false" });
            if let Some(reason) = variant.support_reason() {
                output.push_str(", supportReason: ");
                output.push_str(&json_string(reason));
            }
            output.push_str(", dependencies: [");
            output.push_str(
                &variant
                    .dependencies()
                    .iter()
                    .map(|value| json_string(value))
                    .collect::<Vec<_>>()
                    .join(", "),
            );
            output.push_str("] },\n");
        }
        output.push_str("] as const;\n");
        output.push_str("export type StyleVariantPrefix = typeof STYLE_VARIANT_INVENTORY[number][\"prefix\"];\n");
        if output.len() > MAX_STYLE_FRONTEND_METADATA_BYTES {
            return Err(StyleRegistryError::new_for_catalog(
                "generated style catalog metadata exceeds its byte budget",
            ));
        }
        Ok(output)
    }
}
