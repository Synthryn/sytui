//! Versioned, bounded registration for extension-owned `PaintIR` nodes.
//!
//! This module is deliberately a declaration-only boundary.  An extension
//! supplies typed payload data and a safe cell fallback (or an explicit
//! capability requirement); it does not supply terminal bytes or callbacks.

use std::{
    collections::BTreeMap,
    fmt,
    num::NonZeroU64,
    sync::atomic::{AtomicU64, Ordering},
};

use sytui_protocol::Revision;

use crate::{PaintColor, PaintPoint, PaintRect, StackingMetadata};

/// Stable contract identity for custom paint registrations.
pub const CUSTOM_PAINT_CONTRACT_ID: &str = "sytui.custom-paint";
/// Revision currently consumed by the engine.
pub const CURRENT_CUSTOM_PAINT_REVISION: Revision = Revision::new(0, 1);
/// Maximum registrations retained by one registry.
pub const MAX_CUSTOM_PAINT_REGISTRATIONS: usize = 64;
/// Maximum UTF-8 bytes in an extension identity.
pub const MAX_CUSTOM_PAINT_ID_BYTES: usize = 128;
/// Maximum UTF-8 bytes in one custom payload or semantic value.
pub const MAX_CUSTOM_PAINT_TEXT_BYTES: usize = 4_096;
/// Maximum path commands in one custom payload.
pub const MAX_CUSTOM_PAINT_PATH_COMMANDS: usize = 4_096;
/// Maximum aggregate semantic metadata bytes.
pub const MAX_CUSTOM_PAINT_SEMANTIC_BYTES: usize = 16_384;
/// Maximum aggregate custom payload bytes retained by one `PaintIR` list.
pub const MAX_CUSTOM_PAINT_LIST_PAYLOAD_BYTES: usize = 8 * 1_048_576;
/// Maximum aggregate path commands retained by one `PaintIR` list.
pub const MAX_CUSTOM_PAINT_LIST_PATH_COMMANDS: usize = 65_536;
/// Maximum aggregate custom text bytes retained by one `PaintIR` list.
pub const MAX_CUSTOM_PAINT_LIST_TEXT_BYTES: usize = 1_048_576;
/// Maximum aggregate custom semantic bytes retained by one `PaintIR` list.
pub const MAX_CUSTOM_PAINT_LIST_SEMANTIC_BYTES: usize = 1_048_576;

static NEXT_REGISTRY_OWNER: AtomicU64 = AtomicU64::new(1);
const CUSTOM_PAINT_SOLID_PAYLOAD_BYTES: usize = 4;
const CUSTOM_PAINT_PATH_COMMAND_BYTES: usize = 33;

/// Classification for custom paint admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CustomPaintErrorKind {
    /// The extension identity is empty, oversized, or contains unsafe bytes.
    InvalidIdentity,
    /// The registration or node revision is not supported by this engine.
    IncompatibleRevision,
    /// The registry already owns the identity.
    DuplicateRegistration,
    /// A paint list received the same identity with a conflicting schema.
    ConflictingRegistration,
    /// The node was not created by a registry containing its registration.
    UnknownRegistration,
    /// The typed payload does not match its declared schema.
    InvalidPayload,
    /// Declared geometry is outside the `PaintIR` domain.
    InvalidBounds,
    /// The declared clip is malformed.
    InvalidClip,
    /// The declared damage does not cover visible output or is malformed.
    InvalidDamage,
    /// Semantic metadata is empty, oversized, or unsafe.
    InvalidSemantics,
    /// No safe cell fallback or explicit capability requirement was supplied.
    MissingFallback,
    /// A collection exceeds a hard admission bound.
    LimitExceeded,
    /// Checked aggregate usage arithmetic overflowed.
    ArithmeticOverflow,
}

/// Error returned when a custom paint declaration cannot be admitted.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomPaintError {
    kind: CustomPaintErrorKind,
    message: String,
}

impl CustomPaintError {
    fn new(kind: CustomPaintErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    fn invalid_payload(message: impl Into<String>) -> Self {
        Self::new(CustomPaintErrorKind::InvalidPayload, message)
    }

    fn invalid_bounds(message: impl Into<String>) -> Self {
        Self::new(CustomPaintErrorKind::InvalidBounds, message)
    }

    fn invalid_clip(message: impl Into<String>) -> Self {
        Self::new(CustomPaintErrorKind::InvalidClip, message)
    }

    fn invalid_damage(message: impl Into<String>) -> Self {
        Self::new(CustomPaintErrorKind::InvalidDamage, message)
    }

    fn invalid_semantics(message: impl Into<String>) -> Self {
        Self::new(CustomPaintErrorKind::InvalidSemantics, message)
    }

    fn limit(message: impl Into<String>) -> Self {
        Self::new(CustomPaintErrorKind::LimitExceeded, message)
    }

    fn overflow(message: impl Into<String>) -> Self {
        Self::new(CustomPaintErrorKind::ArithmeticOverflow, message)
    }

    pub(crate) fn conflicting_registration(message: impl Into<String>) -> Self {
        Self::new(CustomPaintErrorKind::ConflictingRegistration, message)
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> CustomPaintErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for CustomPaintError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for CustomPaintError {}

/// Opaque authority minted by one host-owned custom paint registry.
///
/// The owner and generation are intentionally private.  A caller can retain
/// or compare an authority, but cannot manufacture one that `PaintIR` will
/// accept.
#[derive(Clone, Copy, Eq, Hash, PartialEq)]
pub struct CustomPaintAuthority {
    owner: NonZeroU64,
    generation: NonZeroU64,
}

impl CustomPaintAuthority {
    fn issue(generation: NonZeroU64) -> Self {
        let owner = loop {
            let value = NEXT_REGISTRY_OWNER.fetch_add(1, Ordering::Relaxed);
            if let Some(owner) = NonZeroU64::new(value) {
                break owner;
            }
        };
        Self { owner, generation }
    }

    const fn is_valid(self) -> bool {
        self.owner.get() != 0 && self.generation.get() != 0
    }
}

impl fmt::Debug for CustomPaintAuthority {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("CustomPaintAuthority")
    }
}

/// Aggregate custom payload usage retained by one paint list.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct CustomPaintUsage {
    payload_bytes: usize,
    path_commands: usize,
    text_bytes: usize,
    semantic_bytes: usize,
}

impl CustomPaintUsage {
    /// Return aggregate encoded payload bytes.
    #[must_use]
    pub const fn payload_bytes(self) -> usize {
        self.payload_bytes
    }

