//! Authored paint colors, gradients and shadows.

use crate::{PaintColor, PaintPoint};
use sytui_protocol::{MAX_STYLE_PAINT_DIMENSION, MAX_STYLE_PAINT_POSITION, MAX_STYLE_PAINT_STOPS};

use super::catalog::{StyleRegistryError, StyleSemanticColor};
use super::validation::{invalid_schema, limit_error, validate_token_name};

/// Authored paint color; semantic identities survive until renderer projection.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StylePaintColor {
    /// An explicit RGBA color.
    Rgba(PaintColor),
    /// A semantic color resolved at renderer projection.
    Semantic(StyleSemanticColor),
}

impl StylePaintColor {
    /// Validate a palette index or bounded theme reference.
    ///
    /// # Errors
    /// Refuses invalid ANSI16 indices and malformed theme token names.
    pub fn validate(&self) -> Result<(), StyleRegistryError> {
        match self {
            Self::Semantic(StyleSemanticColor::Token(token)) => validate_token_name(token),
            Self::Semantic(StyleSemanticColor::Ansi16(index)) if *index > 15 => {
                Err(invalid_schema("rich ANSI16 color index is outside 0..=15"))
            }
            _ => Ok(()),
        }
    }

    /// Owned heap storage, excluding this inline color value.
    #[must_use]
    pub fn owned_capacity_bytes(&self) -> usize {
        match self {
            Self::Semantic(StyleSemanticColor::Token(token)) => token.capacity(),
            _ => 0,
        }
    }
}

impl From<PaintColor> for StylePaintColor {
    fn from(value: PaintColor) -> Self {
        Self::Rgba(value)
    }
}

impl From<StyleSemanticColor> for StylePaintColor {
    fn from(value: StyleSemanticColor) -> Self {
        Self::Semantic(value)
    }
}

/// One ordered normalized stop, including its unflattened color identity.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleGradientStop {
    position: u16,
    color: StylePaintColor,
}

impl StyleGradientStop {
    /// # Errors
    /// Refuses positions outside 0..=10000 or invalid semantic colors.
    pub fn try_new(position: u16, color: StylePaintColor) -> Result<Self, StyleRegistryError> {
        if position > MAX_STYLE_PAINT_POSITION {
            return Err(invalid_schema("rich gradient stop position is outside 0..=10000"));
        }
        color.validate()?;
        Ok(Self { position, color })
    }

    /// Return the stop position.
    #[must_use]
    pub const fn position(&self) -> u16 {
        self.position
    }

    /// Return the stop color.
    #[must_use]
    pub const fn color(&self) -> &StylePaintColor {
        &self.color
    }
}

/// Geometry-free authored gradient. The retained renderer owns its endpoints.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleGradient {
    stops: Vec<StyleGradientStop>,
}

impl StyleGradient {
    /// Admit existing stop storage without copying or reordering it.
    ///
    /// # Errors
    /// Refuses empty, oversized or descending stops. Duplicate positions remain
    /// distinct; backing capacity must also fit the 256-stop bound.
    pub fn try_new(stops: Vec<StyleGradientStop>) -> Result<Self, StyleRegistryError> {
        if stops.is_empty() {
            return Err(invalid_schema("rich gradient must contain at least one stop"));
        }
        if stops.capacity() > MAX_STYLE_PAINT_STOPS {
            return Err(limit_error("rich gradient stop storage exceeds 256 stops"));
        }
        if stops.windows(2).any(|pair| pair[0].position > pair[1].position) {
            return Err(invalid_schema("rich gradient stops must be ordered"));
        }
        Ok(Self { stops })
    }

    pub(crate) fn replace_color(
        &mut self,
        index: usize,
        color: StylePaintColor,
    ) -> Result<StylePaintColor, StyleRegistryError> {
        color.validate()?;
        let stop = self
            .stops
            .get_mut(index)
            .ok_or_else(|| invalid_schema("rich stop index is out of range"))?;
        Ok(core::mem::replace(&mut stop.color, color))
    }

    /// Return the gradient stops in order.
    #[must_use]
    pub fn stops(&self) -> &[StyleGradientStop] {
        &self.stops
    }

    /// Backing capacity and nested token storage, excluding the inline value.
    #[must_use]
    pub fn owned_capacity_bytes(&self) -> Option<usize> {
        self.stops.iter().try_fold(
            self.stops.capacity().checked_mul(core::mem::size_of::<StyleGradientStop>())?,
            |bytes, stop| bytes.checked_add(stop.color.owned_capacity_bytes()),
        )
    }
}

/// Authored shadow intent; bounds and stacking belong to retained layout.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleShadow {
    offset: PaintPoint,
    blur_radius: u32,
    spread: u32,
    color: StylePaintColor,
}

impl StyleShadow {
    /// # Errors
    /// Refuses geometry outside the existing rich-style domain or invalid colors.
    pub fn try_new(
        offset: PaintPoint,
        blur_radius: u32,
        spread: u32,
        color: StylePaintColor,
    ) -> Result<Self, StyleRegistryError> {
        if offset.x.unsigned_abs() > MAX_STYLE_PAINT_DIMENSION
            || offset.y.unsigned_abs() > MAX_STYLE_PAINT_DIMENSION
            || blur_radius > MAX_STYLE_PAINT_DIMENSION
            || spread > MAX_STYLE_PAINT_DIMENSION
        {
            return Err(limit_error("rich shadow geometry exceeds its bounded domain"));
        }
        color.validate()?;
        Ok(Self { offset, blur_radius, spread, color })
    }

    pub(crate) fn replace_color(
        &mut self,
        color: StylePaintColor,
    ) -> Result<StylePaintColor, StyleRegistryError> {
        color.validate()?;
        Ok(core::mem::replace(&mut self.color, color))
    }

    /// Return the shadow offset.
    #[must_use]
    pub const fn offset(&self) -> PaintPoint {
        self.offset
    }

    /// Return how far the shadow edge is softened.
    #[must_use]
    pub const fn blur_radius(&self) -> u32 {
        self.blur_radius
    }

    /// Return the spread radius.
    #[must_use]
    pub const fn spread(&self) -> u32 {
        self.spread
    }

    /// Return the shadow color.
    #[must_use]
    pub const fn color(&self) -> &StylePaintColor {
        &self.color
    }

    /// Return the heap bytes the shadow owns.
    #[must_use]
    pub fn owned_capacity_bytes(&self) -> usize {
        self.color.owned_capacity_bytes()
    }
}
