use super::ids::{DEFAULT_INPUT_PROBE_DEADLINE_MS, InputProbeKind};
use super::model::{InputModePriorState, InputProbe, InputProbeError, InputProbeState};
use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    InputCapabilities, ProbeCoordinationError, ProbeGeneration, ProbeLimits,
};
use std::collections::VecDeque;

impl InputProbe {
    /// Construct a probe for an arbitrary subset of optional input modes.
    ///
    /// Duplicate kinds are ignored, and an empty subset is valid. Classic
    /// keyboard and mouse paths remain available in every projection. Optional
    /// modes start with unknown prior state and require explicit disabled
    /// evidence before activation.
    /// # Errors
    ///
    /// Returns [`InputProbeError::InvalidLimits`] when `limits` is invalid.
    pub fn new(
        kinds: impl IntoIterator<Item = InputProbeKind>,
        limits: ProbeLimits,
    ) -> Result<Self, InputProbeError> {
        limits.validate().map_err(|error| {
            InputProbeError::Coordination(ProbeCoordinationError::Limits(error))
        })?;
        Ok(Self::with_generation_and_deadline(
            kinds,
            ProbeGeneration::default(),
            limits.max_deadline_ms,
        ))
    }

    /// Construct a probe for every optional input mode.
    ///
    /// # Errors
    ///
    /// Returns [`InputProbeError::InvalidLimits`] when `limits` is invalid.
    pub fn all(limits: ProbeLimits) -> Result<Self, InputProbeError> {
        Self::new(InputProbeKind::ALL, limits)
    }

    /// Construct a probe for one generation with the default deadline.
    ///
    /// # Errors
    ///
    /// Returns [`InputProbeError::InvalidGeneration`] when `generation` is
    /// invalid. `ProbeGeneration` values are already validated, so this
    /// variant exists for API symmetry with other probe adapters.
    pub fn with_generation(
        kinds: impl IntoIterator<Item = InputProbeKind>,
        generation: ProbeGeneration,
    ) -> Result<Self, InputProbeError> {
        Ok(Self::with_generation_and_deadline(kinds, generation, DEFAULT_INPUT_PROBE_DEADLINE_MS))
    }

    pub(super) fn with_generation_and_deadline(
        kinds: impl IntoIterator<Item = InputProbeKind>,
        generation: ProbeGeneration,
        deadline_ms: u64,
    ) -> Self {
        let mut selected = Vec::new();
        for kind in kinds {
            if !selected.contains(&kind) {
                selected.push(kind);
            }
        }
        selected.sort_unstable();
        let pending = selected.iter().copied().collect();
        Self {
            state: InputProbeState {
                capabilities: InputCapabilities::classic_for_session(generation.session()),
                generation,
                selected,
                pending,
                active: std::array::from_fn(|_| None),
                attempts: [0; 5],
                prior: [InputModePriorState::Unknown; 5],
                control_refs: [0; 6],
                deadline_ms: deadline_ms.max(1),
                events: VecDeque::new(),
                restorations: VecDeque::new(),
                in_flight_restorations: VecDeque::new(),
            },
        }
    }

    /// Return the currently selected subset in deterministic order.
    #[must_use]
    pub fn kinds(&self) -> &[InputProbeKind] {
        &self.state.selected
    }

    /// Return the current input capability projection.
    #[must_use]
    pub const fn capabilities(&self) -> &InputCapabilities {
        &self.state.capabilities
    }

    /// Alias for [`Self::capabilities`].
    #[must_use]
    pub const fn input_capabilities(&self) -> &InputCapabilities {
        self.capabilities()
    }

    /// Return whether one selected mode has current positive evidence.
    #[must_use]
    pub fn supports(&self, kind: InputProbeKind) -> bool {
        match kind {
            InputProbeKind::Focus => self.state.capabilities.supports_focus(),
            InputProbeKind::BracketedPaste => self.state.capabilities.supports_bracketed_paste(),
            InputProbeKind::MouseCell => {
                self.state.capabilities.supports_mouse(crate::MouseProtocol::Cell)
            }
            InputProbeKind::MouseMotion => self.state.capabilities.supports_mouse_motion(),
            InputProbeKind::MousePixel => {
                self.state.capabilities.supports_mouse(crate::MouseProtocol::Pixel)
            }
        }
    }

