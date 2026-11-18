//! Construction and validation of custom paint values against the bounded contract.

use super::{
    model::{
        CURRENT_CUSTOM_PAINT_REVISION, CustomPaintCellFallback, CustomPaintError,
        CustomPaintErrorKind, CustomPaintFallback, CustomPaintGeometry, CustomPaintId,
        CustomPaintNode, CustomPaintPathCommand, CustomPaintPayload, CustomPaintPayloadKind,
        CustomPaintRegistration, CustomPaintSemanticRole, CustomPaintSemantics,
        MAX_CUSTOM_PAINT_ID_BYTES, MAX_CUSTOM_PAINT_PATH_COMMANDS, MAX_CUSTOM_PAINT_SEMANTIC_BYTES,
        MAX_CUSTOM_PAINT_TEXT_BYTES,
    },
    rendering::intersect,
};

use crate::{PaintColor, PaintPoint, PaintRect};

impl CustomPaintCellFallback {
    /// Construct a text fallback.
    ///
    /// # Errors
    ///
    /// Returns an error when the fallback text is empty, oversized, or
    /// contains a control character.
    pub fn text(
        text: impl Into<String>,
        foreground: PaintColor,
        background: PaintColor,
    ) -> Result<Self, CustomPaintError> {
        let text = text.into();
        validate_payload_text(&text, "custom paint cell fallback text")?;
        Ok(Self::Text { text, foreground, background })
    }
}

impl CustomPaintSemantics {
    /// Construct generic graphic semantics with a required label.
    ///
    /// # Errors
    ///
    /// Returns an error when `label` is empty, oversized, or contains a
    /// control character.
    pub fn new(label: impl Into<String>) -> Result<Self, CustomPaintError> {
        Self::with_role(CustomPaintSemanticRole::Graphic, label)
    }

    /// Construct semantics with an explicit typed role.
    ///
    /// # Errors
    ///
    /// Returns an error when `label` is empty, oversized, or contains a
    /// control character.
    pub fn with_role(
        role: CustomPaintSemanticRole,
        label: impl Into<String>,
    ) -> Result<Self, CustomPaintError> {
        let label = label.into();
        validate_text(&label, "custom paint semantic label")?;
        Ok(Self { role, label, value: None, description: None })
    }

    /// Set an optional semantic value.
    ///
    /// # Errors
    ///
    /// Returns an error when `value` is empty, oversized, or contains a
    /// control character.
    pub fn with_value(mut self, value: impl Into<String>) -> Result<Self, CustomPaintError> {
        let value = value.into();
        validate_text(&value, "custom paint semantic value")?;
        self.value = Some(value);
        self.validate()?;
        Ok(self)
    }

    /// Set an optional semantic description.
    ///
    /// # Errors
    ///
    /// Returns an error when `description` is empty, oversized, or contains a
    /// control character.
    pub fn with_description(
        mut self,
        description: impl Into<String>,
    ) -> Result<Self, CustomPaintError> {
        let description = description.into();
        validate_text(&description, "custom paint semantic description")?;
        self.description = Some(description);
        self.validate()?;
        Ok(self)
    }
}

impl CustomPaintId {
    /// Construct an identity from the restricted contract vocabulary.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity is empty, oversized, or contains a
    /// character outside the stable identity vocabulary.
    pub fn new(value: impl Into<String>) -> Result<Self, CustomPaintError> {
        let value = value.into();
        if value.is_empty() {
            return Err(CustomPaintError::new(
                CustomPaintErrorKind::InvalidIdentity,
                "custom paint identity must not be empty",
            ));
        }
        if value.len() > MAX_CUSTOM_PAINT_ID_BYTES {
            return Err(CustomPaintError::limit(format!(
                "custom paint identity exceeds maximum {MAX_CUSTOM_PAINT_ID_BYTES} bytes"
            )));
        }
        if !value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_' | b':' | b'/')
        }) {
            return Err(CustomPaintError::new(
                CustomPaintErrorKind::InvalidIdentity,
                "custom paint identity contains a forbidden character",
            ));
        }
        Ok(Self(value))
    }
}

