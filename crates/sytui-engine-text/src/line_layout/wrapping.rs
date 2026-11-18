//! Greedy wrapping of clusters into lines with overflow handling and source ranges.

use crate::{UnicodeCluster, UnicodeClusterKind, UnicodeProfile};

use super::{
    LineBreakOpportunity, LineLayoutError, WrappedLine, break_classification::classify_boundaries,
    break_rules::is_zero_width_structural,
};

/// One wrapped line described by cluster indices, before any text is built.
///
/// Scanning produces spans without allocating row text, so a caller can count
/// every physical row while materializing only the rows it needs.
#[derive(Clone, Copy, Debug)]
pub(super) struct LineSpan {
    /// Index of the first cluster on the line.
    pub(super) start: usize,
    /// Exclusive index of the last cluster on the line, excluding its hard break.
    pub(super) end: usize,
    pub(super) width: usize,
    pub(super) hard_break: bool,
    pub(super) overflow: bool,
    pub(super) initial_column: usize,
}

pub(super) fn wrap_clusters(
    clusters: &[UnicodeCluster],
    columns: usize,
    initial_column: usize,
    profile: UnicodeProfile,
) -> Vec<WrappedLine> {
    let mut lines = Vec::new();
    scan_lines(clusters, columns, initial_column, profile, &mut |span| {
        lines.push(materialize_line(clusters, span, profile));
    });
    lines
}

pub(super) fn scan_lines(
    clusters: &[UnicodeCluster],
    columns: usize,
    initial_column: usize,
    profile: UnicodeProfile,
    lines: &mut dyn FnMut(LineSpan),
) {
    if clusters.is_empty() {
        return;
    }
    let mut state = WrapState::new(initial_column);
    let boundary_kinds = classify_boundaries(clusters);

    while state.cursor < clusters.len() {
        let cluster = &clusters[state.cursor];
        if cluster.kind == UnicodeClusterKind::HardBreak {
            lines(LineSpan {
                start: state.line_start,
                end: state.cursor,
                width: state.width,
                hard_break: true,
                overflow: state.line_initial_column.saturating_add(state.width) > columns,
                initial_column: state.line_initial_column,
            });
            state.cursor += 1;
            state.reset_line();
            continue;
        }

        let next_width = state.width.saturating_add(cluster_width(
            cluster,
            state.line_initial_column.saturating_add(state.width),
            profile,
        ));
        if state.line_initial_column.saturating_add(next_width) > columns
            && (state.line_start < state.cursor || state.line_initial_column > 0)
        {
            // A space that would overflow hangs at the end of its row instead of
            // opening a row of its own, and the row ends right after it.
            if state.line_start < state.cursor
                && is_plain_space(cluster)
                && boundary_kinds.get(state.cursor) == Some(&LineBreakOpportunity::Allowed)
            {
                lines(LineSpan {
                    start: state.line_start,
                    end: state.cursor + 1,
                    width: state.width,
                    hard_break: false,
                    overflow: state.line_initial_column.saturating_add(state.width) > columns,
                    initial_column: state.line_initial_column,
                });
                state.cursor += 1;
                state.reset_line();
                continue;
            }
            finish_overflow_line(lines, &mut state, columns);
            continue;
        }

        state.width = next_width;
        if boundary_kinds.get(state.cursor) == Some(&LineBreakOpportunity::Allowed) {
            state.last_allowed = Some((state.cursor, state.width));
        }
        state.cursor += 1;
    }

    if state.line_start < clusters.len() {
        lines(LineSpan {
            start: state.line_start,
            end: clusters.len(),
            width: state.width,
            hard_break: false,
            overflow: state.line_initial_column.saturating_add(state.width) > columns,
            initial_column: state.line_initial_column,
        });
    } else if clusters.last().is_some_and(|cluster| cluster.kind == UnicodeClusterKind::HardBreak) {
        lines(LineSpan {
            start: clusters.len(),
            end: clusters.len(),
            width: 0,
            hard_break: false,
            overflow: false,
            initial_column: 0,
        });
    }
}

#[derive(Debug)]
struct WrapState {
    cursor: usize,
    line_start: usize,
    width: usize,
    line_initial_column: usize,
    last_allowed: Option<(usize, usize)>,
}

impl WrapState {
    fn new(initial_column: usize) -> Self {
        Self {
            cursor: 0,
            line_start: 0,
            width: 0,
            line_initial_column: initial_column,
            last_allowed: None,
        }
    }

    fn reset_line(&mut self) {
        self.line_start = self.cursor;
        self.width = 0;
        self.line_initial_column = 0;
        self.last_allowed = None;
    }
}

