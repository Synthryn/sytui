use super::merge::{CompositionCapabilities, CompositionFeature};

impl CompositionCapabilities {
    /// Return whether current evidence explicitly proves one feature.
    #[must_use]
    pub const fn supports(&self, feature: CompositionFeature) -> bool {
        let evidence = self.evidence(feature);
        evidence.is_current(self.session_generation) && evidence.enables()
    }
}
