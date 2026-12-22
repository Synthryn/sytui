//! Composition capability evidence for media, static composition and interactive placement.

use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
};

/// Ledger feature name for static media display.
pub const COMPOSITION_STATIC_MEDIA: &str = "graphics.composition.static-media";
/// Ledger feature name for static multi-resource composition.
pub const COMPOSITION_STATIC_COMPOSITION: &str = "graphics.composition.static-composition";
/// Ledger feature name for interactive placement updates.
pub const COMPOSITION_INTERACTIVE_PLACEMENT: &str = "graphics.composition.interactive-placement";

/// Independent graphics capabilities. A supported feature does not imply
/// support for any of the other features.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompositionFeature {
    /// A single static media resource can be displayed.
    StaticMedia,
    /// Multiple resources can coexist as an explicitly ordered composition.
    StaticComposition,
    /// A placement can be updated or interacted with independently.
    InteractivePlacement,
}

impl CompositionFeature {
    /// Every independently tracked composition feature in stable order.
    pub const ALL: [Self; 3] =
        [Self::StaticMedia, Self::StaticComposition, Self::InteractivePlacement];

    /// Return the stable ledger feature name.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::StaticMedia => COMPOSITION_STATIC_MEDIA,
            Self::StaticComposition => COMPOSITION_STATIC_COMPOSITION,
            Self::InteractivePlacement => COMPOSITION_INTERACTIVE_PLACEMENT,
        }
    }
}

/// Capability evidence for the independently modelled composition features.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CompositionCapabilities {
    /// Evidence for one static media surface.
    pub static_media: CapabilityEvidenceRecord,
    /// Evidence for independently ordered media and text surfaces.
    pub static_composition: CapabilityEvidenceRecord,
    /// Evidence for updates, movement, and interaction on a placement.
    pub interactive_placement: CapabilityEvidenceRecord,
    session_generation: u64,
    revision: u64,
}

impl CompositionCapabilities {
    /// Return an all-unknown capability set.
    #[must_use]
    pub const fn unknown(session_generation: u64) -> Self {
        let unknown = CapabilityEvidenceRecord::unknown(session_generation);
        Self {
            static_media: unknown,
            static_composition: unknown,
            interactive_placement: unknown,
            session_generation,
            revision: 0,
        }
    }

    /// Media display only: no composition, layering, movement or interaction.
    #[must_use]
    pub const fn media_only(session_generation: u64) -> Self {
        let unknown = CapabilityEvidenceRecord::unknown(session_generation);
        Self {
            static_composition: unknown,
            interactive_placement: unknown,
            ..Self::supported(session_generation)
        }
    }

    /// Every composition feature confirmed.
    #[must_use]
    pub const fn supported(session_generation: u64) -> Self {
        let supported = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            session_generation,
            1,
        );
        Self {
            static_media: supported,
            static_composition: supported,
            interactive_placement: supported,
            session_generation,
            revision: 1,
        }
    }

    /// Return evidence for one independently modelled feature.
    #[must_use]
    pub const fn evidence(&self, feature: CompositionFeature) -> CapabilityEvidenceRecord {
        match feature {
            CompositionFeature::StaticMedia => self.static_media,
            CompositionFeature::StaticComposition => self.static_composition,
            CompositionFeature::InteractivePlacement => self.interactive_placement,
        }
    }

    /// Return whether current evidence explicitly proves one feature.
    #[must_use]
    pub const fn supports(&self, feature: CompositionFeature) -> bool {
        let evidence = self.evidence(feature);
        evidence.is_current(self.session_generation) && evidence.enables()
    }

    /// Record one feature with explicit evidence provenance.
    pub fn record(
        &mut self,
        feature: CompositionFeature,
        state: CapabilityEvidence,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
    ) -> CapabilityEvidenceRecord {
        self.revision = self.revision.saturating_add(1);
        let record = CapabilityEvidenceRecord::new(
            state,
            source,
            confidence,
            self.session_generation,
            self.revision,
        );
        let record = self.evidence(feature).merge(record);
        self.set_evidence(feature, record);
        record
    }

    const fn set_evidence(
        &mut self,
        feature: CompositionFeature,
        record: CapabilityEvidenceRecord,
    ) {
        match feature {
            CompositionFeature::StaticMedia => self.static_media = record,
            CompositionFeature::StaticComposition => self.static_composition = record,
            CompositionFeature::InteractivePlacement => self.interactive_placement = record,
        }
    }
}

impl Default for CompositionCapabilities {
    fn default() -> Self {
        Self::unknown(0)
    }
}
