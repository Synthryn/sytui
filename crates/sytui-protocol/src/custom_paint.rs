//! Bounded `CustomPaint` values carried by retained-scene mutations.

use alloc::vec::Vec;

use crate::{
    BoundedText, ClipRect, CodecError, LimitError, LimitKind, MUTATION_TAG_SET_CUSTOM_PAINT,
    ProtocolError, Revision,
};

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

const CUSTOM_PAINT_COLOR_BYTES: usize = 4;
const CUSTOM_PAINT_RECT_BYTES: usize = 16;
const CUSTOM_PAINT_POINT_BYTES: usize = 8;

/// Capability required by a custom-paint value without a cell fallback.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum CustomPaintCapability {
    /// Kitty Graphics Protocol support.
    KittyGraphics,
}

impl CustomPaintCapability {
    /// Return the stable wire discriminator.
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

impl CustomPaintSemanticRole {
    /// Return the stable wire discriminator.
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

/// RGBA color carried by a custom-paint value.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub struct CustomPaintColor {
    pub red: u8,
    pub green: u8,
    pub blue: u8,
    pub alpha: u8,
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

/// Signed point in custom-paint coordinates.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct CustomPaintPoint {
    pub x: i32,
    pub y: i32,
}

impl CustomPaintPoint {
    /// Construct a signed point.
    #[must_use]
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// One bounded custom-paint path command.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CustomPaintPathCommand {
    MoveTo(CustomPaintPoint),
    LineTo(CustomPaintPoint),
    QuadTo { control: CustomPaintPoint, to: CustomPaintPoint },
    CubicTo { control_a: CustomPaintPoint, control_b: CustomPaintPoint, to: CustomPaintPoint },
    Close,
}

/// Typed payload schema discriminator.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum CustomPaintPayloadKind {
    Solid,
    Text,
    Path,
}

impl CustomPaintPayloadKind {
    /// All payload schemas in deterministic order.
    pub const ALL: [Self; 3] = [Self::Solid, Self::Text, Self::Path];

    /// Return the stable wire discriminator.
    pub const fn tag(self) -> u8 {
        match self {
            Self::Solid => 0,
            Self::Text => 1,
            Self::Path => 2,
        }
    }

    /// Return the stable schema spelling.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Solid => "solid",
            Self::Text => "text",
            Self::Path => "path",
        }
    }
}

/// Typed custom-paint payload.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CustomPaintPayload {
    Solid { color: CustomPaintColor },
    Text { text: BoundedText },
    Path { commands: Vec<CustomPaintPathCommand>, fill: CustomPaintColor },
}

impl CustomPaintPayload {
    /// Return the payload schema discriminator.
    pub const fn kind(&self) -> CustomPaintPayloadKind {
        match self {
            Self::Solid { .. } => CustomPaintPayloadKind::Solid,
            Self::Text { .. } => CustomPaintPayloadKind::Text,
            Self::Path { .. } => CustomPaintPayloadKind::Path,
        }
    }

    /// Return the payload discriminator.
    pub const fn tag(&self) -> u8 {
        match self {
            Self::Solid { .. } => 0,
            Self::Text { .. } => 1,
            Self::Path { .. } => 2,
        }
    }

    /// Return the payload's text bytes.
    pub fn text_bytes(&self) -> usize {
        match self {
            Self::Text { text } => text.len(),
            Self::Solid { .. } | Self::Path { .. } => 0,
        }
    }

    /// Validate payload shape, text bounds, and path geometry.
    ///
    /// # Errors
    ///
    /// Returns an error when the payload is malformed or exceeds a bound.
    pub fn validate(&self, bounds: ClipRect) -> Result<(), ProtocolError> {
        validate_rect(bounds)?;
        match self {
            Self::Solid { .. } => Ok(()),
            Self::Text { text } => validate_text(text, false),
            Self::Path { commands, .. } => {
                if commands.is_empty() {
                    return Err(CodecError::InvalidOperation {
                        tag: MUTATION_TAG_SET_CUSTOM_PAINT,
                    }
                    .into());
                }
                if commands.len() > usize_from_u32(MAX_CUSTOM_PAINT_PATH_COMMANDS)? {
                    return Err(LimitError::Exceeded {
                        kind: LimitKind::Records,
                        actual: u64::try_from(commands.len()).unwrap_or(u64::MAX),
                        maximum: u64::from(MAX_CUSTOM_PAINT_PATH_COMMANDS),
                    }
                    .into());
                }
                let mut has_segment = false;
                let mut has_cursor = false;
                for command in commands {
                    let points: &[CustomPaintPoint] = match command {
                        CustomPaintPathCommand::MoveTo(point)
                        | CustomPaintPathCommand::LineTo(point) => core::slice::from_ref(point),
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
                        return Err(CodecError::InvalidOperation {
                            tag: MUTATION_TAG_SET_CUSTOM_PAINT,
                        }
                        .into());
                    }
                    if matches!(command, CustomPaintPathCommand::Close) && !has_cursor {
                        return Err(CodecError::InvalidOperation {
                            tag: MUTATION_TAG_SET_CUSTOM_PAINT,
                        }
                        .into());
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
                    for point in points {
                        validate_coordinate(i64::from(point.x))?;
                        validate_coordinate(i64::from(point.y))?;
                    }
                    if points.iter().any(|point| !point_in_rect(*point, bounds)) {
                        return Err(CodecError::InvalidOperation {
                            tag: MUTATION_TAG_SET_CUSTOM_PAINT,
                        }
                        .into());
                    }
                }
                if !has_segment {
                    return Err(CodecError::InvalidOperation {
                        tag: MUTATION_TAG_SET_CUSTOM_PAINT,
                    }
                    .into());
                }
                Ok(())
            }
        }
    }

    fn encoded_size(&self) -> Result<usize, ProtocolError> {
        let size = match self {
            Self::Solid { .. } => 1 + CUSTOM_PAINT_COLOR_BYTES,
            Self::Text { text } => 1 + text_size(text),
            Self::Path { commands, .. } => {
                let mut size = 1 + 4 + CUSTOM_PAINT_COLOR_BYTES;
                for command in commands {
                    size = size
                        .checked_add(path_command_size(*command))
                        .ok_or(CodecError::LengthOverflow)?;
                }
                size
            }
        };
        Ok(size)
    }
}

/// Cell-safe fallback retained with a custom-paint value.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CustomPaintCellFallback {
    Solid { color: CustomPaintColor },
    Text { text: BoundedText, foreground: CustomPaintColor, background: CustomPaintColor },
}

