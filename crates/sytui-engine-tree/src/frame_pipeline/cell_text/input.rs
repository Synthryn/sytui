//! The selection, caret and viewport an input's text is laid out with.

use sytui_engine_text::InputWrap;
use sytui_protocol::PropertyValue;

use super::FramePipelineError;
use crate::{CompactColor, EngineError, TextCursor, TextLayoutOptions, TextSelection};

pub(super) fn input_layout_options(
    node: &crate::node::RetainedNode,
    text: &str,
    source_length: usize,
) -> Result<TextLayoutOptions, FramePipelineError> {
    // Offsets arrive in the value's bytes; a masked field lays out bullets instead.
    let masked = node.masked_value();
    let limit = masked.map_or(source_length, str::len);
    let shown = |offset| {
        masked.map_or(offset, |value| crate::node::RetainedNode::masked_offset(value, offset))
    };
    let selection_start = input_offset(node, "inputSelectionStart", limit)?;
    let selection_end = input_offset(node, "inputSelectionEnd", limit)?;
    let selection = match (selection_start, selection_end) {
        (Some(start), Some(end)) => Some(TextSelection::new(shown(start), shown(end))?),
        _ => None,
    };
    let focused = matches!(node.properties.get("inputFocused"), Some(PropertyValue::Bool(true)));
    let cursor = if focused {
        let offset = input_offset(node, "inputCursor", limit)?.map_or(source_length, shown);
        Some(
            TextCursor::new(offset, crate::CursorShape::Bar, true)
                .with_color(caret_color(node))
                .starting_row(input_flag(node, "inputCursorStartsRow")?),
        )
    } else {
        None
    };
    if node.properties.contains_key("value") && text.len() != source_length {
        return Err(FramePipelineError::Engine(EngineError::internal(
            "input text source length changed during native materialization",
        )));
    }
    Ok(TextLayoutOptions { selection, cursor })
}

/// The authored `caret-color` as RGB, or the colour of the text it stands in: `auto` and
/// `currentcolor` retain nothing. The first sixteen palette colours have no fixed RGB, so they
/// count as no colour.
fn caret_color(node: &crate::node::RetainedNode) -> Option<[u8; 3]> {
    authored_caret_color(node).or_else(|| {
        match crate::node_compact::compact_foreground_for_node(node)? {
            CompactColor::TrueColor { red, green, blue } => Some([red, green, blue]),
            CompactColor::Ansi256(index @ 16..) => {
                let (red, green, blue) = crate::style_color::ansi256_rgb(index);
                Some([red, green, blue])
            }
            _ => None,
        }
    })
}

fn authored_caret_color(node: &crate::node::RetainedNode) -> Option<[u8; 3]> {
    let PropertyValue::Text(value) = node.styles.get("caret-color")? else { return None };
    let hex = value.as_str().strip_prefix("truecolor:")?;
    let channel = |at: usize| u8::from_str_radix(hex.get(at..at + 2)?, 16).ok();
    Some([channel(0)?, channel(2)?, channel(4)?])
}

pub(super) fn input_viewport(
    node: &crate::node::RetainedNode,
) -> Result<Option<(usize, usize, InputWrap)>, FramePipelineError> {
    let top_line = input_offset(node, "inputViewportTopLine", usize::MAX)?;
    let left_column = input_offset(node, "inputViewportLeftColumn", usize::MAX)?;
    match (top_line, left_column) {
        (None, None) => Ok(None),
        (Some(top_line), Some(left_column)) => {
            let wrap = match (input_flag(node, "inputWrap")?, input_flag(node, "inputWordWrap")?) {
                (false, _) => InputWrap::Off,
                (true, false) => InputWrap::Char,
                (true, true) => InputWrap::Word,
            };
            Ok(Some((top_line, left_column, wrap)))
        }
        _ => Err(FramePipelineError::Engine(EngineError::invalid_input(
            "input viewport requires both top-line and left-column offsets",
        ))),
    }
}

fn input_flag(node: &crate::node::RetainedNode, name: &str) -> Result<bool, FramePipelineError> {
    match node.properties.get(name) {
        None => Ok(false),
        Some(PropertyValue::Bool(value)) => Ok(*value),
        Some(_) => Err(FramePipelineError::Engine(EngineError::invalid_input(format!(
            "{name} must be a boolean"
        )))),
    }
}

fn input_offset(
    node: &crate::node::RetainedNode,
    name: &str,
    source_length: usize,
) -> Result<Option<usize>, FramePipelineError> {
    let Some(value) = node.properties.get(name) else {
        return Ok(None);
    };
    let PropertyValue::Integer(value) = value else {
        return Err(FramePipelineError::Engine(EngineError::invalid_input(format!(
            "{name} must be a non-negative integer"
        ))));
    };
    let value = usize::try_from(*value).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(format!(
            "{name} must be a non-negative integer"
        )))
    })?;
    if value > source_length {
        return Err(FramePipelineError::Engine(EngineError::invalid_input(format!(
            "{name} exceeds the input source length"
        ))));
    }
    Ok(Some(value))
}
