//! Focus-gated semantic input forwarding for an isolated child PTY.
//!
//! This boundary translates already-parsed terminal records into the child
//! application's ordinary VT input. It never writes a control sequence to the
//! parent terminal and never enables a parent-terminal mode.

use core::fmt;
use std::collections::BTreeSet;

use sytui_protocol::{KeyPhase, Modifiers, PointerButton, PointerPhase, SemanticEvent};

use crate::{
    ChildPty, ChildPtyError, ChildPtySnapshot, ChildVtModel, DEFAULT_CHILD_PTY_MAX_INPUT_BYTES,
    InputEvent, Key, KeyEvent, MAX_CHILD_PTY_INPUT_BYTES, MouseAction, MouseButton,
    MouseCoordinateUnit, MouseEncoding, MouseEvent, TerminalInputEvent, TerminalSize,
};

/// Maximum bytes retained while encoding one semantic child-input record.
pub const MAX_CHILD_PTY_INPUT_RECORD_BYTES: usize = MAX_CHILD_PTY_INPUT_BYTES;
/// Default bytes retained while encoding one semantic child-input record.
pub const DEFAULT_CHILD_PTY_INPUT_RECORD_BYTES: usize = DEFAULT_CHILD_PTY_MAX_INPUT_BYTES;
/// Pointer identity used by parser records that do not carry a pointer ID.
pub const CHILD_PTY_PRIMARY_POINTER_ID: u64 = 1;
const PASTE_START: &[u8] = b"\x1b[200~";
const PASTE_END: &[u8] = b"\x1b[201~";

/// Errors returned while routing semantic input to a child PTY.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ChildPtyInputError {
    /// The child PTY rejected a write, resize, or lifecycle operation.
    Child(ChildPtyError),
    /// The child route is not mounted.
    Unmounted,
    /// The child route is mounted but does not currently own focus.
    Unfocused,
    /// A record belongs to a different session generation.
    StaleSession { expected: u64, actual: u64 },
    /// A record belongs to a different route generation.
    StaleRoute { expected: String, actual: String },
    /// A resize record is older than the latest admitted resize.
    StaleResize { expected: u64, actual: u64 },
    /// The encoded record exceeds the bridge's input budget.
    InputLimit { actual: usize, maximum: usize },
    /// A pointer identity is zero and cannot be captured.
    InvalidPointer,
    /// A pointer event did not belong to an active capture.
    PointerNotCaptured,
    /// The child has not enabled a compatible mouse-report mode.
    MouseUnavailable,
    /// Pixel mouse coordinates cannot be safely projected to child cells.
    UnsupportedMouseCoordinates,
    /// The selected mouse encoding cannot represent the supplied coordinates.
    MouseCoordinateLimit,
    /// The semantic record is not a child input operation.
    UnsupportedEvent(&'static str),
    /// The logical key has no admitted VT representation.
    UnsupportedKey,
}

impl fmt::Display for ChildPtyInputError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Child(error) => error.fmt(formatter),
            Self::Unmounted => formatter.write_str("child PTY input route is unmounted"),
            Self::Unfocused => formatter.write_str("child PTY input route is not focused"),
            Self::StaleSession { expected, actual } => {
                write!(formatter, "stale child PTY input session {actual}; expected {expected}")
            }
            Self::StaleRoute { expected, actual } => {
                write!(formatter, "stale child PTY input route {actual}; expected {expected}")
            }
            Self::StaleResize { expected, actual } => {
                write!(formatter, "stale child PTY resize {actual}; latest is {expected}")
            }
            Self::InputLimit { actual, maximum } => {
                write!(formatter, "child PTY input exceeded {maximum} bytes (got {actual})")
            }
            Self::InvalidPointer => {
                formatter.write_str("child PTY pointer identity must be non-zero")
            }
            Self::PointerNotCaptured => {
                formatter.write_str("child PTY pointer event is outside the active capture")
            }
            Self::MouseUnavailable => {
                formatter.write_str("child PTY has not enabled a compatible mouse mode")
            }
            Self::UnsupportedMouseCoordinates => {
                formatter.write_str("pixel mouse coordinates are not admitted by child PTY input")
            }
            Self::MouseCoordinateLimit => {
                formatter.write_str("mouse coordinates exceed the selected child PTY encoding")
            }
            Self::UnsupportedEvent(kind) => {
                write!(formatter, "child PTY input does not accept {kind} records")
            }
            Self::UnsupportedKey => {
                formatter.write_str("child PTY key has no admitted VT encoding")
            }
        }
    }
}

impl std::error::Error for ChildPtyInputError {}

impl From<ChildPtyError> for ChildPtyInputError {
    fn from(error: ChildPtyError) -> Self {
        Self::Child(error)
    }
}

