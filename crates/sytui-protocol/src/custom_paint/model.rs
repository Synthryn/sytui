//! Custom paint value model: payloads, fallbacks, semantics, bounds and the contract revision.

use alloc::vec::Vec;

use crate::{BoundedText, ClipRect, CodecError, ProtocolError, Revision};

/// Revision of the typed custom-paint declaration contract.
pub const CURRENT_CUSTOM_PAINT_REVISION: Revision = Revision::new(0, 1);
/// Maximum UTF-8 bytes in a custom-paint identity.
pub const MAX_CUSTOM_PAINT_ID_BYTES: u32 = 128;
/// Maximum UTF-8 bytes in one custom-paint text field.
pub const MAX_CUSTOM_PAINT_TEXT_BYTES: u32 = 4_096;
/// Maximum path commands in one custom-paint payload.
pub const MAX_CUSTOM_PAINT_PATH_COMMANDS: u32 = 4_096;
/// Maximum aggregate semantic metadata bytes.
pub const MAX_CUSTOM_PAINT_SEMANTIC_BYTES: u32 = 16_384;
/// Maximum geometry coordinate or extent admitted by this wire value.
pub const MAX_CUSTOM_PAINT_DIMENSION: u32 = 32_768;

/// Capability required by a custom-paint value without a cell fallback.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum CustomPaintCapability {
    /// Kitty Graphics Protocol support.
    KittyGraphics,
}

/// Custom-paint semantic role retained independently from visual output.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum CustomPaintSemanticRole {
    /// Generic graphic.
    Graphic,
    /// Textual custom visual.
    Text,
    /// Status or progress visual.
    Status,
    /// Image-like visual.
    Image,
}

/// RGBA color carried by a custom-paint value.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub struct CustomPaintColor {
    /// Red channel.
    pub red: u8,
    /// Green channel.
    pub green: u8,
    /// Blue channel.
    pub blue: u8,
    /// Alpha channel.
    pub alpha: u8,
}

/// Signed point in custom-paint coordinates.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct CustomPaintPoint {
    /// Horizontal coordinate.
    pub x: i32,
    /// Vertical coordinate.
    pub y: i32,
}

/// One bounded custom-paint path command.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CustomPaintPathCommand {
    /// Start a subpath.
    MoveTo(CustomPaintPoint),
    /// Straight segment.
    LineTo(CustomPaintPoint),
    /// Quadratic curve.
    QuadTo {
        /// The control point.
        control: CustomPaintPoint,
        /// The end point.
        to: CustomPaintPoint,
    },
    /// Cubic curve.
    CubicTo {
        /// The first control point.
        control_a: CustomPaintPoint,
        /// The second control point.
        control_b: CustomPaintPoint,
        /// The end point.
        to: CustomPaintPoint,
    },
    /// Close the subpath.
    Close,
}

/// Typed payload schema discriminator.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum CustomPaintPayloadKind {
    /// A single-color fill.
    Solid,
    /// A text run.
    Text,
    /// A filled path.
    Path,
}

/// Typed custom-paint payload.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CustomPaintPayload {
    /// A single-color fill.
    Solid {
        /// The fill color.
        color: CustomPaintColor,
    },
    /// A text run.
    Text {
        /// Text to draw.
        text: BoundedText,
    },
    /// A filled path.
    Path {
        /// The path commands.
        commands: Vec<CustomPaintPathCommand>,
        /// The fill color.
        fill: CustomPaintColor,
    },
}

/// Cell-safe fallback retained with a custom-paint value.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CustomPaintCellFallback {
    /// A single-color cell fill.
    Solid {
        /// The fill color.
        color: CustomPaintColor,
    },
    /// A text run drawn in cells.
    Text {
        /// Text to draw in cells.
        text: BoundedText,
        /// Text color.
        foreground: CustomPaintColor,
        /// Cell background.
        background: CustomPaintColor,
    },
}

/// Explicit custom-paint output policy.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CustomPaintFallback {
    /// Draw this cell fallback where custom paint is unavailable.
    Cell(CustomPaintCellFallback),
    /// Show nothing and report the missing capability.
    Unsupported {
        /// The capability the fallback needs.
        capability: CustomPaintCapability,
    },
}

/// Semantic metadata retained independently from custom pixels.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomPaintSemantics {
    /// The semantic role.
    pub role: CustomPaintSemanticRole,
    /// The accessible label.
    pub label: BoundedText,
    /// The current value, if any.
    pub value: Option<BoundedText>,
    /// A longer description, if any.
    pub description: Option<BoundedText>,
}

/// Complete typed custom-paint declaration attached to one retained handle.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomPaintNodeValue {
    /// Registry/extension identity.
    pub id: BoundedText,
    /// Custom-paint contract revision.
    pub revision: Revision,
    /// Typed visual payload.
    pub payload: CustomPaintPayload,
    /// Output bounds in renderer-neutral coordinates.
    pub bounds: ClipRect,
    /// Optional local clip.
    pub clip: Option<ClipRect>,
    /// Damage that contains the visible output.
    pub damage: ClipRect,
    /// Semantic metadata.
    pub semantics: CustomPaintSemantics,
    /// Cell fallback or an explicit capability requirement.
    pub fallback: Option<CustomPaintFallback>,
}

impl CustomPaintCapability {
    /// Return the stable wire discriminator.
    #[must_use]
    pub const fn tag(self) -> u8 {
        match self {
            Self::KittyGraphics => 0,
        }
    }

    /// Decode a capability discriminator.
    ///
    /// # Errors
    ///
    /// Returns an error when `tag` is not a known capability.
    pub fn from_tag(tag: u8) -> Result<Self, ProtocolError> {
        match tag {
            0 => Ok(Self::KittyGraphics),
            _ => Err(CodecError::InvalidOperation { tag }.into()),
        }
    }
}

