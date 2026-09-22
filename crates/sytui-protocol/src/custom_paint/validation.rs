use crate::{
    BoundedText, CURRENT_CUSTOM_PAINT_REVISION, ClipRect, CodecError, LimitError, LimitKind,
    MUTATION_TAG_SET_CUSTOM_PAINT, ProtocolError,
};

use super::{
    CustomPaintCellFallback, CustomPaintFallback, CustomPaintNodeValue, CustomPaintPathCommand,
    CustomPaintPayload, CustomPaintPoint, CustomPaintSemantics, MAX_CUSTOM_PAINT_DIMENSION,
    MAX_CUSTOM_PAINT_ID_BYTES, MAX_CUSTOM_PAINT_PATH_COMMANDS, MAX_CUSTOM_PAINT_SEMANTIC_BYTES,
    MAX_CUSTOM_PAINT_TEXT_BYTES, usize_from_u32,
};

impl CustomPaintPayload {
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
}

impl CustomPaintCellFallback {
    fn validate(&self) -> Result<(), ProtocolError> {
        match self {
            Self::Solid { .. } => Ok(()),
            Self::Text { text, .. } => validate_text(text, false),
        }
    }
}

impl CustomPaintFallback {
    fn validate(&self) -> Result<(), ProtocolError> {
        match self {
            Self::Cell(value) => value.validate(),
            Self::Unsupported { .. } => Ok(()),
        }
    }
}

impl CustomPaintSemantics {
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
}

impl CustomPaintNodeValue {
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
