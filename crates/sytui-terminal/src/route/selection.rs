use super::model::{
    CAPABILITY_IMAGES, TerminalGraphicsCapabilities, TerminalRouteCapabilities, TerminalRouteHop,
};
use crate::capabilities::{CapabilityEvidenceRecord, CapabilityLedger, TerminalColorDepth};

impl TerminalRouteCapabilities {
    /// Intersect route capabilities conservatively.
    #[must_use]
    pub fn intersect(&self, other: &Self, session_generation: u64) -> Self {
        let color_depth = self
            .scoped_to(session_generation)
            .terminal_capabilities()
            .intersect(other.scoped_to(session_generation).terminal_capabilities())
            .color_depth;
        Self {
            terminal: intersect_ledgers(&self.terminal, &other.terminal, session_generation),
            color_depth,
            color_depth_generation: session_generation,
            graphics: self.graphics.intersect(&other.graphics, session_generation),
        }
    }

    /// Alias for [`Self::intersect`] using noun-style terminology.
    #[must_use]
    pub fn intersection(&self, other: &Self, session_generation: u64) -> Self {
        self.intersect(other, session_generation)
    }

    /// Disable graphics while retaining the hop's cell-terminal capabilities.
    #[must_use]
    pub fn without_graphics(mut self) -> Self {
        let generation = self.terminal.session_generation();
        self.graphics = self.graphics.without_graphics(generation);
        self
    }

    /// Return the active session generation.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.terminal.session_generation()
    }

    /// Return one generation-scoped capability record.
    #[must_use]
    pub fn record(&self, capability: &str) -> CapabilityEvidenceRecord {
        if capability == CAPABILITY_IMAGES {
            self.graphics.images
        } else {
            self.terminal.get(capability)
        }
    }

    /// Return route evidence for synchronized output.
    #[must_use]
    pub fn synchronized_output_evidence(&self) -> CapabilityEvidenceRecord {
        self.record("synchronized-output")
    }

    /// Return whether synchronized output is explicitly preserved by this route.
    #[must_use]
    pub fn supports_synchronized_output(&self) -> bool {
        self.supports("synchronized-output")
    }

    /// Return whether one capability is explicitly enabled for this generation.
    #[must_use]
    pub fn supports(&self, capability: &str) -> bool {
        let generation = self.session_generation();
        let record = self.record(capability);
        record.is_current(generation) && record.enables()
    }

    fn scoped_to(&self, session_generation: u64) -> Self {
        let mut terminal = CapabilityLedger::new(session_generation);
        for (capability, record) in self.terminal.records() {
            let record = if record.is_current(session_generation) {
                *record
            } else {
                CapabilityEvidenceRecord::unknown(session_generation)
            };
            let _ = terminal.merge(capability, record);
        }
        let images = if self.graphics.images.is_current(session_generation) {
            self.graphics.images
        } else {
            CapabilityEvidenceRecord::unknown(session_generation)
        };
        let color_depth = if self.terminal.session_generation() == session_generation
            && self.color_depth_generation == session_generation
        {
            self.color_depth
        } else {
            TerminalColorDepth::Monochrome
        };
        Self {
            terminal,
            color_depth,
            color_depth_generation: session_generation,
            graphics: TerminalGraphicsCapabilities { images },
        }
    }
}

fn intersect_ledgers(
    left: &CapabilityLedger,
    right: &CapabilityLedger,
    session_generation: u64,
) -> CapabilityLedger {
    let mut ledger = CapabilityLedger::new(session_generation);
    let mut capabilities = std::collections::BTreeSet::new();
    capabilities.extend(left.records().map(|(capability, _)| capability));
    capabilities.extend(right.records().map(|(capability, _)| capability));
    for capability in capabilities {
        let record = left.get(capability).intersect(right.get(capability), session_generation);
        let _ = ledger.merge(capability, record);
    }
    ledger
}
pub(super) fn intersect_hops(
    hops: &[TerminalRouteHop],
    session_generation: u64,
) -> TerminalRouteCapabilities {
    let Some(first) = hops.first() else {
        return TerminalRouteCapabilities::unavailable_for(session_generation);
    };
    hops.iter().skip(1).fold(first.capabilities.scoped_to(session_generation), |effective, hop| {
        effective.intersect(&hop.capabilities, session_generation)
    })
}
