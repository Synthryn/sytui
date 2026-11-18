use sytui_protocol::OwnedStyleAuthoring;

use crate::{EngineError, EngineResult, StyleCacheContext};

/// Retained authoring state of one engine: the active theme and change flags.
#[derive(Clone, Debug, Default)]
pub struct StyleAuthoringState {
    /// Authored theme, when one is set.
    pub theme: Option<Box<StyleAuthoringTheme>>,
    /// Whether any node authoring changed since the last drain.
    pub changed: bool,
    /// Whether the theme changed since the last drain.
    pub theme_changed: bool,
}

/// Retained authoring source of one node.
#[derive(Clone, Debug)]
pub struct StyleAuthoringNode {
    /// Decoded authoring packet.
    pub source: OwnedStyleAuthoring,
    /// Bytes retained beyond the packet itself.
    pub retained_bytes: usize,
    /// Context the authoring was last evaluated in.
    pub last_context: Option<StyleCacheContext>,
    /// Whether the node needs re-evaluation.
    pub dirty: bool,
}

impl StyleAuthoringNode {
    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn source_bytes(source: &OwnedStyleAuthoring) -> EngineResult<usize> {
        packet_bytes::<Self>(source)
    }

    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn owned_bytes(&self) -> EngineResult<usize> {
        Self::source_bytes(&self.source)?.checked_add(self.retained_bytes).ok_or_else(overflow)
    }
}

/// Authored theme source with its light and ascii flags.
#[derive(Clone, Debug)]
pub struct StyleAuthoringTheme {
    /// Decoded authoring packet.
    pub source: OwnedStyleAuthoring,
    /// Whether the light color scheme is active.
    pub light: bool,
    /// Whether the ascii-only fallback is active.
    pub ascii: bool,
}

impl StyleAuthoringTheme {
    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn source_bytes(source: &OwnedStyleAuthoring) -> EngineResult<usize> {
        packet_bytes::<Self>(source)
    }

    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn validate(source: &OwnedStyleAuthoring) -> EngineResult<()> {
        let view = source.view().map_err(|error| EngineError::invalid_input(error.to_string()))?;
        super::theme::Theme::read(&view)
            .map(|_| ())
            .map_err(|error| EngineError::invalid_input(error.to_string()))
    }
}

fn packet_bytes<T>(source: &OwnedStyleAuthoring) -> EngineResult<usize> {
    source
        .allocation_bytes()
        .and_then(|bytes| bytes.checked_add(core::mem::size_of::<T>()))
        .ok_or_else(overflow)
}

fn overflow() -> EngineError {
    EngineError::invalid_input("style authoring ownership storage overflowed")
}
