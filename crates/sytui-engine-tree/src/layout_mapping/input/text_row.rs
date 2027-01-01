//! The line of text an input always keeps.

use sytui_protocol::PropertyValue;

use crate::node::NodeKind;
use crate::node::RetainedNode;
use crate::{LayoutLength, LayoutNode};

pub(super) fn is_input(node: &RetainedNode) -> bool {
    node.kind == NodeKind::Text
        && (matches!(node.properties.get("value"), Some(PropertyValue::Text(_)))
            || matches!(node.properties.get("inputFocused"), Some(PropertyValue::Bool(_))))
}

/// A wrapping input: a text area.
pub(super) fn wraps(node: &RetainedNode) -> bool {
    matches!(node.properties.get("inputWrap"), Some(PropertyValue::Bool(true)))
}

/// An input too low for its border, padding and one line of text, which is `line` tall, gives up
/// padding first and then height, so the text never disappears.
pub(super) fn keep_a_text_row(node: &mut LayoutNode, line: u32) {
    let LayoutLength::Fixed(rows) = node.height else { return };
    let needed = node.border.top + node.border.bottom + line;
    let spare = rows.saturating_sub(needed);
    node.padding.top = node.padding.top.min(spare);
    node.padding.bottom = node.padding.bottom.min(spare - node.padding.top);
    node.height = LayoutLength::Fixed(rows.max(needed));
}
