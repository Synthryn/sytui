//! Explicit evidence for terminal graphics composition and the primitives
//! graphics placements share.
//!
//! This module is a capability model, not a graphics protocol or renderer. A
//! media resource only says that media exists; composition and interaction are
//! separate features and are never inferred from an image being displayed.

mod merge;
mod selection;
mod validation;

pub use merge::{
    COMPOSITION_INTERACTIVE_PLACEMENT, COMPOSITION_STATIC_COMPOSITION, COMPOSITION_STATIC_MEDIA,
    CompositionCapabilities, CompositionCapabilityError, CompositionFeature, CompositionTier,
};
pub use validation::{
    CompositionError, CropRect, GraphicsResourceId, GraphicsResourceKind,
    MAX_COMPOSITION_RESOURCES, PlacementOffset, PlacementSize, PlacementTextLayer,
};

#[cfg(test)]
use crate::{CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceSource, CapabilityLedger};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_only_does_not_infer_composition_or_interaction() {
        let capabilities = CompositionCapabilities::kitty_media_only(3);
        assert!(capabilities.supports(CompositionFeature::StaticMedia));
        assert!(!capabilities.supports(CompositionFeature::StaticComposition));
        assert!(!capabilities.supports(CompositionFeature::InteractivePlacement));
    }

    #[test]
    fn projection_reuses_shared_evidence_without_inference() {
        let mut ledger = CapabilityLedger::new(3);
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the test asserts the resulting state, not the call result"
        )]
        let _ = ledger.observe(
            COMPOSITION_STATIC_MEDIA,
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
        );
        let capabilities = CompositionCapabilities::from_ledger(&ledger);
        assert!(capabilities.supports(CompositionFeature::StaticMedia));
        assert!(!capabilities.supports(CompositionFeature::StaticComposition));
        assert_eq!(capabilities.session_generation(), 3);
    }
}