    /// Return aggregate path command count.
    #[must_use]
    pub const fn path_commands(self) -> usize {
        self.path_commands
    }

    /// Return aggregate custom text bytes.
    #[must_use]
    pub const fn text_bytes(self) -> usize {
        self.text_bytes
    }

    /// Return aggregate semantic metadata bytes.
    #[must_use]
    pub const fn semantic_bytes(self) -> usize {
        self.semantic_bytes
    }

    fn add(self, other: Self) -> Result<Self, CustomPaintError> {
        let usage = Self {
            payload_bytes: self.payload_bytes.checked_add(other.payload_bytes).ok_or_else(
                || CustomPaintError::overflow("custom paint payload byte count overflowed"),
            )?,
            path_commands: self.path_commands.checked_add(other.path_commands).ok_or_else(
                || CustomPaintError::overflow("custom paint path command count overflowed"),
            )?,
            text_bytes: self.text_bytes.checked_add(other.text_bytes).ok_or_else(|| {
                CustomPaintError::overflow("custom paint text byte count overflowed")
            })?,
            semantic_bytes: self.semantic_bytes.checked_add(other.semantic_bytes).ok_or_else(
                || CustomPaintError::overflow("custom paint semantic byte count overflowed"),
            )?,
        };
        if usage.payload_bytes > MAX_CUSTOM_PAINT_LIST_PAYLOAD_BYTES {
            return Err(CustomPaintError::limit(format!(
                "custom paint payload bytes exceed maximum {MAX_CUSTOM_PAINT_LIST_PAYLOAD_BYTES}"
            )));
        }
        if usage.path_commands > MAX_CUSTOM_PAINT_LIST_PATH_COMMANDS {
            return Err(CustomPaintError::limit(format!(
                "custom paint path commands exceed maximum {MAX_CUSTOM_PAINT_LIST_PATH_COMMANDS}"
            )));
        }
        if usage.text_bytes > MAX_CUSTOM_PAINT_LIST_TEXT_BYTES {
            return Err(CustomPaintError::limit(format!(
                "custom paint text bytes exceed maximum {MAX_CUSTOM_PAINT_LIST_TEXT_BYTES}"
            )));
        }
        if usage.semantic_bytes > MAX_CUSTOM_PAINT_LIST_SEMANTIC_BYTES {
            return Err(CustomPaintError::limit(format!(
                "custom paint semantic bytes exceed maximum {MAX_CUSTOM_PAINT_LIST_SEMANTIC_BYTES}"
            )));
        }
        Ok(usage)
    }

    pub(crate) fn add_node(self, node: &CustomPaintNode) -> Result<Self, CustomPaintError> {
        self.add(node.usage()?)
    }
}

/// Stable extension-owned identity.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct CustomPaintId(String);

impl CustomPaintId {
    /// Construct an identity from the restricted contract vocabulary.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity is empty, oversized, or contains a
    /// character outside the stable identity vocabulary.
    pub fn new(value: impl Into<String>) -> Result<Self, CustomPaintError> {
        let value = value.into();
        if value.is_empty() {
            return Err(CustomPaintError::new(
                CustomPaintErrorKind::InvalidIdentity,
                "custom paint identity must not be empty",
            ));
        }
        if value.len() > MAX_CUSTOM_PAINT_ID_BYTES {
            return Err(CustomPaintError::limit(format!(
                "custom paint identity exceeds maximum {MAX_CUSTOM_PAINT_ID_BYTES} bytes"
            )));
        }
        if !value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_' | b':' | b'/')
        }) {
            return Err(CustomPaintError::new(
                CustomPaintErrorKind::InvalidIdentity,
                "custom paint identity contains a forbidden character",
            ));
        }
        Ok(Self(value))
    }

    /// Return the stable identity text.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl AsRef<str> for CustomPaintId {
    fn as_ref(&self) -> &str {
        self.as_str()
    }
}

impl TryFrom<&str> for CustomPaintId {
    type Error = CustomPaintError;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

impl TryFrom<String> for CustomPaintId {
    type Error = CustomPaintError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

impl fmt::Display for CustomPaintId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Capability that can be required by a custom paint node without a cell
/// fallback.  Kitty is the only accepted graphics capability in this cycle.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum CustomPaintCapability {
    /// Kitty Graphics Protocol-class placement/compositing support.
    KittyGraphics,
}

impl CustomPaintCapability {
    /// Return the stable diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::KittyGraphics => "kitty",
        }
    }
}

impl fmt::Display for CustomPaintCapability {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Typed payload schema declared by a registration.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum CustomPaintPayloadKind {
    /// A bounded solid color payload.
    Solid,
    /// A bounded semantic text payload.
    Text,
    /// A bounded vector path payload.
    Path,
}

impl CustomPaintPayloadKind {
    /// Every schema in deterministic inspector order.
    pub const ALL: [Self; 3] = [Self::Solid, Self::Text, Self::Path];

    /// Return the stable schema spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Solid => "solid",
            Self::Text => "text",
            Self::Path => "path",
        }
    }
}

/// One bounded vector path command.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CustomPaintPathCommand {
    /// Move the path cursor.
    MoveTo(PaintPoint),
    /// Add a straight segment.
    LineTo(PaintPoint),
    /// Add a quadratic segment.
    QuadTo { control: PaintPoint, to: PaintPoint },
    /// Add a cubic segment.
    CubicTo { control_a: PaintPoint, control_b: PaintPoint, to: PaintPoint },
    /// Close the current subpath.
    Close,
}

