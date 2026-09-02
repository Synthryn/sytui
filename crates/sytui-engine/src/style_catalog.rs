//! The canonical layout, text, and terminal-cell style vocabulary.
//!
//! [`StyleRegistry`](crate::StyleRegistry) owns the wire-level property
//! metadata. This module adds the small amount of authoring-facing catalog
//! metadata that is specific to the accepted layout/text/cell families:
//! family, invalidation, and an explicit unsupported marker for browser or
//! document concepts that have no terminal meaning.

use std::sync::OnceLock;

use sytui_protocol::Revision;

use crate::{
    DirtyFlags, LayoutLength, MAX_STYLE_FRONTEND_METADATA_BYTES, MAX_STYLE_REGISTRY_ENTRIES,
    PaintColor, STYLE_CORE_NAMESPACE, StyleFallbackCategory, StyleInheritance, StylePropertyId,
    StyleRegistry, StyleRegistryEntry, StyleRegistryError, StyleValue, StyleValueType,
};

/// The catalog contract revision. This is independent from the registry wire
/// revision so catalog metadata can evolve without changing value encoding.
pub const CURRENT_STYLE_CATALOG_REVISION: Revision = Revision::new(0, 1);

/// Number of rows in the checked-in layout/text/cell catalog.
pub const STYLE_CATALOG_ENTRY_COUNT: usize = 136;

/// SHA-256 digest of the checked-in layout/text/cell catalog manifest.
pub const STYLE_CATALOG_MANIFEST_DIGEST: &str =
    "9580289a4ae0f642a8ab26825e341dccb65ffbef5ba6131e9c0d817ad40950f1";

/// A closed family of layout, text, and terminal-cell properties.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StylePropertyFamily {
    /// Width, height, min/max, display, and box-sizing properties.
    Sizing,
    /// Flow, flex, positioning, and alignment properties.
    Flow,
    /// Grid track and placement properties.
    Grid,
    /// Margin, padding, and inter-item spacing properties.
    Spacing,
    /// Clipping and terminal scroll-region properties.
    Overflow,
    /// Terminal-safe text measurement and typography properties.
    Typography,
    /// Native cell metrics, glyph policy, and selection properties.
    TerminalCell,
    /// Cell-representable border geometry and color properties.
    Border,
    /// Native caret and terminal cursor properties.
    Cursor,
}

impl StylePropertyFamily {
    /// Return the stable manifest spelling.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Sizing => "sizing",
            Self::Flow => "flow",
            Self::Grid => "grid",
            Self::Spacing => "spacing",
            Self::Overflow => "overflow",
            Self::Typography => "typography",
            Self::TerminalCell => "terminal-cell",
            Self::Border => "border",
            Self::Cursor => "cursor",
        }
    }
}

/// Work invalidated when a property changes.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleInvalidation {
    /// No retained work is invalidated. Used for explicit unsupported values.
    None,
    /// Layout geometry must be recomputed.
    Layout,
    /// Text measurement or wrapping must be recomputed.
    Text,
    /// Cell or paint materialization must be recomputed.
    Paint,
    /// Layout and text measurement both depend on the value.
    LayoutText,
    /// Layout and paint both depend on the value.
    LayoutPaint,
    /// Text and paint both depend on the value.
    TextPaint,
    /// Layout, text, and paint all depend on the value.
    LayoutTextPaint,
}

impl StyleInvalidation {
    /// Return the retained invalidation flags for this class.
    pub const fn flags(self) -> DirtyFlags {
        match self {
            Self::None => DirtyFlags::NONE,
            Self::Layout => DirtyFlags::LAYOUT,
            Self::Text => DirtyFlags::TEXT,
            Self::Paint => DirtyFlags::PAINT,
            Self::LayoutText => DirtyFlags::LAYOUT.union(DirtyFlags::TEXT),
            Self::LayoutPaint => DirtyFlags::LAYOUT.union(DirtyFlags::PAINT),
            Self::TextPaint => DirtyFlags::TEXT.union(DirtyFlags::PAINT),
            Self::LayoutTextPaint => {
                DirtyFlags::LAYOUT.union(DirtyFlags::TEXT).union(DirtyFlags::PAINT)
            }
        }
    }

    /// Return the stable manifest spelling.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Layout => "layout",
            Self::Text => "text",
            Self::Paint => "paint",
            Self::LayoutText => "layout-text",
            Self::LayoutPaint => "layout-paint",
            Self::TextPaint => "text-paint",
            Self::LayoutTextPaint => "layout-text-paint",
        }
    }
}

/// Alias emphasizing that an invalidation value is a property class.
pub type StyleInvalidationClass = StyleInvalidation;