impl CustomPaintCellFallback {
    fn validate(&self) -> Result<(), ProtocolError> {
        match self {
            Self::Solid { .. } => Ok(()),
            Self::Text { text, .. } => validate_text(text, false),
        }
    }

    fn text_bytes(&self) -> usize {
        match self {
            Self::Solid { .. } => 0,
            Self::Text { text, .. } => text.len(),
        }
    }

    fn encoded_size(&self) -> usize {
        match self {
            Self::Solid { .. } => 1 + CUSTOM_PAINT_COLOR_BYTES,
            Self::Text { text, .. } => 1 + text_size(text) + 2 * CUSTOM_PAINT_COLOR_BYTES,
        }
    }
}

/// Explicit custom-paint output policy.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CustomPaintFallback {
    Cell(CustomPaintCellFallback),
    Unsupported { capability: CustomPaintCapability },
}

impl CustomPaintFallback {
    fn validate(&self) -> Result<(), ProtocolError> {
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

    fn encoded_size(&self) -> usize {
        1 + match self {
            Self::Cell(value) => value.encoded_size(),
            Self::Unsupported { .. } => 1,
        }
    }
}

/// Semantic metadata retained independently from custom pixels.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomPaintSemantics {
    pub role: CustomPaintSemanticRole,
    pub label: BoundedText,
    pub value: Option<BoundedText>,
    pub description: Option<BoundedText>,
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

    /// Validate semantic fields and their aggregate byte bound.
    ///
    /// # Errors
    ///
    /// Returns an error when a field is empty, malformed, or oversized.
    pub fn validate(&self) -> Result<(), ProtocolError> {
        validate_text(&self.label, false)?;
        if let Some(value) = &self.value {
            validate_text(value, false)?;
        }
        if let Some(description) = &self.description {
            validate_text(description, false)?;
        }
        let bytes = self
            .label
            .len()
            .checked_add(self.value.as_ref().map_or(0, BoundedText::len))
            .and_then(|bytes| {
                bytes.checked_add(self.description.as_ref().map_or(0, BoundedText::len))
            })
            .ok_or(CodecError::LengthOverflow)?;
        if bytes > usize_from_u32(MAX_CUSTOM_PAINT_SEMANTIC_BYTES)? {
            return Err(LimitError::Exceeded {
                kind: LimitKind::TextBytes,
                actual: u64::try_from(bytes).unwrap_or(u64::MAX),
                maximum: u64::from(MAX_CUSTOM_PAINT_SEMANTIC_BYTES),
            }
            .into());
        }
        Ok(())
    }

    fn text_bytes(&self) -> usize {
        self.label.len()
            + self.value.as_ref().map_or(0, BoundedText::len)
            + self.description.as_ref().map_or(0, BoundedText::len)
    }

    fn encoded_size(&self) -> usize {
        1 + text_size(&self.label)
            + option_text_size(self.value.as_ref())
            + option_text_size(self.description.as_ref())
    }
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

/// Compatibility spelling for a custom-paint mutation value.
pub type CustomPaintValue = CustomPaintNodeValue;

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

