use sytui_protocol::OwnedStyleAuthoring;

use crate::{EngineError, EngineResult, StyleCacheContext};

#[derive(Clone, Debug, Default)]
pub(crate) struct StyleAuthoringState {
    pub(crate) theme: Option<Box<StyleAuthoringTheme>>,
    pub(crate) changed: bool,
    pub(crate) theme_changed: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct StyleAuthoringNode {
    pub(crate) source: OwnedStyleAuthoring,
    pub(crate) retained_bytes: usize,
    pub(crate) last_context: Option<StyleCacheContext>,
    pub(crate) dirty: bool,
}

impl StyleAuthoringNode {
    pub(crate) fn source_bytes(source: &OwnedStyleAuthoring) -> EngineResult<usize> {
        packet_bytes::<Self>(source)
    }

    pub(crate) fn owned_bytes(&self) -> EngineResult<usize> {
        Self::source_bytes(&self.source)?.checked_add(self.retained_bytes).ok_or_else(overflow)
    }
}

#[derive(Clone, Debug)]
pub(crate) struct StyleAuthoringTheme {
    pub(crate) source: OwnedStyleAuthoring,
    pub(crate) light: bool,
    pub(crate) ascii: bool,
}

impl StyleAuthoringTheme {
    pub(crate) fn source_bytes(source: &OwnedStyleAuthoring) -> EngineResult<usize> {
        packet_bytes::<Self>(source)
    }

    pub(crate) fn validate(source: &OwnedStyleAuthoring) -> EngineResult<()> {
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
