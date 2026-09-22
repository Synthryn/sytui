//! Focus-gated semantic input forwarding for an isolated child PTY.
//!
//! This boundary translates already-parsed terminal records into the child
//! application's ordinary VT input. It never writes a control sequence to the
//! parent terminal and never enables a parent-terminal mode.

use core::fmt;
use std::collections::BTreeSet;

use sytui_protocol::HostHandle;

use crate::{
    ChildPty, ChildPtyError, ChildPtySnapshot, DEFAULT_CHILD_PTY_MAX_INPUT_BYTES, InputEvent,
    MAX_CHILD_PTY_INPUT_BYTES, MouseAction, MouseEvent, TerminalInputEvent, TerminalSize,
};

mod encoding;
use encoding::{encode_key, encode_mouse, encode_paste, validate_text};

/// Maximum bytes retained while encoding one semantic child-input record.
pub const MAX_CHILD_PTY_INPUT_RECORD_BYTES: usize = MAX_CHILD_PTY_INPUT_BYTES;
/// Default bytes retained while encoding one semantic child-input record.
pub const DEFAULT_CHILD_PTY_INPUT_RECORD_BYTES: usize = DEFAULT_CHILD_PTY_MAX_INPUT_BYTES;
/// Pointer identity used by parser records that do not carry a pointer ID.
pub const CHILD_PTY_PRIMARY_POINTER_ID: u64 = 1;
/// Maximum pointer captures retained by one child input route.
pub const MAX_CHILD_PTY_POINTER_CAPTURES: usize = 64;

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
    /// A same-generation resize conflicts with the already-admitted size.
    ResizeConflict { generation: u64, expected: TerminalSize, actual: TerminalSize },
    /// A public resize record omitted its ordering generation.
    MissingResizeGeneration,
    /// No newer resize generation can be represented.
    ResizeGenerationExhausted,
    /// The encoded record exceeds the bridge's input budget.
    InputLimit { actual: usize, maximum: usize },
    /// A pointer identity is zero and cannot be captured.
    InvalidPointer,
    /// The input record targets another focused child.
    TargetMismatch { expected: Option<HostHandle>, actual: Option<HostHandle> },
    /// The child route cannot be mounted because its owner is not running.
    ChildNotRunning,
    /// No child owner is bound to this route.
    ChildNotMounted,
    /// The operation was presented with another child owner.
    ChildIdentityMismatch { expected: u64, actual: u64 },
    /// A paste record is not safe without child bracketed-paste mode.
    PasteUnavailable,
    /// A paste payload contains the child parser's end delimiter.
    PasteDelimiter,
    /// A semantic key does not have trustworthy associated-text provenance.
    AssociatedTextMismatch,
    /// A pointer event did not belong to an active capture.
    PointerNotCaptured,
    /// The bounded pointer-capture table is full.
    CaptureLimit { actual: usize, maximum: usize },
    /// The child has not enabled a compatible mouse-report mode.
    MouseUnavailable,
    /// Pixel mouse coordinates cannot be safely projected to child cells.
    UnsupportedMouseCoordinates,
    /// The selected mouse encoding cannot represent the supplied coordinates.
    MouseCoordinateLimit,
    /// The child requested a mouse encoding this bridge cannot provide.
    UnsupportedMouseEncoding,
    /// The semantic record is not a child input operation.
    UnsupportedEvent(&'static str),
    /// The logical key has no admitted VT representation.
    UnsupportedKey,
    /// A text record contains an unproven C0, DEL, or escape control.
    UnprovenControl,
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
            Self::ResizeConflict { generation, expected, actual } => write!(
                formatter,
                "child PTY resize generation {generation} conflicts: {}x{} vs {}x{}",
                actual.columns, actual.rows, expected.columns, expected.rows
            ),
            Self::MissingResizeGeneration => {
                formatter.write_str("child PTY resize record is missing its generation")
            }
            Self::ResizeGenerationExhausted => {
                formatter.write_str("child PTY resize generation is exhausted")
            }
            Self::InputLimit { actual, maximum } => {
                write!(formatter, "child PTY input exceeded {maximum} bytes (got {actual})")
            }
            Self::InvalidPointer => {
                formatter.write_str("child PTY pointer identity must be non-zero")
            }
            Self::TargetMismatch { expected, actual } => {
                write!(formatter, "child PTY input target {actual:?} does not match {expected:?}")
            }
            Self::ChildNotRunning => formatter.write_str("child PTY owner is not running"),
            Self::ChildNotMounted => formatter.write_str("child PTY owner is not mounted"),
            Self::ChildIdentityMismatch { expected, actual } => {
                write!(formatter, "child PTY owner {actual} does not match {expected}")
            }
            Self::PasteUnavailable => {
                formatter.write_str("child PTY has not enabled bracketed paste")
            }
            Self::PasteDelimiter => {
                formatter.write_str("child PTY paste contains its end delimiter")
            }
            Self::AssociatedTextMismatch => {
                formatter.write_str("child PTY key text does not agree with its provenance")
            }
            Self::PointerNotCaptured => {
                formatter.write_str("child PTY pointer event is outside the active capture")
            }
            Self::CaptureLimit { actual, maximum } => {
                write!(formatter, "child PTY captures exceed {maximum} entries (got {actual})")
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
            Self::UnsupportedMouseEncoding => {
                formatter.write_str("child PTY requested an unsupported mouse encoding")
            }
            Self::UnsupportedEvent(kind) => {
                write!(formatter, "child PTY input does not accept {kind} records")
            }
            Self::UnsupportedKey => {
                formatter.write_str("child PTY key has no admitted VT encoding")
            }
            Self::UnprovenControl => {
                formatter.write_str("child PTY text contains an unproven control")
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

/// One generation- and target-checked semantic record for a child PTY.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildPtyInputRecord {
    /// Session generation that produced this record.
    pub session_generation: u64,
    /// Route generation that produced this record.
    pub route_generation: String,
    /// Focus target selected by the host, when this record is target-scoped.
    pub target: Option<HostHandle>,
    /// Optional resize generation associated with a resize record.
    pub resize_generation: Option<u64>,
    /// Parsed semantic input operation.
    pub event: InputEvent,
}

impl ChildPtyInputRecord {
    /// Construct a record without a separate resize generation.
    #[must_use]
    pub fn new(
        session_generation: u64,
        route_generation: impl Into<String>,
        target: Option<HostHandle>,
        event: InputEvent,
    ) -> Self {
        Self {
            session_generation,
            route_generation: route_generation.into(),
            target,
            resize_generation: None,
            event,
        }
    }

    /// Attach the generation that ordered this resize against prior reports.
    #[must_use]
    pub const fn with_resize_generation(mut self, generation: u64) -> Self {
        self.resize_generation = Some(generation);
        self
    }

    /// Copy parser metadata into a target-checked record.
    #[must_use]
    pub fn from_terminal(record: &TerminalInputEvent, target: Option<HostHandle>) -> Self {
        Self::new(
            record.session_generation,
            record.route_generation.clone(),
            target,
            record.event.clone(),
        )
    }
}

/// Focus and route state for one isolated child input owner.
#[derive(Debug)]
pub struct ChildPtyInputBridge {
    max_input_bytes: usize,
    session_generation: Option<u64>,
    route_generation: Option<String>,
    target: Option<HostHandle>,
    child_identity: Option<u64>,
    captures: BTreeSet<u64>,
    mounted: bool,
    focused: bool,
    resize_generation: u64,
}

impl ChildPtyInputBridge {
    /// Construct an unmounted and unfocused child input route.
    #[must_use]
    pub(crate) const fn new() -> Self {
        Self {
            max_input_bytes: DEFAULT_CHILD_PTY_INPUT_RECORD_BYTES,
            session_generation: None,
            route_generation: None,
            target: None,
            child_identity: None,
            captures: BTreeSet::new(),
            mounted: false,
            focused: false,
            resize_generation: 0,
        }
    }

    /// Construct a route that rejects records from another session or route.
    #[must_use]
    pub(crate) fn for_generation(
        session_generation: u64,
        route_generation: impl Into<String>,
    ) -> Self {
        Self {
            session_generation: Some(session_generation),
            route_generation: Some(route_generation.into()),
            ..Self::new()
        }
    }

    /// Construct a route fenced to one session, route, and focus target.
    #[must_use]
    pub fn for_target(
        session_generation: u64,
        route_generation: impl Into<String>,
        target: HostHandle,
    ) -> Self {
        Self { target: Some(target), ..Self::for_generation(session_generation, route_generation) }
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

    /// Return the focus target required by this route, if any.
    #[must_use]
    pub const fn target(&self) -> Option<HostHandle> {
        self.target
    }

    /// Return the bound child owner identity, if mounted.
    #[must_use]
    pub const fn child_identity(&self) -> Option<u64> {
        self.child_identity
    }

    /// Set focus ownership for this child.
    ///
    /// Losing focus releases every pointer capture so a later route cannot
    /// retain an input claim accidentally.
    pub(crate) fn set_focus(&mut self, focused: bool) {
        self.focused = focused;
        if !focused {
            self.captures.clear();
        }
    }

    /// Update focus only when the caller still owns this route's target.
    ///
    /// # Errors
    ///
    /// Returns [`ChildPtyInputError::TargetMismatch`] when another target
    /// attempts to claim focus.
    pub fn focus_target(
        &mut self,
        child: &ChildPty,
        session_generation: u64,
        route_generation: &str,
        target: HostHandle,
        focused: bool,
    ) -> Result<(), ChildPtyInputError> {
        self.check_generation_values(session_generation, route_generation)?;
        self.check_target(Some(target))?;
        self.ensure_child(child)?;
        if focused && !child.snapshot().child_active {
            return Err(ChildPtyInputError::ChildNotRunning);
        }
        self.set_focus(focused);
        Ok(())
    }

    /// Capture one non-zero pointer identity for this focused child.
    ///
    /// # Errors
    ///
    /// Returns an error when the route is unmounted, unfocused, or the pointer
    /// identity is zero.
    pub(crate) fn capture(&mut self, pointer_id: u64) -> Result<(), ChildPtyInputError> {
        self.ensure_focused()?;
        if pointer_id == 0 {
            return Err(ChildPtyInputError::InvalidPointer);
        }
        if !self.captures.contains(&pointer_id)
            && self.captures.len() >= MAX_CHILD_PTY_POINTER_CAPTURES
        {
            return Err(ChildPtyInputError::CaptureLimit {
                actual: self.captures.len().saturating_add(1),
                maximum: MAX_CHILD_PTY_POINTER_CAPTURES,
            });
        }
        self.captures.insert(pointer_id);
        Ok(())
    }

    /// Capture one pointer for the configured focus target.
    ///
    /// # Errors
    ///
    /// Returns a target, focus, mount, pointer, or capture-limit error.
    pub fn capture_target(
        &mut self,
        child: &ChildPty,
        session_generation: u64,
        route_generation: &str,
        target: HostHandle,
        pointer_id: u64,
    ) -> Result<(), ChildPtyInputError> {
        self.check_generation_values(session_generation, route_generation)?;
        self.check_target(Some(target))?;
        self.ensure_child(child)?;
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

    /// Unmount the route, close its child owner, and release focus/captures.
    ///
    /// # Errors
    ///
    /// Returns a child termination or cleanup error while still releasing all
    /// route ownership.
    pub fn unmount(
        &mut self,
        child: &mut ChildPty,
    ) -> Result<ChildPtySnapshot, ChildPtyInputError> {
        self.ensure_child(child)?;
        self.mounted = false;
        self.set_focus(false);
        let snapshot = child.close().map_err(ChildPtyInputError::from)?;
        if !snapshot.cleanup_pending {
            self.child_identity = None;
        }
        Ok(snapshot)
    }

    /// Unmount the route, cancel its child owner, and release focus/captures.
    ///
    /// # Errors
    ///
    /// Returns a child termination or cleanup error while still releasing all
    /// focus and capture state.
    pub fn cancel(&mut self, child: &mut ChildPty) -> Result<ChildPtySnapshot, ChildPtyInputError> {
        self.ensure_child(child)?;
        self.mounted = false;
        self.set_focus(false);
        let snapshot = child.cancel().map_err(ChildPtyInputError::from)?;
        if !snapshot.cleanup_pending {
            self.child_identity = None;
        }
        Ok(snapshot)
    }

    /// Retry the child-owned unwritten input suffix without admitting a new
    /// semantic record.
    ///
    /// # Errors
    ///
    /// Returns the same backpressure, poison, lifecycle, and write errors as
    /// [`ChildPty::drain_input`].
    pub fn drain_input(&mut self, child: &mut ChildPty) -> Result<usize, ChildPtyInputError> {
        self.ensure_child(child)?;
        self.child_result(child.drain_input())
    }

    /// Mount a running child owner without implicitly granting focus.
    ///
    /// # Errors
    ///
    /// Returns [`ChildPtyInputError::ChildNotRunning`] when the owner has
    /// already exited or failed.
    pub fn mount(&mut self, child: &ChildPty) -> Result<(), ChildPtyInputError> {
        if let Some(expected) = self.child_identity {
            let actual = child.identity();
            if expected != actual {
                return Err(ChildPtyInputError::ChildIdentityMismatch { expected, actual });
            }
        }
        let snapshot = child.snapshot();
        if snapshot.state != crate::ChildPtyState::Running || !snapshot.child_active {
            return Err(ChildPtyInputError::ChildNotRunning);
        }
        self.child_identity = Some(child.identity());
        self.mounted = true;
        self.set_focus(false);
        Ok(())
    }

    /// Switch to a new route generation and release old route ownership.
    ///
    /// The previous child owner is closed before the generation changes. The
    /// caller must mount the replacement owner before forwarding new input.
    ///
    /// # Errors
    ///
    /// Returns a child termination or cleanup error while still fencing the
    /// route to the new generation.
    pub fn route_change(
        &mut self,
        child: &mut ChildPty,
        session_generation: u64,
        route_generation: impl Into<String>,
    ) -> Result<ChildPtySnapshot, ChildPtyInputError> {
        self.ensure_child(child)?;
        let result = child.close().map_err(ChildPtyInputError::from);
        self.session_generation = Some(session_generation);
        self.route_generation = Some(route_generation.into());
        self.resize_generation = 0;
        self.mounted = false;
        self.set_focus(false);
        if result.as_ref().is_ok_and(|snapshot| !snapshot.cleanup_pending) {
            self.child_identity = None;
        }
        result
    }

    /// Alias for [`Self::route_change`].
    ///
    /// # Errors
    ///
    /// Returns the same child termination or cleanup error as
    /// [`Self::route_change`].
    pub fn set_route_generation(
        &mut self,
        child: &mut ChildPty,
        session_generation: u64,
        route_generation: impl Into<String>,
    ) -> Result<ChildPtySnapshot, ChildPtyInputError> {
        self.route_change(child, session_generation, route_generation)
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
        record: &ChildPtyInputRecord,
    ) -> Result<usize, ChildPtyInputError> {
        self.ensure_child(child)?;
        self.check_generation_values(record.session_generation, &record.route_generation)?;
        self.check_target(record.target)?;
        if let InputEvent::Resize(size) = &record.event {
            let Some(generation) = record.resize_generation else {
                return Err(ChildPtyInputError::MissingResizeGeneration);
            };
            return self.resize_at(child, *size, generation).map(|_| 0);
        }
        self.forward_event(child, &record.event)
    }

    /// Forward one already-routed semantic event without generation metadata.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::forward`].
    pub(crate) fn forward_event(
        &mut self,
        child: &mut ChildPty,
        event: &InputEvent,
    ) -> Result<usize, ChildPtyInputError> {
        self.ensure_child(child)?;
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
                self.write_text(child, text)
            }
            InputEvent::Key(key) => {
                self.ensure_focused()?;
                let bytes = encode_key(key, child.model(), self.max_input_bytes)?;
                self.child_result(child.write_input(&bytes))
            }
            InputEvent::Paste(text) => {
                self.ensure_focused()?;
                if !child.model().mode(true, 2004) {
                    return Err(ChildPtyInputError::PasteUnavailable);
                }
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
            InputEvent::Eof => self.unmount(child).map(|_| 0),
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
    pub(crate) fn forward_pointer(
        &mut self,
        child: &mut ChildPty,
        pointer_id: u64,
        event: &MouseEvent,
    ) -> Result<usize, ChildPtyInputError> {
        self.ensure_child(child)?;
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
    pub(crate) fn resize(
        &mut self,
        child: &mut ChildPty,
        size: TerminalSize,
    ) -> Result<TerminalSize, ChildPtyInputError> {
        self.ensure_child(child)?;
        let generation = self
            .resize_generation
            .checked_add(1)
            .ok_or(ChildPtyInputError::ResizeGenerationExhausted)?;
        let size = self.resize_at(child, size, generation)?;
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
    pub(crate) fn resize_at(
        &mut self,
        child: &mut ChildPty,
        size: TerminalSize,
        generation: u64,
    ) -> Result<TerminalSize, ChildPtyInputError> {
        self.ensure_child(child)?;
        if generation < self.resize_generation {
            return Err(ChildPtyInputError::StaleResize {
                expected: self.resize_generation,
                actual: generation,
            });
        }
        if generation == self.resize_generation {
            if child.size() == size {
                return Ok(size);
            }
            return Err(ChildPtyInputError::ResizeConflict {
                generation,
                expected: child.size(),
                actual: size,
            });
        }
        let size = self.child_result(child.resize(size))?;
        self.resize_generation = generation;
        Ok(size)
    }

    fn write_text(
        &mut self,
        child: &mut ChildPty,
        text: &str,
    ) -> Result<usize, ChildPtyInputError> {
        validate_text(text.as_bytes())?;
        if text.len() > self.max_input_bytes {
            return Err(ChildPtyInputError::InputLimit {
                actual: text.len(),
                maximum: self.max_input_bytes,
            });
        }
        self.child_result(child.write_input(text.as_bytes()))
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

    fn ensure_child(&self, child: &ChildPty) -> Result<(), ChildPtyInputError> {
        if !self.mounted {
            return Err(ChildPtyInputError::Unmounted);
        }
        let Some(expected) = self.child_identity else {
            return Err(ChildPtyInputError::ChildNotMounted);
        };
        let actual = child.identity();
        if expected != actual {
            return Err(ChildPtyInputError::ChildIdentityMismatch { expected, actual });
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

    fn check_generation_values(
        &self,
        session_generation: u64,
        route_generation: &str,
    ) -> Result<(), ChildPtyInputError> {
        if let Some(expected) = self.session_generation {
            if expected != session_generation {
                return Err(ChildPtyInputError::StaleSession {
                    expected,
                    actual: session_generation,
                });
            }
        }
        if let Some(expected) = self.route_generation.as_deref() {
            if expected != route_generation {
                return Err(ChildPtyInputError::StaleRoute {
                    expected: expected.to_owned(),
                    actual: route_generation.to_owned(),
                });
            }
        }
        Ok(())
    }

    fn check_target(&self, target: Option<HostHandle>) -> Result<(), ChildPtyInputError> {
        if self.target != target {
            return Err(ChildPtyInputError::TargetMismatch {
                expected: self.target,
                actual: target,
            });
        }
        Ok(())
    }
}

/// Alias for callers that use session terminology.
pub type ChildPtyInputSession = ChildPtyInputBridge;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn route_focus_and_capture_state_release_together() {
        let mut bridge = ChildPtyInputBridge::new();
        bridge.mounted = true;
        assert_eq!(bridge.capture(1), Err(ChildPtyInputError::Unfocused));
        bridge.set_focus(true);
        for pointer in 1..=MAX_CHILD_PTY_POINTER_CAPTURES as u64 {
            bridge.capture(pointer).expect("capture");
        }
        assert_eq!(bridge.capture_count(), MAX_CHILD_PTY_POINTER_CAPTURES);
        assert_eq!(
            bridge.capture(MAX_CHILD_PTY_POINTER_CAPTURES as u64 + 1),
            Err(ChildPtyInputError::CaptureLimit {
                actual: MAX_CHILD_PTY_POINTER_CAPTURES + 1,
                maximum: MAX_CHILD_PTY_POINTER_CAPTURES,
            })
        );
        bridge.set_focus(false);
        assert!(bridge.is_mounted());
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
            bridge.check_generation_values(record.session_generation, &record.route_generation),
            Err(ChildPtyInputError::StaleRoute { .. })
        ));
    }
}