/// Focus and route state for one isolated child input owner.
#[derive(Debug)]
pub struct ChildPtyInputBridge {
    max_input_bytes: usize,
    session_generation: Option<u64>,
    route_generation: Option<String>,
    captures: BTreeSet<u64>,
    mounted: bool,
    focused: bool,
    resize_generation: u64,
}

impl Default for ChildPtyInputBridge {
    fn default() -> Self {
        Self::new()
    }
}

impl ChildPtyInputBridge {
    /// Construct a mounted but unfocused child input route.
    #[must_use]
    pub const fn new() -> Self {
        Self {
            max_input_bytes: DEFAULT_CHILD_PTY_INPUT_RECORD_BYTES,
            session_generation: None,
            route_generation: None,
            captures: BTreeSet::new(),
            mounted: true,
            focused: false,
            resize_generation: 0,
        }
    }

    /// Construct a route that rejects records from another session or route.
    #[must_use]
    pub fn for_generation(session_generation: u64, route_generation: impl Into<String>) -> Self {
        Self {
            session_generation: Some(session_generation),
            route_generation: Some(route_generation.into()),
            ..Self::new()
        }
    }

    /// Construct a route with an explicit encoded-input budget.
    ///
    /// # Errors
    ///
    /// Returns [`ChildPtyInputError::InputLimit`] when `maximum` is zero or
    /// exceeds the child PTY hard input bound.
    pub fn with_max_input_bytes(maximum: usize) -> Result<Self, ChildPtyInputError> {
        if maximum == 0 || maximum > MAX_CHILD_PTY_INPUT_RECORD_BYTES {
            return Err(ChildPtyInputError::InputLimit {
                actual: maximum,
                maximum: MAX_CHILD_PTY_INPUT_RECORD_BYTES,
            });
        }
        let mut bridge = Self::new();
        bridge.max_input_bytes = maximum;
        Ok(bridge)
    }

    /// Return the encoded-input budget.
    #[must_use]
    pub const fn max_input_bytes(&self) -> usize {
        self.max_input_bytes
    }

    /// Return whether this route remains mounted.
    #[must_use]
    pub const fn is_mounted(&self) -> bool {
        self.mounted
    }

    /// Return whether this route currently owns keyboard and pointer focus.
    #[must_use]
    pub const fn is_focused(&self) -> bool {
        self.focused
    }

    /// Return the number of active pointer captures.
    #[must_use]
    pub fn capture_count(&self) -> usize {
        self.captures.len()
    }

    /// Return whether one pointer identity is captured by this child.
    #[must_use]
    pub fn is_captured(&self, pointer_id: u64) -> bool {
        self.captures.contains(&pointer_id)
    }

    /// Return the latest admitted resize generation.
    #[must_use]
    pub const fn resize_generation(&self) -> u64 {
        self.resize_generation
    }

    /// Return the expected session generation, if the route is fenced.
    #[must_use]
    pub const fn session_generation(&self) -> Option<u64> {
        self.session_generation
    }

    /// Return the expected route generation, if the route is fenced.
    #[must_use]
    pub fn route_generation(&self) -> Option<&str> {
        self.route_generation.as_deref()
    }

    /// Set focus ownership for this child.
    ///
    /// Losing focus releases every pointer capture so a later route cannot
    /// retain an input claim accidentally.
    pub fn set_focus(&mut self, focused: bool) {
        self.focused = focused;
        if !focused {
            self.captures.clear();
        }
    }

    /// Alias for [`Self::set_focus`].
    pub fn focus(&mut self, focused: bool) {
        self.set_focus(focused);
    }

    /// Capture one non-zero pointer identity for this focused child.
    ///
    /// # Errors
    ///
    /// Returns an error when the route is unmounted, unfocused, or the pointer
    /// identity is zero.
    pub fn capture(&mut self, pointer_id: u64) -> Result<(), ChildPtyInputError> {
        self.ensure_focused()?;
        if pointer_id == 0 {
            return Err(ChildPtyInputError::InvalidPointer);
        }
        self.captures.insert(pointer_id);
        Ok(())
    }

    /// Alias for [`Self::capture`].
    ///
    /// # Errors
    ///
    /// Returns the same focus, mount, and pointer validation errors as
    /// [`Self::capture`].
    pub fn capture_pointer(&mut self, pointer_id: u64) -> Result<(), ChildPtyInputError> {
        self.capture(pointer_id)
    }

    /// Release one pointer capture, returning whether it was present.
    pub fn release_capture(&mut self, pointer_id: u64) -> bool {
        self.captures.remove(&pointer_id)
    }

    /// Alias for [`Self::release_capture`].
    pub fn release_pointer(&mut self, pointer_id: u64) -> bool {
        self.release_capture(pointer_id)
    }

    /// Release all pointer captures held by this route.
    pub fn release_captures(&mut self) {
        self.captures.clear();
    }

    /// Mark the route unmounted and release focus/capture state.
    pub fn unmount(&mut self) {
        self.mounted = false;
        self.set_focus(false);
    }