/// Typed payload admitted by a custom paint registration.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CustomPaintPayload {
    /// Solid custom paint.  The node bounds declare its output extent.
    Solid { color: PaintColor },
    /// Text that a capable backend may render as part of the custom node.
    Text { text: String },
    /// A bounded vector path and fill color.
    Path { commands: Vec<CustomPaintPathCommand>, fill: PaintColor },
}

impl CustomPaintPayload {
    /// Return the schema discriminator for this value.
    #[must_use]
    pub const fn kind(&self) -> CustomPaintPayloadKind {
        match self {
            Self::Solid { .. } => CustomPaintPayloadKind::Solid,
            Self::Text { .. } => CustomPaintPayloadKind::Text,
            Self::Path { .. } => CustomPaintPayloadKind::Path,
        }
    }

    /// Validate this payload against a declared schema and node bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the schema differs, text or path budgets are
    /// exceeded, or path geometry escapes the declared bounds.
    pub fn validate(
        &self,
        declared: CustomPaintPayloadKind,
        bounds: PaintRect,
    ) -> Result<(), CustomPaintError> {
        bounds.validate().map_err(|error| CustomPaintError::invalid_bounds(error.to_string()))?;
        if self.kind() != declared {
            return Err(CustomPaintError::invalid_payload(format!(
                "custom paint payload kind {} does not match declared {}",
                self.kind().as_str(),
                declared.as_str()
            )));
        }
        match self {
            Self::Solid { .. } => Ok(()),
            Self::Text { text } => validate_payload_text(text, "custom paint payload text"),
            Self::Path { commands, .. } => {
                if commands.is_empty() {
                    return Err(CustomPaintError::invalid_payload(
                        "custom paint path must contain at least one command",
                    ));
                }
                if commands.len() > MAX_CUSTOM_PAINT_PATH_COMMANDS {
                    return Err(CustomPaintError::limit(format!(
                        "custom paint path has {} commands; maximum is {}",
                        commands.len(),
                        MAX_CUSTOM_PAINT_PATH_COMMANDS
                    )));
                }
                let mut has_segment = false;
                let mut has_cursor = false;
                for command in commands {
                    let points: &[PaintPoint] = match command {
                        CustomPaintPathCommand::MoveTo(point)
                        | CustomPaintPathCommand::LineTo(point) => std::slice::from_ref(point),
                        CustomPaintPathCommand::QuadTo { control, to } => {
                            has_segment = true;
                            &[*control, *to]
                        }
                        CustomPaintPathCommand::CubicTo { control_a, control_b, to } => {
                            has_segment = true;
                            &[*control_a, *control_b, *to]
                        }
                        CustomPaintPathCommand::Close => &[],
                    };
                    if matches!(
                        command,
                        CustomPaintPathCommand::LineTo(_)
                            | CustomPaintPathCommand::QuadTo { .. }
                            | CustomPaintPathCommand::CubicTo { .. }
                    ) && !has_cursor
                    {
                        return Err(CustomPaintError::invalid_payload(
                            "custom paint path draws before a move command",
                        ));
                    }
                    if matches!(command, CustomPaintPathCommand::Close) && !has_cursor {
                        return Err(CustomPaintError::invalid_payload(
                            "custom paint path closes before a move command",
                        ));
                    }
                    if matches!(command, CustomPaintPathCommand::LineTo(_)) {
                        has_segment = true;
                    }
                    match command {
                        CustomPaintPathCommand::MoveTo(_) => has_cursor = true,
                        CustomPaintPathCommand::Close => has_cursor = false,
                        CustomPaintPathCommand::LineTo(_)
                        | CustomPaintPathCommand::QuadTo { .. }
                        | CustomPaintPathCommand::CubicTo { .. } => {}
                    }
                    if points.iter().any(|point| !point_in_rect(*point, bounds)) {
                        return Err(CustomPaintError::invalid_payload(
                            "custom paint path point is outside declared bounds",
                        ));
                    }
                }
                if !has_segment {
                    return Err(CustomPaintError::invalid_payload(
                        "custom paint path must contain a drawable segment",
                    ));
                }
                Ok(())
            }
        }
    }

    fn usage(&self) -> Result<CustomPaintUsage, CustomPaintError> {
        match self {
            Self::Solid { .. } => Ok(CustomPaintUsage {
                payload_bytes: CUSTOM_PAINT_SOLID_PAYLOAD_BYTES,
                ..CustomPaintUsage::default()
            }),
            Self::Text { text } => Ok(CustomPaintUsage {
                payload_bytes: text.len().checked_add(1).ok_or_else(|| {
                    CustomPaintError::overflow("custom paint payload byte count overflowed")
                })?,
                text_bytes: text.len(),
                ..CustomPaintUsage::default()
            }),
            Self::Path { commands, .. } => {
                let payload_bytes = commands
                    .len()
                    .checked_mul(CUSTOM_PAINT_PATH_COMMAND_BYTES)
                    .and_then(|bytes| bytes.checked_add(CUSTOM_PAINT_SOLID_PAYLOAD_BYTES))
                    .ok_or_else(|| {
                        CustomPaintError::overflow("custom paint payload byte count overflowed")
                    })?;
                Ok(CustomPaintUsage {
                    payload_bytes,
                    path_commands: commands.len(),
                    ..CustomPaintUsage::default()
                })
            }
        }
    }
}

/// Portable cell fallback for one custom paint node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CustomPaintCellFallback {
    /// A solid cell-safe color approximation.
    Solid { color: PaintColor },
    /// A semantic text approximation.  The existing Unicode/cell lowerer
    /// remains responsible for final grapheme admission.
    Text { text: String, foreground: PaintColor, background: PaintColor },
}

impl CustomPaintCellFallback {
    /// Construct a solid fallback.
    #[must_use]
    pub const fn solid(color: PaintColor) -> Self {
        Self::Solid { color }
    }

