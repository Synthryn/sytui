//! Generated component catalogue metadata; do not edit by hand.
//!
//! The canonical source is `spec/sytui/component-catalogue.json`.  TypeScript
//! and Rust consume projections of that artifact; executable UI implementations
//! remain in the TypeScript catalogue package.

mod canonicalization;
mod model;
mod validation;
mod wire;

pub use canonicalization::COMPONENT_CATALOGUE;
pub use model::{ComponentCatalogueExample, ComponentCatalogueMetadata, ComponentCatalogueRecipes};
pub use validation::component_catalogue_entry;
pub use wire::{
    COMPONENT_CATALOGUE_CONTRACT_ID, COMPONENT_CATALOGUE_DIGEST_SCOPE, COMPONENT_CATALOGUE_HASH,
    COMPONENT_CATALOGUE_HASH_ALGORITHM, COMPONENT_CATALOGUE_REVISION,
};
