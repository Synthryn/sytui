use super::{CapabilityConflicts, CapabilityEvidence, CapabilityState, TerminalColorDepth};

pub(super) fn set_value<T: Copy + Eq>(
    slot: &mut Option<T>,
    conflicts: &mut CapabilityConflicts,
    mask: u8,
    value: T,
) {
    if let Some(previous) = *slot {
        if previous != value {
            conflicts.mark(mask);
        }
    } else {
        *slot = Some(value);
    }
}

pub(super) fn resolved<T: Copy + Eq>(
    declared: Option<T>,
    observed: Option<T>,
    conflict: bool,
) -> Option<T> {
    if conflict {
        return None;
    }
    match (declared, observed) {
        (Some(declared), Some(observed)) if declared != observed => None,
        (_, Some(observed)) => Some(observed),
        (Some(declared), None) => Some(declared),
        (None, None) => None,
    }
}

pub(super) fn resolved_geometry<T: Copy + Eq>(
    declared: Option<T>,
    observed: Option<T>,
    conflict: bool,
) -> Option<T> {
    resolved(declared, observed, conflict)
}

pub(super) fn mismatched<T: Eq>(declared: Option<T>, observed: Option<T>) -> bool {
    matches!((declared, observed), (Some(declared), Some(observed)) if declared != observed)
}

pub(super) fn color_state(value: TerminalColorDepth) -> CapabilityState {
    if value == TerminalColorDepth::Monochrome {
        CapabilityEvidence::Unsupported
    } else {
        CapabilityEvidence::Supported
    }
}

pub(super) fn bool_state(value: bool) -> CapabilityState {
    if value { CapabilityEvidence::Supported } else { CapabilityEvidence::Unsupported }
}
