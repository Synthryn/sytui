//! Collection-level registry validation, encoding, decoding, and declarations.

use std::fmt::Write as _;

use sytui_protocol::Revision;

use super::catalog::{
    CURRENT_STYLE_REGISTRY_REVISION, MAX_STYLE_EXTENSION_RANGES, MAX_STYLE_FRONTEND_METADATA_BYTES,
    MAX_STYLE_NAMESPACE_BYTES, MAX_STYLE_PROPERTY_NAME_BYTES, MAX_STYLE_REGISTRY_BYTES,
    MAX_STYLE_REGISTRY_ENTRIES, STYLE_CORE_NAMESPACE, STYLE_REGISTRY_MAGIC, StyleCatalogAccess,
    StyleCatalogDependency, StyleContextGeneration, StyleContextUnknownPolicy, StyleExtensionRange,
    StylePropertyId, StyleRegistryError, StyleRegistryErrorKind,
};
use super::codec::{
    access_from_tag, access_tag, dependency_from_tag, dependency_tag, fallback_from_tag,
    fallback_tag, generation_from_tag, generation_tag, inheritance_from_tag, inheritance_tag,
    read_value, read_value_type, unknown_policy_from_tag, unknown_policy_tag, write_value,
    write_value_type,
};
use super::entry::StyleRegistryEntry;
use super::io::{Reader, Writer};
use super::metadata::{json_string, schema_literal, value_literal};
use super::validation::{
    add_size, collect_bounded, incompatible_revision, invalid_encoding, limit_error,
    ranges_overlap, schema_frontend_size, string_size, value_frontend_size, value_size,
    value_type_size,
};
use super::values::{StyleValue, StyleValueType};

/// Canonical collection of `StyleIR` property metadata.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleRegistry {
    revision: Revision,
    entries: Vec<StyleRegistryEntry>,
    extension_ranges: Vec<StyleExtensionRange>,
}

impl StyleRegistry {
    /// Construct a sorted, validated registry.
    ///
    /// # Errors
    ///
    /// Returns an error when entries/ranges conflict, violate ownership, or
    /// exceed encoded/generated metadata budgets.
    pub fn new<I, R>(
        revision: Revision,
        entries: I,
        extension_ranges: R,
    ) -> Result<Self, StyleRegistryError>
    where
        I: IntoIterator<Item = StyleRegistryEntry>,
        R: IntoIterator<Item = StyleExtensionRange>,
    {
        let entries = collect_bounded(
            entries,
            MAX_STYLE_REGISTRY_ENTRIES,
            "style registry entry limit exceeded",
        )?;
        let extension_ranges = collect_bounded(
            extension_ranges,
            MAX_STYLE_EXTENSION_RANGES,
            "style extension range limit exceeded",
        )?;
        let mut registry = Self { revision, entries, extension_ranges };
        registry.entries.sort_unstable_by_key(StyleRegistryEntry::id);
        registry.extension_ranges.sort_unstable_by_key(|range| (range.start(), range.end()));
        registry.validate()?;
        registry.validate_budgets()?;
        Ok(registry)
    }

    /// Return the registry revision.
    #[must_use]
    pub const fn revision(&self) -> Revision {
        self.revision
    }

    /// Return entries in ascending identifier order.
    #[must_use]
    pub fn entries(&self) -> &[StyleRegistryEntry] {
        &self.entries
    }

    /// Return owned extension ranges in ascending endpoint order.
    #[must_use]
    pub fn extension_ranges(&self) -> &[StyleExtensionRange] {
        &self.extension_ranges
    }

    /// Return the number of registered properties.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether no property is registered.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Return an owned copy of the checked-in core style catalog registry.
    ///
    /// # Errors
    ///
    /// Returns the first invariant failure if the canonical catalog is
    /// malformed.
    pub fn canonical() -> Result<Self, StyleRegistryError> {
        crate::canonical_style_registry().cloned()
    }

    /// Look up a property by stable identifier.
    pub fn get(&self, id: StylePropertyId) -> Option<&StyleRegistryEntry> {
        self.entries
            .binary_search_by_key(&id, StyleRegistryEntry::id)
            .ok()
            .map(|index| &self.entries[index])
    }

