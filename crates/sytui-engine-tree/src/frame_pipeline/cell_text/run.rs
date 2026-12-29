//! The styled run a text node draws, with the source offsets of what it shows.

use sytui_protocol::PropertyValue;

use super::FramePipelineError;
use super::input::input_viewport;
use super::source_map::{parse_source_map, source_blanks};
use crate::{EngineError, InlineFragment, TextAlign, TextRun};

const NATIVE_SOURCE_TEXT: &str = "nativeSourceText";
const NATIVE_SOURCE_MAP: &str = "nativeSourceMap";
const NATIVE_SOURCE_TRACKED: &str = "nativeSourceTracked";

/// Whether the node displays text other than its source, so the display text cannot be
/// rewritten or re-seated without detaching its source offsets.
pub(crate) fn has_source_text(node: &crate::node::RetainedNode) -> bool {
    node.properties.contains_key(NATIVE_SOURCE_TEXT)
        || node.properties.contains_key(NATIVE_SOURCE_MAP)
}

/// The run of a node that draws `painted` in place of its `text`; its source offsets stay those
/// of `text` across the line breaks wrapping added.
pub(super) fn painted_run(
    node: &crate::node::RetainedNode,
    text: &str,
    painted: Option<&str>,
) -> Result<TextRun, FramePipelineError> {
    let Some(painted) = painted else {
        return text_run_for_node(node, text);
    };
    let (before, blanks) = source_blanks(text, painted);
    Ok(text_run_for_node(node, painted)?.with_source_blanks(before, blanks))
}

/// Text rewritten by the flow policy layout measured (clip, ellipsis, line-clamp, and for
/// proportional text the line breaks too); `None` keeps the node text. Source-mapped text and
/// inputs paint unchanged because rewriting would detach their source offsets.
pub(super) fn painted_flow_text(
    node: &crate::node::RetainedNode,
    text: &str,
    width: usize,
    proportional: Option<&crate::TextMeasure>,
) -> Result<Option<String>, FramePipelineError> {
    if has_source_text(node)
        || node.properties.contains_key("value")
        || input_viewport(node)?.is_some()
    {
        return Ok(None);
    }
    let (policy, flows) = crate::layout_mapping::paint_policy(node).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input("text flow style is invalid"))
    })?;
    let ascii = node.resolved_ascii;
    // Element text draws as written while every line fits; proportional text always comes from
    // the flow, which breaks lines like a page.
    let fits = flows
        && !policy.is_authored()
        && proportional.is_none()
        && crate::layout_mapping::text_cells(text).is_ok_and(|(widest, _)| widest <= width);
    Ok((!fits && (flows || policy.is_authored() || proportional.is_some()))
        .then(|| crate::paint_text(text, &policy, width, ascii, proportional)))
}

pub(super) fn text_alignment(
    node: &crate::node::RetainedNode,
) -> Result<TextAlign, FramePipelineError> {
    if let Some(align) = &node.resolved_type.align {
        match align.as_str() {
            "center" => return Ok(TextAlign::Center),
            "end" => return Ok(TextAlign::End),
            "start" => return Ok(TextAlign::Start),
            _ => {}
        }
    }
    match node.styles.get("text-align").or_else(|| node.styles.get("textAlign")) {
        None => Ok(TextAlign::Start),
        Some(PropertyValue::Text(value)) => match value.as_str() {
            "start" => Ok(TextAlign::Start),
            "center" => Ok(TextAlign::Center),
            "end" => Ok(TextAlign::End),
            _ => Err(FramePipelineError::Engine(EngineError::invalid_input(
                "textAlign must be start, center, or end",
            ))),
        },
        Some(_) => {
            Err(FramePipelineError::Engine(EngineError::invalid_input("textAlign must be text")))
        }
    }
}

pub(crate) fn text_run_for_node(
    node: &crate::node::RetainedNode,
    text: &str,
) -> Result<TextRun, FramePipelineError> {
    let style = crate::node_compact::compact_style_for_node(node);
    let tracked = match node.properties.get(NATIVE_SOURCE_TRACKED) {
        None => true,
        Some(PropertyValue::Bool(value)) => *value,
        Some(_) => {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "native source tracking metadata must be boolean",
            )));
        }
    };
    let source_text = match node.properties.get(NATIVE_SOURCE_TEXT) {
        None => None,
        Some(PropertyValue::Text(value)) => Some(value.as_str()),
        Some(_) => {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "native source text metadata must be text",
            )));
        }
    };
    let source_map = match node.properties.get(NATIVE_SOURCE_MAP) {
        None => None,
        Some(PropertyValue::Text(value)) => Some(parse_source_map(value.as_str())?),
        Some(_) => {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "native source mapping metadata must be text",
            )));
        }
    };
    let selectable = match node.properties.get("selectable") {
        None => false,
        Some(PropertyValue::Bool(value)) => *value,
        Some(_) => {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "text selectable metadata must be boolean",
            )));
        }
    };
    if let Some(source_map) = source_map {
        let source_text = source_text.ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "native source mapping metadata requires source text",
            ))
        })?;
        if !tracked {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "native source mappings must remain tracked",
            )));
        }
        return Ok(TextRun::new_with_source_map(text, source_text, source_map, style)?
            .with_selectable(selectable)
            .with_source_owner(node.handle.node().get()));
    }
    if let Some(source_text) = source_text
        && source_text != text
    {
        return Err(FramePipelineError::Engine(EngineError::invalid_input(
            "native source text metadata differs without a source mapping",
        )));
    }
    let run =
        if tracked { TextRun::new(text, style)? } else { TextRun::new_untracked(text, style)? };
    Ok(run.with_selectable(selectable).with_source_owner(node.handle.node().get()))
}

/// The text a node shows on the lines it shares, one row for each of its `parts`.
pub(super) fn shared_line_text(parts: &[InlineFragment]) -> String {
    let mut shown = String::with_capacity(parts.iter().map(|part| part.text.len() + 1).sum());
    for (index, part) in parts.iter().enumerate() {
        if index > 0 {
            shown.push('\n');
        }
        shown.push_str(&part.text);
    }
    shown
}
