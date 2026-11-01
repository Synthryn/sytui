use std::sync::OnceLock;

use super::builder::CatalogBuilder;
use super::catalog_validation::validate_id_name_lock;
use super::{
    CURRENT_STYLE_CATALOG_REVISION, CURRENT_STYLE_REGISTRY_REVISION, StyleCatalog, StyleRegistry,
    StyleRegistryError,
};

mod border;
mod capability;
mod cursor;
mod flow;
mod grid;
mod interaction;
mod motion;
mod overflow;
mod paint;
mod responsive;
mod route;
mod sizing;
mod spacing;
mod terminal_cell;
mod typography;
mod unsupported;

impl StyleCatalog {
    /// Build the checked-in canonical `StyleIR` catalog.
    ///
    /// # Errors
    ///
    /// Returns an error if any checked-in row fails the registry schema or
    /// canonical consistency checks.
    pub fn try_canonical() -> Result<Self, StyleRegistryError> {
        let mut builder = CatalogBuilder::new();
        sizing::add(&mut builder);
        flow::add(&mut builder);
        grid::add(&mut builder);
        spacing::add(&mut builder);
        overflow::add(&mut builder);
        typography::add(&mut builder);
        terminal_cell::add(&mut builder);
        border::add(&mut builder);
        cursor::add(&mut builder);
        unsupported::add(&mut builder);
        paint::add(&mut builder);
        interaction::add(&mut builder);
        responsive::add(&mut builder);
        capability::add(&mut builder);
        route::add(&mut builder);
        motion::add(&mut builder);
        push_retained_parity(&mut builder);

        let entries = builder.finish()?;
        validate_id_name_lock(&entries)?;
        Self::new_with_registry_revision(
            CURRENT_STYLE_CATALOG_REVISION,
            CURRENT_STYLE_REGISTRY_REVISION,
            entries,
        )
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

fn push_retained_parity(builder: &mut CatalogBuilder) {
    use super::{
        StyleFallbackCategory, StyleInheritance, StyleInvalidation, StylePropertyFamily,
        StyleValue, push_enum, push_integer,
    };
    push_integer(
        builder,
        "scrollbar-width",
        StylePropertyFamily::Overflow,
        StyleInvalidation::LayoutPaint,
        0,
        i64::from(crate::style_ir::MAX_STYLE_DIMENSION),
        StyleValue::Integer(0),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    for (name, values) in
        [("text-intensity", ["dim", "normal"]), ("text-inverse", ["inverse", "normal"])]
    {
        push_enum(
            builder,
            name,
            StylePropertyFamily::Typography,
            StyleInvalidation::Paint,
            &values,
            "normal",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
    }
}

/// Return the checked-in canonical `StyleIR` catalog.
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
