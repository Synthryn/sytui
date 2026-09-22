use super::ids::InputProbeKind;
use crate::{InputEvent, MouseAction, ProbeEvent, ProbeToken};

impl InputProbeKind {
    /// Return whether one parser record is evidence for this mode.
    #[must_use]
    pub fn accepts(self, event: &InputEvent) -> bool {
        match (self, event) {
            (Self::Focus, InputEvent::Focus(_)) | (Self::BracketedPaste, InputEvent::Paste(_)) => {
                true
            }
            (Self::MousePixel, InputEvent::Mouse(mouse))
                if mouse.encoding.is_pixel() && mouse.coordinate_unit.is_pixel() =>
            {
                true
            }
            (Self::MouseCell, InputEvent::Mouse(mouse)) => {
                mouse.encoding.is_cell() && mouse.coordinate_unit.is_cell()
            }
            (Self::MouseMotion, InputEvent::Mouse(mouse)) => {
                mouse.encoding.is_cell()
                    && mouse.coordinate_unit.is_cell()
                    && (mouse.motion || matches!(mouse.action, MouseAction::Motion))
            }
            _ => false,
        }
    }
}

pub(super) fn event_token(event: &ProbeEvent) -> ProbeToken {
    match event {
        ProbeEvent::Completed { token, .. }
        | ProbeEvent::TimedOut { token, .. }
        | ProbeEvent::Cancelled { token, .. }
        | ProbeEvent::Closed { token, .. }
        | ProbeEvent::Rejected { token, .. }
        | ProbeEvent::StaleGeneration { token, .. }
        | ProbeEvent::Duplicate { token, .. }
        | ProbeEvent::Late { token, .. } => *token,
    }
}