    /// Unmount the route and synchronously cancel its child PTY.
    ///
    /// # Errors
    ///
    /// Returns a child termination or cleanup error while still releasing all
    /// focus and capture state.
    pub fn cancel_child(
        &mut self,
        child: &mut ChildPty,
    ) -> Result<ChildPtySnapshot, ChildPtyInputError> {
        self.unmount();
        child.cancel().map_err(ChildPtyInputError::from)
    }

    /// Unmount the route and close its child PTY owner.
    ///
    /// # Errors
    ///
    /// Returns a child termination or cleanup error while still releasing all
    /// focus and capture state.
    pub fn close_child(
        &mut self,
        child: &mut ChildPty,
    ) -> Result<ChildPtySnapshot, ChildPtyInputError> {
        self.unmount();
        child.close().map_err(ChildPtyInputError::from)
    }

    /// Mount a fresh route without implicitly granting focus.
    pub fn mount(&mut self) {
        self.mounted = true;
    }

    /// Switch to a new route generation and release old route ownership.
    pub fn route_change(&mut self, session_generation: u64, route_generation: impl Into<String>) {
        self.session_generation = Some(session_generation);
        self.route_generation = Some(route_generation.into());
        self.resize_generation = 0;
        self.mounted = true;
        self.set_focus(false);
    }

    /// Alias for [`Self::route_change`].
    pub fn set_route_generation(
        &mut self,
        session_generation: u64,
        route_generation: impl Into<String>,
    ) {
        self.route_change(session_generation, route_generation);
    }

    /// Forward one parser record after checking generation and focus ownership.
    ///
    /// Resize records are admitted for a mounted route even when it is not
    /// focused; keyboard, paste, and mouse records require focus.
    ///
    /// # Errors
    ///
    /// Returns a route, focus, encoding, child-lifecycle, or bounded-write
    /// error. Unsupported terminal replies and controls never reach the child.
    pub fn forward(
        &mut self,
        child: &mut ChildPty,
        record: &TerminalInputEvent,
    ) -> Result<usize, ChildPtyInputError> {
        self.check_generation(record)?;
        self.forward_event(child, &record.event)
    }

    /// Alias for [`Self::forward`] used by input-record consumers.
    ///
    /// # Errors
    ///
    /// Returns the same route, focus, encoding, lifecycle, and write errors as
    /// [`Self::forward`].
    pub fn forward_record(
        &mut self,
        child: &mut ChildPty,
        record: &TerminalInputEvent,
    ) -> Result<usize, ChildPtyInputError> {
        self.forward(child, record)
    }

    /// Forward one protocol semantic event after retaining its focus, pointer,
    /// and resize semantics.
    ///
    /// Paste remains a terminal parser record rather than a protocol event;
    /// use [`Self::forward_event`] for bracketed paste.
    ///
    /// # Errors
    ///
    /// Returns the same route, focus, encoding, lifecycle, and write errors as
    /// [`Self::forward`].
    pub fn forward_semantic(
        &mut self,
        child: &mut ChildPty,
        event: &SemanticEvent,
    ) -> Result<usize, ChildPtyInputError> {
        if !self.mounted {
            return Err(ChildPtyInputError::Unmounted);
        }
        match event {
            SemanticEvent::Key { key, text, modifiers, phase, .. } => {
                self.ensure_focused()?;
                let logical = protocol_key(
                    key.as_str(),
                    text.as_ref().map(sytui_protocol::BoundedText::as_str),
                )?;
                let key = KeyEvent {
                    key: logical,
                    modifiers: *modifiers,
                    protocol: crate::KeyboardProtocol::Classic,
                    phase: *phase,
                    shifted_key: None,
                    base_layout_key: None,
                    text: text.as_ref().map(|text| text.as_str().to_owned()),
                };
                let bytes = encode_key(&key, self.max_input_bytes)?;
                self.child_result(child.write_input(&bytes))
            }
            SemanticEvent::Pointer {
                pointer,
                phase,
                button,
                column,
                row,
                delta_row,
                modifiers,
                ..
            } => {
                let column =
                    u16::try_from(*column).map_err(|_| ChildPtyInputError::MouseCoordinateLimit)?;
                let row =
                    u16::try_from(*row).map_err(|_| ChildPtyInputError::MouseCoordinateLimit)?;
                let action = match phase {
                    PointerPhase::Move => MouseAction::Motion,
                    PointerPhase::Press => MouseAction::Press,
                    PointerPhase::Release => MouseAction::Release,
                    PointerPhase::Wheel => MouseAction::Wheel {
                        delta: i8::try_from((*delta_row).clamp(-1, 1)).unwrap_or(0),
                    },
                    PointerPhase::Cancel => {
                        self.release_capture(pointer.get());
                        return Ok(0);
                    }
                };
                let event = MouseEvent {
                    button: protocol_button(*button),
                    action,
                    column,
                    row,
                    motion: matches!(phase, PointerPhase::Move),
                    modifiers: *modifiers,
                    encoding: MouseEncoding::Sgr,
                    coordinate_unit: MouseCoordinateUnit::Cell,
                };
                self.forward_pointer(child, pointer.get(), &event)
            }
            SemanticEvent::Resize { columns, rows, .. } => {
                self.resize(child, TerminalSize::new(*columns, *rows)).map(|_| 0)
            }
            SemanticEvent::Focus { focused, .. } => {
                if *focused {
                    let snapshot = child.snapshot();
                    if snapshot.state != crate::ChildPtyState::Running || !snapshot.child_active {
                        return Err(ChildPtyInputError::Child(ChildPtyError::Closed));
                    }
                }
                self.set_focus(*focused);
                Ok(0)
            }
            SemanticEvent::Command { .. }
            | SemanticEvent::Diagnostic { .. }
            | SemanticEvent::Lifecycle { .. } => {
                Err(ChildPtyInputError::UnsupportedEvent("protocol event"))
            }
        }
    }