impl From<StyleInvalidation> for DirtyFlags {
    fn from(value: StyleInvalidation) -> Self {
        value.flags()
    }
}

/// Whether a catalog entry is accepted by SyTUI or is retained only as an
/// explicit diagnostic boundary for a browser/document property.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleSupport {
    /// The property has a SyTUI-defined meaning.
    Accepted,
    /// The property is intentionally not implemented by the terminal engine.
    Unsupported(String),
}

impl StyleSupport {
    /// Return whether this entry has a SyTUI-defined meaning.
    pub const fn is_supported(&self) -> bool {
        matches!(self, Self::Accepted)
    }

    /// Return the stable support category.
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Accepted => "accepted",
            Self::Unsupported(_) => "unsupported",
        }
    }

    /// Return the explicit unsupported reason, when present.
    pub fn reason(&self) -> Option<&str> {
        match self {
            Self::Accepted => None,
            Self::Unsupported(reason) => Some(reason),
        }
    }
}

/// Complete catalog metadata for one layout, text, or cell-style property.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleCatalogEntry {
    metadata: StyleRegistryEntry,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    support: StyleSupport,
}

impl StyleCatalogEntry {
    /// Construct one catalog entry from validated registry metadata.
    pub fn new(
        metadata: StyleRegistryEntry,
        family: StylePropertyFamily,
        invalidation: StyleInvalidation,
        support: StyleSupport,
    ) -> Self {
        Self { metadata, family, invalidation, support }
    }

    /// Return the underlying canonical registry metadata.
    pub const fn metadata(&self) -> &StyleRegistryEntry {
        &self.metadata
    }

    /// Alias for [`Self::metadata`].
    pub const fn entry(&self) -> &StyleRegistryEntry {
        self.metadata()
    }

    /// Return the stable property identity.
    pub const fn id(&self) -> StylePropertyId {
        self.metadata.id()
    }

    /// Return the owning namespace.
    pub fn namespace(&self) -> &str {
        self.metadata.namespace()
    }

    /// Return the canonical property name.
    pub fn name(&self) -> &str {
        self.metadata.name()
    }

    /// Return the typed value schema.
    pub fn value_type(&self) -> &StyleValueType {
        self.metadata.value_type()
    }

    /// Return the typed default value.
    pub fn initial_value(&self) -> &StyleValue {
        self.metadata.initial_value()
    }

    /// Alias for [`Self::initial_value`] used by style resolution callers.
    pub fn default_value(&self) -> &StyleValue {
        self.initial_value()
    }

    /// Return the inheritance rule.
    pub const fn inheritance(&self) -> StyleInheritance {
        self.metadata.inheritance()
    }

    /// Return the lower-tier fallback category.
    pub const fn fallback(&self) -> StyleFallbackCategory {
        self.metadata.fallback()
    }

    /// Return the property family.
    pub const fn family(&self) -> StylePropertyFamily {
        self.family
    }

    /// Alias for [`Self::family`] used by property inspection callers.
    pub const fn property_family(&self) -> StylePropertyFamily {
        self.family()
    }

    /// Return the invalidation class.
    pub const fn invalidation(&self) -> StyleInvalidation {
        self.invalidation
    }

    /// Alias for [`Self::invalidation`] used by invalidation callers.
    pub const fn invalidation_class(&self) -> StyleInvalidation {
        self.invalidation()
    }

    /// Return the retained invalidation flags.
    pub const fn dirty_flags(&self) -> DirtyFlags {
        self.invalidation.flags()
    }

    /// Return support status and, for unsupported entries, the reason.
    pub fn support(&self) -> &StyleSupport {
        &self.support
    }

    /// Return whether this entry is accepted by SyTUI.
    pub const fn is_supported(&self) -> bool {
        self.support.is_supported()
    }

    /// Return whether this entry is an explicit unsupported boundary.
    pub const fn is_unsupported(&self) -> bool {
        !self.is_supported()
    }

    /// Return the unsupported reason, when this entry is not accepted.
    pub fn unsupported_reason(&self) -> Option<&str> {
        self.support.reason()
    }
}

