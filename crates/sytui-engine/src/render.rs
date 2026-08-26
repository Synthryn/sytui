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
        collect_text_lines(state, node, &mut lines, profile)?;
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
    profile: UnicodeProfile,
) -> EngineResult<()> {
    if node.kind == NodeKind::Text {
        let text = node.text.as_deref().unwrap_or_default();
        let segmented = crate::unicode::segment_utf8(text.as_bytes(), profile);
        let mut line = String::new();
        let mut saw_hard_break = false;
        for cluster in segmented.clusters() {
            if cluster.kind == UnicodeClusterKind::HardBreak {
                lines.push(std::mem::take(&mut line));
                saw_hard_break = true;
            } else {
                line.push_str(&cluster.text);
            }
        }
        if !saw_hard_break || !line.is_empty() {
            lines.push(line);
        }
    }
    for child in &node.children {
        let child = state
            .nodes
            .get(child)
            .ok_or_else(|| EngineError::internal("retained child disappeared during rendering"))?;
        collect_text_lines(state, child, lines, profile)?;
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