    /// Forward one already-routed semantic event without generation metadata.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::forward`].
    pub fn forward_event(
        &mut self,
        child: &mut ChildPty,
        event: &InputEvent,
    ) -> Result<usize, ChildPtyInputError> {
        if !self.mounted {
            return Err(ChildPtyInputError::Unmounted);
        }
        match event {
            InputEvent::Focus(focused) => {
                if *focused {
                    let snapshot = child.snapshot();
                    if snapshot.state != crate::ChildPtyState::Running || !snapshot.child_active {
                        return Err(ChildPtyInputError::Child(ChildPtyError::Closed));
                    }
                }
                self.set_focus(*focused);
                Ok(0)
            }
            InputEvent::Resize(size) => self.resize(child, *size).map(|_| 0),
            InputEvent::Text(text) => {
                self.ensure_focused()?;
                self.write_text(child, text.as_bytes())
            }
            InputEvent::Key(key) => {
                self.ensure_focused()?;
                let bytes = encode_key(key, self.max_input_bytes)?;
                self.child_result(child.write_input(&bytes))
            }
            InputEvent::Paste(text) => {
                self.ensure_focused()?;
                let bytes = encode_paste(text, self.max_input_bytes)?;
                self.child_result(child.write_input(&bytes))
            }
            InputEvent::Mouse(mouse) => {
                self.forward_pointer(child, CHILD_PTY_PRIMARY_POINTER_ID, mouse)
            }
            InputEvent::Reply { .. } => Err(ChildPtyInputError::UnsupportedEvent("reply")),
            InputEvent::Control { .. } => Err(ChildPtyInputError::UnsupportedEvent("control")),
            InputEvent::Signal(_) => Err(ChildPtyInputError::UnsupportedEvent("signal")),
            InputEvent::Composition { .. } => {
                Err(ChildPtyInputError::UnsupportedEvent("composition"))
            }
            InputEvent::Eof => {
                self.unmount();
                Err(ChildPtyInputError::UnsupportedEvent("EOF"))
            }
            InputEvent::Error(_) => Err(ChildPtyInputError::UnsupportedEvent("error")),
        }
    }

    /// Forward a mouse event while honoring this route's pointer capture.
    ///
    /// An empty capture set accepts the primary pointer as a normal focused
    /// event. Once a capture exists, only its pointer identity is admitted;
    /// release events remove that capture even when the child rejects the write.
    ///
    /// # Errors
    ///
    /// Returns a focus, capture, mouse-mode, lifecycle, or bounded-write error.
    pub fn forward_pointer(
        &mut self,
        child: &mut ChildPty,
        pointer_id: u64,
        event: &MouseEvent,
    ) -> Result<usize, ChildPtyInputError> {
        self.ensure_focused()?;
        if pointer_id == 0 {
            return Err(ChildPtyInputError::InvalidPointer);
        }
        if !self.captures.is_empty() && !self.captures.contains(&pointer_id) {
            return Err(ChildPtyInputError::PointerNotCaptured);
        }
        let bytes = encode_mouse(event, child.model(), self.max_input_bytes)?;
        let release = matches!(event.action, MouseAction::Release);
        let result = self.child_result(child.write_input(&bytes));
        if release {
            self.release_capture(pointer_id);
        }
        result
    }

    /// Resize the child PTY and nested model using one authoritative size.
    ///
    /// # Errors
    ///
    /// Returns a lifecycle or dimension error without changing the bridge's
    /// resize generation when the update is rejected.
    pub fn resize(
        &mut self,
        child: &mut ChildPty,
        size: TerminalSize,
    ) -> Result<TerminalSize, ChildPtyInputError> {
        if !self.mounted {
            return Err(ChildPtyInputError::Unmounted);
        }
        let size = self.child_result(child.resize(size))?;
        self.resize_generation = self.resize_generation.saturating_add(1);
        Ok(size)
    }