    /// Construct a text fallback.
    ///
    /// # Errors
    ///
    /// Returns an error when the fallback text is empty, oversized, or
    /// contains a control character.
    pub fn text(
        text: impl Into<String>,
        foreground: PaintColor,
        background: PaintColor,
    ) -> Result<Self, CustomPaintError> {
        let text = text.into();
        validate_payload_text(&text, "custom paint cell fallback text")?;
        Ok(Self::Text { text, foreground, background })
    }

    /// Validate the fallback text and collection bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when fallback text is empty, oversized, or contains a
    /// control character.
    pub fn validate(&self) -> Result<(), CustomPaintError> {
        match self {
            Self::Solid { .. } => Ok(()),
            Self::Text { text, .. } => {
                validate_payload_text(text, "custom paint cell fallback text")
            }
        }
    }

    fn text_bytes(&self) -> usize {
        match self {
            Self::Solid { .. } => 0,
            Self::Text { text, .. } => text.len(),
        }
    }
}

/// Safe output policy declared by a custom registration.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CustomPaintFallback {
    /// Use this portable approximation when graphics are unavailable.
    Cell(CustomPaintCellFallback),
    /// Omit the node unless the named capability is selected.  The current
    /// engine still reports this explicitly because terminal encoding is an
    /// adapter concern.
    Unsupported { capability: CustomPaintCapability },
}

impl CustomPaintFallback {
    /// Construct a cell fallback.
    #[must_use]
    pub const fn cell(value: CustomPaintCellFallback) -> Self {
        Self::Cell(value)
    }

    /// Construct an explicit capability-gated fallback.
    #[must_use]
    pub const fn unsupported(capability: CustomPaintCapability) -> Self {
        Self::Unsupported { capability }
    }

    /// Return whether this fallback can be represented by cells.
    #[must_use]
    pub const fn is_cell(&self) -> bool {
        matches!(self, Self::Cell(_))
    }

    /// Return the required optional capability, if any.
    #[must_use]
    pub const fn required_capability(&self) -> Option<CustomPaintCapability> {
        match self {
            Self::Cell(_) => None,
            Self::Unsupported { capability } => Some(*capability),
        }
    }

    /// Validate the fallback policy.
    ///
    /// # Errors
    ///
    /// Returns an error when its portable cell payload is malformed.
    pub fn validate(&self) -> Result<(), CustomPaintError> {
        match self {
            Self::Cell(value) => value.validate(),
            Self::Unsupported { .. } => Ok(()),
        }
    }

    fn text_bytes(&self) -> usize {
        match self {
            Self::Cell(value) => value.text_bytes(),
            Self::Unsupported { .. } => 0,
        }
    }
}

/// Semantic role retained for inspection and accessibility adapters.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum CustomPaintSemanticRole {
    /// A generic graphic.
    Graphic,
    /// A textual custom visual.
    Text,
    /// A status or progress visual.
    Status,
    /// An image-like visual.
    Image,
}

impl CustomPaintSemanticRole {
    /// Return the stable role spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Graphic => "graphic",
            Self::Text => "text",
            Self::Status => "status",
            Self::Image => "image",
        }
    }
}

/// Bounded semantic metadata retained independently from custom pixels.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomPaintSemantics {
    role: CustomPaintSemanticRole,
    label: String,
    value: Option<String>,
    description: Option<String>,
}

impl CustomPaintSemantics {
    /// Construct generic graphic semantics with a required label.
    ///
    /// # Errors
    ///
    /// Returns an error when `label` is empty, oversized, or contains a
    /// control character.
    pub fn new(label: impl Into<String>) -> Result<Self, CustomPaintError> {
        Self::with_role(CustomPaintSemanticRole::Graphic, label)
    }

    /// Construct semantics with an explicit typed role.
    ///
    /// # Errors
    ///
    /// Returns an error when `label` is empty, oversized, or contains a
    /// control character.
    pub fn with_role(
        role: CustomPaintSemanticRole,
        label: impl Into<String>,
    ) -> Result<Self, CustomPaintError> {
        let label = label.into();
        validate_text(&label, "custom paint semantic label")?;
        Ok(Self { role, label, value: None, description: None })
    }

    /// Set an optional semantic value.
    ///
    /// # Errors
    ///
    /// Returns an error when `value` is empty, oversized, or contains a
    /// control character.
    pub fn with_value(mut self, value: impl Into<String>) -> Result<Self, CustomPaintError> {
        let value = value.into();
        validate_text(&value, "custom paint semantic value")?;
        self.value = Some(value);
        self.validate()?;
        Ok(self)
    }

    /// Set an optional semantic description.
    ///
    /// # Errors
    ///
    /// Returns an error when `description` is empty, oversized, or contains a
    /// control character.
    pub fn with_description(
        mut self,
        description: impl Into<String>,
    ) -> Result<Self, CustomPaintError> {
        let description = description.into();
        validate_text(&description, "custom paint semantic description")?;
        self.description = Some(description);
        self.validate()?;
        Ok(self)
    }

    /// Return the role.
    #[must_use]
    pub const fn role(&self) -> CustomPaintSemanticRole {
        self.role
    }

    /// Return the required accessible label.
    #[must_use]
    pub fn label(&self) -> &str {
        &self.label
    }

    /// Return the optional accessible value.
    #[must_use]
    pub fn value(&self) -> Option<&str> {
        self.value.as_deref()
    }

    /// Return the optional description.
    #[must_use]
    pub fn description(&self) -> Option<&str> {
        self.description.as_deref()
    }

