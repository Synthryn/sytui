//! Feature-level evidence for the bounded static Kitty graphics path.
//!
//! A successful KGP query proves only the exact operation that was queried.
//! Static placement, crop, offsets, stacking, and cleanup therefore remain
//! independent evidence.  This small vector is deliberately route-scoped and
//! never derives support from a terminal name.

use crate::{CapabilityEvidenceRecord, CapabilityState, ProbeGeneration};

/// Independent static Kitty operations that may be admitted by a profile.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum KittyStaticFeature {
    /// Raw RGBA upload format used by the frame bridge.
    RgbaFormat,
    /// A direct or chunked transfer can carry the resource bytes.
    Transfer,
    /// A resource identity can be transferred to the route.
    Resource,
    /// A resource can be placed at a terminal position.
    Placement,
    /// More than one ordered placement can coexist in one static frame.
    StaticComposition,
    /// A source crop can be carried by a placement.
    Crop,
    /// A placement can use a sub-cell destination offset.
    Offset,
    /// Signed placement z-order is preserved.
    ZOrder,
    /// Graphics and native text can coexist with the requested layer.
    TextCoexistence,
    /// Placement and resource cleanup commands are safe on this route.
    Cleanup,
}

impl KittyStaticFeature {
    /// Every static feature in stable declaration order.
    pub const ALL: [Self; 10] = [
        Self::RgbaFormat,
        Self::Transfer,
        Self::Resource,
        Self::Placement,
        Self::StaticComposition,
        Self::Crop,
        Self::Offset,
        Self::ZOrder,
        Self::TextCoexistence,
        Self::Cleanup,
    ];

    /// Return the bounded diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::RgbaFormat => "rgba-format",
            Self::Transfer => "transfer",
            Self::Resource => "resource",
            Self::Placement => "placement",
            Self::StaticComposition => "static-composition",
            Self::Crop => "crop",
            Self::Offset => "offset",
            Self::ZOrder => "z-order",
            Self::TextCoexistence => "text-coexistence",
            Self::Cleanup => "cleanup",
        }
    }
}

/// Generation-scoped static Kitty capability vector.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyStaticProfile {
    generation: ProbeGeneration,
    features: [CapabilityEvidenceRecord; KittyStaticFeature::ALL.len()],
}

impl KittyStaticProfile {
    /// Construct an all-unknown profile for one session and route generation.
    #[must_use]
    pub fn unknown(generation: ProbeGeneration) -> Self {
        let unknown = CapabilityEvidenceRecord::unknown(generation.session());
        Self { generation, features: [unknown; KittyStaticFeature::ALL.len()] }
    }

    /// Construct an explicit all-supported static fixture.
    ///
    /// This constructor is for a caller that already owns positive
    /// operation-level evidence (for example the pinned physical Kitty
    /// capture). It is not a terminal-name shortcut.
    #[must_use]
    pub fn supported(generation: ProbeGeneration) -> Self {
        let record = CapabilityEvidenceRecord::new(
            CapabilityState::Supported,
            crate::CapabilityEvidenceSource::LiveBehavior,
            crate::CapabilityConfidence::Confirmed,
            generation.session(),
            1,
        );
        Self { generation, features: [record; KittyStaticFeature::ALL.len()] }
    }

    /// Return the complete session and route generation.
    #[must_use]
    pub const fn generation(&self) -> &ProbeGeneration {
        &self.generation
    }

    /// Return the session generation carried by the profile.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.generation.session()
    }

    /// Return evidence for one independent static operation.
    #[must_use]
    pub const fn evidence(&self, feature: KittyStaticFeature) -> CapabilityEvidenceRecord {
        self.features[feature.index()]
    }

    /// Return whether one feature is currently proven for `generation`.
    #[must_use]
    pub fn supports(&self, feature: KittyStaticFeature, generation: &ProbeGeneration) -> bool {
        self.generation == *generation
            && self.evidence(feature).is_current(generation.session())
            && self.evidence(feature).enables()
    }

    /// Return a copy with one feature's evidence replaced.
    #[must_use]
    pub fn with_evidence(
        mut self,
        feature: KittyStaticFeature,
        evidence: CapabilityEvidenceRecord,
    ) -> Self {
        self.features[feature.index()] = evidence;
        self
    }

    /// Return whether every base operation needed for one static placement is
    /// proven for `generation`.
    #[must_use]
    pub fn supports_base(&self, generation: &ProbeGeneration) -> bool {
        [
            KittyStaticFeature::RgbaFormat,
            KittyStaticFeature::Transfer,
            KittyStaticFeature::Resource,
            KittyStaticFeature::Placement,
        ]
        .into_iter()
        .all(|feature| self.supports(feature, generation))
    }
}

impl KittyStaticFeature {
    /// Return the feature's fixed vector index.
    const fn index(self) -> usize {
        match self {
            Self::RgbaFormat => 0,
            Self::Transfer => 1,
            Self::Resource => 2,
            Self::Placement => 3,
            Self::StaticComposition => 4,
            Self::Crop => 5,
            Self::Offset => 6,
            Self::ZOrder => 7,
            Self::TextCoexistence => 8,
            Self::Cleanup => 9,
        }
    }
}
