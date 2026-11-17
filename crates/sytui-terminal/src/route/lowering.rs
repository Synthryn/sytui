use super::model::{TerminalGraphicsCapabilities, TerminalRouteCapabilities};
use crate::capabilities::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceSource, CapabilityLedger,
    TerminalCapabilities, TerminalColorDepth,
};

impl TerminalRouteCapabilities {
    /// Resolve platform capabilities into generation-scoped route evidence.
    #[must_use]
    pub fn from_terminal_for(session_generation: u64, terminal: TerminalCapabilities) -> Self {
        Self {
            terminal: terminal_ledger(session_generation, terminal),
            color_depth: terminal.color_depth,
            color_depth_generation: session_generation,
            graphics: TerminalGraphicsCapabilities::unavailable_for(session_generation),
        }
    }

    /// Return derived terminal capabilities for compatibility with platform APIs.
    #[must_use]
    pub fn terminal_capabilities(&self) -> TerminalCapabilities {
        let color_depth = if self.color_depth_generation == self.terminal.session_generation() {
            self.color_depth
        } else {
            TerminalColorDepth::Monochrome
        };
        terminal_capabilities_from_ledger(&self.terminal, color_depth)
    }
}

impl From<TerminalCapabilities> for TerminalRouteCapabilities {
    fn from(terminal: TerminalCapabilities) -> Self {
        Self::from_terminal_for(0, terminal)
    }
}

fn terminal_ledger(
    session_generation: u64,
    capabilities: TerminalCapabilities,
) -> CapabilityLedger {
    let mut ledger = CapabilityLedger::new(session_generation);
    let values = [
        ("raw-mode", capabilities.raw_mode),
        ("alternate-screen", capabilities.alternate_screen),
        ("color", capabilities.color),
        ("unicode", capabilities.unicode),
        ("keyboard", capabilities.keyboard),
        ("cursor", capabilities.cursor),
        ("synchronized-output", capabilities.synchronized_output),
        ("mouse", capabilities.mouse),
        ("bracketed-paste", capabilities.bracketed_paste),
    ];
    for (capability, supported) in values {
        let state =
            if supported { CapabilityEvidence::Supported } else { CapabilityEvidence::Unsupported };
        #[expect(
            clippy::let_underscore_must_use,
            reason = "a rejected or redundant update leaves the owner state unchanged by contract"
        )]
        let _ = ledger.observe(
            capability,
            state,
            CapabilityEvidenceSource::Platform,
            CapabilityConfidence::Confirmed,
        );
    }
    ledger
}
fn terminal_capabilities_from_ledger(
    ledger: &CapabilityLedger,
    color_depth: TerminalColorDepth,
) -> TerminalCapabilities {
    let generation = ledger.session_generation();
    let supports = |capability: &str| {
        let record = ledger.get(capability);
        record.is_current(generation) && record.enables()
    };
    let color = supports("color");
    TerminalCapabilities {
        raw_mode: supports("raw-mode"),
        alternate_screen: supports("alternate-screen"),
        color,
        color_depth: if color { color_depth } else { TerminalColorDepth::Monochrome },
        unicode: supports("unicode"),
        keyboard: supports("keyboard"),
        cursor: supports("cursor"),
        synchronized_output: supports("synchronized-output"),
        mouse: supports("mouse"),
        bracketed_paste: supports("bracketed-paste"),
    }
}