    /// Validate all semantic fields and their aggregate bound.
    ///
    /// # Errors
    ///
    /// Returns an error when a field is empty, oversized, or contains a
    /// control character.
    pub fn validate(&self) -> Result<(), CustomPaintError> {
        if self.label.is_empty() {
            return Err(CustomPaintError::invalid_semantics(
                "custom paint semantic label must not be empty",
            ));
        }
        validate_text(&self.label, "custom paint semantic label")?;
        if let Some(value) = &self.value {
            validate_text(value, "custom paint semantic value")?;
        }
        if let Some(description) = &self.description {
            validate_text(description, "custom paint semantic description")?;
        }
        let bytes = self
            .label
            .len()
            .checked_add(self.value.as_ref().map_or(0, String::len))
            .and_then(|bytes| bytes.checked_add(self.description.as_ref().map_or(0, String::len)))
            .ok_or_else(|| {
                CustomPaintError::overflow("custom paint semantic byte count overflowed")
            })?;
        if bytes > MAX_CUSTOM_PAINT_SEMANTIC_BYTES {
            return Err(CustomPaintError::limit(format!(
                "custom paint semantics exceed maximum {MAX_CUSTOM_PAINT_SEMANTIC_BYTES} bytes"
            )));
        }
        Ok(())
    }

    fn metadata_bytes(&self) -> Result<usize, CustomPaintError> {
        self.validate()?;
        self.label
            .len()
            .checked_add(self.value.as_ref().map_or(0, String::len))
            .and_then(|bytes| bytes.checked_add(self.description.as_ref().map_or(0, String::len)))
            .ok_or_else(|| {
                CustomPaintError::overflow("custom paint semantic byte count overflowed")
            })
    }
}

/// Declared geometry for one custom node.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CustomPaintGeometry {
    /// Output bounds before the node-local clip.
    pub bounds: PaintRect,
    /// Optional node-local rectangular clip.
    pub clip: Option<PaintRect>,
    /// Damage region that must be invalidated when this node changes.
    pub damage: PaintRect,
}

impl CustomPaintGeometry {
    /// Construct declared geometry without applying admission checks.
    #[must_use]
    pub const fn new(bounds: PaintRect, clip: Option<PaintRect>, damage: PaintRect) -> Self {
        Self { bounds, clip, damage }
    }

    /// Construct geometry using the output bounds as its damage region.
    #[must_use]
    pub const fn from_bounds(bounds: PaintRect) -> Self {
        Self { bounds, clip: None, damage: bounds }
    }

    /// Validate declared geometry and damage coverage.
    ///
    /// # Errors
    ///
    /// Returns an error when a rectangle is malformed or the damage region
    /// does not contain visible output.
    pub fn validate(self) -> Result<(), CustomPaintError> {
        self.bounds
            .validate()
            .map_err(|error| CustomPaintError::invalid_bounds(error.to_string()))?;
        if let Some(clip) = self.clip {
            clip.validate().map_err(|error| CustomPaintError::invalid_clip(error.to_string()))?;
        }
        self.damage
            .validate()
            .map_err(|error| CustomPaintError::invalid_damage(error.to_string()))?;
        let visible = intersect(self.bounds, self.clip);
        if let Some(visible) = visible {
            if !contains(self.damage, visible) {
                return Err(CustomPaintError::invalid_damage(
                    "custom paint damage must contain clipped output bounds",
                ));
            }
        }
        Ok(())
    }

    /// Return the visible bounds after this node's local clip.
    #[must_use]
    pub fn visible_bounds(self) -> Option<PaintRect> {
        intersect(self.bounds, self.clip)
    }
}

/// A checked registration descriptor retained by each instantiated node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomPaintRegistration {
    id: CustomPaintId,
    revision: Revision,
    payload: CustomPaintPayloadKind,
    fallback: Option<CustomPaintFallback>,
}

impl CustomPaintRegistration {
    /// Construct a registration requiring a safe fallback policy.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity or fallback is malformed.
    pub fn new(
        id: impl Into<String>,
        revision: Revision,
        payload: CustomPaintPayloadKind,
        fallback: CustomPaintFallback,
    ) -> Result<Self, CustomPaintError> {
        Self::try_new(id, revision, payload, Some(fallback))
    }

    /// Construct a registration from an optional fallback so omission is
    /// rejected deterministically by [`CustomPaintRegistry::register`].
    ///
    /// # Errors
    ///
    /// Returns an error when the identity or supplied fallback is malformed.
    pub fn try_new(
        id: impl Into<String>,
        revision: Revision,
        payload: CustomPaintPayloadKind,
        fallback: Option<CustomPaintFallback>,
    ) -> Result<Self, CustomPaintError> {
        let id = CustomPaintId::new(id)?;
        if let Some(fallback) = &fallback {
            fallback.validate()?;
        }
        Ok(Self { id, revision, payload, fallback })
    }

    /// Return the stable identity.
    #[must_use]
    pub fn id(&self) -> &CustomPaintId {
        &self.id
    }

    /// Return the canonical contract identity shared by all registrations.
    #[must_use]
    pub const fn contract_id(&self) -> &'static str {
        CUSTOM_PAINT_CONTRACT_ID
    }

    /// Return the declared contract revision.
    #[must_use]
    pub const fn revision(&self) -> Revision {
        self.revision
    }

    /// Return the typed payload schema.
    #[must_use]
    pub const fn payload_kind(&self) -> CustomPaintPayloadKind {
        self.payload
    }

    /// Return the declared fallback policy.
    #[must_use]
    pub fn fallback(&self) -> Option<&CustomPaintFallback> {
        self.fallback.as_ref()
    }

    /// Validate this registration against the current engine revision.
    ///
    /// # Errors
    ///
    /// Returns an error when the revision is incompatible or the fallback
    /// policy is missing or malformed.
    pub fn validate(&self) -> Result<(), CustomPaintError> {
        CURRENT_CUSTOM_PAINT_REVISION.require_compatible(self.revision).map_err(|_| {
            CustomPaintError::new(
                CustomPaintErrorKind::IncompatibleRevision,
                format!(
                    "custom paint revision {} is incompatible with {}",
                    self.revision, CURRENT_CUSTOM_PAINT_REVISION
                ),
            )
        })?;
        if self.fallback.is_none() {
            return Err(CustomPaintError::new(
                CustomPaintErrorKind::MissingFallback,
                "custom paint registration requires a cell fallback or capability requirement",
            ));
        }
        if let Some(fallback) = &self.fallback {
            fallback.validate()?;
        }
        Ok(())
    }
}

