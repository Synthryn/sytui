use core::fmt;

use super::{
    ChildVtLimits, HARD_MAX_ESCAPE_BYTES, HARD_MAX_INPUT_BYTES, HARD_MAX_OPERATIONS,
    HARD_MAX_PARAM_VALUE, HARD_MAX_PARAMS, HARD_MAX_TEXT_BYTES,
};

/// Errors returned when constructing a child VT parser.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum ChildVtError {
    /// A supplied limit was zero, too large, or could not admit a sequence.
    InvalidConfiguration,
}

impl fmt::Display for ChildVtError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("child VT parser limits are invalid")
    }
}

impl std::error::Error for ChildVtError {}

impl ChildVtLimits {
    /// Validate a limit set against non-zero values and implementation caps.
    ///
    /// # Errors
    ///
    /// Returns [`ChildVtError::InvalidConfiguration`] when a limit is zero,
    /// exceeds its hard cap, or cannot admit a complete escape introducer.
    pub fn validate(self) -> Result<(), ChildVtError> {
        let invalid = self.max_input_bytes == 0
            || self.max_input_bytes > HARD_MAX_INPUT_BYTES
            || self.max_operations == 0
            || self.max_operations > HARD_MAX_OPERATIONS
            || self.max_escape_bytes < 4
            || self.max_escape_bytes > HARD_MAX_ESCAPE_BYTES
            || self.max_text_bytes == 0
            || self.max_text_bytes > HARD_MAX_TEXT_BYTES
            || self.max_params == 0
            || self.max_params > HARD_MAX_PARAMS
            || self.max_param_value == 0
            || self.max_param_value > HARD_MAX_PARAM_VALUE;
        if invalid {
            return Err(ChildVtError::InvalidConfiguration);
        }
        Ok(())
    }
}

pub(super) fn one_param(params: &[u32], default: u32) -> Option<u32> {
    match params {
        [] => Some(default),
        [value] => Some((*value).max(default)),
        _ => None,
    }
}

pub(super) fn sgr_supported(params: &[u32]) -> bool {
    let mut index = 0;
    while index < params.len() {
        match params[index] {
            38 | 48 | 58 => match params.get(index + 1..) {
                Some([5, color, ..]) if *color <= 255 => index += 3,
                Some([2, red, green, blue, ..])
                    if [red, green, blue].iter().all(|c| **c <= 255) =>
                {
                    index += 5;
                }
                _ => return false,
            },
            0..=37 | 39..=47 | 49 | 53..=55 | 59 | 90..=97 | 100..=107 => index += 1,
            _ => return false,
        }
    }
    true
}