impl CustomPaintPayload {
    /// Validate this payload against a declared schema and node bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the schema differs, text or path budgets are
    /// exceeded, or path geometry escapes the declared bounds.
    pub fn validate(
        &self,
        declared: CustomPaintPayloadKind,
        bounds: PaintRect,
    ) -> Result<(), CustomPaintError> {
        bounds.validate().map_err(|error| CustomPaintError::invalid_bounds(error.to_string()))?;
        if self.kind() != declared {
            return Err(CustomPaintError::invalid_payload(format!(
                "custom paint payload kind {} does not match declared {}",
                self.kind().as_str(),
                declared.as_str()
            )));
        }
        match self {
            Self::Solid { .. } => Ok(()),
            Self::Text { text } => validate_payload_text(text, "custom paint payload text"),
            Self::Path { commands, .. } => {
                if commands.is_empty() {
                    return Err(CustomPaintError::invalid_payload(
                        "custom paint path must contain at least one command",
                    ));
                }
                if commands.len() > MAX_CUSTOM_PAINT_PATH_COMMANDS {
                    return Err(CustomPaintError::limit(format!(
                        "custom paint path has {} commands; maximum is {}",
                        commands.len(),
                        MAX_CUSTOM_PAINT_PATH_COMMANDS
                    )));
                }
                let mut has_segment = false;
                let mut has_cursor = false;
                for command in commands {
                    let points: &[PaintPoint] = match command {
                        CustomPaintPathCommand::MoveTo(point)
                        | CustomPaintPathCommand::LineTo(point) => std::slice::from_ref(point),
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
                        return Err(CustomPaintError::invalid_payload(
                            "custom paint path draws before a move command",
                        ));
                    }
                    if matches!(command, CustomPaintPathCommand::Close) && !has_cursor {
                        return Err(CustomPaintError::invalid_payload(
                            "custom paint path closes before a move command",
                        ));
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
                    if points.iter().any(|point| !point_in_rect(*point, bounds)) {
                        return Err(CustomPaintError::invalid_payload(
                            "custom paint path point is outside declared bounds",
                        ));
                    }
                }
                if !has_segment {
                    return Err(CustomPaintError::invalid_payload(
                        "custom paint path must contain a drawable segment",
                    ));
                }
                Ok(())
            }
        }
    }
}

impl CustomPaintCellFallback {
    /// Validate the fallback text and collection bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when fallback text is empty, oversized, or contains a
    /// control character.
    pub fn validate(&self) -> Result<(), CustomPaintError> {
        match self {
            Self::Solid { .. } => Ok(()),
            Self::Text { text, .. } => {
                validate_payload_text(text, "custom paint cell fallback text")
            }
        }
    }
}

impl CustomPaintFallback {
    /// Validate the fallback policy.
    ///
    /// # Errors
    ///
    /// Returns an error when its portable cell payload is malformed.
    pub fn validate(&self) -> Result<(), CustomPaintError> {
        match self {
            Self::Cell(value) => value.validate(),
            Self::Unsupported { .. } => Ok(()),
        }
    }
}

impl CustomPaintSemantics {
    /// Validate all semantic fields and their aggregate bound.
    ///
    /// # Errors
    ///
    /// Returns an error when a field is empty, oversized, or contains a
    /// control character.
    pub fn validate(&self) -> Result<(), CustomPaintError> {
        if self.label.is_empty() {
            return Err(CustomPaintError::invalid_semantics(
                "custom paint semantic label must not be empty",
            ));
        }
        validate_text(&self.label, "custom paint semantic label")?;
        if let Some(value) = &self.value {
            validate_text(value, "custom paint semantic value")?;
        }
        if let Some(description) = &self.description {
            validate_text(description, "custom paint semantic description")?;
        }
        let bytes = self
            .label
            .len()
            .checked_add(self.value.as_ref().map_or(0, String::len))
            .and_then(|bytes| bytes.checked_add(self.description.as_ref().map_or(0, String::len)))
            .ok_or_else(|| {
                CustomPaintError::overflow("custom paint semantic byte count overflowed")
            })?;
        if bytes > MAX_CUSTOM_PAINT_SEMANTIC_BYTES {
            return Err(CustomPaintError::limit(format!(
                "custom paint semantics exceed maximum {MAX_CUSTOM_PAINT_SEMANTIC_BYTES} bytes"
            )));
        }
        Ok(())
    }
}

impl CustomPaintGeometry {
    /// Validate declared geometry and damage coverage.
    ///
    /// # Errors
    ///
    /// Returns an error when a rectangle is malformed or the damage region
    /// does not contain visible output.
    pub fn validate(self) -> Result<(), CustomPaintError> {
        self.bounds
            .validate()
            .map_err(|error| CustomPaintError::invalid_bounds(error.to_string()))?;
        if let Some(clip) = self.clip {
            clip.validate().map_err(|error| CustomPaintError::invalid_clip(error.to_string()))?;
        }
        self.damage
            .validate()
            .map_err(|error| CustomPaintError::invalid_damage(error.to_string()))?;
        let visible = intersect(self.bounds, self.clip);
        if let Some(visible) = visible
            && !contains(self.damage, visible)
        {
            return Err(CustomPaintError::invalid_damage(
                "custom paint damage must contain clipped output bounds",
            ));
        }
        Ok(())
    }
}

impl CustomPaintRegistration {
    /// Validate this registration against the current engine revision.
    ///
    /// # Errors
    ///
    /// Returns an error when the revision is incompatible or the fallback
    /// policy is missing or malformed.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn validate(&self) -> Result<(), CustomPaintError> {
        CURRENT_CUSTOM_PAINT_REVISION.require_compatible(self.revision).map_err(|_| {
            CustomPaintError::new(
                CustomPaintErrorKind::IncompatibleRevision,
                format!(
                    "custom paint revision {} is incompatible with {}",
                    self.revision, CURRENT_CUSTOM_PAINT_REVISION
                ),
            )
        })?;
        if self.fallback.is_none() {
            return Err(CustomPaintError::new(
                CustomPaintErrorKind::MissingFallback,
                "custom paint registration requires a cell fallback or capability requirement",
            ));
        }
        if let Some(fallback) = &self.fallback {
            fallback.validate()?;
        }
        Ok(())
    }
}

