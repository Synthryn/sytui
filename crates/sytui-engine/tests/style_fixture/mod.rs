//! One inline style mutation.

use sytui_protocol::{BoundedText, HostHandle, MAX_TEXT_BYTES, Mutation, PropertyValue};

pub(crate) fn style(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle {
        handle,
        name: BoundedText::try_from_str(name, MAX_TEXT_BYTES).expect("name"),
        value,
    }
}
