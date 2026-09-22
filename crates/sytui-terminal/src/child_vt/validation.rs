use core::fmt;

use super::{
    ChildVtLimits, HARD_MAX_ESCAPE_BYTES, HARD_MAX_INPUT_BYTES, HARD_MAX_OPERATIONS,
    HARD_MAX_PARAM_VALUE, HARD_MAX_PARAMS, HARD_MAX_TEXT_BYTES,
};

/// Resource named by a child VT limit diagnostic.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtLimit {
    /// Bytes in one feed were not admitted.
    InputBytes,
    /// Typed operation output reached its per-feed bound.
    Operations,
    /// One escape, CSI, OSC, APC, or DCS sequence exceeded its bound.
    EscapeBytes,
    /// Decoded text reached its per-feed bound.
    TextBytes,
    /// A CSI parameter list exceeded its bound.
    Parameters,
    /// One CSI numeric parameter exceeded its bound.
    ParameterValue,
}

impl fmt::Display for ChildVtLimit {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::InputBytes => "child VT input bytes",
            Self::Operations => "child VT operations",
            Self::EscapeBytes => "child VT escape bytes",
            Self::TextBytes => "child VT text bytes",
            Self::Parameters => "child VT parameters",
            Self::ParameterValue => "child VT parameter value",
        })
    }
}

/// Errors returned when constructing a child VT parser.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtError {
    /// A supplied limit was zero, too large, or could not admit a sequence.
    InvalidConfiguration,
}

impl fmt::Display for ChildVtError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("child VT parser limits are invalid")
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
            0..=20 | 21..=37 | 39..=47 | 53 | 54 | 55 | 58 | 59 | 90..=97 | 100..=107 => {
                if matches!(params[index], 58) {
                    if index + 1 >= params.len() {
                        return false;
                    }
                    match params[index + 1] {
                        5 if index + 2 < params.len() && params[index + 2] <= 255 => index += 3,
                        2 if index + 4 < params.len()
                            && params[index + 2..=index + 4].iter().all(|value| *value <= 255) =>
                        {
                            index += 5;
                        }
                        _ => return false,
                    }
                } else {
                    index += 1;
                }
            }
            38 | 48 => {
                if index + 1 >= params.len() {
                    return false;
                }
                match params[index + 1] {
                    5 if index + 2 < params.len() && params[index + 2] <= 255 => index += 3,
                    2 if index + 4 < params.len()
                        && params[index + 2..=index + 4].iter().all(|value| *value <= 255) =>
                    {
                        index += 5;
                    }
                    _ => return false,
                }
            }
            _ => return false,
        }
    }
    true
}