/// One instantiated, immutable custom `PaintIR` node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomPaintNode {
    registration: CustomPaintRegistration,
    payload: CustomPaintPayload,
    geometry: CustomPaintGeometry,
    semantics: CustomPaintSemantics,
    stacking: StackingMetadata,
    authority: Option<CustomPaintAuthority>,
}

impl CustomPaintNode {
    /// Construct an unregistered node for diagnostics or registry admission.
    ///
    /// A `PaintIR` list rejects this value until a matching registry creates
    /// it with [`CustomPaintRegistry::instantiate`].
    ///
    /// # Errors
    ///
    /// Returns an error when geometry, semantics, or the typed payload is
    /// malformed.  Registration and revision compatibility are checked when
    /// the node is admitted by a registry.
    pub fn new(
        registration: CustomPaintRegistration,
        payload: CustomPaintPayload,
        geometry: CustomPaintGeometry,
        semantics: CustomPaintSemantics,
    ) -> Result<Self, CustomPaintError> {
        Self::build(registration, payload, geometry, semantics, None)
    }

    fn build(
        registration: CustomPaintRegistration,
        payload: CustomPaintPayload,
        geometry: CustomPaintGeometry,
        semantics: CustomPaintSemantics,
        authority: Option<CustomPaintAuthority>,
    ) -> Result<Self, CustomPaintError> {
        geometry.validate()?;
        semantics.validate()?;
        payload.validate(registration.payload, geometry.bounds)?;
        Ok(Self {
            registration,
            payload,
            geometry,
            semantics,
            stacking: StackingMetadata::default(),
            authority,
        })
    }

    /// Replace stacking metadata without changing registration or payload.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }

    /// Return the stable extension identity.
    #[must_use]
    pub fn id(&self) -> &CustomPaintId {
        self.registration.id()
    }

    /// Return the complete registration descriptor retained by this node.
    #[must_use]
    pub const fn registration(&self) -> &CustomPaintRegistration {
        &self.registration
    }

    /// Return the node's contract revision.
    #[must_use]
    pub const fn revision(&self) -> Revision {
        self.registration.revision()
    }

    /// Return the typed payload schema.
    #[must_use]
    pub const fn payload_kind(&self) -> CustomPaintPayloadKind {
        self.registration.payload_kind()
    }

    /// Return the typed payload.
    #[must_use]
    pub fn payload(&self) -> &CustomPaintPayload {
        &self.payload
    }

    /// Return the declared output bounds.
    #[must_use]
    pub const fn bounds(&self) -> PaintRect {
        self.geometry.bounds
    }

    /// Return the node-local clip.
    #[must_use]
    pub const fn clip(&self) -> Option<PaintRect> {
        self.geometry.clip
    }

    /// Return the declared damage region.
    #[must_use]
    pub const fn damage(&self) -> PaintRect {
        self.geometry.damage
    }

    /// Return visible bounds after the node-local clip.
    #[must_use]
    pub fn visible_bounds(&self) -> Option<PaintRect> {
        self.geometry.visible_bounds()
    }

    /// Return the fallback policy retained by this node.
    #[must_use]
    pub fn fallback(&self) -> Option<&CustomPaintFallback> {
        self.registration.fallback()
    }

    /// Return the portable cell fallback, when one was declared.
    #[must_use]
    pub fn cell_fallback(&self) -> Option<&CustomPaintCellFallback> {
        match self.fallback() {
            Some(CustomPaintFallback::Cell(value)) => Some(value),
            Some(CustomPaintFallback::Unsupported { .. }) | None => None,
        }
    }

    /// Return the optional capability required when no cell fallback exists.
    #[must_use]
    pub fn required_capability(&self) -> Option<CustomPaintCapability> {
        self.fallback().and_then(CustomPaintFallback::required_capability)
    }

    /// Return semantic metadata retained independently of visual payload.
    #[must_use]
    pub const fn semantics(&self) -> &CustomPaintSemantics {
        &self.semantics
    }

    /// Return stacking metadata.
    #[must_use]
    pub const fn stacking(&self) -> StackingMetadata {
        self.stacking
    }

    /// Return the opaque registry authority, if this node was registry-issued.
    #[must_use]
    pub const fn authority(&self) -> Option<CustomPaintAuthority> {
        self.authority
    }

    /// Return whether this node was created by a matching registry.
    #[must_use]
    pub const fn is_registered(&self) -> bool {
        match self.authority {
            Some(authority) => authority.is_valid(),
            None => false,
        }
    }

    /// Return checked aggregate usage for this node's payload and metadata.
    ///
    /// # Errors
    ///
    /// Returns an error when usage arithmetic overflows or the node's semantic
    /// metadata is malformed.
    pub fn usage(&self) -> Result<CustomPaintUsage, CustomPaintError> {
        let mut usage = self.payload.usage()?;
        usage.text_bytes = usage
            .text_bytes
            .checked_add(
                self.registration.fallback.as_ref().map_or(0, CustomPaintFallback::text_bytes),
            )
            .ok_or_else(|| CustomPaintError::overflow("custom paint text byte count overflowed"))?;
        usage.semantic_bytes = self.semantics.metadata_bytes()?;
        Ok(usage)
    }

    /// Validate registration, payload, geometry, and semantic metadata.
    ///
    /// # Errors
    ///
    /// Returns an error when the node is not registry-admitted or any of its
    /// version, payload, geometry, fallback, or semantic invariants fail.
    pub fn validate(&self) -> Result<(), CustomPaintError> {
        let Some(authority) = self.authority else {
            return Err(CustomPaintError::new(
                CustomPaintErrorKind::UnknownRegistration,
                format!("custom paint registration {} is not admitted by a registry", self.id()),
            ));
        };
        if !authority.is_valid() {
            return Err(CustomPaintError::new(
                CustomPaintErrorKind::UnknownRegistration,
                "custom paint registry authority is invalid",
            ));
        }
        self.registration.validate()?;
        self.geometry.validate()?;
        self.semantics.validate()?;
        self.payload.validate(self.registration.payload, self.geometry.bounds)
    }
}

