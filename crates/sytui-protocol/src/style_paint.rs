//! Resolved rich-paint values shared by retained mutation producers and consumers.
use alloc::vec::Vec;

use crate::{LimitError, LimitKind, ProtocolError, ValueError, ValueKind};

/// Most stops in one gradient.
pub const MAX_STYLE_PAINT_STOPS: usize = 256;
/// Gradient stop position of 100%, in basis points.
pub const MAX_STYLE_PAINT_POSITION: u16 = 10_000;
/// Largest shadow offset, blur or spread.
pub const MAX_STYLE_PAINT_DIMENSION: u32 = crate::MAX_STYLE_PARAMETER_DIMENSION;

/// A resolved terminal identity. Theme references must resolve before transport.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StylePaintColor {
    /// The terminal's default color.
    TerminalDefault,
    /// A 16-color palette index.
    Ansi16(u8),
    /// A 256-color palette index.
    Ansi256(u8),
    /// A direct color.
    Rgba {
        /// Red channel.
        red: u8,
        /// Green channel.
        green: u8,
        /// Blue channel.
        blue: u8,
        /// Alpha channel.
        alpha: u8,
    },
}

impl StylePaintColor {
    /// # Errors
    /// Refuses an ANSI16 index outside its sixteen-entry palette.
    pub fn validate(self) -> Result<(), ProtocolError> {
        if let Self::Ansi16(index) = self
            && index > 15
        {
            return Err(ValueError::OutOfRange {
                kind: ValueKind::StylePaintColor,
                actual: i64::from(index),
            }
            .into());
        }
        Ok(())
    }
}

/// One normalized, resolved gradient stop.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleGradientStop {
    position: u16,
    color: StylePaintColor,
}

impl StyleGradientStop {
    /// # Errors
    /// Refuses a position outside 0..=10000 or an invalid palette identity.
    pub fn new(position: u16, color: StylePaintColor) -> Result<Self, ProtocolError> {
        if position > MAX_STYLE_PAINT_POSITION {
            return Err(ValueError::OutOfRange {
                kind: ValueKind::StyleGradientPosition,
                actual: i64::from(position),
            }
            .into());
        }
        color.validate()?;
        Ok(Self { position, color })
    }

    /// The stop's position in basis points.
    #[must_use]
    pub const fn position(self) -> u16 {
        self.position
    }
    /// The stop's color.
    #[must_use]
    pub const fn color(self) -> StylePaintColor {
        self.color
    }
}

/// Geometry-free gradient intent; the renderer owns its device-space endpoints.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleGradientValue {
    stops: Vec<StyleGradientStop>,
}

impl StyleGradientValue {
    /// Take already-owned stop storage without copying it.
    ///
    /// Wire decoders must scan and reserve storage before constructing this vector.
    ///
    /// # Errors
    /// Refuses empty, descending or oversized stop storage. Duplicate positions
    /// remain ordered authoring data and are not removed.
    pub fn new(stops: Vec<StyleGradientStop>) -> Result<Self, ProtocolError> {
        if stops.is_empty() {
            return Err(ValueError::Empty { kind: ValueKind::StyleGradient }.into());
        }
        if stops.capacity() > MAX_STYLE_PAINT_STOPS {
            return Err(LimitError::Exceeded {
                kind: LimitKind::StylePaint,
                actual: u64::try_from(stops.capacity()).unwrap_or(u64::MAX),
                maximum: 256,
            }
            .into());
        }
        if stops.windows(2).any(|pair| pair[0].position > pair[1].position) {
            return Err(ValueError::InvalidOrder { kind: ValueKind::StyleGradient }.into());
        }
        Ok(Self { stops })
    }

    /// The stops, in order.
    #[must_use]
    pub fn stops(&self) -> &[StyleGradientStop] {
        &self.stops
    }

    /// Requested backing capacity, excluding the inline Vec descriptor.
    #[must_use]
    pub fn owned_capacity_bytes(&self) -> usize {
        self.stops.capacity() * core::mem::size_of::<StyleGradientStop>()
    }
}

/// Bounds-free shadow intent in the existing retained renderer's coordinate units.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleShadowValue {
    offset_x: i32,
    offset_y: i32,
    blur_radius: u32,
    spread: i32,
    color: StylePaintColor,
}

impl StyleShadowValue {
    /// # Errors
    /// Refuses signed offsets, blur or spread outside the existing style bounds,
    /// or an invalid palette identity.
    pub fn new(
        offset_x: i32,
        offset_y: i32,
        blur_radius: u32,
        spread: i32,
        color: StylePaintColor,
    ) -> Result<Self, ProtocolError> {
        for value in [i64::from(offset_x), i64::from(offset_y), i64::from(spread)] {
            if value < -i64::from(MAX_STYLE_PAINT_DIMENSION)
                || value > i64::from(MAX_STYLE_PAINT_DIMENSION)
            {
                return Err(ValueError::OutOfRange {
                    kind: ValueKind::StyleShadowGeometry,
                    actual: value,
                }
                .into());
            }
        }
        for value in [blur_radius] {
            if value > MAX_STYLE_PAINT_DIMENSION {
                return Err(ValueError::OutOfRange {
                    kind: ValueKind::StyleShadowGeometry,
                    actual: i64::from(value),
                }
                .into());
            }
        }
        color.validate()?;
        Ok(Self { offset_x, offset_y, blur_radius, spread, color })
    }

    /// Horizontal offset.
    #[must_use]
    pub const fn offset_x(self) -> i32 {
        self.offset_x
    }
    /// Vertical offset.
    #[must_use]
    pub const fn offset_y(self) -> i32 {
        self.offset_y
    }
    /// How far the shadow edge is softened.
    #[must_use]
    pub const fn blur_radius(self) -> u32 {
        self.blur_radius
    }
    /// Spread distance.
    #[must_use]
    pub const fn spread(self) -> i32 {
        self.spread
    }
    /// The shadow color.
    #[must_use]
    pub const fn color(self) -> StylePaintColor {
        self.color
    }
}