    /// Apply a resize only when its caller-supplied generation is current.
    ///
    /// Older dimensions are rejected before any PTY ioctl or model mutation.
    ///
    /// # Errors
    ///
    /// Returns [`ChildPtyInputError::StaleResize`] for an older generation or
    /// the same lifecycle/dimension errors as [`Self::resize`].
    pub fn resize_at(
        &mut self,
        child: &mut ChildPty,
        size: TerminalSize,
        generation: u64,
    ) -> Result<TerminalSize, ChildPtyInputError> {
        if !self.mounted {
            return Err(ChildPtyInputError::Unmounted);
        }
        if generation < self.resize_generation {
            return Err(ChildPtyInputError::StaleResize {
                expected: self.resize_generation,
                actual: generation,
            });
        }
        let size = self.resize(child, size)?;
        self.resize_generation = generation;
        Ok(size)
    }

    fn write_text(
        &mut self,
        child: &mut ChildPty,
        text: &[u8],
    ) -> Result<usize, ChildPtyInputError> {
        if text.len() > self.max_input_bytes {
            return Err(ChildPtyInputError::InputLimit {
                actual: text.len(),
                maximum: self.max_input_bytes,
            });
        }
        self.child_result(child.write_input(text))
    }

    fn ensure_focused(&self) -> Result<(), ChildPtyInputError> {
        if !self.mounted {
            return Err(ChildPtyInputError::Unmounted);
        }
        if !self.focused {
            return Err(ChildPtyInputError::Unfocused);
        }
        Ok(())
    }

    fn child_result<T>(
        &mut self,
        result: Result<T, ChildPtyError>,
    ) -> Result<T, ChildPtyInputError> {
        match result {
            Ok(value) => Ok(value),
            Err(error) => {
                if matches!(error, ChildPtyError::Closed) {
                    self.set_focus(false);
                }
                Err(ChildPtyInputError::from(error))
            }
        }
    }

    fn check_generation(&self, record: &TerminalInputEvent) -> Result<(), ChildPtyInputError> {
        if let Some(expected) = self.session_generation {
            if expected != record.session_generation {
                return Err(ChildPtyInputError::StaleSession {
                    expected,
                    actual: record.session_generation,
                });
            }
        }
        if let Some(expected) = self.route_generation.as_deref() {
            if expected != record.route_generation {
                return Err(ChildPtyInputError::StaleRoute {
                    expected: expected.to_owned(),
                    actual: record.route_generation.clone(),
                });
            }
        }
        Ok(())
    }
}

/// Alias for callers that use session terminology.
pub type ChildPtyInputSession = ChildPtyInputBridge;

fn encode_key(event: &KeyEvent, maximum: usize) -> Result<Vec<u8>, ChildPtyInputError> {
    if matches!(event.phase, KeyPhase::Release) {
        return Ok(Vec::new());
    }
    let mut bytes = Vec::new();
    match &event.key {
        Key::Character(character) => {
            let text = event.text.as_deref().unwrap_or("");
            if text.is_empty() {
                encode_character(*character, event.modifiers, &mut bytes)?;
            } else {
                encode_text(text.as_bytes(), event.modifiers, &mut bytes)?;
            }
        }
        Key::Control(character) => encode_control(*character, event.modifiers, &mut bytes)?,
        Key::Enter => encode_shortcut(b'\r', event.modifiers, &mut bytes),
        Key::Escape => encode_shortcut(0x1b, event.modifiers, &mut bytes),
        Key::Backspace => encode_shortcut(0x7f, event.modifiers, &mut bytes),
        Key::Tab if event.modifiers.contains(Modifiers::SHIFT) => {
            encode_csi_key(b'Z', None, event.modifiers, &mut bytes);
        }
        Key::Tab => encode_shortcut(b'\t', event.modifiers, &mut bytes),
        Key::Up => encode_csi_key(b'A', None, event.modifiers, &mut bytes),
        Key::Down => encode_csi_key(b'B', None, event.modifiers, &mut bytes),
        Key::Right => encode_csi_key(b'C', None, event.modifiers, &mut bytes),
        Key::Left => encode_csi_key(b'D', None, event.modifiers, &mut bytes),
        Key::Home => encode_csi_key(b'H', None, event.modifiers, &mut bytes),
        Key::End => encode_csi_key(b'F', None, event.modifiers, &mut bytes),
        Key::Insert => encode_csi_key(b'~', Some(2), event.modifiers, &mut bytes),
        Key::Delete => encode_csi_key(b'~', Some(3), event.modifiers, &mut bytes),
        Key::PageUp => encode_csi_key(b'~', Some(5), event.modifiers, &mut bytes),
        Key::PageDown => encode_csi_key(b'~', Some(6), event.modifiers, &mut bytes),
        Key::Previous => encode_csi_key(b'Z', None, event.modifiers, &mut bytes),
        Key::Function(number) => encode_function(*number, event.modifiers, &mut bytes)?,
        Key::Named(_) => {
            if let Some(text) = event.text.as_deref().filter(|text| !text.is_empty()) {
                encode_text(text.as_bytes(), event.modifiers, &mut bytes)?;
            } else {
                return Err(ChildPtyInputError::UnsupportedKey);
            }
        }
    }
    bounded(bytes, maximum)
}