    /// Validate identity, revision, payload, geometry, semantics, and fallback.
    ///
    /// # Errors
    ///
    /// Returns an error when any field is malformed, incompatible, or out of bounds.
    pub fn validate(&self) -> Result<(), ProtocolError> {
        if self.id.is_empty() {
            return Err(crate::ValueError::Empty { kind: crate::ValueKind::Text }.into());
        }
        if self.id.len() > usize_from_u32(MAX_CUSTOM_PAINT_ID_BYTES)? {
            return Err(LimitError::Exceeded {
                kind: LimitKind::Bytes,
                actual: u64::try_from(self.id.len()).unwrap_or(u64::MAX),
                maximum: u64::from(MAX_CUSTOM_PAINT_ID_BYTES),
            }
            .into());
        }
        if !self.id.as_bytes().iter().all(|byte| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_' | b':' | b'/')
        }) {
            return Err(CodecError::InvalidOperation { tag: MUTATION_TAG_SET_CUSTOM_PAINT }.into());
        }
        CURRENT_CUSTOM_PAINT_REVISION.require_compatible(self.revision)?;
        validate_rect(self.bounds)?;
        if let Some(clip) = self.clip {
            validate_rect(clip)?;
        }
        validate_rect(self.damage)?;
        self.payload.validate(self.bounds)?;
        self.semantics.validate()?;
        let visible = self.clip.map_or(Some(self.bounds), |clip| self.bounds.intersect(clip));
        if let Some(visible) = visible {
            if !contains(self.damage, visible) {
                return Err(
                    CodecError::InvalidOperation { tag: MUTATION_TAG_SET_CUSTOM_PAINT }.into()
                );
            }
        }
        let Some(fallback) = &self.fallback else {
            return Err(CodecError::InvalidOperation { tag: MUTATION_TAG_SET_CUSTOM_PAINT }.into());
        };
        fallback.validate()?;
        Ok(())
    }

    /// Return all text bytes retained by this value.
    pub fn text_bytes(&self) -> usize {
        self.id.len()
            + self.payload.text_bytes()
            + self.semantics.text_bytes()
            + self.fallback.as_ref().map_or(0, CustomPaintFallback::text_bytes)
    }

    /// Return the encoded value size excluding the operation tag and target handle.
    ///
    /// # Errors
    ///
    /// Returns an error when this value fails validation or size arithmetic overflows.
    pub fn encoded_size(&self) -> Result<usize, ProtocolError> {
        self.validate()?;
        let size = text_size(&self.id)
            .checked_add(4)
            .and_then(|size| size.checked_add(self.payload.encoded_size().ok()?))
            .and_then(|size| size.checked_add(CUSTOM_PAINT_RECT_BYTES))
            .and_then(|size| size.checked_add(option_rect_size(self.clip)))
            .and_then(|size| size.checked_add(CUSTOM_PAINT_RECT_BYTES))
            .and_then(|size| size.checked_add(self.semantics.encoded_size()))
            .and_then(|size| {
                size.checked_add(
                    self.fallback.as_ref().map_or(1, CustomPaintFallback::encoded_size),
                )
            })
            .ok_or(CodecError::LengthOverflow)?;
        Ok(size)
    }
}

fn validate_text(text: &BoundedText, allow_empty: bool) -> Result<(), ProtocolError> {
    if !allow_empty && text.is_empty() {
        return Err(crate::ValueError::Empty { kind: crate::ValueKind::Text }.into());
    }
    if text.len() > usize_from_u32(MAX_CUSTOM_PAINT_TEXT_BYTES)? {
        return Err(LimitError::Exceeded {
            kind: LimitKind::TextBytes,
            actual: u64::try_from(text.len()).unwrap_or(u64::MAX),
            maximum: u64::from(MAX_CUSTOM_PAINT_TEXT_BYTES),
        }
        .into());
    }
    if text.as_str().chars().any(char::is_control) {
        return Err(CodecError::InvalidOperation { tag: MUTATION_TAG_SET_CUSTOM_PAINT }.into());
    }
    Ok(())
}

fn validate_rect(rect: ClipRect) -> Result<(), ProtocolError> {
    rect.validate().map_err(|_| {
        ProtocolError::from(CodecError::InvalidOperation { tag: MUTATION_TAG_SET_CUSTOM_PAINT })
    })?;
    validate_coordinate(i64::from(rect.x))?;
    validate_coordinate(i64::from(rect.y))?;
    validate_coordinate(i64::from(rect.width))?;
    validate_coordinate(i64::from(rect.height))?;
    if let Some(right) = rect.right() {
        validate_coordinate(right)?;
    }
    if let Some(bottom) = rect.bottom() {
        validate_coordinate(bottom)?;
    }
    Ok(())
}

fn validate_coordinate(value: i64) -> Result<(), ProtocolError> {
    let maximum = i64::from(MAX_CUSTOM_PAINT_DIMENSION);
    if !(-maximum..=maximum).contains(&value) {
        return Err(crate::ValueError::OutOfRange {
            kind: crate::ValueKind::Coordinate,
            actual: value,
        }
        .into());
    }
    Ok(())
}

fn point_in_rect(point: CustomPaintPoint, rect: ClipRect) -> bool {
    let right = i64::from(rect.x) + i64::from(rect.width);
    let bottom = i64::from(rect.y) + i64::from(rect.height);
    i64::from(rect.x) <= i64::from(point.x)
        && i64::from(point.x) <= right
        && i64::from(rect.y) <= i64::from(point.y)
        && i64::from(point.y) <= bottom
}

fn contains(outer: ClipRect, inner: ClipRect) -> bool {
    let Some(outer_right) = outer.right() else { return false };
    let Some(outer_bottom) = outer.bottom() else { return false };
    let Some(inner_right) = inner.right() else { return false };
    let Some(inner_bottom) = inner.bottom() else { return false };
    i64::from(outer.x) <= i64::from(inner.x)
        && i64::from(outer.y) <= i64::from(inner.y)
        && outer_right >= inner_right
        && outer_bottom >= inner_bottom
}