    /// Look up a property by namespace and name.
    #[must_use]
    pub fn get_by_name(&self, namespace: &str, name: &str) -> Option<&StyleRegistryEntry> {
        self.entries.iter().find(|entry| entry.namespace() == namespace && entry.name() == name)
    }

    /// Require a property to exist in this registry.
    ///
    /// # Errors
    ///
    /// Returns [`StyleRegistryErrorKind::UnknownProperty`] when `id` is not registered.
    pub fn require(&self, id: StylePropertyId) -> Result<&StyleRegistryEntry, StyleRegistryError> {
        self.get(id).ok_or_else(|| {
            StyleRegistryError::new(
                StyleRegistryErrorKind::UnknownProperty,
                format!("style property identifier {id} is not registered"),
            )
        })
    }

    /// Return whether this registry can consume a requested older revision.
    #[must_use]
    pub fn supports_revision(&self, required: Revision) -> bool {
        self.revision.is_compatible_with(required)
    }

    /// Require this registry to support a requested revision.
    ///
    /// # Errors
    ///
    /// Returns an incompatibility error when major versions differ or the
    /// requested minor revision is newer than this registry.
    pub fn require_revision(&self, required: Revision) -> Result<(), StyleRegistryError> {
        self.revision.require_compatible(required).map_err(incompatible_revision)
    }

    /// Return whether this registry contains all metadata in `required`.
    #[must_use]
    pub fn compatible_with(&self, required: &Self) -> bool {
        self.require_compatible_with(required).is_ok()
    }

