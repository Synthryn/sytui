use super::model::{
    CustomPaintCellFallback, CustomPaintError, CustomPaintFallback, CustomPaintNode,
    CustomPaintPayload, CustomPaintSemantics, CustomPaintUsage,
    MAX_CUSTOM_PAINT_LIST_PATH_COMMANDS, MAX_CUSTOM_PAINT_LIST_PAYLOAD_BYTES,
    MAX_CUSTOM_PAINT_LIST_SEMANTIC_BYTES, MAX_CUSTOM_PAINT_LIST_TEXT_BYTES,
};

const CUSTOM_PAINT_SOLID_PAYLOAD_BYTES: usize = 4;

const CUSTOM_PAINT_PATH_COMMAND_BYTES: usize = 33;

impl CustomPaintUsage {
    fn add(self, other: Self) -> Result<Self, CustomPaintError> {
        let usage = Self {
            payload_bytes: self.payload_bytes.checked_add(other.payload_bytes).ok_or_else(
                || CustomPaintError::overflow("custom paint payload byte count overflowed"),
            )?,
            path_commands: self.path_commands.checked_add(other.path_commands).ok_or_else(
                || CustomPaintError::overflow("custom paint path command count overflowed"),
            )?,
            text_bytes: self.text_bytes.checked_add(other.text_bytes).ok_or_else(|| {
                CustomPaintError::overflow("custom paint text byte count overflowed")
            })?,
            semantic_bytes: self.semantic_bytes.checked_add(other.semantic_bytes).ok_or_else(
                || CustomPaintError::overflow("custom paint semantic byte count overflowed"),
            )?,
        };
        if usage.payload_bytes > MAX_CUSTOM_PAINT_LIST_PAYLOAD_BYTES {
            return Err(CustomPaintError::limit(format!(
                "custom paint payload bytes exceed maximum {MAX_CUSTOM_PAINT_LIST_PAYLOAD_BYTES}"
            )));
        }
        if usage.path_commands > MAX_CUSTOM_PAINT_LIST_PATH_COMMANDS {
            return Err(CustomPaintError::limit(format!(
                "custom paint path commands exceed maximum {MAX_CUSTOM_PAINT_LIST_PATH_COMMANDS}"
            )));
        }
        if usage.text_bytes > MAX_CUSTOM_PAINT_LIST_TEXT_BYTES {
            return Err(CustomPaintError::limit(format!(
                "custom paint text bytes exceed maximum {MAX_CUSTOM_PAINT_LIST_TEXT_BYTES}"
            )));
        }
        if usage.semantic_bytes > MAX_CUSTOM_PAINT_LIST_SEMANTIC_BYTES {
            return Err(CustomPaintError::limit(format!(
                "custom paint semantic bytes exceed maximum {MAX_CUSTOM_PAINT_LIST_SEMANTIC_BYTES}"
            )));
        }
        Ok(usage)
    }

    pub(crate) fn add_node(self, node: &CustomPaintNode) -> Result<Self, CustomPaintError> {
        self.add(node.usage()?)
    }
}

impl CustomPaintPayload {
    pub(super) fn usage(&self) -> Result<CustomPaintUsage, CustomPaintError> {
        match self {
            Self::Solid { .. } => Ok(CustomPaintUsage {
                payload_bytes: CUSTOM_PAINT_SOLID_PAYLOAD_BYTES,
                ..CustomPaintUsage::default()
            }),
            Self::Text { text } => Ok(CustomPaintUsage {
                payload_bytes: text.len().checked_add(1).ok_or_else(|| {
                    CustomPaintError::overflow("custom paint payload byte count overflowed")
                })?,
                text_bytes: text.len(),
                ..CustomPaintUsage::default()
            }),
            Self::Path { commands, .. } => {
                let payload_bytes = commands
                    .len()
                    .checked_mul(CUSTOM_PAINT_PATH_COMMAND_BYTES)
                    .and_then(|bytes| bytes.checked_add(CUSTOM_PAINT_SOLID_PAYLOAD_BYTES))
                    .ok_or_else(|| {
                        CustomPaintError::overflow("custom paint payload byte count overflowed")
                    })?;
                Ok(CustomPaintUsage {
                    payload_bytes,
                    path_commands: commands.len(),
                    ..CustomPaintUsage::default()
                })
            }
        }
    }
}

impl CustomPaintCellFallback {
    pub(super) fn text_bytes(&self) -> usize {
        match self {
            Self::Solid { .. } => 0,
            Self::Text { text, .. } => text.len(),
        }
    }
}

impl CustomPaintFallback {
    pub(super) fn text_bytes(&self) -> usize {
        match self {
            Self::Cell(value) => value.text_bytes(),
            Self::Unsupported { .. } => 0,
        }
    }
}

impl CustomPaintSemantics {
    pub(super) fn metadata_bytes(&self) -> Result<usize, CustomPaintError> {
        self.validate()?;
        self.label
            .len()
            .checked_add(self.value.as_ref().map_or(0, String::len))
            .and_then(|bytes| bytes.checked_add(self.description.as_ref().map_or(0, String::len)))
            .ok_or_else(|| {
                CustomPaintError::overflow("custom paint semantic byte count overflowed")
            })
    }
}

impl CustomPaintNode {
    /// Return checked aggregate usage for this node's payload and metadata.
    ///
    /// # Errors
    ///
    /// Returns an error when usage arithmetic overflows or the node's semantic
    /// metadata is malformed.
    pub fn usage(&self) -> Result<CustomPaintUsage, CustomPaintError> {
        let mut usage = self.payload.usage()?;
        usage.text_bytes = usage
            .text_bytes
            .checked_add(
                self.registration.fallback.as_ref().map_or(0, CustomPaintFallback::text_bytes),
            )
            .ok_or_else(|| CustomPaintError::overflow("custom paint text byte count overflowed"))?;
        usage.semantic_bytes = self.semantics.metadata_bytes()?;
        Ok(usage)
    }
}
