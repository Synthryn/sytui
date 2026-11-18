/// KGP control field. Numeric values use wider Rust integers so the encoder
/// can reject values outside the protocol's 32-bit range before formatting.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum KittyField {
    /// Reply suppression.
    Quiet(KittyQuiet),
    /// Image data format.
    Format(KittyFormat),
    /// Transmission medium.
    Transmission(KittyTransmission),
    /// Indicates that more payload chunks follow this command.
    More(bool),
    /// Payload compression.  Kitty currently defines zlib (`o=z`).
    Compression(GraphicsCompression),
    /// Image width in pixels.
    Width(u64),
    /// Image height in pixels.
    Height(u64),
    /// Bytes to read from a temporary file.
    DataSize(u64),
    /// Identifier of the image the command addresses (`i`).
    ImageId(KittyQueryId),
    /// Number that lets the terminal assign an image identifier (`I`).
    ImageNumber(KittyQueryId),
    /// Identifier of the placement the command addresses (`p`).
    PlacementId(KittyQueryId),
    /// Usage-hint bitmask.
    UsageHint(u64),
    /// Source rectangle left edge.
    SourceX(u64),
    /// Source rectangle top edge.
    SourceY(u64),
    /// Source rectangle width.
    SourceWidth(u64),
    /// Source rectangle height.
    SourceHeight(u64),
    /// Pixel x-offset within the first cell.
    OffsetX(u64),
    /// Pixel y-offset within the first cell.
    OffsetY(u64),
    /// Destination column count.
    Columns(u64),
    /// Destination row count.
    Rows(u64),
    /// Cursor movement policy.
    CursorMovement(KittyCursorMovement),
    /// Unicode-placeholder virtual placement (`U=1`): the image is shown only
    /// where placeholder cells name it.
    VirtualPlacement,
    /// Signed z-index.
    ZIndex(i64),
    /// Delete selector.
    Delete(KittyDeleteTarget),
    /// A protocol field represented by its checked wire key and bytes.
    ///
    /// This escape hatch remains constrained to known KGP keys and printable
    /// ASCII values; typed variants should be preferred by callers.
    Custom {
        /// Wire key of the field.
        key: u8,
        /// Field value bytes.
        value: Vec<u8>,
    },
}

impl KittyField {
    /// Build a checked-id image field.
    #[must_use]
    pub const fn image_id(id: KittyQueryId) -> Self {
        Self::ImageId(id)
    }

    /// Build a checked-id image-number field.
    #[must_use]
    pub const fn image_number(id: KittyQueryId) -> Self {
        Self::ImageNumber(id)
    }

    /// Build a checked-id placement field.
    #[must_use]
    pub const fn placement_id(id: KittyQueryId) -> Self {
        Self::PlacementId(id)
    }

    /// Build a format field.
    #[must_use]
    pub const fn format(format: KittyFormat) -> Self {
        Self::Format(format)
    }

    /// Build a transmission-medium field.
    #[must_use]
    pub const fn transmission(transmission: KittyTransmission) -> Self {
        Self::Transmission(transmission)
    }

    /// Build a width field.
    #[must_use]
    pub fn width(value: impl Into<u64>) -> Self {
        Self::Width(value.into())
    }

    /// Build a height field.
    #[must_use]
    pub fn height(value: impl Into<u64>) -> Self {
        Self::Height(value.into())
    }

    /// Build a source-x field.
    #[must_use]
    pub fn source_x(value: impl Into<u64>) -> Self {
        Self::SourceX(value.into())
    }

    /// Build a source-y field.
    #[must_use]
    pub fn source_y(value: impl Into<u64>) -> Self {
        Self::SourceY(value.into())
    }

    /// Build a source-width field.
    #[must_use]
    pub fn source_width(value: impl Into<u64>) -> Self {
        Self::SourceWidth(value.into())
    }

    /// Build a source-height field.
    #[must_use]
    pub fn source_height(value: impl Into<u64>) -> Self {
        Self::SourceHeight(value.into())
    }

    /// Build a destination-column field.
    #[must_use]
    pub fn columns(value: impl Into<u64>) -> Self {
        Self::Columns(value.into())
    }

    /// Build a destination-row field.
    #[must_use]
    pub fn rows(value: impl Into<u64>) -> Self {
        Self::Rows(value.into())
    }

    /// Build a custom field that will be validated at command encoding time.
    #[must_use]
    pub fn custom(key: u8, value: impl Into<Vec<u8>>) -> Self {
        Self::Custom { key, value: value.into() }
    }

    /// Return the one-byte protocol key.
    #[must_use]
    pub const fn key(&self) -> u8 {
        match self {
            Self::Quiet(_) => b'q',
            Self::Format(_) => b'f',
            Self::Transmission(_) => b't',
            Self::Compression(_) => b'o',
            Self::More(_) => b'm',
            Self::Width(_) => b's',
            Self::Height(_) => b'v',
            Self::DataSize(_) => b'S',
            Self::ImageId(_) => b'i',
            Self::ImageNumber(_) => b'I',
            Self::PlacementId(_) => b'p',
            Self::UsageHint(_) => b'N',
            Self::SourceX(_) => b'x',
            Self::SourceY(_) => b'y',
            Self::SourceWidth(_) => b'w',
            Self::SourceHeight(_) => b'h',
            Self::OffsetX(_) => b'X',
            Self::OffsetY(_) => b'Y',
            Self::Columns(_) => b'c',
            Self::Rows(_) => b'r',
            Self::CursorMovement(_) => b'C',
            Self::VirtualPlacement => b'U',
            Self::ZIndex(_) => b'z',
            Self::Delete(_) => b'd',
            Self::Custom { key, .. } => *key,
        }
    }