fn protocol_key(name: &str, text: Option<&str>) -> Result<Key, ChildPtyInputError> {
    let key = match name {
        "Enter" => Key::Enter,
        "Escape" => Key::Escape,
        "Backspace" => Key::Backspace,
        "Tab" => Key::Tab,
        "ArrowUp" => Key::Up,
        "ArrowDown" => Key::Down,
        "ArrowLeft" => Key::Left,
        "ArrowRight" => Key::Right,
        "Home" => Key::Home,
        "End" => Key::End,
        "Insert" => Key::Insert,
        "Delete" => Key::Delete,
        "PageUp" => Key::PageUp,
        "PageDown" => Key::PageDown,
        "Previous" => Key::Previous,
        name if name.len() >= 2 && name.starts_with('F') => {
            let number = name[1..].parse::<u8>().ok();
            number.map_or_else(
                || Err(ChildPtyInputError::UnsupportedKey),
                |number| Ok(Key::Function(number)),
            )?
        }
        name if name.len() == 1 => {
            Key::Character(name.chars().next().ok_or(ChildPtyInputError::UnsupportedKey)?)
        }
        _ if text.is_some_and(|text| !text.is_empty()) => Key::Named(name.to_owned()),
        _ => return Err(ChildPtyInputError::UnsupportedKey),
    };
    Ok(key)
}

fn protocol_button(button: PointerButton) -> MouseButton {
    match button {
        PointerButton::None => MouseButton::None,
        PointerButton::Primary => MouseButton::Primary,
        PointerButton::Middle => MouseButton::Middle,
        PointerButton::Secondary => MouseButton::Secondary,
    }
}

fn encode_text(
    text: &[u8],
    modifiers: Modifiers,
    bytes: &mut Vec<u8>,
) -> Result<(), ChildPtyInputError> {
    if modifiers.contains(Modifiers::CONTROL) {
        if text.len() == 1 {
            let character = char::from(text[0]);
            return encode_control(character, modifiers, bytes);
        }
        return Err(ChildPtyInputError::UnsupportedKey);
    }
    if modifiers.contains(Modifiers::ALT) || modifiers.contains(Modifiers::META) {
        bytes.push(0x1b);
    }
    bytes.extend_from_slice(text);
    Ok(())
}

fn encode_character(
    character: char,
    modifiers: Modifiers,
    bytes: &mut Vec<u8>,
) -> Result<(), ChildPtyInputError> {
    if modifiers.contains(Modifiers::CONTROL) {
        return encode_control(character, modifiers, bytes);
    }
    if modifiers.contains(Modifiers::ALT) || modifiers.contains(Modifiers::META) {
        bytes.push(0x1b);
    }
    let mut encoded = [0_u8; 4];
    bytes.extend_from_slice(character.encode_utf8(&mut encoded).as_bytes());
    Ok(())
}

fn encode_control(
    character: char,
    modifiers: Modifiers,
    bytes: &mut Vec<u8>,
) -> Result<(), ChildPtyInputError> {
    if modifiers.contains(Modifiers::ALT) || modifiers.contains(Modifiers::META) {
        bytes.push(0x1b);
    }
    let Some(control) = control_byte(character) else {
        return Err(ChildPtyInputError::UnsupportedKey);
    };
    bytes.push(control);
    Ok(())
}

fn encode_shortcut(byte: u8, modifiers: Modifiers, bytes: &mut Vec<u8>) {
    if modifiers.contains(Modifiers::ALT) || modifiers.contains(Modifiers::META) {
        bytes.push(0x1b);
    }
    bytes.push(byte);
}

fn encode_csi_key(final_byte: u8, number: Option<u8>, modifiers: Modifiers, bytes: &mut Vec<u8>) {
    let modifier = modifier_code(modifiers);
    bytes.extend_from_slice(b"\x1b[");
    match (number, modifier) {
        (Some(number), Some(modifier)) => {
            bytes.extend_from_slice(number.to_string().as_bytes());
            bytes.extend_from_slice(b";");
            bytes.extend_from_slice(modifier.to_string().as_bytes());
            bytes.push(final_byte);
        }
        (Some(number), None) => {
            bytes.extend_from_slice(number.to_string().as_bytes());
            bytes.push(final_byte);
        }
        (None, Some(modifier)) => {
            bytes.extend_from_slice(b"1;");
            bytes.extend_from_slice(modifier.to_string().as_bytes());
            bytes.push(final_byte);
        }
        (None, None) => bytes.push(final_byte),
    }
}