fn usize_from_u32(value: u32) -> Result<usize, ProtocolError> {
    usize::try_from(value).map_err(|_| CodecError::LengthOverflow.into())
}

fn text_size(value: &BoundedText) -> usize {
    4 + value.len()
}

fn option_text_size(value: Option<&BoundedText>) -> usize {
    1 + value.map_or(0, text_size)
}

fn option_rect_size(value: Option<ClipRect>) -> usize {
    1 + value.map_or(0, |_| CUSTOM_PAINT_RECT_BYTES)
}

fn path_command_size(command: CustomPaintPathCommand) -> usize {
    1 + match command {
        CustomPaintPathCommand::MoveTo(_) | CustomPaintPathCommand::LineTo(_) => {
            CUSTOM_PAINT_POINT_BYTES
        }
        CustomPaintPathCommand::QuadTo { .. } => 2 * CUSTOM_PAINT_POINT_BYTES,
        CustomPaintPathCommand::CubicTo { .. } => 3 * CUSTOM_PAINT_POINT_BYTES,
        CustomPaintPathCommand::Close => 0,
    }
}

// The wire helpers below stay private to the protocol crate. MutationBatch
// owns operation framing; this module owns the bounded value payload.
pub(crate) fn encode_value(
    bytes: &mut Vec<u8>,
    value: &CustomPaintNodeValue,
) -> Result<(), ProtocolError> {
    value.validate()?;
    put_text(bytes, &value.id)?;
    put_u16(bytes, value.revision.major());
    put_u16(bytes, value.revision.minor());
    encode_payload(bytes, &value.payload)?;
    put_rect(bytes, value.bounds);
    put_option_rect(bytes, value.clip);
    put_rect(bytes, value.damage);
    put_semantics(bytes, &value.semantics)?;
    put_option_fallback(bytes, value.fallback.as_ref())?;
    Ok(())
}

