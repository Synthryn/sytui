//! Native semantic admission of borrowed original style authoring.

mod api;
mod assembly;
mod color;
mod colors;
mod conditions;
mod emit;
mod fields;
mod layer;
mod node;
mod ordering;
mod patch;
mod predicate;
mod property_order_data;
mod recipe;
mod storage;
mod theme;
mod utility;
mod utility_color;
mod utility_emit;
mod utility_source;
mod variant_order;

pub use api::{StyleAuthoringCompilation, StyleAuthoringContext, compile_style_authoring};
pub use storage::StyleAuthoringNode;
pub use storage::StyleAuthoringState;
pub use storage::StyleAuthoringTheme;

type AuthoringResult<T> = Result<T, AuthoringError>;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum AuthoringError {
    Packet(sytui_protocol::StyleAuthoringError),
    Invalid(&'static str),
    Unsupported(&'static str),
    Resource(crate::EngineError),
}

impl AuthoringError {
    const fn invalid(field: &'static str) -> Self {
        Self::Invalid(field)
    }
}

impl From<sytui_protocol::StyleAuthoringError> for AuthoringError {
    fn from(error: sytui_protocol::StyleAuthoringError) -> Self {
        Self::Packet(error)
    }
}

impl std::fmt::Display for AuthoringError {
    fn fmt(&self, output: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Packet(error) => error.fmt(output),
            Self::Resource(error) => error.fmt(output),
            Self::Invalid(field) => write!(output, "invalid style authoring {field}"),
            Self::Unsupported(field) => {
                write!(output, "unsupported native style authoring {field}")
            }
        }
    }
}

impl std::error::Error for AuthoringError {}

#[cfg(test)]
mod tests;

impl From<crate::EngineError> for AuthoringError {
    fn from(error: crate::EngineError) -> Self {
        Self::Resource(error)
    }
}
