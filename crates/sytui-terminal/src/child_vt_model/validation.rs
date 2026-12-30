//! Validation of child VT model limits and the operations applied to it.

use unicode_segmentation::UnicodeSegmentation;

use crate::{ChildVtMode, ChildVtOperation, ChildVtStyle};

use super::{
    ChildVtModel, ChildVtModelError, ChildVtModelLimits, ChildVtScreenKind, MAX_CHILD_VT_BYTES,
    MAX_CHILD_VT_CELLS, MAX_CHILD_VT_COLUMNS, MAX_CHILD_VT_MODES, MAX_CHILD_VT_ROWS,
    MAX_CHILD_VT_SCROLLBACK, MAX_CHILD_VT_STYLE_PARAMS, MAX_CHILD_VT_STYLES,
    MAX_CHILD_VT_TEXT_BYTES,
    model::{AUTOWRAP_MODE, ORIGIN_MODE},
    parsing::merge_style,
};

impl ChildVtModelLimits {
    /// Validate limits against non-zero values and implementation caps.
    ///
    /// # Errors
    ///
    /// Returns [`ChildVtModelError::InvalidConfiguration`] when a limit is
    /// zero or exceeds its hard cap.
    pub fn validate(self) -> Result<(), ChildVtModelError> {
        if self.max_columns == 0
            || self.max_columns > MAX_CHILD_VT_COLUMNS
            || self.max_rows == 0
            || self.max_rows > MAX_CHILD_VT_ROWS
            || self.max_cells == 0
            || self.max_cells > MAX_CHILD_VT_CELLS
            || self.max_styles == 0
            || self.max_styles > MAX_CHILD_VT_STYLES
            || self.max_scrollback > MAX_CHILD_VT_SCROLLBACK
            || self.max_bytes == 0
            || self.max_bytes > MAX_CHILD_VT_BYTES
        {
            return Err(ChildVtModelError::InvalidConfiguration);
        }
        Ok(())
    }
}

impl ChildVtModel {
    /// Checks a batch before any of it is applied, and returns the most bytes the model can
    /// retain after it. Cells need no check: both screens fit `max_cells`, and history is
    /// bounded to the rows that fit beside them.
    pub(super) fn preflight(
        &self,
        operations: &[ChildVtOperation],
    ) -> Result<usize, ChildVtModelError> {
        let mut state = Admission::new(self);
        for operation in operations {
            self.admit_operation(&mut state, operation)?;
        }
        // A scroll moves a row into history, so only the batch's own text can add bytes.
        let actual = self.retained_bytes.saturating_add(state.additional_bytes);
        if actual > self.limits.max_bytes {
            return Err(ChildVtModelError::ByteLimitExceeded {
                actual,
                maximum: self.limits.max_bytes,
            });
        }
        Ok(actual)
    }

    fn admit_operation(
        &self,
        state: &mut Admission,
        operation: &ChildVtOperation,
    ) -> Result<(), ChildVtModelError> {
        match operation {
            ChildVtOperation::Text(text) => admit_text(state, text)?,
            ChildVtOperation::Style(style) => admit_style(state, style)?,
            ChildVtOperation::Mode(mode) => admit_mode(state, *mode)?,
            ChildVtOperation::AlternateScreen { enabled } => {
                state.active = if *enabled {
                    ChildVtScreenKind::Alternate
                } else {
                    ChildVtScreenKind::Primary
                };
                if *enabled {
                    state.alternate_style = ChildVtStyle::default();
                }
            }
            ChildVtOperation::Reset => {
                state.primary_style = ChildVtStyle::default();
                state.alternate_style = ChildVtStyle::default();
                state.modes.clear();
                state.active = ChildVtScreenKind::Primary;
            }
            ChildVtOperation::SoftReset => *state.style() = ChildVtStyle::default(),
            // Each pattern replaces the last, so a screen holds its bytes once.
            ChildVtOperation::AlignmentTest => {
                if !std::mem::replace(&mut state.aligned[screen_index(state.active)], true) {
                    state.additional_bytes = state
                        .additional_bytes
                        .saturating_add(self.columns().saturating_mul(self.rows()));
                }
            }
            ChildVtOperation::Control(_)
            | ChildVtOperation::Cursor(_)
            | ChildVtOperation::Tab(_)
            | ChildVtOperation::Erase(_)
            | ChildVtOperation::Edit(_)
            | ChildVtOperation::Report(_)
            | ChildVtOperation::ScrollRegion { .. } => {}
        }
        Ok(())
    }
}

