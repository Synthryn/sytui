use std::fmt;

use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityLedger, CapabilityState,
};

/// Ledger feature name for static media display.
pub const COMPOSITION_STATIC_MEDIA: &str = "graphics.composition.static-media";
/// Ledger feature name for static multi-resource composition.
pub const COMPOSITION_STATIC_COMPOSITION: &str = "graphics.composition.static-composition";
/// Ledger feature name for interactive placement updates.
pub const COMPOSITION_INTERACTIVE_PLACEMENT: &str = "graphics.composition.interactive-placement";
/// Ledger feature name for explicit animation-frame operations.
pub const COMPOSITION_ANIMATION_FRAMES: &str = "graphics.composition.animation-frames";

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
    /// Animation frames can be loaded and composed explicitly.
    AnimationFrames,
}

impl CompositionFeature {
    /// Every independently tracked composition feature in stable order.
    pub const ALL: [Self; 4] = [
        Self::StaticMedia,
        Self::StaticComposition,
        Self::InteractivePlacement,
        Self::AnimationFrames,
    ];

    /// Short alias for the static media tier.
    pub const MEDIA: Self = Self::StaticMedia;
    /// Short alias for the static composition tier.
    pub const COMPOSITION: Self = Self::StaticComposition;
    /// Short alias for the interactive placement tier.
    pub const INTERACTIVE: Self = Self::InteractivePlacement;
    /// Return the stable ledger feature name.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::StaticMedia => COMPOSITION_STATIC_MEDIA,
            Self::StaticComposition => COMPOSITION_STATIC_COMPOSITION,
            Self::InteractivePlacement => COMPOSITION_INTERACTIVE_PLACEMENT,
            Self::AnimationFrames => COMPOSITION_ANIMATION_FRAMES,
        }
    }
}

/// Alias used by callers that name the feature tiers explicitly.
pub type CompositionTier = CompositionFeature;