fn finish_overflow_line(lines: &mut dyn FnMut(LineSpan), state: &mut WrapState, columns: usize) {
    if let Some((break_after, break_width)) =
        state.last_allowed.filter(|(index, _)| *index >= state.line_start)
    {
        lines(LineSpan {
            start: state.line_start,
            end: break_after + 1,
            width: break_width,
            hard_break: false,
            overflow: state.line_initial_column.saturating_add(break_width) > columns,
            initial_column: state.line_initial_column,
        });
        state.cursor = break_after + 1;
    } else if state.line_start < state.cursor {
        lines(LineSpan {
            start: state.line_start,
            end: state.cursor,
            width: state.width,
            hard_break: false,
            overflow: state.line_initial_column.saturating_add(state.width) > columns,
            initial_column: state.line_initial_column,
        });
    } else {
        lines(LineSpan {
            start: state.line_start,
            end: state.cursor,
            width: 0,
            hard_break: false,
            overflow: false,
            initial_column: state.line_initial_column,
        });
    }
    state.reset_line();
}

/// Source byte range of one span: first cluster start to last visible cluster end.
pub(super) fn span_source_range(clusters: &[UnicodeCluster], span: LineSpan) -> (usize, usize) {
    let source_start = clusters
        .get(span.start)
        .map(|cluster| cluster.source_start)
        .or_else(|| clusters.get(span.start.saturating_sub(1)).map(|cluster| cluster.source_end))
        .unwrap_or(0);
    let source_end = clusters
        .get(span.end.saturating_sub(1))
        .filter(|cluster| cluster.kind != UnicodeClusterKind::HardBreak)
        .map_or(source_start, |cluster| cluster.source_end);
    (source_start, source_end)
}

pub(super) fn materialize_line(
    clusters: &[UnicodeCluster],
    span: LineSpan,
    profile: UnicodeProfile,
) -> WrappedLine {
    let (source_start, source_end) = span_source_range(clusters, span);
    let mut text = String::new();
    let mut column = span.initial_column;
    for cluster in &clusters[span.start..span.end] {
        if cluster.kind == UnicodeClusterKind::HardBreak {
            continue;
        }
        if cluster.kind == UnicodeClusterKind::Tab {
            text.push_str(&" ".repeat(cluster_width(cluster, column, profile)));
        } else {
            text.push_str(&cluster.text);
        }
        column = column.saturating_add(cluster_width(cluster, column, profile));
    }
    WrappedLine {
        text,
        source_start,
        source_end,
        width: span.width,
        hard_break: span.hard_break,
        overflow: span.overflow,
    }
}

pub(super) fn prefix_to_cells(
    clusters: &[UnicodeCluster],
    columns: usize,
    initial_column: usize,
    profile: UnicodeProfile,
) -> (String, usize, bool) {
    let mut text = String::new();
    let mut width = 0;
    for cluster in clusters {
        if cluster.kind == UnicodeClusterKind::HardBreak {
            return (text, width, true);
        }
        let cluster_width = cluster_width(cluster, initial_column.saturating_add(width), profile);
        if initial_column.saturating_add(width).saturating_add(cluster_width) > columns {
            if width == 0 && initial_column == 0 {
                // The placeholder is ambiguous-width, so a CJK profile may not have room for it.
                let placeholder = profile.cell_width("\u{fffd}");
                return if placeholder > columns {
                    (String::new(), 0, false)
                } else {
                    ("\u{fffd}".to_owned(), placeholder, false)
                };
            }
            break;
        }
        if cluster.kind == UnicodeClusterKind::Tab {
            text.push_str(&" ".repeat(cluster_width));
        } else {
            text.push_str(&cluster.text);
        }
        width = width.saturating_add(cluster_width);
    }
    (text, width, false)
}

pub(super) fn materialized_marker(
    input: &[u8],
    profile: UnicodeProfile,
) -> Result<(String, usize), LineLayoutError> {
    let segmented = crate::unicode::try_segment_utf8(input, profile)?;
    let mut text = String::new();
    let mut width: usize = 0;
    for cluster in segmented.clusters() {
        if cluster.kind == UnicodeClusterKind::HardBreak {
            break;
        }
        let cluster_width = cluster_width(cluster, width, profile);
        if cluster.kind == UnicodeClusterKind::Tab {
            text.push_str(&" ".repeat(cluster_width));
        } else {
            text.push_str(&cluster.text);
        }
        width = width.saturating_add(cluster_width);
    }
    Ok((text, width))
}

pub(super) fn line_fits(
    clusters: &[UnicodeCluster],
    columns: usize,
    profile: UnicodeProfile,
) -> bool {
    let mut width: usize = 0;
    for cluster in clusters {
        if cluster.kind == UnicodeClusterKind::HardBreak {
            return true;
        }
        width = width.saturating_add(cluster_width(cluster, width, profile));
        if width > columns {
            return false;
        }
    }
    true
}

fn is_plain_space(cluster: &UnicodeCluster) -> bool {
    cluster.kind == UnicodeClusterKind::Text && cluster.text == " "
}

fn cluster_width(cluster: &UnicodeCluster, column: usize, profile: UnicodeProfile) -> usize {
    if cluster.kind == UnicodeClusterKind::Tab {
        let tab_size = profile.tab_size.max(1);
        tab_size - (column % tab_size)
    } else if is_zero_width_structural(cluster) {
        0
    } else {
        cluster.width
    }
}
