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

/// The parameters of an SGR the style grammar reads. As Kitty and xterm do, an unknown code is
/// skipped and the rest still applies; a colour that is cut short or out of range ends the list.
pub(super) fn supported_sgr(params: &[u32]) -> Vec<u32> {
    let mut supported = Vec::with_capacity(params.len());
    let mut index = 0;
    while index < params.len() {
        let length = match params[index] {
            38 | 48 | 58 => match params.get(index + 1..) {
                Some([5, color, ..]) if *color <= 255 => 3,
                Some([2, red, green, blue, ..])
                    if [red, green, blue].iter().all(|c| **c <= 255) =>
                {
                    5
                }
                _ => break,
            },
            0..=9 | 21..=37 | 39..=47 | 49 | 51..=55 | 59 | 90..=97 | 100..=107 => 1,
            _ => {
                index += 1;
                continue;
            }
        };
        supported.extend_from_slice(&params[index..index + length]);
        index += length;
    }
    supported
}

/// Rewrites colon-joined SGR parameters as the separate parameters the style grammar reads.
///
/// `None` means a joined group is not a known colour or underline form.
pub(super) fn split_colons(params: &[u32], joined: &[bool]) -> Option<Vec<u32>> {
    let mut out = Vec::with_capacity(params.len());
    let mut start = 0;
    while start < params.len() {
        let length = 1 + joined[start + 1..].iter().take_while(|joined| **joined).count();
        match &params[start..start + length] {
            [single] => out.push(*single),
            [4, 0] => out.push(24),
            [4, 2] => out.push(21),
            [4, 1 | 3..=5] => out.push(4),
            [38 | 48 | 58, 5, _] => out.extend_from_slice(&params[start..start + 3]),
            // The longer form carries a colour space before the channels.
            [target @ (38 | 48 | 58), 2, red, green, blue]
            | [target @ (38 | 48 | 58), 2, _, red, green, blue, ..] => {
                out.extend_from_slice(&[*target, 2, *red, *green, *blue]);
            }
            _ => return None,
        }
        start += length;
    }
    Some(out)
}