    fn validate(&self) -> Result<(), KittyCommandError> {
        match self {
            Self::Width(value)
            | Self::Height(value)
            | Self::SourceWidth(value)
            | Self::SourceHeight(value)
            | Self::DataSize(value)
            | Self::Columns(value)
            | Self::Rows(value) => validate_positive(self.key(), *value),
            Self::SourceX(value)
            | Self::SourceY(value)
            | Self::OffsetX(value)
            | Self::OffsetY(value) => validate_nonnegative(self.key(), *value),
            Self::UsageHint(value) => validate_u32(self.key(), *value),
            Self::ZIndex(value) => {
                validate_i32(self.key(), *value)
            }
            Self::ImageId(id)
            | Self::ImageNumber(id)
            | Self::PlacementId(id) => {
                if id.get() == 0 {
                    Err(KittyCommandError::InvalidId)
                } else {
                    Ok(())
                }
            }
            Self::Quiet(_)
            | Self::Format(_)
            | Self::Transmission(_)
            | Self::More(_)
            | Self::Compression(GraphicsCompression::Zlib)
            | Self::CursorMovement(_)
            | Self::VirtualPlacement
            | Self::Delete(_) => Ok(()),
            Self::Compression(GraphicsCompression::None | GraphicsCompression::Unknown) => {
                Err(KittyCommandError::InvalidCompression)
            }
            Self::Custom { key, value } => validate_custom(*key, value),
        }
    }

    fn value_len(&self) -> Result<usize, KittyCommandError> {
        self.validate()?;
        let value_len = match self {
            Self::Quiet(quiet) => decimal_len(u64::from(quiet.wire())),
            Self::Format(format) => decimal_len(u64::from(format.wire())),
            Self::Transmission(_) | Self::Delete(_) | Self::VirtualPlacement => 1,
            Self::More(value) => {
                decimal_len(u64::from(u8::from(*value)))
            }
            Self::Compression(compression) => match compression {
                GraphicsCompression::Zlib => 1,
                GraphicsCompression::None | GraphicsCompression::Unknown => 0,
            },
            Self::Width(value)
            | Self::Height(value)
            | Self::UsageHint(value)
            | Self::DataSize(value)
            | Self::SourceX(value)
            | Self::SourceY(value)
            | Self::SourceWidth(value)
            | Self::SourceHeight(value)
            | Self::OffsetX(value)
            | Self::OffsetY(value)
            | Self::Columns(value)
            | Self::Rows(value) => decimal_len(*value),
            Self::ImageId(id)
            | Self::ImageNumber(id)
            | Self::PlacementId(id) => decimal_len(u64::from(id.get())),
            Self::CursorMovement(movement) => decimal_len(u64::from(movement.wire())),
            Self::ZIndex(value) => {
                value.to_string().len()
            }
            Self::Custom { value, .. } => value.len(),
        };
        let bytes = 2usize.checked_add(value_len).ok_or(KittyCommandError::FieldTooLarge {
            key: self.key(),
            bytes: usize::MAX,
            maximum: MAX_KITTY_FIELD_BYTES,
        })?;
        if bytes > MAX_KITTY_FIELD_BYTES {
            return Err(KittyCommandError::FieldTooLarge {
                key: self.key(),
                bytes,
                maximum: MAX_KITTY_FIELD_BYTES,
            });
        }
        Ok(bytes)
    }

    fn render(&self, output: &mut Vec<u8>) {
        output.push(self.key());
        output.push(b'=');
        match self {
            Self::Quiet(quiet) => append_u64(output, u64::from(quiet.wire())),
            Self::Format(format) => append_u64(output, u64::from(format.wire())),
            Self::Transmission(transmission) => output.push(transmission.wire()),
            Self::More(value) => {
                output.push(if *value { b'1' } else { b'0' });
            }
            Self::Compression(GraphicsCompression::Zlib) => output.push(b'z'),
            Self::Compression(GraphicsCompression::None | GraphicsCompression::Unknown) => {}
            Self::Width(value)
            | Self::Height(value)
            | Self::UsageHint(value)
            | Self::DataSize(value)
            | Self::SourceX(value)
            | Self::SourceY(value)
            | Self::SourceWidth(value)
            | Self::SourceHeight(value)
            | Self::OffsetX(value)
            | Self::OffsetY(value)
            | Self::Columns(value)
            | Self::Rows(value) => append_u64(output, *value),
            Self::ImageId(id)
            | Self::ImageNumber(id)
            | Self::PlacementId(id) => append_u64(output, u64::from(id.get())),
            Self::CursorMovement(movement) => append_u64(output, u64::from(movement.wire())),
            Self::VirtualPlacement => output.push(b'1'),
            Self::ZIndex(value) => {
                output.extend_from_slice(value.to_string().as_bytes());
            }
            Self::Delete(target) => output.push(target.wire()),
            Self::Custom { value, .. } => output.extend_from_slice(value),
        }
    }

    const fn order(&self) -> u8 {
        match self.key() {
            b'q' => 0,
            b'f' => 1,
            b't' => 2,
            b'o' => 3,
            b's' => 4,
            b'v' => 5,
            b'S' => 6,
            b'i' => 8,
            b'I' => 9,
            b'p' => 10,
            b'N' => 11,
            b'x' => 12,
            b'y' => 13,
            b'w' => 14,
            b'h' => 15,
            b'X' => 16,
            b'Y' => 17,
            b'c' => 18,
            b'r' => 19,
            b'C' => 20,
            b'U' => 21,
            b'z' => 22,
            b'd' => 27,
            b'm' => 28,
            _ => u8::MAX,
        }
    }
}
