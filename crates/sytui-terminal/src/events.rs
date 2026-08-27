//! Bounded conversion from terminal records to protocol semantic events.

use core::fmt;

use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, EventBatch, EventSequence, PointerButton, PointerId,
    PointerPhase, ProtocolError, SemanticEvent, SessionId,
};

use crate::{
    InputEvent, Key, KeyEvent, MouseAction, MouseButton, MouseEvent, RecordParseError,
    TerminalInputEvent, TerminalSize, parse_mouse, parse_resize,
};

/// Errors returned while assembling protocol events.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EventAssemblyError {
    /// A terminal record could not be decoded.
    Record(RecordParseError),
    /// The protocol rejected a bounded event value.
    Protocol(ProtocolError),
    /// The event sequence exhausted its fixed-width representation.
    SequenceExhausted,
}

impl fmt::Display for EventAssemblyError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Record(error) => error.fmt(formatter),
            Self::Protocol(error) => error.fmt(formatter),
            Self::SequenceExhausted => formatter.write_str("terminal event sequence exhausted"),
        }
    }
}

impl std::error::Error for EventAssemblyError {}

impl From<RecordParseError> for EventAssemblyError {
    fn from(error: RecordParseError) -> Self {
        Self::Record(error)
    }
}

impl From<ProtocolError> for EventAssemblyError {
    fn from(error: ProtocolError) -> Self {
        Self::Protocol(error)
    }
}

/// Converts parser records into ordered protocol events for one session.
#[derive(Clone, Debug)]
pub struct TerminalEventAssembler {
    session: SessionId,
    next_sequence: u64,
    pointer: PointerId,
}

impl TerminalEventAssembler {
    /// Construct an assembler with a primary-contact pointer identity.
    ///
    /// # Errors
    ///
    /// Returns an error when the initial protocol pointer identity cannot be created.
    pub fn new(session: SessionId) -> Result<Self, EventAssemblyError> {
        let pointer = PointerId::new(1).map_err(ProtocolError::from)?;
        Ok(Self { session, next_sequence: 1, pointer })
    }

    /// Return the session identity attached to lifecycle-independent events.
    #[must_use]
    pub const fn session(&self) -> SessionId {
        self.session
    }

    /// Convert one decoded key into a protocol key event.
    ///
    /// # Errors
    ///
    /// Returns an error when the event sequence or bounded text cannot be admitted.
    pub fn key(&mut self, key: Key) -> Result<SemanticEvent, EventAssemblyError> {
        let event = KeyEvent::plain(key);
        self.key_event(&event)
    }

    /// Convert one parsed key report while retaining modifier and phase bits.
    ///
    /// # Errors
    ///
    /// Returns an error when the event sequence or bounded text cannot be admitted.
    pub fn key_event(&mut self, key: &KeyEvent) -> Result<SemanticEvent, EventAssemblyError> {
        let (name, text) = key_text(&key.key);
        Ok(SemanticEvent::Key {
            sequence: self.sequence()?,
            target: None,
            token: None,
            key: bounded(&name)?,
            text: key.text.as_deref().or(text.as_deref()).map(bounded).transpose()?,
            modifiers: key.modifiers,
            phase: key.phase,
        })
    }

    /// Decode and convert one mouse record.
    ///
    /// # Errors
    ///
    /// Returns an error when the mouse record is malformed or cannot be admitted.
    pub fn mouse(&mut self, bytes: &[u8]) -> Result<SemanticEvent, EventAssemblyError> {
        self.mouse_event(parse_mouse(bytes)?)
    }

    /// Convert one decoded mouse record.
    ///
    /// # Errors
    ///
    /// Returns an error when the event sequence or pointer values cannot be admitted.
    pub fn mouse_event(&mut self, event: MouseEvent) -> Result<SemanticEvent, EventAssemblyError> {
        let (phase, delta_row) = match event.action {
            MouseAction::Press => (PointerPhase::Press, 0),
            MouseAction::Release => (PointerPhase::Release, 0),
            MouseAction::Motion => (PointerPhase::Move, 0),
            MouseAction::Wheel { delta } => (PointerPhase::Wheel, i32::from(delta)),
        };
        Ok(SemanticEvent::Pointer {
            sequence: self.sequence()?,
            target: None,
            pointer: self.pointer,
            phase,
            button: pointer_button(event.button),
            column: i32::from(event.column),
            row: i32::from(event.row),
            delta_column: 0,
            delta_row,
            modifiers: event.modifiers,
        })
    }

    /// Decode one terminal resize response into a protocol event.
    ///
    /// # Errors
    ///
    /// Returns an error when the resize record is malformed or cannot be admitted.
    pub fn resize(&mut self, bytes: &[u8]) -> Result<SemanticEvent, EventAssemblyError> {
        self.resize_size(parse_resize(bytes)?)
    }

