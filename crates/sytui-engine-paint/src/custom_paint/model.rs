//! Custom paint model: ids, payloads, fallbacks, semantics, geometry, bounds and errors.

use std::{collections::BTreeMap, fmt, num::NonZeroU64};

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

/// Classification for custom paint admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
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
    pub(super) fn new(kind: CustomPaintErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    pub(super) fn invalid_payload(message: impl Into<String>) -> Self {
        Self::new(CustomPaintErrorKind::InvalidPayload, message)
    }

    pub(super) fn invalid_bounds(message: impl Into<String>) -> Self {
        Self::new(CustomPaintErrorKind::InvalidBounds, message)
    }

    pub(super) fn invalid_clip(message: impl Into<String>) -> Self {
        Self::new(CustomPaintErrorKind::InvalidClip, message)
    }

    pub(super) fn invalid_damage(message: impl Into<String>) -> Self {
        Self::new(CustomPaintErrorKind::InvalidDamage, message)
    }

    pub(super) fn invalid_semantics(message: impl Into<String>) -> Self {
        Self::new(CustomPaintErrorKind::InvalidSemantics, message)
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
        Self::new(CustomPaintErrorKind::LimitExceeded, message)
    }

    pub(super) fn overflow(message: impl Into<String>) -> Self {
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
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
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
    pub(super) owner: NonZeroU64,
    pub(super) generation: NonZeroU64,
}

impl fmt::Debug for CustomPaintAuthority {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("CustomPaintAuthority")
    }
}

/// Aggregate custom payload usage retained by one paint list.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct CustomPaintUsage {
    pub(super) payload_bytes: usize,
    pub(super) path_commands: usize,
    pub(super) text_bytes: usize,
    pub(super) semantic_bytes: usize,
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
}

/// Stable extension-owned identity.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct CustomPaintId(pub(super) String);

impl CustomPaintId {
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
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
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
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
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
    QuadTo {
        /// Control point of the curve.
        control: PaintPoint,
        /// End point of the curve.
        to: PaintPoint,
    },
    /// Add a cubic segment.
    CubicTo {
        /// First control point.
        control_a: PaintPoint,
        /// Second control point.
        control_b: PaintPoint,
        /// End point of the curve.
        to: PaintPoint,
    },
    /// Close the current subpath.
    Close,
}

/// Typed payload admitted by a custom paint registration.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CustomPaintPayload {
    /// Solid custom paint.  The node bounds declare its output extent.
    Solid {
        /// Fill color.
        color: PaintColor,
    },
    /// Text that a capable backend may render as part of the custom node.
    Text {
        /// Text content.
        text: String,
    },
    /// A bounded vector path and fill color.
    Path {
        /// Path commands in drawing order.
        commands: Vec<CustomPaintPathCommand>,
        /// Fill color of the closed path.
        fill: PaintColor,
    },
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
}

/// Portable cell fallback for one custom paint node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CustomPaintCellFallback {
    /// A solid cell-safe color approximation.
    Solid {
        /// Approximating color.
        color: PaintColor,
    },
    /// A semantic text approximation.  The existing Unicode/cell lowerer
    /// remains responsible for final grapheme admission.
    Text {
        /// Fallback text.
        text: String,
        /// Text foreground color.
        foreground: PaintColor,
        /// Cell background color.
        background: PaintColor,
    },
}

impl CustomPaintCellFallback {
    /// Construct a solid fallback.
    #[must_use]
    pub const fn solid(color: PaintColor) -> Self {
        Self::Solid { color }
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
    Unsupported {
        /// Capability whose absence omits the node.
        capability: CustomPaintCapability,
    },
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
    pub(super) role: CustomPaintSemanticRole,
    pub(super) label: String,
    pub(super) value: Option<String>,
    pub(super) description: Option<String>,
}

impl CustomPaintSemantics {
    /// Return the semantic role of the custom paint node.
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
}

/// A checked registration descriptor retained by each instantiated node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomPaintRegistration {
    pub(super) id: CustomPaintId,
    pub(super) revision: Revision,
    pub(super) payload: CustomPaintPayloadKind,
    pub(super) fallback: Option<CustomPaintFallback>,
}

impl CustomPaintRegistration {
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
}

/// One instantiated, immutable custom `PaintIR` node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomPaintNode {
    pub(super) registration: CustomPaintRegistration,
    pub(super) payload: CustomPaintPayload,
    pub(super) geometry: CustomPaintGeometry,
    pub(super) semantics: CustomPaintSemantics,
    pub(super) stacking: StackingMetadata,
    pub(super) authority: Option<CustomPaintAuthority>,
}

impl CustomPaintNode {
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
}

/// Bounded registry of extension-owned custom `PaintIR` registrations.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomPaintRegistry {
    pub(super) registrations: BTreeMap<CustomPaintId, CustomPaintRegistration>,
    pub(super) authority: CustomPaintAuthority,
}