/// Bounded registry of extension-owned custom `PaintIR` registrations.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomPaintRegistry {
    registrations: BTreeMap<CustomPaintId, CustomPaintRegistration>,
    authority: CustomPaintAuthority,
}

impl CustomPaintRegistry {
    /// Construct an empty registry.
    #[must_use]
    pub fn new() -> Self {
        Self {
            registrations: BTreeMap::new(),
            authority: CustomPaintAuthority::issue(NonZeroU64::MIN),
        }
    }

    /// Register one versioned typed payload schema.
    ///
    /// # Errors
    ///
    /// Returns an error for an incompatible revision, duplicate identity,
    /// missing fallback, or an exhausted registry bound.
    pub fn register(
        &mut self,
        registration: CustomPaintRegistration,
    ) -> Result<(), CustomPaintError> {
        registration.validate()?;
        if self.registrations.contains_key(registration.id()) {
            return Err(CustomPaintError::new(
                CustomPaintErrorKind::DuplicateRegistration,
                format!("custom paint registration {} is already registered", registration.id()),
            ));
        }
        if self.registrations.len() >= MAX_CUSTOM_PAINT_REGISTRATIONS {
            return Err(CustomPaintError::limit(format!(
                "custom paint registry exceeds maximum {MAX_CUSTOM_PAINT_REGISTRATIONS} registrations"
            )));
        }
        self.registrations.insert(registration.id.clone(), registration);
        Ok(())
    }

    /// Return a registration by identity.
    #[must_use]
    pub fn get(&self, id: impl AsRef<str>) -> Option<&CustomPaintRegistration> {
        self.registrations
            .iter()
            .find(|(key, _)| key.as_str() == id.as_ref())
            .map(|(_, value)| value)
    }

    /// Return whether an identity is registered.
    #[must_use]
    pub fn contains(&self, id: impl AsRef<str>) -> bool {
        self.get(id).is_some()
    }

    /// Return registrations in stable identity order.
    pub fn registrations(&self) -> impl Iterator<Item = &CustomPaintRegistration> {
        self.registrations.values()
    }

    /// Return the number of registered extensions.
    #[must_use]
    pub fn len(&self) -> usize {
        self.registrations.len()
    }

    /// Return whether no registrations exist.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.registrations.is_empty()
    }

    /// Instantiate one registry-owned node from typed data.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity is unknown, the revision differs
    /// from the registration, or the node data violates its bounds.
    pub fn instantiate(
        &self,
        id: impl AsRef<str>,
        revision: Revision,
        payload: CustomPaintPayload,
        geometry: CustomPaintGeometry,
        semantics: CustomPaintSemantics,
    ) -> Result<CustomPaintNode, CustomPaintError> {
        let id = CustomPaintId::new(id.as_ref())?;
        let registration = self.registrations.get(&id).ok_or_else(|| {
            CustomPaintError::new(
                CustomPaintErrorKind::UnknownRegistration,
                format!("custom paint registration {id} is unknown"),
            )
        })?;
        if registration.revision != revision {
            return Err(CustomPaintError::new(
                CustomPaintErrorKind::IncompatibleRevision,
                format!(
                    "custom paint node revision {} does not match registration {}",
                    revision, registration.revision
                ),
            ));
        }
        CustomPaintNode::build(
            registration.clone(),
            payload,
            geometry,
            semantics,
            Some(self.authority),
        )
    }

    /// Instantiate one node using separate bounds, clip, and damage values.
    ///
    /// # Errors
    ///
    /// Returns an error when registration lookup or any node admission check
    /// fails.
    #[expect(
        clippy::too_many_arguments,
        reason = "separate geometry fields mirror the typed contract"
    )]
    pub fn node(
        &self,
        id: impl AsRef<str>,
        revision: Revision,
        payload: CustomPaintPayload,
        bounds: PaintRect,
        clip: Option<PaintRect>,
        damage: PaintRect,
        semantics: CustomPaintSemantics,
    ) -> Result<CustomPaintNode, CustomPaintError> {
        self.instantiate(
            id,
            revision,
            payload,
            CustomPaintGeometry::new(bounds, clip, damage),
            semantics,
        )
    }
}

impl Default for CustomPaintRegistry {
    fn default() -> Self {
        Self::new()
    }
}

fn validate_text(value: &str, label: &str) -> Result<(), CustomPaintError> {
    if value.is_empty() {
        return Err(CustomPaintError::invalid_semantics(format!("{label} must not be empty")));
    }
    if value.len() > MAX_CUSTOM_PAINT_TEXT_BYTES {
        return Err(CustomPaintError::limit(format!(
            "{label} exceeds maximum {MAX_CUSTOM_PAINT_TEXT_BYTES} bytes"
        )));
    }
    if value.chars().any(char::is_control) {
        return Err(CustomPaintError::invalid_semantics(format!(
            "{label} contains a control character"
        )));
    }
    Ok(())
}

fn validate_payload_text(value: &str, label: &str) -> Result<(), CustomPaintError> {
    if value.is_empty() {
        return Err(CustomPaintError::invalid_payload(format!("{label} must not be empty")));
    }
    if value.len() > MAX_CUSTOM_PAINT_TEXT_BYTES {
        return Err(CustomPaintError::limit(format!(
            "{label} exceeds maximum {MAX_CUSTOM_PAINT_TEXT_BYTES} bytes"
        )));
    }
    if value.chars().any(char::is_control) {
        return Err(CustomPaintError::invalid_payload(format!(
            "{label} contains a control character"
        )));
    }
    Ok(())
}

fn point_in_rect(point: PaintPoint, rect: PaintRect) -> bool {
    let right = i64::from(rect.x) + i64::from(rect.width);
    let bottom = i64::from(rect.y) + i64::from(rect.height);
    i64::from(rect.x) <= i64::from(point.x)
        && i64::from(point.x) <= right
        && i64::from(rect.y) <= i64::from(point.y)
        && i64::from(point.y) <= bottom
}

