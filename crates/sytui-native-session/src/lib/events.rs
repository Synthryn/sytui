use crate::{NativeEvent, session::SemanticEvent};

impl From<SemanticEvent> for NativeEvent {
    fn from(event: SemanticEvent) -> Self {
        Self {
            kind: String::from("commit"),
            transaction: event.transaction.to_string(),
            node_count: u32::try_from(event.node_count).unwrap_or(u32::MAX),
            applied: None,
            style_diagnostics: None,
        }
    }
}