impl CustomPaintNode {
    /// Validate registration, payload, geometry, and semantic metadata.
    ///
    /// # Errors
    ///
    /// Returns an error when the node is not registry-admitted or any of its
    /// version, payload, geometry, fallback, or semantic invariants fail.
    pub fn validate(&self) -> Result<(), CustomPaintError> {
        let Some(authority) = self.authority else {
            return Err(CustomPaintError::new(
                CustomPaintErrorKind::UnknownRegistration,
                format!("custom paint registration {} is not admitted by a registry", self.id()),
            ));
        };
        if !authority.is_valid() {
            return Err(CustomPaintError::new(
                CustomPaintErrorKind::UnknownRegistration,
                "custom paint registry authority is invalid",
            ));
        }
        self.registration.validate()?;
        self.geometry.validate()?;
        self.semantics.validate()?;
        self.payload.validate(self.registration.payload, self.geometry.bounds)
    }
}

pub(super) fn validate_text(value: &str, label: &str) -> Result<(), CustomPaintError> {
    if value.is_empty() {
        return Err(CustomPaintError::invalid_semantics(format!("{label} must not be empty")));
    }
    if value.len() > MAX_CUSTOM_PAINT_TEXT_BYTES {
        return Err(CustomPaintError::limit(format!(
            "{label} exceeds maximum {MAX_CUSTOM_PAINT_TEXT_BYTES} bytes"
        )));
    }
    if value.chars().any(char::is_control) {
        return Err(CustomPaintError::invalid_semantics(format!(
            "{label} contains a control character"
        )));
    }
    Ok(())
}

pub(super) fn validate_payload_text(value: &str, label: &str) -> Result<(), CustomPaintError> {
    if value.is_empty() {
        return Err(CustomPaintError::invalid_payload(format!("{label} must not be empty")));
    }
    if value.len() > MAX_CUSTOM_PAINT_TEXT_BYTES {
        return Err(CustomPaintError::limit(format!(
            "{label} exceeds maximum {MAX_CUSTOM_PAINT_TEXT_BYTES} bytes"
        )));
    }
    if value.chars().any(char::is_control) {
        return Err(CustomPaintError::invalid_payload(format!(
            "{label} contains a control character"
        )));
    }
    Ok(())
}

fn point_in_rect(point: PaintPoint, rect: PaintRect) -> bool {
    let right = i64::from(rect.x) + i64::from(rect.width);
    let bottom = i64::from(rect.y) + i64::from(rect.height);
    i64::from(rect.x) <= i64::from(point.x)
        && i64::from(point.x) <= right
        && i64::from(rect.y) <= i64::from(point.y)
        && i64::from(point.y) <= bottom
}

fn contains(outer: PaintRect, inner: PaintRect) -> bool {
    let outer_right = i64::from(outer.x) + i64::from(outer.width);
    let outer_bottom = i64::from(outer.y) + i64::from(outer.height);
    let inner_right = i64::from(inner.x) + i64::from(inner.width);
    let inner_bottom = i64::from(inner.y) + i64::from(inner.height);
    i64::from(outer.x) <= i64::from(inner.x)
        && i64::from(outer.y) <= i64::from(inner.y)
        && outer_right >= inner_right
        && outer_bottom >= inner_bottom
}
