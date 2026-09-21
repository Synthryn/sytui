use crate::{UnicodeCluster, UnicodeClusterKind, UnicodeProfile};

use super::{
    LineBreakOpportunity, LineLayoutError, WrappedLine, break_classification::classify_boundaries,
    break_rules::is_zero_width_structural,
};

pub(super) fn wrap_clusters(
    clusters: &[UnicodeCluster],
    columns: usize,
    initial_column: usize,
    profile: UnicodeProfile,
) -> Vec<WrappedLine> {
    if clusters.is_empty() {
        return Vec::new();
    }
    let mut lines = Vec::new();
    let mut state = WrapState::new(initial_column);
    let boundary_kinds = classify_boundaries(clusters);

    while state.cursor < clusters.len() {
        let cluster = &clusters[state.cursor];
        if cluster.kind == UnicodeClusterKind::HardBreak {
            push_line(
                &mut lines,
                clusters,
                state.line_start,
                state.cursor,
                state.width,
                LineMaterialization {
                    hard_break: true,
                    overflow: state.line_initial_column.saturating_add(state.width) > columns,
                    initial_column: state.line_initial_column,
                    profile,
                },
            );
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
            finish_overflow_line(&mut lines, clusters, &mut state, columns, profile);
            continue;
        }

        state.width = next_width;
        if boundary_kinds.get(state.cursor) == Some(&LineBreakOpportunity::Allowed) {
            state.last_allowed = Some((state.cursor, state.width));
        }
        state.cursor += 1;
    }

    if state.line_start < clusters.len() {
        push_line(
            &mut lines,
            clusters,
            state.line_start,
            clusters.len(),
            state.width,
            LineMaterialization {
                hard_break: false,
                overflow: state.line_initial_column.saturating_add(state.width) > columns,
                initial_column: state.line_initial_column,
                profile,
            },
        );
    } else if clusters.last().is_some_and(|cluster| cluster.kind == UnicodeClusterKind::HardBreak) {
        push_line(
            &mut lines,
            clusters,
            clusters.len(),
            clusters.len(),
            0,
            LineMaterialization { hard_break: false, overflow: false, initial_column: 0, profile },
        );
    }
    lines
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

#[derive(Clone, Copy, Debug)]
struct LineMaterialization {
    hard_break: bool,
    overflow: bool,
    initial_column: usize,
    profile: UnicodeProfile,
}

fn finish_overflow_line(
    lines: &mut Vec<WrappedLine>,
    clusters: &[UnicodeCluster],
    state: &mut WrapState,
    columns: usize,
    profile: UnicodeProfile,
) {
    if let Some((break_after, break_width)) =
        state.last_allowed.filter(|(index, _)| *index >= state.line_start)
    {
        push_line(
            lines,
            clusters,
            state.line_start,
            break_after + 1,
            break_width,
            LineMaterialization {
                hard_break: false,
                overflow: state.line_initial_column.saturating_add(break_width) > columns,
                initial_column: state.line_initial_column,
                profile,
            },
        );
        state.cursor = break_after + 1;
    } else if state.line_start < state.cursor {
        push_line(
            lines,
            clusters,
            state.line_start,
            state.cursor,
            state.width,
            LineMaterialization {
                hard_break: false,
                overflow: state.line_initial_column.saturating_add(state.width) > columns,
                initial_column: state.line_initial_column,
                profile,
            },
        );
    } else {
        push_line(
            lines,
            clusters,
            state.line_start,
            state.cursor,
            0,
            LineMaterialization {
                hard_break: false,
                overflow: false,
                initial_column: state.line_initial_column,
                profile,
            },
        );
    }
    state.reset_line();
}

fn push_line(
    lines: &mut Vec<WrappedLine>,
    clusters: &[UnicodeCluster],
    start: usize,
    end: usize,
    width: usize,
    materialization: LineMaterialization,
) {
    let source_start = clusters
        .get(start)
        .map(|cluster| cluster.source_start)
        .or_else(|| clusters.get(start.saturating_sub(1)).map(|cluster| cluster.source_end))
        .unwrap_or(0);
    let source_end = clusters
        .get(end.saturating_sub(1))
        .filter(|cluster| cluster.kind != UnicodeClusterKind::HardBreak)
        .map_or(source_start, |cluster| cluster.source_end);
    let mut text = String::new();
    let mut column = materialization.initial_column;
    for cluster in &clusters[start..end] {
        if cluster.kind == UnicodeClusterKind::HardBreak {
            continue;
        }
        if cluster.kind == UnicodeClusterKind::Tab {
            text.push_str(&" ".repeat(cluster_width(cluster, column, materialization.profile)));
        } else {
            text.push_str(&cluster.text);
        }
        column = column.saturating_add(cluster_width(cluster, column, materialization.profile));
    }
    lines.push(WrappedLine {
        text,
        source_start,
        source_end,
        width,
        hard_break: materialization.hard_break,
        overflow: materialization.overflow,
    });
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
                return ("�".to_owned(), 1, false);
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
