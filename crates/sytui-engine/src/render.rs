use std::fmt::Write;

use crate::{
    EngineError, EngineErrorKind, EngineResult, EngineState, NodeKind, UnicodeClusterKind,
    UnicodeProfile,
};

const CLEAR_AND_HOME: &str = "\x1b[2J\x1b[H";

/// Deterministic ANSI output from one retained-tree snapshot.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnsiFrame {
    ansi: String,
    columns: u16,
    rows: u16,
}

impl AnsiFrame {
    pub fn as_str(&self) -> &str {
        &self.ansi
    }

    pub fn bytes(&self) -> &[u8] {
        self.ansi.as_bytes()
    }

    pub const fn columns(&self) -> u16 {
        self.columns
    }

    pub const fn rows(&self) -> u16 {
        self.rows
    }
}

pub(crate) fn render(
    state: &EngineState,
    columns: u16,
    profile: UnicodeProfile,
) -> EngineResult<AnsiFrame> {
    if columns == 0 {
        return Err(EngineError::new(
            EngineErrorKind::InvalidInput,
            "render columns must be greater than zero",
        ));
    }
    let mut lines = Vec::new();
    for root in &state.roots {
        let node = state
            .nodes
            .get(root)
            .ok_or_else(|| EngineError::internal("retained root disappeared during rendering"))?;
        collect_text_lines(state, node, &mut lines, columns, profile)?;
    }
    if lines.is_empty() {
        lines.push(String::new());
    }
    if lines.len() > usize::from(u16::MAX) {
        return Err(EngineError::invalid_state("render output has too many rows"));
    }
    let mut ansi = String::with_capacity(
        CLEAR_AND_HOME.len() + lines.len() * usize::from(columns).saturating_add(2),
    );
    ansi.push_str(CLEAR_AND_HOME);
    for line in &lines {
        let clipped = clip_to_columns(line, columns, profile);
        ansi.push_str(&clipped);
        ansi.push_str("\r\n");
    }
    let rows = u16::try_from(lines.len())
        .map_err(|_| EngineError::invalid_state("render output has too many rows"))?;
    Ok(AnsiFrame { ansi, columns, rows })
}

fn collect_text_lines(
    state: &EngineState,
    node: &crate::node::RetainedNode,
    lines: &mut Vec<String>,
    columns: u16,
    profile: UnicodeProfile,
) -> EngineResult<()> {
    if node.kind == NodeKind::Text {
        let text = node.text.as_deref().unwrap_or_default();
        let wrapped = crate::line_layout::wrap_text(text, usize::from(columns), profile)
            .map_err(|error| EngineError::invalid_input(error.to_string()))?;
        if wrapped.is_empty() {
            lines.push(String::new());
        } else {
            let wrapped_len = wrapped.len();
            let trailing_empty_line = wrapped_len > 1
                && wrapped.last().is_some_and(|line| line.text.is_empty())
                && wrapped.get(wrapped_len.saturating_sub(2)).is_some_and(|line| line.hard_break);
            lines.extend(wrapped.into_iter().enumerate().filter_map(|(index, line)| {
                if trailing_empty_line && index + 1 == wrapped_len { None } else { Some(line.text) }
            }));
        }
    }
    for child in &node.children {
        let child = state
            .nodes
            .get(child)
            .ok_or_else(|| EngineError::internal("retained child disappeared during rendering"))?;
        collect_text_lines(state, child, lines, columns, profile)?;
    }
    Ok(())
}

fn clip_to_columns(text: &str, columns: u16, profile: UnicodeProfile) -> String {
    let columns = usize::from(columns);
    let mut width: usize = 0;
    let mut line = String::new();
    let segmented = crate::unicode::segment_utf8(text.as_bytes(), profile);
    for cluster in segmented.clusters() {
        if cluster.kind == UnicodeClusterKind::HardBreak {
            break;
        }
        if width.saturating_add(cluster.width) > columns {
            if width == 0 {
                line.push('\u{fffd}');
                width = 1;
            }
            break;
        }
        line.push_str(&cluster.text);
        width = width.saturating_add(cluster.width);
    }
    if width < columns {
        let _ = write!(line, "{}", " ".repeat(columns - width));
    }
    line
}