fn encode_function(
    number: u8,
    modifiers: Modifiers,
    bytes: &mut Vec<u8>,
) -> Result<(), ChildPtyInputError> {
    if !(1..=12).contains(&number) {
        return Err(ChildPtyInputError::UnsupportedKey);
    }
    let finals = [b'P', b'Q', b'R', b'S'];
    if let Some(final_byte) = finals.get(usize::from(number - 1)) {
        let modifier = modifier_code(modifiers);
        if let Some(modifier) = modifier {
            bytes.extend_from_slice(b"\x1b[1;");
            bytes.extend_from_slice(modifier.to_string().as_bytes());
            bytes.push(*final_byte);
        } else {
            bytes.extend_from_slice(b"\x1bO");
            bytes.push(*final_byte);
        }
        return Ok(());
    }
    let number = [15, 17, 18, 19, 20, 21, 23, 24][usize::from(number - 5)];
    encode_csi_key(b'~', Some(number), modifiers, bytes);
    Ok(())
}

fn modifier_code(modifiers: Modifiers) -> Option<u8> {
    let mut code = 1_u8;
    if modifiers.contains(Modifiers::SHIFT) {
        code = code.saturating_add(1);
    }
    if modifiers.contains(Modifiers::ALT) {
        code = code.saturating_add(2);
    }
    if modifiers.contains(Modifiers::CONTROL) {
        code = code.saturating_add(4);
    }
    if modifiers.contains(Modifiers::META) {
        code = code.saturating_add(8);
    }
    (code > 1).then_some(code)
}

fn control_byte(character: char) -> Option<u8> {
    if character.is_ascii_alphabetic() {
        let character = u8::try_from(u32::from(character)).ok()?;
        return Some(character.to_ascii_uppercase() - b'@');
    }
    match character {
        ' ' | '0' => Some(0),
        '[' => Some(0x1b),
        '\\' => Some(0x1c),
        ']' => Some(0x1d),
        '^' => Some(0x1e),
        '_' => Some(0x1f),
        '?' => Some(0x7f),
        _ => None,
    }
}

fn encode_paste(text: &str, maximum: usize) -> Result<Vec<u8>, ChildPtyInputError> {
    let Some(length) = PASTE_START
        .len()
        .checked_add(text.len())
        .and_then(|length| length.checked_add(PASTE_END.len()))
    else {
        return Err(ChildPtyInputError::InputLimit { actual: usize::MAX, maximum });
    };
    if length > maximum {
        return Err(ChildPtyInputError::InputLimit { actual: length, maximum });
    }
    let mut bytes = Vec::with_capacity(length);
    bytes.extend_from_slice(PASTE_START);
    bytes.extend_from_slice(text.as_bytes());
    bytes.extend_from_slice(PASTE_END);
    Ok(bytes)
}

fn encode_mouse(
    event: &MouseEvent,
    model: &ChildVtModel,
    maximum: usize,
) -> Result<Vec<u8>, ChildPtyInputError> {
    if matches!(event.coordinate_unit, MouseCoordinateUnit::Pixel)
        || matches!(event.encoding, MouseEncoding::SgrPixels)
    {
        return Err(ChildPtyInputError::UnsupportedMouseCoordinates);
    }
    if matches!(event.coordinate_unit, MouseCoordinateUnit::Unknown)
        || matches!(event.encoding, MouseEncoding::Unknown)
    {
        return Err(ChildPtyInputError::UnsupportedMouseCoordinates);
    }
    let motion = matches!(event.action, MouseAction::Motion) || event.motion;
    let tracking = if motion {
        model.mode(true, 1002) || model.mode(true, 1003)
    } else {
        model.mode(true, 1000) || model.mode(true, 1002) || model.mode(true, 1003)
    };
    if !tracking {
        return Err(ChildPtyInputError::MouseUnavailable);
    }
    if model.mode(true, 1006) {
        encode_sgr_mouse(event, maximum)
    } else {
        encode_x10_mouse(event, maximum)
    }
}

fn encode_sgr_mouse(event: &MouseEvent, maximum: usize) -> Result<Vec<u8>, ChildPtyInputError> {
    let column = event.column.checked_add(1).ok_or(ChildPtyInputError::MouseCoordinateLimit)?;
    let row = event.row.checked_add(1).ok_or(ChildPtyInputError::MouseCoordinateLimit)?;
    let code = mouse_code(event);
    let final_byte = if matches!(event.action, MouseAction::Release) { 'm' } else { 'M' };
    let encoded = format!("\x1b[<{code};{column};{row}{final_byte}");
    bounded(encoded.into_bytes(), maximum)
}