/// Canonical collection of layout, text, and terminal-cell properties.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleCatalog {
    revision: Revision,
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
            validate_catalog_support(entry)?;
        }
        let registry = StyleRegistry::new(
            revision,
            entries.iter().map(|entry| entry.metadata.clone()),
            std::iter::empty(),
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
        Ok(Self { revision, registry, entries })
    }

    /// Return the catalog revision.
    pub const fn revision(&self) -> Revision {
        self.revision
    }

    /// Return the underlying canonical registry.
    pub const fn registry(&self) -> &StyleRegistry {
        &self.registry
    }

    /// Return entries in ascending stable identifier order.
    pub fn entries(&self) -> &[StyleCatalogEntry] {
        &self.entries
    }

    /// Alias for [`Self::entries`] used by registry consumers.
    pub fn properties(&self) -> &[StyleCatalogEntry] {
        self.entries()
    }

    /// Return the number of catalog entries.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether the catalog has no entries.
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
        for entry in &self.entries {
            validate_catalog_support(entry)?;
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
    pub fn frontend_metadata(&self) -> Result<String, StyleRegistryError> {
        self.validate()?;
        let mut output = self.registry.frontend_metadata()?;
        output.push_str("export type StyleCatalogSupport = \"accepted\" | \"unsupported\";\n");
        output.push_str("export interface StyleCatalogPropertyMetadata { readonly id: number; readonly family: string; readonly invalidation: string; readonly support: StyleCatalogSupport; readonly unsupportedReason?: string }\n");
        output.push_str(
            "export const STYLE_CATALOG_PROPERTIES: readonly StyleCatalogPropertyMetadata[] = [\n",
        );
        for entry in &self.entries {
            output.push_str("  { id: ");
            output.push_str(&entry.id().get().to_string());
            output.push_str(", family: \"");
            output.push_str(entry.family().as_str());
            output.push_str("\", invalidation: \"");
            output.push_str(entry.invalidation().as_str());
            output.push_str("\", support: \"");
            output.push_str(entry.support().as_str());
            if let Some(reason) = entry.unsupported_reason() {
                output.push_str("\", unsupportedReason: ");
                output.push_str(&json_string(reason));
            }
            output.push_str(" },\n");
        }
        output.push_str("] as const;\n");
        if output.len() > MAX_STYLE_FRONTEND_METADATA_BYTES {
            return Err(StyleRegistryError::new_for_catalog(
                "generated style catalog metadata exceeds its byte budget",
            ));
        }
        Ok(output)
    }

    /// Build the checked-in canonical layout/text/cell catalog.
    ///
    /// # Errors
    ///
    /// Returns an error if any checked-in row fails the registry schema or
    /// canonical consistency checks.
    #[expect(
        clippy::too_many_lines,
        reason = "The closed catalog keeps every property contract in one stable audit."
    )]
    pub fn try_canonical() -> Result<Self, StyleRegistryError> {
        let mut builder = CatalogBuilder::new();

        // Sizing.
        push_length(
            &mut builder,
            "width",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "height",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "min-width",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "max-width",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "min-height",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "max-height",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "inline-size",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "block-size",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "min-inline-size",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "max-inline-size",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "min-block-size",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "max-block-size",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_fraction(
            &mut builder,
            "aspect-ratio",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::fraction(1, 1),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "box-sizing",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            &["border-box", "content-box"],
            "border-box",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "display",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            &["block", "flex", "grid"],
            "block",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );

        // Flow and positioning.
        push_enum(
            &mut builder,
            "direction",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["column", "row"],
            "column",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "flex-direction",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["column", "column-reverse", "row", "row-reverse"],
            "column",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "flex-wrap",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["nowrap", "wrap", "wrap-reverse"],
            "nowrap",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_integer(
            &mut builder,
            "flex-grow",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            0,
            i64::from(crate::style_ir::MAX_STYLE_FLEX_WEIGHT),
            StyleValue::Integer(0),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_integer(
            &mut builder,
            "flex-shrink",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            0,
            i64::from(crate::style_ir::MAX_STYLE_FLEX_WEIGHT),
            StyleValue::Integer(1),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "flex-basis",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_integer(
            &mut builder,
            "order",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            -1_000_000,
            1_000_000,
            StyleValue::Integer(0),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_integer(
            &mut builder,
            "z-index",
            StylePropertyFamily::Flow,
            StyleInvalidation::Paint,
            -i64::from(crate::style_ir::MAX_STYLE_Z_INDEX),
            i64::from(crate::style_ir::MAX_STYLE_Z_INDEX),
            StyleValue::Integer(0),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "justify-content",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["end", "space-around", "space-between", "space-evenly", "start"],
            "start",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "align-items",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["baseline", "center", "end", "start", "stretch"],
            "stretch",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "align-content",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &[
                "baseline",
                "center",
                "end",
                "space-around",
                "space-between",
                "space-evenly",
                "start",
                "stretch",
            ],
            "stretch",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "align-self",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["auto", "baseline", "center", "end", "start", "stretch"],
            "auto",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "place-content",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["center", "end", "space-around", "space-between", "space-evenly", "start", "stretch"],
            "start",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "place-items",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["center", "end", "start", "stretch"],
            "stretch",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "place-self",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["auto", "center", "end", "start", "stretch"],
            "auto",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "position",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["absolute", "relative", "static"],
            "static",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "inset",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "inset-inline",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "inset-block",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        for name in ["top", "right", "bottom", "left"] {
            push_length(
                &mut builder,
                name,
                StylePropertyFamily::Flow,
                StyleInvalidation::Layout,
                StyleValue::Length(LayoutLength::Auto),
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }

        // Grid tracks and placement retain the source syntax as a bounded,
        // validated string until the grid parser is introduced.
        for (name, initial) in [
            ("grid-template-columns", "none"),
            ("grid-template-rows", "none"),
            ("grid-auto-columns", "auto"),
            ("grid-auto-rows", "auto"),
            ("grid-column", "auto"),
            ("grid-column-start", "auto"),
            ("grid-column-end", "auto"),
            ("grid-row", "auto"),
            ("grid-row-start", "auto"),
            ("grid-row-end", "auto"),
            ("grid-template-areas", "none"),
        ] {
            push_text(
                &mut builder,
                name,
                StylePropertyFamily::Grid,
                StyleInvalidation::Layout,
                4_096,
                initial,
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }
        push_enum(
            &mut builder,
            "grid-auto-flow",
            StylePropertyFamily::Grid,
            StyleInvalidation::Layout,
            &["column", "column-dense", "row", "row-dense"],
            "row",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );

        // Box spacing.
        for name in [
            "margin",
            "margin-top",
            "margin-right",
            "margin-bottom",
            "margin-left",
            "margin-inline",
            "margin-block",
            "padding",
            "padding-top",
            "padding-right",
            "padding-bottom",
            "padding-left",
            "padding-inline",
            "padding-block",
            "gap",
            "row-gap",
            "column-gap",
        ] {
            push_length(
                &mut builder,
                name,
                StylePropertyFamily::Spacing,
                StyleInvalidation::Layout,
                StyleValue::Length(LayoutLength::Fixed(0)),
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }

        // Overflow is layout-owned; scrolling is represented by the retained
        // layout model rather than by a browser document.
        for name in ["overflow", "overflow-x", "overflow-y"] {
            push_enum(
                &mut builder,
                name,
                StylePropertyFamily::Overflow,
                StyleInvalidation::LayoutPaint,
                &["clip", "scroll", "visible"],
                "visible",
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }

        // Typography that has deterministic terminal-cell semantics.
        push_enum(
            &mut builder,
            "font-weight",
            StylePropertyFamily::Typography,
            StyleInvalidation::Paint,
            &["bold", "normal"],
            "normal",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "font-style",
            StylePropertyFamily::Typography,
            StyleInvalidation::Paint,
            &["italic", "normal"],
            "normal",
            StyleInheritance::Inherited,
            StyleFallbackCategory::EnhancedCell,
        );
        push_fixed_point(
            &mut builder,
            "line-height",
            StylePropertyFamily::Typography,
            StyleInvalidation::LayoutText,
            2,
            1,
            100_000,
            StyleValue::fixed_point(100, 2),
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_integer(
            &mut builder,
            "letter-spacing",
            StylePropertyFamily::Typography,
            StyleInvalidation::Text,
            -i64::from(crate::style_ir::MAX_STYLE_DIMENSION),
            i64::from(crate::style_ir::MAX_STYLE_DIMENSION),
            StyleValue::Integer(0),
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "text-align",
            StylePropertyFamily::Typography,
            StyleInvalidation::Text,
            &["center", "end", "justify", "start"],
            "start",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "text-wrap",
            StylePropertyFamily::Typography,
            StyleInvalidation::Text,
            &["nowrap", "wrap"],
            "wrap",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "white-space",
            StylePropertyFamily::Typography,
            StyleInvalidation::Text,
            &["normal", "nowrap", "pre", "pre-wrap"],
            "normal",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "text-overflow",
            StylePropertyFamily::Typography,
            StyleInvalidation::TextPaint,
            &["clip", "ellipsis"],
            "clip",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "text-transform",
            StylePropertyFamily::Typography,
            StyleInvalidation::Text,
            &["lowercase", "none", "uppercase"],
            "none",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "text-decoration",
            StylePropertyFamily::Typography,
            StyleInvalidation::Paint,
            &["line-through", "none", "overline", "underline"],
            "none",
            StyleInheritance::Inherited,
            StyleFallbackCategory::EnhancedCell,
        );
        push_enum(
            &mut builder,
            "vertical-align",
            StylePropertyFamily::Typography,
            StyleInvalidation::LayoutText,
            &["baseline", "bottom", "middle", "top"],
            "baseline",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_integer(
            &mut builder,
            "tab-size",
            StylePropertyFamily::Typography,
            StyleInvalidation::Text,
            1,
            i64::from(crate::style_ir::MAX_STYLE_DIMENSION),
            StyleValue::Integer(8),
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "word-break",
            StylePropertyFamily::Typography,
            StyleInvalidation::Text,
            &["break-all", "normal"],
            "normal",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "overflow-wrap",
            StylePropertyFamily::Typography,
            StyleInvalidation::Text,
            &["anywhere", "normal"],
            "normal",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );

        // Native cell policy.
        for (name, initial) in [
            ("cell-width", 1),
            ("cell-height", 1),
            ("cell-min-width", 0),
            ("cell-max-width", crate::style_ir::MAX_STYLE_DIMENSION),
            ("cell-min-height", 0),
            ("cell-max-height", crate::style_ir::MAX_STYLE_DIMENSION),
        ] {
            push_integer(
                &mut builder,
                name,
                StylePropertyFamily::TerminalCell,
                StyleInvalidation::LayoutText,
                0,
                i64::from(crate::style_ir::MAX_STYLE_DIMENSION),
                StyleValue::Integer(i64::from(initial)),
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }
        push_enum(
            &mut builder,
            "glyph-profile",
            StylePropertyFamily::TerminalCell,
            StyleInvalidation::TextPaint,
            &["ascii", "unicode"],
            "unicode",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_bool(
            &mut builder,
            "selectable",
            StylePropertyFamily::TerminalCell,
            StyleInvalidation::Paint,
            true,
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "unicode-width",
            StylePropertyFamily::TerminalCell,
            StyleInvalidation::Text,
            &["ambiguous-wide", "narrow"],
            "narrow",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );

        // Borders are kept separate from general paint so their widths remain
        // available to the layout and cell lowerers.
        for name in [
            "border-width",
            "border-top-width",
            "border-right-width",
            "border-bottom-width",
            "border-left-width",
        ] {
            push_length(
                &mut builder,
                name,
                StylePropertyFamily::Border,
                StyleInvalidation::LayoutPaint,
                StyleValue::Length(LayoutLength::Fixed(0)),
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }
        push_enum(
            &mut builder,
            "border-style",
            StylePropertyFamily::Border,
            StyleInvalidation::Paint,
            &["double", "none", "rounded", "solid"],
            "none",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_color(
            &mut builder,
            "border-color",
            StylePropertyFamily::Border,
            StyleInvalidation::Paint,
            PaintColor::rgba(0, 0, 0, 0),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_integer(
            &mut builder,
            "border-radius",
            StylePropertyFamily::Border,
            StyleInvalidation::Paint,
            0,
            i64::from(crate::style_ir::MAX_STYLE_RADIUS),
            StyleValue::Integer(0),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::EnhancedCell,
        );

        // Native cursor/caret controls are deliberately not the browser
        // `cursor` property: these values describe terminal cursor output.
        for name in ["caret-shape", "cursor-shape"] {
            push_enum(
                &mut builder,
                name,
                StylePropertyFamily::Cursor,
                StyleInvalidation::Paint,
                &["bar", "block", "underline"],
                "block",
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }
        for name in ["caret-visible", "caret-blink", "cursor-visible", "cursor-blink"] {
            push_bool(
                &mut builder,
                name,
                StylePropertyFamily::Cursor,
                StyleInvalidation::Paint,
                true,
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }
        push_color(
            &mut builder,
            "caret-color",
            StylePropertyFamily::Cursor,
            StyleInvalidation::Paint,
            PaintColor::rgba(255, 255, 255, 255),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_color(
            &mut builder,
            "cursor-color",
            StylePropertyFamily::Cursor,
            StyleInvalidation::Paint,
            PaintColor::rgba(255, 255, 255, 255),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );

        // Browser/document semantics are represented, but never silently
        // approximated. They remain useful to diagnostics and compiler tools.
        unsupported_enum(
            &mut builder,
            "float",
            StylePropertyFamily::Flow,
            &["inline-end", "inline-start", "left", "none", "right"],
            "none",
            "HTML document float layout is not a terminal flow model",
        );
        unsupported_enum(
            &mut builder,
            "clear",
            StylePropertyFamily::Flow,
            &["both", "inline-end", "inline-start", "left", "none", "right"],
            "none",
            "HTML document clear rules are not a terminal flow model",
        );
        unsupported_text(
            &mut builder,
            "shape-outside",
            StylePropertyFamily::Flow,
            "none",
            "CSS shape-outside depends on browser float geometry",
        );
        unsupported_text(
            &mut builder,
            "columns",
            StylePropertyFamily::Flow,
            "auto",
            "CSS multi-column document layout is unsupported",
        );
        unsupported_integer(
            &mut builder,
            "column-count",
            StylePropertyFamily::Flow,
            1,
            "CSS multi-column document layout is unsupported",
        );
        unsupported_enum(
            &mut builder,
            "column-fill",
            StylePropertyFamily::Flow,
            &["auto", "balance"],
            "balance",
            "CSS multi-column document layout is unsupported",
        );
        for name in [
            "break-before",
            "break-after",
            "break-inside",
            "page-break-before",
            "page-break-after",
            "page-break-inside",
        ] {
            unsupported_enum(
                &mut builder,
                name,
                StylePropertyFamily::Flow,
                &["auto", "avoid", "always"],
                "auto",
                "CSS pagination and fragmentation are unsupported",
            );
        }
        for name in ["font-family", "font-feature-settings", "font-variant"] {
            unsupported_text(
                &mut builder,
                name,
                StylePropertyFamily::Typography,
                "terminal",
                "arbitrary browser font selection is not portable terminal text",
            );
        }
        unsupported_integer(
            &mut builder,
            "font-size",
            StylePropertyFamily::Typography,
            1,
            "arbitrary browser point sizes are not portable terminal text",
        );
        unsupported_enum(
            &mut builder,
            "hyphens",
            StylePropertyFamily::Typography,
            &["auto", "manual", "none"],
            "none",
            "browser hyphenation requires a document language and shaping engine",
        );
        for name in ["content", "quotes", "counter-reset", "counter-increment"] {
            unsupported_text(
                &mut builder,
                name,
                StylePropertyFamily::Typography,
                "none",
                "browser generated content and counters are unsupported",
            );
        }
        unsupported_enum(
            &mut builder,
            "scroll-behavior",
            StylePropertyFamily::Overflow,
            &["auto", "smooth"],
            "auto",
            "browser document scroll animation is not a StyleIR primitive",
        );
        unsupported_text(
            &mut builder,
            "scroll-snap-type",
            StylePropertyFamily::Overflow,
            "none",
            "browser scroll snapping is unsupported",
        );
        unsupported_enum(
            &mut builder,
            "overscroll-behavior",
            StylePropertyFamily::Overflow,
            &["auto", "contain", "none"],
            "auto",
            "browser overscroll chaining is unsupported",
        );
        unsupported_enum(
            &mut builder,
            "appearance",
            StylePropertyFamily::TerminalCell,
            &["auto", "none"],
            "auto",
            "browser form-control appearance is unsupported",
        );
        unsupported_enum(
            &mut builder,
            "user-select",
            StylePropertyFamily::TerminalCell,
            &["auto", "none", "text"],
            "auto",
            "browser selection policy is replaced by terminal selectable metadata",
        );
        unsupported_enum(
            &mut builder,
            "cursor",
            StylePropertyFamily::Cursor,
            &["default", "move", "not-allowed", "pointer", "text"],
            "default",
            "browser pointer cursors have no portable terminal equivalent",
        );

        let entries = builder.finish()?;
        Self::new(CURRENT_STYLE_CATALOG_REVISION, entries)
    }

    /// Return the checked-in canonical catalog, validating it once.
    ///
    /// # Errors
    ///
    /// Returns the first invariant failure if the checked-in catalog is malformed.
    pub fn canonical() -> Result<&'static Self, StyleRegistryError> {
        static CATALOG: OnceLock<Result<StyleCatalog, StyleRegistryError>> = OnceLock::new();
        match CATALOG.get_or_init(Self::try_canonical) {
            Ok(catalog) => Ok(catalog),
            Err(error) => Err(error.clone()),
        }
    }
}

/// Return the checked-in canonical layout/text/cell catalog.
///
/// # Errors
///
/// Returns the first invariant failure if the checked-in catalog is malformed.
pub fn canonical_style_catalog() -> Result<&'static StyleCatalog, StyleRegistryError> {
    StyleCatalog::canonical()
}

/// Return the canonical registry containing every catalog entry.
///
/// # Errors
///
/// Returns the first invariant failure if the checked-in catalog is malformed.
pub fn canonical_style_registry() -> Result<&'static StyleRegistry, StyleRegistryError> {
    canonical_style_catalog().map(StyleCatalog::registry)
}

fn validate_catalog_support(entry: &StyleCatalogEntry) -> Result<(), StyleRegistryError> {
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

struct CatalogBuilder {
    entries: Vec<StyleCatalogEntry>,
    next_id: u32,
    error: Option<StyleRegistryError>,
}

impl CatalogBuilder {
    fn new() -> Self {
        Self { entries: Vec::new(), next_id: 1, error: None }
    }

    fn record(&mut self, error: StyleRegistryError) {
        if self.error.is_none() {
            self.error = Some(error);
        }
    }

    fn finish(self) -> Result<Vec<StyleCatalogEntry>, StyleRegistryError> {
        match self.error {
            Some(error) => Err(error),
            None => Ok(self.entries),
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "One catalog row carries its complete typed contract."
)]
fn push_entry(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    value_type: StyleValueType,
    initial_value: StyleValue,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
    support: StyleSupport,
) {
    if builder.error.is_some() {
        return;
    }
    let property_id = match StylePropertyId::new(builder.next_id) {
        Ok(property_id) => property_id,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    let metadata = match StyleRegistryEntry::new(
        property_id,
        STYLE_CORE_NAMESPACE,
        name,
        value_type,
        initial_value,
        inheritance,
        fallback,
    ) {
        Ok(metadata) => metadata,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    builder.entries.push(StyleCatalogEntry::new(metadata, family, invalidation, support));
    builder.next_id = builder.next_id.saturating_add(1);
}

fn push_bool(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    initial: bool,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    push_entry(
        builder,
        name,
        family,
        invalidation,
        StyleValueType::Boolean,
        StyleValue::Boolean(initial),
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

#[expect(
    clippy::too_many_arguments,
    reason = "One catalog row carries its complete typed contract."
)]
fn push_integer(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    min: i64,
    max: i64,
    initial: StyleValue,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    let value_type = match StyleValueType::integer(min, max) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    push_entry(
        builder,
        name,
        family,
        invalidation,
        value_type,
        initial,
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

#[expect(
    clippy::too_many_arguments,
    reason = "One catalog row carries its complete typed contract."
)]
fn push_fixed_point(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    scale: u8,
    min_raw: i64,
    max_raw: i64,
    initial: StyleValue,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    let value_type = match StyleValueType::fixed_point(scale, min_raw, max_raw) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    push_entry(
        builder,
        name,
        family,
        invalidation,
        value_type,
        initial,
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

fn push_fraction(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    initial: StyleValue,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    let value_type = match StyleValueType::fraction(
        u64::from(crate::style_ir::MAX_STYLE_FLEX_WEIGHT),
        -1_000_000,
        1_000_000,
    ) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    push_entry(
        builder,
        name,
        family,
        invalidation,
        value_type,
        initial,
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

fn push_length(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    initial: StyleValue,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    push_entry(
        builder,
        name,
        family,
        invalidation,
        StyleValueType::length(),
        initial,
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

fn push_color(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    initial: PaintColor,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    push_entry(
        builder,
        name,
        family,
        invalidation,
        StyleValueType::Color,
        StyleValue::Color(initial),
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

#[expect(
    clippy::too_many_arguments,
    reason = "One catalog row carries its complete typed contract."
)]
fn push_enum(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    values: &[&str],
    initial: &str,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    let value_type = match StyleValueType::enumeration(values.iter().copied()) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    push_entry(
        builder,
        name,
        family,
        invalidation,
        value_type,
        StyleValue::enum_member(initial),
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

#[expect(
    clippy::too_many_arguments,
    reason = "One catalog row carries its complete typed contract."
)]
fn push_text(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    max_bytes: usize,
    initial: &str,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    let value_type = match StyleValueType::text(max_bytes) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    push_entry(
        builder,
        name,
        family,
        invalidation,
        value_type,
        StyleValue::text(initial),
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

fn unsupported_entry(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    value_type: StyleValueType,
    initial: StyleValue,
    reason: &str,
) {
    push_entry(
        builder,
        name,
        family,
        StyleInvalidation::None,
        value_type,
        initial,
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Unsupported,
        StyleSupport::Unsupported(reason.to_owned()),
    );
}

fn unsupported_integer(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    initial: i64,
    reason: &str,
) {
    let value_type =
        match StyleValueType::integer(0, i64::from(crate::style_ir::MAX_STYLE_DIMENSION)) {
            Ok(value_type) => value_type,
            Err(error) => {
                builder.record(error);
                return;
            }
        };
    unsupported_entry(builder, name, family, value_type, StyleValue::Integer(initial), reason);
}

fn unsupported_enum(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    values: &[&str],
    initial: &str,
    reason: &str,
) {
    let value_type = match StyleValueType::enumeration(values.iter().copied()) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    unsupported_entry(builder, name, family, value_type, StyleValue::enum_member(initial), reason);
}

fn unsupported_text(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    initial: &str,
    reason: &str,
) {
    let value_type = match StyleValueType::text(4_096) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    unsupported_entry(builder, name, family, value_type, StyleValue::text(initial), reason);
}

fn json_string(value: &str) -> String {
    let mut output = String::with_capacity(value.len() + 2);
    output.push('"');
    for character in value.chars() {
        match character {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            character if character.is_control() => {
                output.push_str(&format!("\\u{:04x}", u32::from(character)));
            }
            character => output.push(character),
        }
    }
    output.push('"');
    output
}

impl StylePropertyFamily {
    /// Stable family order used by the manifest and completeness checks.
    pub const ALL: [Self; 9] = [
        Self::Sizing,
        Self::Flow,
        Self::Grid,
        Self::Spacing,
        Self::Overflow,
        Self::Typography,
        Self::TerminalCell,
        Self::Border,
        Self::Cursor,
    ];
}

#[cfg(test)]
mod tests {
    use super::*;

    const MANIFEST: &str = include_str!("../../../spec/sytui/styleir-layout-catalog.json");

    #[test]
    fn canonical_catalog_covers_every_family_and_is_self_consistent() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        catalog.validate().expect("catalog validation");
        assert_eq!(catalog.len(), STYLE_CATALOG_ENTRY_COUNT);
        assert!(
            StylePropertyFamily::ALL.iter().all(|family| catalog.family(*family).next().is_some())
        );
        assert!(catalog.unsupported().count() >= 10);
        assert_eq!(catalog.registry().entries().len(), catalog.entries().len());
        for (left, right) in catalog.entries().iter().zip(catalog.entries().iter().skip(1)) {
            assert!(left.id() < right.id());
        }
    }

    #[test]
    fn accepted_defaults_inheritance_and_invalidation_are_explicit() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let width = catalog.get_by_name(STYLE_CORE_NAMESPACE, "width").expect("width");
        assert_eq!(width.initial_value(), &StyleValue::Length(LayoutLength::Auto));
        assert_eq!(width.inheritance(), StyleInheritance::NotInherited);
        assert_eq!(width.invalidation(), StyleInvalidation::Layout);
        assert!(width.is_supported());

        let text_align =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "text-align").expect("text-align");
        assert_eq!(text_align.inheritance(), StyleInheritance::Inherited);
        assert_eq!(text_align.dirty_flags(), DirtyFlags::TEXT);

        let cursor =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "cursor-shape").expect("cursor-shape");
        assert_eq!(cursor.fallback(), StyleFallbackCategory::Cell);
        assert_eq!(cursor.invalidation(), StyleInvalidation::Paint);
    }

    #[test]
    fn unsupported_browser_semantics_are_not_silent_fallbacks() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        for name in ["float", "font-family", "font-size", "content", "cursor"] {
            let entry = catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect(name);
            assert!(entry.is_unsupported());
            assert_eq!(entry.fallback(), StyleFallbackCategory::Unsupported);
            assert_eq!(entry.invalidation(), StyleInvalidation::None);
            assert!(entry.unsupported_reason().is_some());
        }
    }

    #[test]
    fn generated_catalog_metadata_is_deterministic_and_manifest_mentions_every_entry() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let metadata = catalog.frontend_metadata().expect("frontend metadata");
        assert_eq!(metadata, catalog.frontend_metadata().expect("repeat metadata"));
        assert!(metadata.contains("STYLE_CATALOG_PROPERTIES"));
        assert!(
            catalog
                .entries()
                .iter()
                .all(|entry| MANIFEST.contains(&format!("\"name\": \"{}\"", entry.name())))
        );
        assert!(MANIFEST.contains(&format!("\"entryCount\": {}", catalog.len())));
        assert!(MANIFEST.contains(
            "\"canonicalBytesSha256\": \"e570a416ecb855d6f72e4f592ff98fc7a0ab0cce3c9aa5fb08c643df31545631\""
        ));
        assert!(MANIFEST.contains(
            "\"frontendMetadataSha256\": \"300f7744ece279c1826e107c35e30dbee628e57a126d2dcad3b23adb4d184d5a\""
        ));
        assert!(MANIFEST.contains(STYLE_CATALOG_MANIFEST_DIGEST));
    }

    #[test]
    fn canonical_registry_facade_contains_the_same_rows() {
        let catalog = canonical_style_catalog().expect("canonical catalog");
        let registry = canonical_style_registry().expect("canonical registry");
        let owned = StyleRegistry::canonical().expect("owned canonical registry");
        assert_eq!(registry.entries(), catalog.registry().entries());
        assert_eq!(owned, registry.clone());
        assert_eq!(registry.entries().len(), STYLE_CATALOG_ENTRY_COUNT);
    }
}

// The registry core deliberately keeps its constructor error helper private;
// this tiny crate-visible bridge avoids exposing construction internals just
// for catalog consistency checks.