fn admit_text(state: &mut Admission, text: &str) -> Result<(), ChildVtModelError> {
    if text.len() > MAX_CHILD_VT_TEXT_BYTES {
        return Err(ChildVtModelError::TextLimitExceeded {
            actual: text.len(),
            maximum: MAX_CHILD_VT_TEXT_BYTES,
        });
    }
    // Only a text this long can hold a grapheme past the bound.
    for grapheme in text.graphemes(true).take_while(|_| text.len() > MAX_GRAPHEME_BYTES) {
        if grapheme.len() > MAX_GRAPHEME_BYTES {
            return Err(ChildVtModelError::ByteLimitExceeded {
                actual: grapheme.len(),
                maximum: MAX_GRAPHEME_BYTES,
            });
        }
    }
    state.additional_bytes = state.additional_bytes.saturating_add(text_payload_bytes(text));
    Ok(())
}

fn admit_style(state: &mut Admission, style: &ChildVtStyle) -> Result<(), ChildVtModelError> {
    if style.params.len() > MAX_CHILD_VT_STYLE_PARAMS {
        return Err(ChildVtModelError::StyleParametersExceeded {
            actual: style.params.len(),
            maximum: MAX_CHILD_VT_STYLE_PARAMS,
        });
    }
    let current = state.style();
    let next = merge_style(current, &style.params);
    if next.params.len() > MAX_CHILD_VT_STYLE_PARAMS {
        return Err(ChildVtModelError::StyleParametersExceeded {
            actual: next.params.len(),
            maximum: MAX_CHILD_VT_STYLE_PARAMS,
        });
    }
    *current = next;
    Ok(())
}

const MAX_GRAPHEME_BYTES: usize = 4 * 1024;

fn screen_index(screen: ChildVtScreenKind) -> usize {
    match screen {
        ChildVtScreenKind::Primary => 0,
        ChildVtScreenKind::Alternate => 1,
    }
}

pub(super) fn checked_dimensions(
    columns: usize,
    rows: usize,
    limits: ChildVtModelLimits,
) -> Result<(), ChildVtModelError> {
    if columns == 0 || rows == 0 || columns > limits.max_columns || rows > limits.max_rows {
        return Err(ChildVtModelError::InvalidDimensions { columns, rows });
    }
    let visible = columns.checked_mul(rows).and_then(|count| count.checked_mul(2)).ok_or(
        ChildVtModelError::CellLimitExceeded { actual: usize::MAX, maximum: limits.max_cells },
    )?;
    if visible > limits.max_cells {
        return Err(ChildVtModelError::CellLimitExceeded {
            actual: visible,
            maximum: limits.max_cells,
        });
    }
    Ok(())
}

pub(super) fn as_usize(value: u32) -> usize {
    usize::try_from(value).unwrap_or(usize::MAX)
}

pub(super) fn one_based(value: u32, bound: usize) -> usize {
    as_usize(value).saturating_sub(1).min(bound - 1)
}

pub(super) fn text_payload_bytes(text: &str) -> usize {
    text.chars().filter(|character| !character.is_control()).map(char::len_utf8).sum()
}

fn validate_mode(mode: ChildVtMode) -> Result<(), ChildVtModelError> {
    let supported = (mode.private
        && matches!(
            mode.mode,
            1 | ORIGIN_MODE | AUTOWRAP_MODE | 25 | 1000 | 1002 | 1003 | 1006 | 1015 | 1016 | 2004
        ))
        || (!mode.private && matches!(mode.mode, 4 | 20));
    if supported {
        Ok(())
    } else {
        Err(ChildVtModelError::UnsupportedMode { private: mode.private, mode: mode.mode })
    }
}

/// Mutable shadow state the admission pass advances while it walks the operations.
struct Admission {
    active: ChildVtScreenKind,
    primary_style: ChildVtStyle,
    alternate_style: ChildVtStyle,
    modes: Vec<ChildVtMode>,
    additional_bytes: usize,
    /// The screens an alignment pattern of this batch has been counted on.
    aligned: [bool; 2],
}

impl Admission {
    fn new(model: &ChildVtModel) -> Self {
        Self {
            active: model.active,
            primary_style: model.styles[model.primary.style.0].clone(),
            alternate_style: model.styles[model.alternate.style.0].clone(),
            modes: model.modes.clone(),
            additional_bytes: 0,
            aligned: [false; 2],
        }
    }

    /// The style of the active screen.
    fn style(&mut self) -> &mut ChildVtStyle {
        match self.active {
            ChildVtScreenKind::Primary => &mut self.primary_style,
            ChildVtScreenKind::Alternate => &mut self.alternate_style,
        }
    }
}

fn admit_mode(state: &mut Admission, mode: ChildVtMode) -> Result<(), ChildVtModelError> {
    validate_mode(mode)?;
    if !state.modes.iter().any(|entry| entry.private == mode.private && entry.mode == mode.mode) {
        state.modes.push(mode);
        if state.modes.len() > MAX_CHILD_VT_MODES {
            return Err(ChildVtModelError::ModeLimitExceeded {
                actual: state.modes.len(),
                maximum: MAX_CHILD_VT_MODES,
            });
        }
    }
    Ok(())
}