pub(crate) fn decode_value(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<CustomPaintNodeValue, ProtocolError> {
    let value = CustomPaintNodeValue {
        id: read_text(bytes, cursor, maximum_text_bytes.min(MAX_CUSTOM_PAINT_ID_BYTES))?,
        revision: Revision::new(read_u16(bytes, cursor)?, read_u16(bytes, cursor)?),
        payload: decode_payload(bytes, cursor, maximum_text_bytes)?,
        bounds: read_rect(bytes, cursor)?,
        clip: read_option_rect(bytes, cursor)?,
        damage: read_rect(bytes, cursor)?,
        semantics: read_semantics(bytes, cursor, maximum_text_bytes)?,
        fallback: read_option_fallback(bytes, cursor, maximum_text_bytes)?,
    };
    value.validate()?;
    Ok(value)
}

pub(crate) fn scan_value(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<usize, ProtocolError> {
    let text_limit = maximum_text_bytes.min(MAX_CUSTOM_PAINT_TEXT_BYTES);
    let mut text_bytes = scan_text(bytes, cursor, text_limit)?;
    read_u16(bytes, cursor)?;
    read_u16(bytes, cursor)?;
    text_bytes = text_bytes
        .checked_add(scan_payload(bytes, cursor, text_limit)?)
        .ok_or(CodecError::LengthOverflow)?;
    scan_rect(bytes, cursor)?;
    scan_option_rect(bytes, cursor)?;
    scan_rect(bytes, cursor)?;
    text_bytes = text_bytes
        .checked_add(scan_semantics(bytes, cursor, text_limit)?)
        .ok_or(CodecError::LengthOverflow)?;
    text_bytes = text_bytes
        .checked_add(scan_option_fallback(bytes, cursor, text_limit)?)
        .ok_or(CodecError::LengthOverflow)?;
    if text_bytes > usize_from_u32(maximum_text_bytes)? {
        return Err(LimitError::Exceeded {
            kind: LimitKind::TextBytes,
            actual: u64::try_from(text_bytes).unwrap_or(u64::MAX),
            maximum: u64::from(maximum_text_bytes),
        }
        .into());
    }
    Ok(text_bytes)
}

fn encode_payload(bytes: &mut Vec<u8>, payload: &CustomPaintPayload) -> Result<(), ProtocolError> {
    bytes.push(payload.tag());
    match payload {
        CustomPaintPayload::Solid { color } => put_color(bytes, *color),
        CustomPaintPayload::Text { text } => put_text(bytes, text)?,
        CustomPaintPayload::Path { commands, fill } => {
            put_u32(bytes, u32::try_from(commands.len()).map_err(|_| CodecError::LengthOverflow)?);
            for command in commands {
                put_path_command(bytes, *command);
            }
            put_color(bytes, *fill);
        }
    }
    Ok(())
}

fn decode_payload(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<CustomPaintPayload, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(CustomPaintPayload::Solid { color: read_color(bytes, cursor)? }),
        1 => Ok(CustomPaintPayload::Text {
            text: read_text(bytes, cursor, maximum_text_bytes.min(MAX_CUSTOM_PAINT_TEXT_BYTES))?,
        }),
        2 => {
            let count = read_u32(bytes, cursor)?;
            if count > MAX_CUSTOM_PAINT_PATH_COMMANDS {
                return Err(LimitError::Exceeded {
                    kind: LimitKind::Records,
                    actual: u64::from(count),
                    maximum: u64::from(MAX_CUSTOM_PAINT_PATH_COMMANDS),
                }
                .into());
            }
            let mut commands = Vec::with_capacity(usize_from_u32(count)?);
            for _ in 0..count {
                commands.push(read_path_command(bytes, cursor)?);
            }
            Ok(CustomPaintPayload::Path { commands, fill: read_color(bytes, cursor)? })
        }
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn scan_payload(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<usize, ProtocolError> {
    let tag = take(bytes, cursor, 1)?[0];
    match tag {
        0 => {
            take(bytes, cursor, CUSTOM_PAINT_COLOR_BYTES)?;
            Ok(0)
        }
        1 => scan_text(bytes, cursor, maximum_text_bytes),
        2 => {
            let count = read_u32(bytes, cursor)?;
            if count > MAX_CUSTOM_PAINT_PATH_COMMANDS {
                return Err(LimitError::Exceeded {
                    kind: LimitKind::Records,
                    actual: u64::from(count),
                    maximum: u64::from(MAX_CUSTOM_PAINT_PATH_COMMANDS),
                }
                .into());
            }
            for _ in 0..count {
                scan_path_command(bytes, cursor)?;
            }
            take(bytes, cursor, CUSTOM_PAINT_COLOR_BYTES)?;
            Ok(0)
        }
        _ => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn put_path_command(bytes: &mut Vec<u8>, command: CustomPaintPathCommand) {
    match command {
        CustomPaintPathCommand::MoveTo(point) => {
            bytes.push(0);
            put_point(bytes, point);
        }
        CustomPaintPathCommand::LineTo(point) => {
            bytes.push(1);
            put_point(bytes, point);
        }
        CustomPaintPathCommand::QuadTo { control, to } => {
            bytes.push(2);
            put_point(bytes, control);
            put_point(bytes, to);
        }
        CustomPaintPathCommand::CubicTo { control_a, control_b, to } => {
            bytes.push(3);
            put_point(bytes, control_a);
            put_point(bytes, control_b);
            put_point(bytes, to);
        }
        CustomPaintPathCommand::Close => bytes.push(4),
    }
}

fn read_path_command(
    bytes: &[u8],
    cursor: &mut usize,
) -> Result<CustomPaintPathCommand, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(CustomPaintPathCommand::MoveTo(read_point(bytes, cursor)?)),
        1 => Ok(CustomPaintPathCommand::LineTo(read_point(bytes, cursor)?)),
        2 => Ok(CustomPaintPathCommand::QuadTo {
            control: read_point(bytes, cursor)?,
            to: read_point(bytes, cursor)?,
        }),
        3 => Ok(CustomPaintPathCommand::CubicTo {
            control_a: read_point(bytes, cursor)?,
            control_b: read_point(bytes, cursor)?,
            to: read_point(bytes, cursor)?,
        }),
        4 => Ok(CustomPaintPathCommand::Close),
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn scan_path_command(bytes: &[u8], cursor: &mut usize) -> Result<(), ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 | 1 => {
            take(bytes, cursor, CUSTOM_PAINT_POINT_BYTES)?;
        }
        2 => {
            take(bytes, cursor, 2 * CUSTOM_PAINT_POINT_BYTES)?;
        }
        3 => {
            take(bytes, cursor, 3 * CUSTOM_PAINT_POINT_BYTES)?;
        }
        4 => {}
        tag => return Err(CodecError::InvalidOperation { tag }.into()),
    }
    Ok(())
}

fn put_semantics(
    bytes: &mut Vec<u8>,
    semantics: &CustomPaintSemantics,
) -> Result<(), ProtocolError> {
    semantics.validate()?;
    bytes.push(semantics.role.tag());
    put_text(bytes, &semantics.label)?;
    put_option_text(bytes, semantics.value.as_ref())?;
    put_option_text(bytes, semantics.description.as_ref())?;
    Ok(())
}

fn read_semantics(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<CustomPaintSemantics, ProtocolError> {
    Ok(CustomPaintSemantics {
        role: CustomPaintSemanticRole::from_tag(take(bytes, cursor, 1)?[0])?,
        label: read_text(bytes, cursor, maximum_text_bytes.min(MAX_CUSTOM_PAINT_TEXT_BYTES))?,
        value: read_option_text(
            bytes,
            cursor,
            maximum_text_bytes.min(MAX_CUSTOM_PAINT_TEXT_BYTES),
        )?,
        description: read_option_text(
            bytes,
            cursor,
            maximum_text_bytes.min(MAX_CUSTOM_PAINT_TEXT_BYTES),
        )?,
    })
}

fn scan_semantics(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<usize, ProtocolError> {
    take(bytes, cursor, 1)?;
    let mut size = scan_text(bytes, cursor, maximum_text_bytes)?;
    size = size
        .checked_add(scan_option_text(bytes, cursor, maximum_text_bytes)?)
        .ok_or(CodecError::LengthOverflow)?;
    size = size
        .checked_add(scan_option_text(bytes, cursor, maximum_text_bytes)?)
        .ok_or(CodecError::LengthOverflow)?;
    Ok(size)
}

fn put_option_fallback(
    bytes: &mut Vec<u8>,
    fallback: Option<&CustomPaintFallback>,
) -> Result<(), ProtocolError> {
    match fallback {
        None => bytes.push(0),
        Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Solid { color })) => {
            bytes.extend_from_slice(&[1, 0]);
            put_color(bytes, *color);
        }
        Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Text {
            text,
            foreground,
            background,
        })) => {
            bytes.extend_from_slice(&[1, 1]);
            put_text(bytes, text)?;
            put_color(bytes, *foreground);
            put_color(bytes, *background);
        }
        Some(CustomPaintFallback::Unsupported { capability }) => {
            bytes.extend_from_slice(&[2, capability.tag()]);
        }
    }
    Ok(())
}

fn read_option_fallback(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<Option<CustomPaintFallback>, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(None),
        1 => match take(bytes, cursor, 1)?[0] {
            0 => Ok(Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Solid {
                color: read_color(bytes, cursor)?,
            }))),
            1 => Ok(Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Text {
                text: read_text(
                    bytes,
                    cursor,
                    maximum_text_bytes.min(MAX_CUSTOM_PAINT_TEXT_BYTES),
                )?,
                foreground: read_color(bytes, cursor)?,
                background: read_color(bytes, cursor)?,
            }))),
            tag => Err(CodecError::InvalidOperation { tag }.into()),
        },
        2 => Ok(Some(CustomPaintFallback::Unsupported {
            capability: CustomPaintCapability::from_tag(take(bytes, cursor, 1)?[0])?,
        })),
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn scan_option_fallback(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<usize, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(0),
        1 => match take(bytes, cursor, 1)?[0] {
            0 => {
                take(bytes, cursor, CUSTOM_PAINT_COLOR_BYTES)?;
                Ok(0)
            }
            1 => {
                let text =
                    scan_text(bytes, cursor, maximum_text_bytes.min(MAX_CUSTOM_PAINT_TEXT_BYTES))?;
                take(bytes, cursor, 2 * CUSTOM_PAINT_COLOR_BYTES)?;
                Ok(text)
            }
            tag => Err(CodecError::InvalidOperation { tag }.into()),
        },
        2 => {
            CustomPaintCapability::from_tag(take(bytes, cursor, 1)?[0])?;
            Ok(0)
        }
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn put_option_text(bytes: &mut Vec<u8>, value: Option<&BoundedText>) -> Result<(), ProtocolError> {
    match value {
        Some(value) => {
            bytes.push(1);
            put_text(bytes, value)?;
        }
        None => bytes.push(0),
    }
    Ok(())
}

fn read_option_text(
    bytes: &[u8],
    cursor: &mut usize,
    maximum: u32,
) -> Result<Option<BoundedText>, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(None),
        1 => Ok(Some(read_text(bytes, cursor, maximum)?)),
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn scan_option_text(
    bytes: &[u8],
    cursor: &mut usize,
    maximum: u32,
) -> Result<usize, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(0),
        1 => scan_text(bytes, cursor, maximum),
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn put_color(bytes: &mut Vec<u8>, color: CustomPaintColor) {
    bytes.extend_from_slice(&[color.red, color.green, color.blue, color.alpha]);
}

fn read_color(bytes: &[u8], cursor: &mut usize) -> Result<CustomPaintColor, ProtocolError> {
    let color = take(bytes, cursor, CUSTOM_PAINT_COLOR_BYTES)?;
    Ok(CustomPaintColor { red: color[0], green: color[1], blue: color[2], alpha: color[3] })
}

fn put_point(bytes: &mut Vec<u8>, point: CustomPaintPoint) {
    put_i32(bytes, point.x);
    put_i32(bytes, point.y);
}

fn read_point(bytes: &[u8], cursor: &mut usize) -> Result<CustomPaintPoint, ProtocolError> {
    Ok(CustomPaintPoint { x: read_i32(bytes, cursor)?, y: read_i32(bytes, cursor)? })
}

fn put_rect(bytes: &mut Vec<u8>, rect: ClipRect) {
    put_i32(bytes, rect.x);
    put_i32(bytes, rect.y);
    put_u32(bytes, rect.width);
    put_u32(bytes, rect.height);
}

fn read_rect(bytes: &[u8], cursor: &mut usize) -> Result<ClipRect, ProtocolError> {
    Ok(ClipRect::new(
        read_i32(bytes, cursor)?,
        read_i32(bytes, cursor)?,
        read_u32(bytes, cursor)?,
        read_u32(bytes, cursor)?,
    ))
}

fn scan_rect(bytes: &[u8], cursor: &mut usize) -> Result<(), ProtocolError> {
    take(bytes, cursor, CUSTOM_PAINT_RECT_BYTES).map(|_| ())
}

fn put_option_rect(bytes: &mut Vec<u8>, rect: Option<ClipRect>) {
    match rect {
        Some(rect) => {
            bytes.push(1);
            put_rect(bytes, rect);
        }
        None => bytes.push(0),
    }
}

fn read_option_rect(bytes: &[u8], cursor: &mut usize) -> Result<Option<ClipRect>, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(None),
        1 => Ok(Some(read_rect(bytes, cursor)?)),
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn scan_option_rect(bytes: &[u8], cursor: &mut usize) -> Result<(), ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(()),
        1 => scan_rect(bytes, cursor),
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn put_text(bytes: &mut Vec<u8>, text: &BoundedText) -> Result<(), ProtocolError> {
    put_u32(bytes, u32::try_from(text.len()).map_err(|_| CodecError::LengthOverflow)?);
    bytes.extend_from_slice(text.as_bytes());
    Ok(())
}

fn read_text(bytes: &[u8], cursor: &mut usize, maximum: u32) -> Result<BoundedText, ProtocolError> {
    let length = read_u32(bytes, cursor)?;
    if length > maximum {
        return Err(LimitError::Exceeded {
            kind: LimitKind::TextBytes,
            actual: u64::from(length),
            maximum: u64::from(maximum),
        }
        .into());
    }
    let payload = take(bytes, cursor, usize_from_u32(length)?)?;
    BoundedText::try_from_bytes(payload, maximum)
}

fn scan_text(bytes: &[u8], cursor: &mut usize, maximum: u32) -> Result<usize, ProtocolError> {
    let length = read_u32(bytes, cursor)?;
    if length > maximum {
        return Err(LimitError::Exceeded {
            kind: LimitKind::TextBytes,
            actual: u64::from(length),
            maximum: u64::from(maximum),
        }
        .into());
    }
    let payload = take(bytes, cursor, usize_from_u32(length)?)?;
    core::str::from_utf8(payload).map_err(|_| crate::ValueError::InvalidUtf8)?;
    usize_from_u32(length)
}

fn put_i32(bytes: &mut Vec<u8>, value: i32) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn put_u16(bytes: &mut Vec<u8>, value: u16) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn put_u32(bytes: &mut Vec<u8>, value: u32) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn read_i32(bytes: &[u8], cursor: &mut usize) -> Result<i32, ProtocolError> {
    let value = take(bytes, cursor, 4)?;
    Ok(i32::from_le_bytes([value[0], value[1], value[2], value[3]]))
}

fn read_u16(bytes: &[u8], cursor: &mut usize) -> Result<u16, ProtocolError> {
    let value = take(bytes, cursor, 2)?;
    Ok(u16::from_le_bytes([value[0], value[1]]))
}

fn read_u32(bytes: &[u8], cursor: &mut usize) -> Result<u32, ProtocolError> {
    let value = take(bytes, cursor, 4)?;
    Ok(u32::from_le_bytes([value[0], value[1], value[2], value[3]]))
}

fn take<'a>(bytes: &'a [u8], cursor: &mut usize, count: usize) -> Result<&'a [u8], ProtocolError> {
    let remaining = bytes.len().saturating_sub(*cursor);
    if remaining < count {
        return Err(CodecError::Truncated { offset: *cursor, needed: count, remaining }.into());
    }
    let start = *cursor;
    *cursor += count;
    Ok(&bytes[start..*cursor])
}

