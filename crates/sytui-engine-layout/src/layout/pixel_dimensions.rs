use crate::{EngineError, EngineResult};

/// A checked pair of device-pixel dimensions.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PixelDimensions {
    width: u32,
    height: u32,
}

impl PixelDimensions {
    /// Construct positive dimensions from a terminal observation.
    ///
    /// # Errors
    ///
    /// Returns an invalid-input error for a zero dimension.
    pub fn try_new(width: u32, height: u32) -> EngineResult<Self> {
        if width == 0 || height == 0 {
            return Err(EngineError::invalid_input("pixel geometry dimensions must be positive"));
        }
        Ok(Self { width, height })
    }

    /// Return the width in pixels.
    #[must_use]
    pub const fn width(self) -> u32 {
        self.width
    }

    /// Return the height in pixels.
    #[must_use]
    pub const fn height(self) -> u32 {
        self.height
    }
}
