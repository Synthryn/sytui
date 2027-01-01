mod encoding;
mod model;
mod modifier;
mod parsing;
mod parsing_core;
mod parsing_records;
mod parsing_recovery;
mod validation;

#[cfg(test)]
use sytui_protocol::{KeyPhase, Modifiers};

#[cfg(test)]
use crate::{
    KeyboardProtocol, MouseAction, MouseButton, MouseCoordinateUnit, MouseEncoding, MouseEvent,
    TerminalSignal, TerminalSize,
};

pub use model::{
    CompositionPhase, DEFAULT_MAX_EVENTS_PER_FEED, DEFAULT_MAX_INPUT_BYTES,
    DEFAULT_SEQUENCE_TIMEOUT_MS, DEFAULT_STANDALONE_ESCAPE_TIMEOUT_MS, InputControlKind,
    InputErrorClass, InputErrorCode, InputEvent, InputFeedResult, InputParserError,
    InputParserLimits, InputParserState, InputReplyKind, InputStringKind, Key, KeyEvent,
    KeyParseError, MAX_INPUT_BUFFER_BYTES, TerminalInputEvent,
};
pub use parsing::InputParser;
pub use validation::parse_key;

#[cfg(test)]
use encoding::key_from_codepoint;
pub(crate) use encoding::mouse_button;
use encoding::{
    csi_key, keypad_key, kitty_key, kitty_text_only, modify_other_keys, parse_csi, parse_sgr_mouse,
    tilde_key,
};
use modifier::{csi_modifiers, functional_modifiers, kitty_modifiers, mouse_modifiers};
use validation::{
    completes_escape_sequence, is_prefix, is_utf8_continuation, safe_payload, utf8_expected_length,
    valid_utf16_offset,
};

const PASTE_END_BYTES: &[u8] = b"\x1b[201~";

#[cfg(test)]
mod terminal_reply_tests;

#[cfg(test)]
mod tests;