fn encode_x10_mouse(event: &MouseEvent, maximum: usize) -> Result<Vec<u8>, ChildPtyInputError> {
    if event.column > 222 || event.row > 222 {
        return Err(ChildPtyInputError::MouseCoordinateLimit);
    }
    let code = mouse_code(event);
    let Some(code) = code.checked_add(32) else {
        return Err(ChildPtyInputError::MouseCoordinateLimit);
    };
    let code = u8::try_from(code).map_err(|_| ChildPtyInputError::MouseCoordinateLimit)?;
    let mut encoded = Vec::with_capacity(6);
    encoded.extend_from_slice(b"\x1b[M");
    encoded.push(code);
    encoded.push(
        u8::try_from(event.column + 33).map_err(|_| ChildPtyInputError::MouseCoordinateLimit)?,
    );
    encoded
        .push(u8::try_from(event.row + 33).map_err(|_| ChildPtyInputError::MouseCoordinateLimit)?);
    bounded(encoded, maximum)
}

fn mouse_code(event: &MouseEvent) -> u16 {
    let mut code = match event.action {
        MouseAction::Wheel { delta } => 64 | u16::from(delta.is_negative()),
        _ => match event.button {
            MouseButton::Primary => 0,
            MouseButton::Middle => 1,
            MouseButton::Secondary => 2,
            MouseButton::None => 3,
        },
    };
    if matches!(event.action, MouseAction::Motion) || event.motion {
        code |= 32;
    }
    if event.modifiers.contains(Modifiers::SHIFT) {
        code |= 4;
    }
    if event.modifiers.contains(Modifiers::ALT) || event.modifiers.contains(Modifiers::META) {
        code |= 8;
    }
    if event.modifiers.contains(Modifiers::CONTROL) {
        code |= 16;
    }
    code
}

fn bounded(bytes: Vec<u8>, maximum: usize) -> Result<Vec<u8>, ChildPtyInputError> {
    if bytes.len() > maximum {
        return Err(ChildPtyInputError::InputLimit { actual: bytes.len(), maximum });
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ChildVtMode, ChildVtOperation};

    fn key(key: Key) -> KeyEvent {
        KeyEvent {
            key,
            modifiers: Modifiers::empty(),
            protocol: crate::KeyboardProtocol::Classic,
            phase: KeyPhase::Press,
            shifted_key: None,
            base_layout_key: None,
            text: None,
        }
    }

    fn mouse(action: MouseAction) -> MouseEvent {
        MouseEvent {
            button: MouseButton::Primary,
            action,
            column: 4,
            row: 2,
            motion: false,
            modifiers: Modifiers::empty(),
            encoding: MouseEncoding::Sgr,
            coordinate_unit: MouseCoordinateUnit::Cell,
        }
    }

    #[test]
    fn key_encoding_uses_child_vt_sequences_and_modifiers() {
        assert_eq!(encode_key(&key(Key::Enter), 64).expect("enter"), b"\r");
        assert_eq!(encode_key(&key(Key::Up), 64).expect("up"), b"\x1b[A");
        let mut modified = key(Key::Up);
        modified.modifiers =
            Modifiers::new(Modifiers::SHIFT | Modifiers::CONTROL).expect("known modifiers");
        assert_eq!(encode_key(&modified, 64).expect("modified up"), b"\x1b[1;6A");
    }

    #[test]
    fn paste_encoding_is_bracketed_and_bounded() {
        assert_eq!(encode_paste("draft", 64).expect("paste"), b"\x1b[200~draft\x1b[201~");
        assert!(matches!(encode_paste("draft", 10), Err(ChildPtyInputError::InputLimit { .. })));
    }

    #[test]
    fn mouse_encoding_requires_child_tracking_modes() {
        let mut model = ChildVtModel::new(20, 4).expect("model");
        let event = mouse(MouseAction::Press);
        assert_eq!(encode_mouse(&event, &model, 64), Err(ChildPtyInputError::MouseUnavailable));
        model
            .apply(ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1000, enabled: true }))
            .expect("tracking mode");
        model
            .apply(ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1006, enabled: true }))
            .expect("sgr mode");
        assert_eq!(encode_mouse(&event, &model, 64).expect("mouse"), b"\x1b[<0;5;3M");
    }

    #[test]
    fn route_focus_and_capture_state_release_together() {
        let mut bridge = ChildPtyInputBridge::new();
        assert_eq!(bridge.capture(1), Err(ChildPtyInputError::Unfocused));
        bridge.focus(true);
        bridge.capture(1).expect("capture");
        bridge.capture(2).expect("second capture");
        assert_eq!(bridge.capture_count(), 2);
        bridge.unmount();
        assert!(!bridge.is_mounted());
        assert!(!bridge.is_focused());
        assert_eq!(bridge.capture_count(), 0);
    }

    #[test]
    fn stale_route_is_rejected_before_input_encoding() {
        let bridge = ChildPtyInputBridge::for_generation(2, "new");
        let record = TerminalInputEvent {
            session_generation: 2,
            route_generation: String::from("old"),
            event: InputEvent::Text(String::from("x")),
        };
        assert!(matches!(
            bridge.check_generation(&record),
            Err(ChildPtyInputError::StaleRoute { .. })
        ));
    }
}
