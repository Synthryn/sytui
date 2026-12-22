use sytui_protocol::{BoundedText, CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch};

pub(crate) use crate::handle_fixture::handle;

pub(crate) fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("bounded text")
}

pub(crate) fn batch(operations: Vec<Mutation>) -> MutationBatch {
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("valid mutation batch")
}