fn contains(outer: PaintRect, inner: PaintRect) -> bool {
    let outer_right = i64::from(outer.x) + i64::from(outer.width);
    let outer_bottom = i64::from(outer.y) + i64::from(outer.height);
    let inner_right = i64::from(inner.x) + i64::from(inner.width);
    let inner_bottom = i64::from(inner.y) + i64::from(inner.height);
    i64::from(outer.x) <= i64::from(inner.x)
        && i64::from(outer.y) <= i64::from(inner.y)
        && outer_right >= inner_right
        && outer_bottom >= inner_bottom
}

fn intersect(left: PaintRect, right: Option<PaintRect>) -> Option<PaintRect> {
    let Some(right) = right else { return Some(left) };
    let left_edge = i64::from(left.x) + i64::from(left.width);
    let right_edge = i64::from(right.x) + i64::from(right.width);
    let top_edge = i64::from(left.y) + i64::from(left.height);
    let bottom_edge = i64::from(right.y) + i64::from(right.height);
    let x = i64::from(left.x).max(i64::from(right.x));
    let y = i64::from(left.y).max(i64::from(right.y));
    let end_x = left_edge.min(right_edge);
    let end_y = top_edge.min(bottom_edge);
    if end_x <= x || end_y <= y {
        return None;
    }
    Some(PaintRect::new(
        i32::try_from(x).ok()?,
        i32::try_from(y).ok()?,
        u32::try_from(end_x - x).ok()?,
        u32::try_from(end_y - y).ok()?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn registration(fallback: CustomPaintFallback) -> CustomPaintRegistration {
        CustomPaintRegistration::new(
            "charts.sparkline",
            CURRENT_CUSTOM_PAINT_REVISION,
            CustomPaintPayloadKind::Path,
            fallback,
        )
        .expect("registration")
    }

    fn semantics() -> CustomPaintSemantics {
        CustomPaintSemantics::with_role(CustomPaintSemanticRole::Graphic, "sparkline")
            .expect("semantics")
    }

    fn geometry() -> CustomPaintGeometry {
        CustomPaintGeometry::from_bounds(PaintRect::new(0, 0, 8, 4))
    }

    fn payload() -> CustomPaintPayload {
        CustomPaintPayload::Path {
            commands: vec![
                CustomPaintPathCommand::MoveTo(PaintPoint::new(0, 2)),
                CustomPaintPathCommand::LineTo(PaintPoint::new(4, 0)),
            ],
            fill: PaintColor::rgb(1, 2, 3),
        }
    }

    #[test]
    fn aggregate_usage_overflow_is_rejected_without_wraparound() {
        let mut registry = CustomPaintRegistry::new();
        registry
            .register(registration(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
                PaintColor::rgb(1, 2, 3),
            ))))
            .expect("registration");
        let node = registry
            .instantiate(
                "charts.sparkline",
                CURRENT_CUSTOM_PAINT_REVISION,
                payload(),
                geometry(),
                semantics(),
            )
            .expect("node");
        let usage = CustomPaintUsage { payload_bytes: usize::MAX, ..CustomPaintUsage::default() };
        assert_eq!(
            usage.add_node(&node).expect_err("aggregate overflow").kind(),
            CustomPaintErrorKind::ArithmeticOverflow
        );
    }

    #[test]
    fn registry_requires_current_version_and_rejects_unknown_nodes() {
        let mut registry = CustomPaintRegistry::new();
        let future = CustomPaintRegistration::new(
            "future",
            Revision::new(0, 2),
            CustomPaintPayloadKind::Solid,
            CustomPaintFallback::unsupported(CustomPaintCapability::KittyGraphics),
        )
        .expect("descriptor can be built before admission");
        assert_eq!(
            registry.register(future).expect_err("future revision").kind(),
            CustomPaintErrorKind::IncompatibleRevision
        );

        let descriptor = registration(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
            PaintColor::rgb(1, 2, 3),
        )));
        let unregistered =
            CustomPaintNode::new(descriptor.clone(), payload(), geometry(), semantics())
                .expect("shape is locally valid");
        assert_eq!(
            unregistered.validate().expect_err("registry marker is required").kind(),
            CustomPaintErrorKind::UnknownRegistration
        );
        registry.register(descriptor).expect("registration");
        assert_eq!(
            registry
                .node(
                    "missing",
                    CURRENT_CUSTOM_PAINT_REVISION,
                    payload(),
                    PaintRect::new(0, 0, 8, 4),
                    None,
                    PaintRect::new(0, 0, 8, 4),
                    semantics(),
                )
                .expect_err("unknown identity")
                .kind(),
            CustomPaintErrorKind::UnknownRegistration
        );
    }

    #[test]
    fn geometry_damage_must_cover_clipped_output() {
        let error = CustomPaintGeometry::new(
            PaintRect::new(0, 0, 8, 4),
            Some(PaintRect::new(2, 1, 4, 2)),
            PaintRect::new(0, 0, 2, 1),
        )
        .validate()
        .expect_err("damage under-reports output");
        assert_eq!(error.kind(), CustomPaintErrorKind::InvalidDamage);
    }

    #[test]
    fn payload_schema_and_path_bounds_are_checked() {
        let error = CustomPaintPayload::Text { text: String::from("text") }
            .validate(CustomPaintPayloadKind::Path, PaintRect::new(0, 0, 8, 4))
            .expect_err("schema mismatch");
        assert_eq!(error.kind(), CustomPaintErrorKind::InvalidPayload);

        let error = CustomPaintPayload::Path {
            commands: vec![
                CustomPaintPathCommand::MoveTo(PaintPoint::new(0, 0)),
                CustomPaintPathCommand::LineTo(PaintPoint::new(9, 0)),
            ],
            fill: PaintColor::default(),
        }
        .validate(CustomPaintPayloadKind::Path, PaintRect::new(0, 0, 8, 4))
        .expect_err("path escapes bounds");
        assert_eq!(error.kind(), CustomPaintErrorKind::InvalidPayload);
    }
}