    /// Return the current evidence record for one selected mode.
    #[must_use]
    pub fn evidence(&self, kind: InputProbeKind) -> CapabilityEvidenceRecord {
        match kind {
            InputProbeKind::Focus => self.state.capabilities.focus,
            InputProbeKind::BracketedPaste => self.state.capabilities.bracketed_paste,
            InputProbeKind::MouseCell => self.state.capabilities.mouse.cell,
            InputProbeKind::MouseMotion => self.state.capabilities.mouse.motion,
            InputProbeKind::MousePixel => self.state.capabilities.mouse.pixel,
        }
    }

    /// Return the evidence supplied for one mode's prior state.
    #[must_use]
    pub fn prior_state(&self, kind: InputProbeKind) -> InputModePriorState {
        self.state.prior[kind.index()]
    }

    /// Return the bounded evidence represented by one mode's prior state.
    #[must_use]
    pub fn prior_evidence(&self, kind: InputProbeKind) -> CapabilityEvidenceRecord {
        let state = match self.prior_state(kind) {
            InputModePriorState::Disabled => CapabilityEvidence::Unsupported,
            InputModePriorState::Enabled => CapabilityEvidence::Supported,
            InputModePriorState::Unknown => CapabilityEvidence::Unknown,
        };
        CapabilityEvidenceRecord::new(
            state,
            CapabilityEvidenceSource::Configuration,
            CapabilityConfidence::Confirmed,
            self.state.generation.session(),
            0,
        )
    }

    /// Set one mode's prior-state evidence before starting a probe.
    pub fn set_prior_state(&mut self, kind: InputProbeKind, state: InputModePriorState) {
        if !self.is_active(kind) {
            self.state.prior[kind.index()] = state;
            if state == InputModePriorState::Enabled {
                self.mark_supported_with(
                    kind,
                    CapabilityEvidenceSource::Configuration,
                    CapabilityConfidence::Confirmed,
                );
            }
        }
    }

    /// Set one mode's prior state from existing capability evidence.
    ///
    /// # Errors
    ///
    /// Returns [`crate::InputCapabilityError::StaleGeneration`] when the
    /// evidence belongs to another input session.
    pub fn set_prior_evidence(
        &mut self,
        kind: InputProbeKind,
        evidence: CapabilityEvidenceRecord,
    ) -> Result<(), crate::InputCapabilityError> {
        if evidence.session_generation != self.state.generation.session() {
            return Err(crate::InputCapabilityError::StaleGeneration {
                expected: self.state.generation.session(),
                actual: evidence.session_generation,
            });
        }
        let state = match evidence.state {
            CapabilityEvidence::Supported => InputModePriorState::Enabled,
            CapabilityEvidence::Unsupported => InputModePriorState::Disabled,
            CapabilityEvidence::Unknown => InputModePriorState::Unknown,
        };
        self.set_prior_state(kind, state);
        Ok(())
    }

    /// Return a copy with one mode's prior-state evidence supplied.
    #[must_use]
    pub fn with_prior_state(mut self, kind: InputProbeKind, state: InputModePriorState) -> Self {
        self.set_prior_state(kind, state);
        self
    }

    /// Return a copy with one mode's prior evidence supplied.
    ///
    /// # Errors
    ///
    /// Returns [`crate::InputCapabilityError::StaleGeneration`] when the
    /// evidence belongs to another input session.
    pub fn with_prior_evidence(
        mut self,
        kind: InputProbeKind,
        evidence: CapabilityEvidenceRecord,
    ) -> Result<Self, crate::InputCapabilityError> {
        self.set_prior_evidence(kind, evidence)?;
        Ok(self)
    }
}
