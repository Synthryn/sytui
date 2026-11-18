use sytui_protocol::OwnedStyleAuthoring;

use crate::{EngineError, EngineResult, StyleCacheContext};

#[derive(Clone, Debug, Default)]
pub struct StyleAuthoringState {
    pub theme: Option<Box<StyleAuthoringTheme>>,
    pub changed: bool,
    pub theme_changed: bool,
}

#[derive(Clone, Debug)]
pub struct StyleAuthoringNode {
    pub source: OwnedStyleAuthoring,
    pub retained_bytes: usize,
    pub last_context: Option<StyleCacheContext>,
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

#[derive(Clone, Debug)]
pub struct StyleAuthoringTheme {
    pub source: OwnedStyleAuthoring,
    pub light: bool,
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