    /// Require this registry to contain all metadata in `required`.
    ///
    /// # Errors
    ///
    /// Returns an unknown, conflict, or revision error for the first
    /// incompatible part.
    pub fn require_compatible_with(&self, required: &Self) -> Result<(), StyleRegistryError> {
        self.require_revision(required.revision)?;
        for range in &required.extension_ranges {
            if !self.extension_ranges.iter().any(|supported| supported.contains_range(range)) {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::UnknownProperty,
                    "required style extension range is not reserved",
                ));
            }
        }
        for entry in &required.entries {
            match self.get(entry.id()) {
                None => {
                    return Err(StyleRegistryError::new(
                        StyleRegistryErrorKind::UnknownProperty,
                        format!(
                            "required style property identifier {} is not registered",
                            entry.id()
                        ),
                    ));
                }
                Some(actual) if actual != entry => {
                    return Err(StyleRegistryError::new(
                        StyleRegistryErrorKind::ConflictingProperty,
                        format!(
                            "style property identifier {} has conflicting metadata",
                            entry.id()
                        ),
                    ));
                }
                Some(_) => {}
            }
        }
        Ok(())
    }

    /// Validate all registry invariants without changing the registry.
    ///
    /// # Errors
    ///
    /// Returns an error when an entry/range is malformed, duplicated, or
    /// owned by the wrong namespace.
    pub fn validate(&self) -> Result<(), StyleRegistryError> {
        if self.entries.len() > MAX_STYLE_REGISTRY_ENTRIES {
            return Err(limit_error("style registry entry limit exceeded"));
        }
        if self.extension_ranges.len() > MAX_STYLE_EXTENSION_RANGES {
            return Err(limit_error("style extension range limit exceeded"));
        }
        let mut ids = std::collections::BTreeSet::new();
        let mut names = std::collections::BTreeSet::new();
        for entry in &self.entries {
            if !ids.insert(entry.id()) {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::DuplicatePropertyId,
                    format!("style property identifier {} is duplicated", entry.id()),
                ));
            }
            if !names.insert((entry.namespace().to_owned(), entry.name().to_owned())) {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::DuplicatePropertyName,
                    format!(
                        "style property {:?}:{:?} is duplicated",
                        entry.namespace(),
                        entry.name()
                    ),
                ));
            }
            if entry.id().is_core() && entry.namespace() != STYLE_CORE_NAMESPACE {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::ConflictingProperty,
                    "core style properties must use the core namespace",
                ));
            }
            if self.revision.minor() < 5
                && matches!(entry.value_type(), StyleValueType::Gradient | StyleValueType::Shadow)
            {
                return Err(invalid_encoding("rich values require registry revision 0.5"));
            }
            entry.value_type().validate()?;
            entry.initial_value().validate_against(entry.value_type())?;
            if self.revision.minor() < 4
                && matches!(
                    entry.initial_value(),
                    StyleValue::SemanticColor(
                        super::catalog::StyleSemanticColor::Ansi16(_)
                            | super::catalog::StyleSemanticColor::Ansi256(_)
                    )
                )
            {
                return Err(invalid_encoding(
                    "terminal palette colors require registry revision 0.4",
                ));
            }
            entry.validate_context()?;
        }
        for pair in self.extension_ranges.windows(2) {
            if ranges_overlap(pair[0].start(), pair[0].end(), pair[1].start(), pair[1].end()) {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::ExtensionRangeOverlap,
                    "style extension ranges overlap",
                ));
            }
        }
        if self.extension_ranges.iter().any(|range| range.namespace() == STYLE_CORE_NAMESPACE) {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::InvalidExtensionRange,
                "core namespace cannot own an extension range",
            ));
        }
        for entry in &self.entries {
            if !entry.id().is_extension() {
                continue;
            }
            let Some(range) = self.extension_ranges.iter().find(|range| range.contains(entry.id()))
            else {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::UnknownProperty,
                    format!("extension style property {} has no reserved range", entry.id()),
                ));
            };
            if range.namespace() != entry.namespace() {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::ExtensionOwnershipConflict,
                    format!(
                        "style property {} is owned by a different extension namespace",
                        entry.id()
                    ),
                ));
            }
        }
        Ok(())
    }

    /// Encode the registry using the canonical binary format.
    ///
    /// # Errors
    ///
    /// Returns an error when the registry exceeds the aggregate byte budget.
    pub fn canonical_bytes(&self) -> Result<Vec<u8>, StyleRegistryError> {
        self.validate()?;
        let size = self.encoded_size()?;
        let mut writer = Writer::with_capacity(size);
        writer.bytes(&STYLE_REGISTRY_MAGIC);
        writer.u16(self.revision.major());
        writer.u16(self.revision.minor());
        writer.u16(u16::try_from(self.extension_ranges.len()).unwrap_or(u16::MAX));
        writer.u32(u32::try_from(self.entries.len()).unwrap_or(u32::MAX));
        for range in &self.extension_ranges {
            writer.u32(range.start().get());
            writer.u32(range.end().get());
            writer.string(range.namespace());
        }
        for entry in &self.entries {
            writer.u32(entry.id().get());
            writer.string(entry.namespace());
            writer.string(entry.name());
            write_value_type(&mut writer, entry.value_type());
            write_value(&mut writer, entry.initial_value(), entry.value_type())?;
            writer.u8(inheritance_tag(entry.inheritance()));
            writer.u8(fallback_tag(entry.fallback()));
            if self.revision.minor() >= 2 {
                writer.u8(access_tag(entry.access()));
                writer.u8(dependency_tag(entry.dependency()));
                writer.u8(unknown_policy_tag(entry.unknown_policy()));
                writer.u8(generation_tag(entry.generation()));
            }
        }
        Ok(writer.finish())
    }

    /// Decode a canonical registry payload.
    ///
    /// Older minor revisions are accepted. Future minor revisions and all
    /// unknown major revisions fail closed. Header counts and aggregate
    /// budgets are checked before collection allocation.
    ///
    /// # Errors
    ///
    /// Returns an error when the payload is unsupported, malformed, truncated,
    /// non-canonical, or exceeds a bound.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, StyleRegistryError> {
        if bytes.len() > MAX_STYLE_REGISTRY_BYTES {
            return Err(limit_error("style registry payload exceeds its byte budget"));
        }
        let mut reader = Reader::new(bytes);
        if reader.take(4)? != STYLE_REGISTRY_MAGIC {
            return Err(invalid_encoding("style registry magic is invalid"));
        }
        let revision = Revision::new(reader.u16()?, reader.u16()?);
        CURRENT_STYLE_REGISTRY_REVISION
            .require_compatible(revision)
            .map_err(incompatible_revision)?;
        let range_count = usize::from(reader.u16()?);
        let entry_count = usize::try_from(reader.u32()?)
            .map_err(|_| invalid_encoding("entry count cannot be represented"))?;
        if range_count > MAX_STYLE_EXTENSION_RANGES || entry_count > MAX_STYLE_REGISTRY_ENTRIES {
            return Err(limit_error("style registry header count exceeds its budget"));
        }
        let context_bytes = if revision.minor() >= 2 { 16 } else { 12 };
        let minimum = 14_usize
            .checked_add(
                range_count
                    .checked_mul(12)
                    .ok_or_else(|| limit_error("style registry size overflow"))?,
            )
            .and_then(|value| {
                value.checked_add(entry_count.checked_mul(context_bytes).unwrap_or(usize::MAX))
            })
            .ok_or_else(|| limit_error("style registry size overflow"))?;
        if minimum > bytes.len() || minimum > MAX_STYLE_REGISTRY_BYTES {
            return Err(limit_error("style registry payload cannot satisfy its aggregate budget"));
        }
        let mut ranges = Vec::with_capacity(range_count);
        for _ in 0..range_count {
            let start = reader.u32()?;
            let end = reader.u32()?;
            let namespace = reader.string(MAX_STYLE_NAMESPACE_BYTES)?;
            ranges.push(StyleExtensionRange::new(namespace, start, end)?);
        }
        let mut entries = Vec::with_capacity(entry_count);
        for _ in 0..entry_count {
            let id = StylePropertyId::new(reader.u32()?)?;
            let namespace = reader.string(MAX_STYLE_NAMESPACE_BYTES)?;
            let name = reader.string(MAX_STYLE_PROPERTY_NAME_BYTES)?;
            let value_type = read_value_type(&mut reader)?;
            if revision.minor() < 5
                && matches!(value_type, StyleValueType::Gradient | StyleValueType::Shadow)
            {
                return Err(invalid_encoding("rich values require registry revision 0.5"));
            }
            let initial_value = read_value(&mut reader, &value_type)?;
            let inheritance = inheritance_from_tag(reader.u8()?)?;
            let fallback = fallback_from_tag(reader.u8()?)?;
            let (access, dependency, unknown_policy, generation) = if revision.minor() >= 2 {
                (
                    access_from_tag(reader.u8()?)?,
                    dependency_from_tag(reader.u8()?)?,
                    unknown_policy_from_tag(reader.u8()?)?,
                    generation_from_tag(reader.u8()?)?,
                )
            } else {
                (
                    StyleCatalogAccess::Authorable,
                    StyleCatalogDependency::None,
                    StyleContextUnknownPolicy::NotApplicable,
                    StyleContextGeneration::Static,
                )
            };
            entries.push(
                StyleRegistryEntry::new(
                    id,
                    namespace,
                    name,
                    value_type,
                    initial_value,
                    inheritance,
                    fallback,
                )?
                .with_context(access, dependency, unknown_policy, generation)?,
            );
        }
        if !reader.is_empty() {
            return Err(invalid_encoding("style registry payload has trailing bytes"));
        }
        let registry = Self::new(revision, entries, ranges)?;
        if registry.canonical_bytes()? != bytes {
            return Err(invalid_encoding("style registry payload is not canonical"));
        }
        Ok(registry)
    }

    /// Generate deterministic TypeScript declarations from Rust metadata.
    ///
    /// Numeric integers are emitted as decimal strings in discriminated
    /// records so JavaScript cannot round them through `number`.
    ///
    /// # Errors
    ///
    /// Returns an error when generated metadata exceeds its aggregate budget.
    pub fn frontend_metadata(&self) -> Result<String, StyleRegistryError> {
        self.validate()?;
        let size = self.frontend_size()?;
        let mut output = String::with_capacity(size);
        output.push_str("// Generated from the Rust StyleIR registry. Do not edit.\n");
        #[expect(
            clippy::let_underscore_must_use,
            reason = "formatting into an in-memory buffer cannot fail"
        )]
        let _ = writeln!(
            output,
            "export const STYLE_REGISTRY_REVISION = {:?} as const;",
            self.revision.to_string()
        );
        output.push_str("export type StyleLengthValue =\n  | { readonly kind: \"fixed\"; readonly value: number }\n  | { readonly kind: \"percent\"; readonly value: number }\n  | { readonly kind: \"auto\" }\n  | { readonly kind: \"flex\"; readonly grow: number; readonly shrink: number };\n");
        output.push_str("export type StyleValueType =\n  | { readonly kind: \"boolean\" }\n  | { readonly kind: \"integer\"; readonly min: string; readonly max: string }\n  | { readonly kind: \"fixed-point\"; readonly scale: number; readonly minRaw: string; readonly maxRaw: string }\n  | { readonly kind: \"fraction\"; readonly maxDenominator: string; readonly minNumerator: string; readonly maxNumerator: string }\n  | { readonly kind: \"length\"; readonly maxFixed: number; readonly maxPercent: number; readonly maxFlexWeight: number }\n  | { readonly kind: \"color\" }\n  | { readonly kind: \"semantic-color\" }\n");
        if self.revision.minor() >= 5 {
            output.push_str(
                "  | { readonly kind: \"gradient\" }\n  | { readonly kind: \"shadow\" }\n",
            );
        }
        output.push_str("  | { readonly kind: \"text\"; readonly maxBytes: number }\n  | { readonly kind: \"bytes\"; readonly maxBytes: number }\n  | { readonly kind: \"enum\"; readonly values: readonly string[] };\n");
        output.push_str("export type StyleSemanticColor = \"terminal-default\" | { readonly kind: \"token\"; readonly name: string } | { readonly kind: \"ansi16\" | \"ansi256\"; readonly index: number } | { readonly kind: \"rgba\"; readonly red: number; readonly green: number; readonly blue: number; readonly alpha: number };\n");
        if self.revision.minor() >= 5 {
            output.push_str("export interface StyleInitialGradient { readonly stops: readonly { readonly position: number; readonly color: StyleSemanticColor }[] }\nexport interface StyleInitialShadow { readonly offset: { readonly x: number; readonly y: number }; readonly blurRadius: number; readonly spread: number; readonly color: StyleSemanticColor }\n");
        }
        output.push_str("export type StyleInitialValue =\n  | { readonly kind: \"boolean\"; readonly value: boolean }\n  | { readonly kind: \"integer\"; readonly value: string }\n  | { readonly kind: \"fixed-point\"; readonly raw: string; readonly scale: number }\n  | { readonly kind: \"fraction\"; readonly numerator: string; readonly denominator: string }\n  | { readonly kind: \"length\"; readonly value: StyleLengthValue }\n  | { readonly kind: \"color\"; readonly value: { readonly red: number; readonly green: number; readonly blue: number; readonly alpha: number } }\n  | { readonly kind: \"semantic-color\"; readonly value: StyleSemanticColor }\n");
        if self.revision.minor() >= 5 {
            output.push_str("  | { readonly kind: \"gradient\"; readonly value: StyleInitialGradient | null }\n  | { readonly kind: \"shadow\"; readonly value: StyleInitialShadow | null }\n");
        }
        output.push_str("  | { readonly kind: \"text\"; readonly value: string }\n  | { readonly kind: \"bytes\"; readonly value: readonly number[] }\n  | { readonly kind: \"enum\"; readonly value: string };\n");
        output.push_str("export type StyleRegistryAccess = \"authorable\" | \"context-only\";\n");
        output.push_str("export type StyleRegistryDependency = \"none\" | \"state\" | \"viewport\" | \"container\" | \"capability\" | \"route\" | \"reduced-motion\";\n");
        output.push_str(
            "export type StyleRegistryUnknownPolicy = \"inactive\" | \"not-applicable\";\n",
        );
        output.push_str("export type StyleRegistryGeneration = \"static\" | \"frame\" | \"viewport\" | \"container\" | \"capability-profile\" | \"route-session\";\n");
        output.push_str("export interface StylePropertyMetadata { readonly id: number; readonly namespace: string; readonly name: string; readonly valueType: StyleValueType; readonly initialValue: StyleInitialValue; readonly inheritance: \"inherited\" | \"not-inherited\"; readonly fallback: \"composited-media\" | \"media\" | \"enhanced-cell\" | \"cell\" | \"unsupported\"; readonly access: StyleRegistryAccess; readonly dependency: StyleRegistryDependency; readonly unknownPolicy: StyleRegistryUnknownPolicy; readonly generation: StyleRegistryGeneration }\n");
        output.push_str("export const STYLE_PROPERTIES = [\n");
        for entry in &self.entries {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "formatting into an in-memory buffer cannot fail"
            )]
            let _ = writeln!(
                output,
                "  {{ id: {}, namespace: {}, name: {}, valueType: {}, initialValue: {}, inheritance: {:?}, fallback: {:?}, access: {:?}, dependency: {:?}, unknownPolicy: {:?}, generation: {:?} }},",
                entry.id().get(),
                json_string(entry.namespace()),
                json_string(entry.name()),
                schema_literal(entry.value_type()),
                value_literal(entry.initial_value(), entry.value_type()),
                entry.inheritance().as_str(),
                entry.fallback().as_str(),
                entry.access().as_str(),
                entry.dependency().as_str(),
                entry.unknown_policy().as_str(),
                entry.generation().as_str()
            );
        }
        output.push_str("] as const;\n");
        output.push_str("export type StylePropertyId = typeof STYLE_PROPERTIES[number][\"id\"];\n");
        output.push_str(
            "export type StylePropertyName = typeof STYLE_PROPERTIES[number][\"name\"];\n",
        );
        output.push_str(
            "export type StylePropertyValueKind = typeof STYLE_PROPERTIES[number][\"valueType\"][\"kind\"];\n",
        );
        output.push_str(
            "export type StylePropertyFallback = typeof STYLE_PROPERTIES[number][\"fallback\"];\n",
        );
        if output.len() > MAX_STYLE_FRONTEND_METADATA_BYTES {
            return Err(limit_error("generated style metadata exceeds its byte budget"));
        }
        Ok(output)
    }

    fn validate_budgets(&self) -> Result<(), StyleRegistryError> {
        self.encoded_size()?;
        self.frontend_size()?;
        Ok(())
    }

    fn encoded_size(&self) -> Result<usize, StyleRegistryError> {
        let mut size = 14_usize;
        for range in &self.extension_ranges {
            add_size(&mut size, 8 + string_size(range.namespace())?)?;
        }
        for entry in &self.entries {
            add_size(&mut size, 8 + string_size(entry.namespace())? + string_size(entry.name())?)?;
            add_size(&mut size, value_type_size(entry.value_type())?)?;
            add_size(&mut size, value_size(entry.initial_value(), entry.value_type())?)?;
            add_size(&mut size, if self.revision.minor() >= 2 { 6 } else { 2 })?;
        }
        if size > MAX_STYLE_REGISTRY_BYTES {
            return Err(limit_error("style registry payload exceeds its byte budget"));
        }
        Ok(size)
    }

    fn frontend_size(&self) -> Result<usize, StyleRegistryError> {
        let mut size = 2_048_usize;
        for entry in &self.entries {
            add_size(&mut size, 512 + entry.namespace().len() + entry.name().len())?;
            add_size(&mut size, schema_frontend_size(entry.value_type())?)?;
            add_size(&mut size, value_frontend_size(entry.initial_value())?)?;
        }
        if size > MAX_STYLE_FRONTEND_METADATA_BYTES {
            return Err(limit_error("generated style metadata exceeds its byte budget"));
        }
        Ok(size)
    }
}

impl Default for StyleRegistry {
    fn default() -> Self {
        Self {
            revision: CURRENT_STYLE_REGISTRY_REVISION,
            entries: Vec::new(),
            extension_ranges: Vec::new(),
        }
    }
}
