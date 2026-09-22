use crate::CapabilityLedger;

use super::{
    INPUT_BRACKETED_PASTE, INPUT_FOCUS, INPUT_KEYBOARD_ALTERNATES, INPUT_KEYBOARD_ASSOCIATED_TEXT,
    INPUT_KEYBOARD_BASE_LAYOUT, INPUT_KEYBOARD_CLASSIC, INPUT_KEYBOARD_CSI_U, INPUT_KEYBOARD_HYPER,
    INPUT_KEYBOARD_KITTY, INPUT_KEYBOARD_MODIFIERS, INPUT_KEYBOARD_PRESS, INPUT_KEYBOARD_RELEASE,
    INPUT_KEYBOARD_REPEAT, INPUT_KEYBOARD_SUPER, INPUT_MOUSE_CELL, INPUT_MOUSE_CLASSIC,
    INPUT_MOUSE_MOTION, INPUT_MOUSE_PIXEL, InputCapabilities, KeyPhaseCapabilities,
    KeyboardCapabilities, KeyboardFlags, KeyboardProtocol, KeyboardProtocolVersion,
    MouseCapabilities,
};

impl InputCapabilities {
    /// Builds a projection from the shared evidence ledger.
    #[must_use]
    pub fn from_ledger(ledger: &CapabilityLedger) -> Self {
        let generation = ledger.session_generation();
        let kitty = ledger.get(INPUT_KEYBOARD_KITTY);
        let csi_u = ledger.get(INPUT_KEYBOARD_CSI_U);
        let (protocol, version, protocol_evidence) = if kitty.enables() {
            (KeyboardProtocol::Kitty, KeyboardProtocolVersion::KITTY, kitty)
        } else if csi_u.enables() {
            (KeyboardProtocol::CsiU, KeyboardProtocolVersion::CSI_U, csi_u)
        } else {
            (
                KeyboardProtocol::Classic,
                KeyboardProtocolVersion::CLASSIC,
                ledger.get(INPUT_KEYBOARD_CLASSIC),
            )
        };
        let keyboard = KeyboardCapabilities {
            protocol,
            version,
            flags: KeyboardFlags::empty(),
            protocol_evidence,
            phases: KeyPhaseCapabilities {
                press: ledger.get(INPUT_KEYBOARD_PRESS),
                repeat: ledger.get(INPUT_KEYBOARD_REPEAT),
                release: ledger.get(INPUT_KEYBOARD_RELEASE),
            },
            modifiers: ledger.get(INPUT_KEYBOARD_MODIFIERS),
            super_modifier: ledger.get(INPUT_KEYBOARD_SUPER),
            hyper_modifier: ledger.get(INPUT_KEYBOARD_HYPER),
            alternate_keys: ledger.get(INPUT_KEYBOARD_ALTERNATES),
            base_layout_key: ledger.get(INPUT_KEYBOARD_BASE_LAYOUT),
            associated_text: ledger.get(INPUT_KEYBOARD_ASSOCIATED_TEXT),
        };
        let mouse = MouseCapabilities {
            classic: ledger.get(INPUT_MOUSE_CLASSIC),
            cell: ledger.get(INPUT_MOUSE_CELL),
            motion: ledger.get(INPUT_MOUSE_MOTION),
            pixel: ledger.get(INPUT_MOUSE_PIXEL),
        };
        Self {
            session_generation: generation,
            keyboard,
            focus: ledger.get(INPUT_FOCUS),
            bracketed_paste: ledger.get(INPUT_BRACKETED_PASTE),
            mouse,
        }
    }
}
