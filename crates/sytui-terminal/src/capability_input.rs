//! Typed input capability projections. The classic keyboard path is always available; enhanced
//! protocols and repeat/release phases need evidence.

mod evidence;
mod model;
mod selection;
mod validation;

pub use model::{
    INPUT_BRACKETED_PASTE, INPUT_FOCUS, INPUT_KEYBOARD_ALTERNATES, INPUT_KEYBOARD_ASSOCIATED_TEXT,
    INPUT_KEYBOARD_BASE_LAYOUT, INPUT_KEYBOARD_CLASSIC, INPUT_KEYBOARD_CSI_U, INPUT_KEYBOARD_HYPER,
    INPUT_KEYBOARD_KITTY, INPUT_KEYBOARD_MODIFIERS, INPUT_KEYBOARD_PRESS, INPUT_KEYBOARD_RELEASE,
    INPUT_KEYBOARD_REPEAT, INPUT_KEYBOARD_SUPER, INPUT_MOUSE_CELL, INPUT_MOUSE_CLASSIC,
    INPUT_MOUSE_MOTION, INPUT_MOUSE_PIXEL, InputCapabilities, InputCapabilityError,
    KeyPhaseCapabilities, KeyboardCapabilities, KeyboardFlags, KeyboardProtocol,
    KeyboardProtocolVersion, MouseCapabilities, MouseProtocol,
};

#[cfg(test)]
mod tests;