    /// Convert one validated terminal size into a protocol event.
    ///
    /// # Errors
    ///
    /// Returns an error when the event sequence or viewport cannot be admitted.
    pub fn resize_size(&mut self, size: TerminalSize) -> Result<SemanticEvent, EventAssemblyError> {
        Ok(SemanticEvent::Resize {
            sequence: self.sequence()?,
            columns: size.columns,
            rows: size.rows,
        })
    }

    /// Convert a focus transition into a protocol event.
    ///
    /// # Errors
    ///
    /// Returns an error when the event sequence cannot be represented.
    pub fn focus(&mut self, focused: bool) -> Result<SemanticEvent, EventAssemblyError> {
        Ok(SemanticEvent::Focus { sequence: self.sequence()?, target: None, focused })
    }

    /// Assemble one parser record without dropping terminal-only records.
    /// The current wire protocol has first-class key, pointer, resize, and
    /// focus records; richer controls remain available to the host route.
    ///
    /// # Errors
    ///
    /// Returns an error when a protocol-backed event cannot be admitted.
    pub fn assemble(
        &mut self,
        event: TerminalInputEvent,
    ) -> Result<AssembledInput, EventAssemblyError> {
        match event.event {
            InputEvent::Key(key) => Ok(AssembledInput::Protocol(vec![self.key_event(&key)?])),
            InputEvent::Mouse(mouse) => {
                Ok(AssembledInput::Protocol(vec![self.mouse_event(mouse)?]))
            }
            InputEvent::Resize(size) => Ok(AssembledInput::Protocol(vec![self.resize_size(size)?])),
            InputEvent::Focus(focused) => Ok(AssembledInput::Protocol(vec![self.focus(focused)?])),
            InputEvent::Text(text) => {
                let mut events = Vec::with_capacity(text.chars().count());
                for character in text.chars() {
                    events.push(self.key(Key::Character(character))?);
                }
                Ok(AssembledInput::Protocol(events))
            }
            terminal => Ok(AssembledInput::Terminal(terminal)),
        }
    }

    /// Build one bounded event batch without exposing callback or routing state.
    ///
    /// # Errors
    ///
    /// Returns an error when an event violates protocol limits.
    pub fn batch(&self, events: Vec<SemanticEvent>) -> Result<EventBatch, EventAssemblyError> {
        Ok(EventBatch::new(CURRENT_PROTOCOL_REVISION, events)?)
    }

    fn sequence(&mut self) -> Result<EventSequence, EventAssemblyError> {
        let sequence = EventSequence::new(self.next_sequence).map_err(ProtocolError::from)?;
        self.next_sequence =
            self.next_sequence.checked_add(1).ok_or(EventAssemblyError::SequenceExhausted)?;
        Ok(sequence)
    }
}

fn bounded(value: &str) -> Result<BoundedText, EventAssemblyError> {
    Ok(BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES)
        .map_err(ProtocolError::from)?)
}

fn key_text(key: &Key) -> (String, Option<String>) {
    match key {
        Key::Character(character) => (character.to_string(), Some(character.to_string())),
        Key::Enter => (String::from("Enter"), Some(String::from("\n"))),
        Key::Escape => (String::from("Escape"), None),
        Key::Backspace => (String::from("Backspace"), None),
        Key::Tab => (String::from("Tab"), Some(String::from("\t"))),
        Key::Up => (String::from("ArrowUp"), None),
        Key::Down => (String::from("ArrowDown"), None),
        Key::Left => (String::from("ArrowLeft"), None),
        Key::Right => (String::from("ArrowRight"), None),
        Key::Home => (String::from("Home"), None),
        Key::End => (String::from("End"), None),
        Key::Insert => (String::from("Insert"), None),
        Key::Delete => (String::from("Delete"), None),
        Key::PageUp => (String::from("PageUp"), None),
        Key::PageDown => (String::from("PageDown"), None),
        Key::Previous => (String::from("Previous"), None),
        Key::Function(number) => (format!("F{number}"), None),
        Key::Control(character) => (format!("Control-{character}"), None),
        Key::Named(name) => (name.clone(), None),
    }
}

fn pointer_button(button: MouseButton) -> PointerButton {
    match button {
        MouseButton::Primary => PointerButton::Primary,
        MouseButton::Middle => PointerButton::Middle,
        MouseButton::Secondary => PointerButton::Secondary,
        MouseButton::None => PointerButton::None,
    }
}

/// Result of assembling one parser record. Terminal-only events remain
/// inspectable so hosts can route paste, replies, controls, signals,
/// composition, EOF, and parser diagnostics without silently dropping them.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AssembledInput {
    Protocol(Vec<SemanticEvent>),
    Terminal(InputEvent),
}
