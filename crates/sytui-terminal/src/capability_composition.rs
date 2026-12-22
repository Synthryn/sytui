//! Graphics composition capabilities and placement primitives. Composition and interaction are
//! never inferred from an image being displayed.

mod merge;
mod validation;

pub use merge::{
    COMPOSITION_INTERACTIVE_PLACEMENT, COMPOSITION_STATIC_COMPOSITION, COMPOSITION_STATIC_MEDIA,
    CompositionCapabilities, CompositionFeature,
};
pub use validation::{
    CompositionError, CropRect, GraphicsResourceId, GraphicsResourceKind,
    MAX_COMPOSITION_RESOURCES, PlacementOffset, PlacementSize, PlacementTextLayer,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_only_does_not_infer_composition_or_interaction() {
        let capabilities = CompositionCapabilities::media_only(3);
        assert!(capabilities.supports(CompositionFeature::StaticMedia));
        assert!(!capabilities.supports(CompositionFeature::StaticComposition));
        assert!(!capabilities.supports(CompositionFeature::InteractivePlacement));
    }
}