/// Capability evidence for the independently modelled composition features.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CompositionCapabilities {
    /// Evidence for one static media surface.
    pub static_media: CapabilityEvidenceRecord,
    /// Evidence for independently ordered media and text surfaces.
    pub static_composition: CapabilityEvidenceRecord,
    /// Evidence for updates, movement, and interaction on a placement.
    pub interactive_placement: CapabilityEvidenceRecord,
    pub(super) session_generation: u64,
    pub(super) revision: u64,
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

    /// Return an all-unknown capability set for the default session.
    #[must_use]
    pub const fn unavailable() -> Self {
        Self::unknown(0)
    }

    /// Return the intentionally incomplete media-only fixture.
    ///
    /// This is suitable for Kitty/media-only environments: it does not claim
    /// composition, layering, movement, interaction, or animation frames.
    #[must_use]
    pub const fn media_only(session_generation: u64) -> Self {
        let supported = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            session_generation,
            1,
        );
        Self {
            static_media: supported,
            static_composition: CapabilityEvidenceRecord::unknown(session_generation),
            interactive_placement: CapabilityEvidenceRecord::unknown(session_generation),
            session_generation,
            revision: 1,
        }
    }

    /// Alias for the media-only terminal fixture.
    #[must_use]
    pub const fn kitty_media_only(session_generation: u64) -> Self {
        Self::media_only(session_generation)
    }

    /// Return an explicit supported static-composition fixture.
    ///
    /// Animation remains unavailable until the complete typed Kitty proof
    /// boundary is satisfied.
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

    /// Build a composition projection from the shared capability ledger.
    #[must_use]
    pub fn from_ledger(ledger: &CapabilityLedger) -> Self {
        let session_generation = ledger.session_generation();
        Self {
            static_media: ledger.get(COMPOSITION_STATIC_MEDIA),
            static_composition: ledger.get(COMPOSITION_STATIC_COMPOSITION),
            interactive_placement: ledger.get(COMPOSITION_INTERACTIVE_PLACEMENT),
            session_generation,
            revision: ledger.revision(),
        }
    }

    /// Return the session generation attached to this capability set.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.session_generation
    }

    /// Return the latest local evidence revision.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return evidence for one independently modelled feature.
    #[must_use]
    pub const fn evidence(&self, feature: CompositionFeature) -> CapabilityEvidenceRecord {
        match feature {
            CompositionFeature::StaticMedia => self.static_media,
            CompositionFeature::StaticComposition => self.static_composition,
            CompositionFeature::InteractivePlacement => self.interactive_placement,
            CompositionFeature::AnimationFrames => {
                CapabilityEvidenceRecord::unknown(self.session_generation)
            }
        }
    }

    /// Alias for [`Self::evidence`].
    #[must_use]
    pub const fn state(&self, feature: CompositionFeature) -> CapabilityEvidenceRecord {
        self.evidence(feature)
    }

    /// Return a copy with one feature's evidence replaced.
    ///
    /// Animation-frame evidence cannot be replaced through this generic API.
    #[must_use]
    pub const fn with_evidence(
        mut self,
        feature: CompositionFeature,
        evidence: CapabilityEvidenceRecord,
    ) -> Self {
        self.set_evidence(feature, evidence);
        self
    }

    /// Record one feature observation without changing sibling features.
    ///
    /// `AnimationFrames` is deliberately ignored; generic observations cannot
    /// authorize Kitty animation.
    pub fn observe(
        &mut self,
        feature: CompositionFeature,
        state: CapabilityEvidence,
    ) -> CapabilityEvidenceRecord {
        self.record(
            feature,
            state,
            CapabilityEvidenceSource::Observation,
            CapabilityConfidence::Observed,
        )
    }

    /// Record one feature with explicit evidence provenance.
    pub fn record(
        &mut self,
        feature: CompositionFeature,
        state: CapabilityState,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
    ) -> CapabilityEvidenceRecord {
        if feature == CompositionFeature::AnimationFrames {
            return CapabilityEvidenceRecord::unknown(self.session_generation);
        }
        self.revision = self.revision.saturating_add(1);
        let record = CapabilityEvidenceRecord::new(
            state,
            source,
            confidence,
            self.session_generation,
            self.revision,
        );
        let current = self.evidence(feature);
        let record = current.merge(record);
        match feature {
            CompositionFeature::StaticMedia => self.static_media = record,
            CompositionFeature::StaticComposition => self.static_composition = record,
            CompositionFeature::InteractivePlacement => self.interactive_placement = record,
            CompositionFeature::AnimationFrames => {}
        }
        record
    }

    /// Merge pre-built evidence for one feature.
    ///
    /// # Errors
    ///
    /// Returns an error when `candidate` belongs to another session or targets
    /// the animation feature without the typed Kitty proof boundary.
    pub fn merge(
        &mut self,
        feature: CompositionFeature,
        candidate: CapabilityEvidenceRecord,
    ) -> Result<CapabilityEvidenceRecord, CompositionCapabilityError> {
        if feature == CompositionFeature::AnimationFrames {
            return Err(CompositionCapabilityError::AnimationRequiresTypedProof);
        }
        if !candidate.is_current(self.session_generation) {
            return Err(CompositionCapabilityError::StaleEvidence {
                expected: self.session_generation,
                actual: candidate.session_generation,
            });
        }
        self.revision = self.revision.max(candidate.revision).saturating_add(1);
        let record = self.evidence(feature).merge(candidate);
        self.set_evidence(feature, record);
        Ok(record)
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
            CompositionFeature::AnimationFrames => {}
        }
    }
}

impl Default for CompositionCapabilities {
    fn default() -> Self {
        Self::unknown(0)
    }
}

/// Errors returned while merging composition capability evidence.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompositionCapabilityError {
    /// The candidate was recorded for another terminal session generation.
    StaleEvidence {
        /// Generation currently owned by the capability projection.
        expected: u64,
        /// Generation carried by the candidate record.
        actual: u64,
    },
    /// Animation evidence must arrive through the complete typed Kitty proof.
    AnimationRequiresTypedProof,
}

impl fmt::Display for CompositionCapabilityError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::StaleEvidence { expected, actual } => write!(
                formatter,
                "composition capability evidence is stale: expected generation {expected}, got {actual}"
            ),
            Self::AnimationRequiresTypedProof => {
                formatter.write_str("animation capability requires a typed Kitty proof")
            }
        }
    }
}

impl std::error::Error for CompositionCapabilityError {}