#[cfg(test)]
mod tests {
    use alloc::vec;

    use crate::{ValueError, ValueKind};

    use super::*;

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, MAX_CUSTOM_PAINT_TEXT_BYTES).expect("text")
    }

    fn value() -> CustomPaintNodeValue {
        CustomPaintNodeValue::new(
            text("charts.sparkline"),
            CURRENT_CUSTOM_PAINT_REVISION,
            CustomPaintPayload::Path {
                commands: vec![
                    CustomPaintPathCommand::MoveTo(CustomPaintPoint { x: 0, y: 1 }),
                    CustomPaintPathCommand::LineTo(CustomPaintPoint { x: 3, y: 0 }),
                ],
                fill: CustomPaintColor { red: 1, green: 2, blue: 3, alpha: 255 },
            },
            ClipRect::new(0, 0, 4, 2),
            Some(ClipRect::new(0, 0, 4, 2)),
            ClipRect::new(0, 0, 4, 2),
            CustomPaintSemantics {
                role: CustomPaintSemanticRole::Graphic,
                label: text("sparkline"),
                value: None,
                description: None,
            },
            Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Solid {
                color: CustomPaintColor { red: 1, green: 2, blue: 3, alpha: 255 },
            })),
        )
        .expect("value")
    }

    #[test]
    fn custom_value_round_trips_without_losing_fields() {
        let value = value();
        let mut bytes = Vec::new();
        encode_value(&mut bytes, &value).expect("encode");
        let mut cursor = 0;
        assert_eq!(
            decode_value(&bytes, &mut cursor, crate::MAX_TEXT_BYTES).expect("decode"),
            value
        );
        assert_eq!(cursor, bytes.len());
        let mut cursor = 0;
        assert_eq!(
            scan_value(&bytes, &mut cursor, crate::MAX_TEXT_BYTES).expect("scan"),
            value.text_bytes()
        );
        assert_eq!(cursor, bytes.len());
    }

    #[test]
    fn missing_fallback_and_out_of_bounds_path_are_rejected() {
        let mut missing = value();
        missing.fallback = None;
        assert!(missing.validate().is_err());
        let mut outside = value();
        outside.payload = CustomPaintPayload::Path {
            commands: vec![
                CustomPaintPathCommand::MoveTo(CustomPaintPoint { x: 0, y: 0 }),
                CustomPaintPathCommand::LineTo(CustomPaintPoint { x: 5, y: 0 }),
            ],
            fill: CustomPaintColor { red: 1, green: 2, blue: 3, alpha: 255 },
        };
        assert!(outside.validate().is_err());
    }

    #[test]
    fn malformed_shapes_and_identity_use_stable_invalid_operation_errors() {
        let mut empty_path = value();
        empty_path.payload =
            CustomPaintPayload::Path { commands: Vec::new(), fill: CustomPaintColor::rgb(1, 2, 3) };
        assert_eq!(
            empty_path.validate(),
            Err(ProtocolError::Codec(CodecError::InvalidOperation {
                tag: MUTATION_TAG_SET_CUSTOM_PAINT,
            }))
        );

        let mut move_only = value();
        move_only.payload = CustomPaintPayload::Path {
            commands: vec![CustomPaintPathCommand::MoveTo(CustomPaintPoint::new(0, 0))],
            fill: CustomPaintColor::rgb(1, 2, 3),
        };
        assert_eq!(
            move_only.validate(),
            Err(ProtocolError::Codec(CodecError::InvalidOperation {
                tag: MUTATION_TAG_SET_CUSTOM_PAINT,
            }))
        );

        let mut outside = value();
        outside.payload = CustomPaintPayload::Path {
            commands: vec![
                CustomPaintPathCommand::MoveTo(CustomPaintPoint::new(0, 0)),
                CustomPaintPathCommand::LineTo(CustomPaintPoint::new(5, 0)),
            ],
            fill: CustomPaintColor::rgb(1, 2, 3),
        };
        assert_eq!(
            outside.validate(),
            Err(ProtocolError::Codec(CodecError::InvalidOperation {
                tag: MUTATION_TAG_SET_CUSTOM_PAINT,
            }))
        );

        let mut forbidden_id = value();
        forbidden_id.id = text("charts+sparkline");
        assert_eq!(
            forbidden_id.validate(),
            Err(ProtocolError::Codec(CodecError::InvalidOperation {
                tag: MUTATION_TAG_SET_CUSTOM_PAINT,
            }))
        );
    }

    #[test]
    fn invalid_coordinates_use_value_errors() {
        let mut bounds = value();
        bounds.bounds = ClipRect::new(
            i32::try_from(MAX_CUSTOM_PAINT_DIMENSION).expect("dimension") + 1,
            0,
            4,
            2,
        );
        assert_eq!(
            bounds.validate(),
            Err(ProtocolError::Value(ValueError::OutOfRange {
                kind: ValueKind::Coordinate,
                actual: i64::from(MAX_CUSTOM_PAINT_DIMENSION) + 1,
            }))
        );

        let mut point = value();
        point.payload = CustomPaintPayload::Path {
            commands: vec![
                CustomPaintPathCommand::MoveTo(CustomPaintPoint::new(
                    i32::try_from(MAX_CUSTOM_PAINT_DIMENSION).expect("dimension") + 1,
                    0,
                )),
                CustomPaintPathCommand::LineTo(CustomPaintPoint::new(1, 0)),
            ],
            fill: CustomPaintColor::rgb(1, 2, 3),
        };
        assert_eq!(
            point.validate(),
            Err(ProtocolError::Value(ValueError::OutOfRange {
                kind: ValueKind::Coordinate,
                actual: i64::from(MAX_CUSTOM_PAINT_DIMENSION) + 1,
            }))
        );
    }

    #[test]
    fn genuine_identity_and_path_count_limits_report_actual_values() {
        let mut oversized_id = value();
        let identity = "i".repeat(usize_from_u32(MAX_CUSTOM_PAINT_ID_BYTES).expect("id bound") + 1);
        oversized_id.id = text(&identity);
        assert_eq!(
            oversized_id.validate(),
            Err(ProtocolError::Limit(LimitError::Exceeded {
                kind: LimitKind::Bytes,
                actual: u64::from(MAX_CUSTOM_PAINT_ID_BYTES) + 1,
                maximum: u64::from(MAX_CUSTOM_PAINT_ID_BYTES),
            }))
        );

        let mut oversized_path = value();
        let commands = vec![
            CustomPaintPathCommand::MoveTo(CustomPaintPoint::new(0, 0));
            usize_from_u32(MAX_CUSTOM_PAINT_PATH_COMMANDS).expect("path bound") + 1
        ];
        oversized_path.payload =
            CustomPaintPayload::Path { commands, fill: CustomPaintColor::rgb(1, 2, 3) };
        assert_eq!(
            oversized_path.validate(),
            Err(ProtocolError::Limit(LimitError::Exceeded {
                kind: LimitKind::Records,
                actual: u64::from(MAX_CUSTOM_PAINT_PATH_COMMANDS) + 1,
                maximum: u64::from(MAX_CUSTOM_PAINT_PATH_COMMANDS),
            }))
        );
    }

    #[test]
    fn identity_controls_and_compatible_revisions_match_the_engine_contract() {
        let mut older = value();
        older.revision = Revision::new(0, 0);
        assert!(older.validate().is_ok());

        let mut future = value();
        future.revision = Revision::new(0, 2);
        assert!(future.validate().is_err());

        let mut forbidden = value();
        forbidden.id = text("charts+sparkline");
        assert!(forbidden.validate().is_err());

        let mut c1 = value();
        c1.semantics.label = text("sparkline\u{0085}");
        assert!(c1.validate().is_err());
    }
}