impl CustomPaintSemanticRole {
    /// Return the stable wire discriminator.
    #[must_use]
    pub const fn tag(self) -> u8 {
        match self {
            Self::Graphic => 0,
            Self::Text => 1,
            Self::Status => 2,
            Self::Image => 3,
        }
    }

    /// Decode a semantic-role discriminator.
    ///
    /// # Errors
    ///
    /// Returns an error when `tag` is not a known semantic role.
    pub fn from_tag(tag: u8) -> Result<Self, ProtocolError> {
        match tag {
            0 => Ok(Self::Graphic),
            1 => Ok(Self::Text),
            2 => Ok(Self::Status),
            3 => Ok(Self::Image),
            _ => Err(CodecError::InvalidOperation { tag }.into()),
        }
    }
}

impl CustomPaintColor {
    /// Construct an opaque RGB color.
    #[must_use]
    pub const fn rgb(red: u8, green: u8, blue: u8) -> Self {
        Self { red, green, blue, alpha: u8::MAX }
    }

    /// Construct an RGBA color.
    #[must_use]
    pub const fn rgba(red: u8, green: u8, blue: u8, alpha: u8) -> Self {
        Self { red, green, blue, alpha }
    }
}

impl CustomPaintPoint {
    /// Construct a signed point.
    #[must_use]
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

impl CustomPaintPayloadKind {
    /// All payload schemas in deterministic order.
    pub const ALL: [Self; 3] = [Self::Solid, Self::Text, Self::Path];

    /// Return the stable wire discriminator.
    #[must_use]
    pub const fn tag(self) -> u8 {
        match self {
            Self::Solid => 0,
            Self::Text => 1,
            Self::Path => 2,
        }
    }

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

impl CustomPaintPayload {
    /// Return the payload schema discriminator.
    #[must_use]
    pub const fn kind(&self) -> CustomPaintPayloadKind {
        match self {
            Self::Solid { .. } => CustomPaintPayloadKind::Solid,
            Self::Text { .. } => CustomPaintPayloadKind::Text,
            Self::Path { .. } => CustomPaintPayloadKind::Path,
        }
    }

    /// Return the payload discriminator.
    #[must_use]
    pub const fn tag(&self) -> u8 {
        match self {
            Self::Solid { .. } => 0,
            Self::Text { .. } => 1,
            Self::Path { .. } => 2,
        }
    }

    /// Return the payload's text bytes.
    #[must_use]
    pub fn text_bytes(&self) -> usize {
        match self {
            Self::Text { text } => text.len(),
            Self::Solid { .. } | Self::Path { .. } => 0,
        }
    }
}

impl CustomPaintCellFallback {
    fn text_bytes(&self) -> usize {
        match self {
            Self::Solid { .. } => 0,
            Self::Text { text, .. } => text.len(),
        }
    }
}

impl CustomPaintFallback {
    fn text_bytes(&self) -> usize {
        match self {
            Self::Cell(value) => value.text_bytes(),
            Self::Unsupported { .. } => 0,
        }
    }
}

impl CustomPaintSemantics {
    /// Construct graphic semantics with a required label.
    ///
    /// # Errors
    ///
    /// Returns an error when `label` is empty, malformed, or oversized.
    pub fn new(label: BoundedText) -> Result<Self, ProtocolError> {
        Self::with_role(CustomPaintSemanticRole::Graphic, label)
    }

    /// Construct semantics with an explicit role.
    ///
    /// # Errors
    ///
    /// Returns an error when `label` is empty, malformed, or oversized.
    pub fn with_role(
        role: CustomPaintSemanticRole,
        label: BoundedText,
    ) -> Result<Self, ProtocolError> {
        let semantics = Self { role, label, value: None, description: None };
        semantics.validate()?;
        Ok(semantics)
    }

    /// Set an optional semantic value.
    ///
    /// # Errors
    ///
    /// Returns an error when the value is malformed or exceeds the aggregate bound.
    pub fn with_value(mut self, value: BoundedText) -> Result<Self, ProtocolError> {
        self.value = Some(value);
        self.validate()?;
        Ok(self)
    }

    /// Set an optional semantic description.
    ///
    /// # Errors
    ///
    /// Returns an error when the description is malformed or exceeds the aggregate bound.
    pub fn with_description(mut self, description: BoundedText) -> Result<Self, ProtocolError> {
        self.description = Some(description);
        self.validate()?;
        Ok(self)
    }

    fn text_bytes(&self) -> usize {
        self.label.len()
            + self.value.as_ref().map_or(0, BoundedText::len)
            + self.description.as_ref().map_or(0, BoundedText::len)
    }
}

impl CustomPaintNodeValue {
    /// Construct a value without bypassing validation.
    ///
    /// # Errors
    ///
    /// Returns an error when any value field violates the custom-paint contract.
    #[expect(
        clippy::too_many_arguments,
        reason = "The constructor mirrors the complete wire-level custom-paint record."
    )]
    pub fn new(
        id: BoundedText,
        revision: Revision,
        payload: CustomPaintPayload,
        bounds: ClipRect,
        clip: Option<ClipRect>,
        damage: ClipRect,
        semantics: CustomPaintSemantics,
        fallback: Option<CustomPaintFallback>,
    ) -> Result<Self, ProtocolError> {
        let value = Self { id, revision, payload, bounds, clip, damage, semantics, fallback };
        value.validate()?;
        Ok(value)
    }

    /// Return all text bytes retained by this value.
    pub fn text_bytes(&self) -> usize {
        self.id.len()
            + self.payload.text_bytes()
            + self.semantics.text_bytes()
            + self.fallback.as_ref().map_or(0, CustomPaintFallback::text_bytes)
    }
}
