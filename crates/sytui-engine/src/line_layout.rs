//! Bounded terminal line layout over the engine's Unicode profile.
//!
//! Line layout consumes the already materialized grapheme clusters from the
//! Unicode seam.  It never creates a boundary inside a cluster, and every
//! decision is made from the selected profile rather than the host runtime.

use std::fmt;

use crate::{UnicodeCluster, UnicodeClusterKind, UnicodeInputError, UnicodeProfile};

/// Maximum terminal columns accepted by the native line-layout seam.
pub const MAX_LINE_COLUMNS: usize = 32_768;

/// A boundary that can be used by the terminal line wrapper.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LineBreakOpportunity {
    /// Keep the adjacent clusters on the same line unless a hard bound forces
    /// a grapheme-safe split.
    Prohibited,
    /// Prefer this boundary when the next cluster would exceed the viewport.
    Allowed,
    /// End the current line and consume the hard-break cluster.
    Mandatory,
}

/// One deterministic wrapped line.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WrappedLine {
    /// Materialized display text, excluding a mandatory line terminator.
    pub text: String,
    /// Inclusive source byte offset of the first cluster on this line.
    pub source_start: usize,
    /// Exclusive source byte offset of the last visible cluster on this line.
    pub source_end: usize,
    /// Occupied terminal cells before any viewport clipping.
    pub width: usize,
    /// Whether this line ends at an explicit hard break.
    pub hard_break: bool,
    /// Whether one grapheme is wider than the viewport or starts after a
    /// non-zero initial column.
    pub overflow: bool,
}

impl WrappedLine {
    /// Return whether this line fits entirely within the requested viewport.
    pub const fn fits(&self, columns: usize) -> bool {
        !self.overflow && self.width <= columns
    }
}

/// Error returned by bounded line-layout operations.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum LineLayoutError {
    /// The retained text admission bound was exceeded.
    Input(UnicodeInputError),
    /// A viewport width was zero or exceeded the native bound.
    InvalidColumns { actual: usize, maximum: usize },
    /// An initial occupied column was outside the viewport.
    InvalidInitialColumn { actual: usize, columns: usize },
}

impl fmt::Display for LineLayoutError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Input(error) => error.fmt(formatter),
            Self::InvalidColumns { actual, maximum } => {
                write!(formatter, "line-layout columns must be in 1..={maximum}, got {actual}")
            }
            Self::InvalidInitialColumn { actual, columns } => {
                write!(formatter, "line-layout initial column {actual} exceeds {columns}")
            }
        }
    }
}

impl std::error::Error for LineLayoutError {}

impl From<UnicodeInputError> for LineLayoutError {
    fn from(error: UnicodeInputError) -> Self {
        Self::Input(error)
    }
}

/// Wrap bounded UTF-8 at terminal line-break opportunities.
pub fn wrap_text<T: AsRef<[u8]>>(
    input: T,
    columns: usize,
    profile: UnicodeProfile,
) -> Result<Vec<WrappedLine>, LineLayoutError> {
    wrap_text_at(input, columns, 0, profile)
}

/// Wrap bounded UTF-8 with an explicitly occupied first-line column.
pub fn wrap_text_at<T: AsRef<[u8]>>(
    input: T,
    columns: usize,
    initial_column: usize,
    profile: UnicodeProfile,
) -> Result<Vec<WrappedLine>, LineLayoutError> {
    validate_columns(columns)?;
    if initial_column > columns {
        return Err(LineLayoutError::InvalidInitialColumn { actual: initial_column, columns });
    }
    let segmented = crate::unicode::try_segment_utf8(input.as_ref(), profile)?;
    Ok(wrap_clusters(segmented.clusters(), columns, initial_column, profile))
}

/// Compatibility spelling for callers that name the operation after its
/// line-break policy.
pub fn wrap_line_breaks<T: AsRef<[u8]>>(
    input: T,
    columns: usize,
    profile: UnicodeProfile,
) -> Result<Vec<WrappedLine>, LineLayoutError> {
    wrap_text(input, columns, profile)
}

/// Return the longest grapheme-safe prefix that fits one terminal line.
pub fn hard_bound<T: AsRef<[u8]>>(
    input: T,
    columns: usize,
    profile: UnicodeProfile,
) -> Result<String, LineLayoutError> {
    validate_columns(columns)?;
    let segmented = crate::unicode::try_segment_utf8(input.as_ref(), profile)?;
    Ok(prefix_to_cells(segmented.clusters(), columns, 0, profile).0)
}

/// Truncate one logical line with a grapheme-safe marker when needed.
pub fn truncate_to_cells<T: AsRef<[u8]>, M: AsRef<[u8]>>(
    input: T,
    columns: usize,
    marker: M,
    profile: UnicodeProfile,
) -> Result<String, LineLayoutError> {
    validate_columns(columns)?;
    let segmented = crate::unicode::try_segment_utf8(input.as_ref(), profile)?;
    let clusters = segmented.clusters();
    let (prefix, width, ended_at_break) = prefix_to_cells(clusters, columns, 0, profile);
    if ended_at_break || (width <= columns && line_fits(clusters, columns, profile)) {
        return Ok(prefix);
    }

    let marker_text = materialized_marker(marker.as_ref(), profile)?;
    let marker_width = marker_text.1;
    if marker_width == 0 || marker_width > columns {
        return Ok(prefix_to_cells(clusters, columns, 0, profile).0);
    }
    let prefix_budget = columns - marker_width;
    let prefix = prefix_to_cells(clusters, prefix_budget, 0, profile).0;
    Ok(format!("{prefix}{}", marker_text.0))
}

/// Truncate one logical line with the conventional three-cell ASCII marker.
pub fn truncate_text<T: AsRef<[u8]>>(
    input: T,
    columns: usize,
    profile: UnicodeProfile,
) -> Result<String, LineLayoutError> {
    truncate_to_cells(input, columns, b"...", profile)
}

fn wrap_clusters(
    clusters: &[UnicodeCluster],
    columns: usize,
    initial_column: usize,
    profile: UnicodeProfile,
) -> Vec<WrappedLine> {
    if clusters.is_empty() {
        return Vec::new();
    }
    let mut lines = Vec::new();
    let mut cursor = 0;
    let mut line_start = 0;
    let mut width: usize = 0;
    let mut line_initial_column = initial_column;
    let mut last_allowed: Option<(usize, usize)> = None;

    while cursor < clusters.len() {
        let cluster = &clusters[cursor];
        if cluster.kind == UnicodeClusterKind::HardBreak {
            push_line(
                &mut lines,
                clusters,
                line_start,
                cursor,
                width,
                true,
                line_initial_column.saturating_add(width) > columns,
            );
            cursor += 1;
            line_start = cursor;
            width = 0;
            line_initial_column = 0;
            last_allowed = None;
            continue;
        }

        let next_width = width.saturating_add(cluster_width(
            cluster,
            line_initial_column.saturating_add(width),
            profile,
        ));
        if line_initial_column.saturating_add(next_width) > columns
            && (line_start < cursor || line_initial_column > 0)
        {
            if let Some((break_after, break_width)) =
                last_allowed.filter(|(index, _)| *index >= line_start)
            {
                push_line(
                    &mut lines,
                    clusters,
                    line_start,
                    break_after + 1,
                    break_width,
                    false,
                    line_initial_column.saturating_add(break_width) > columns,
                );
                cursor = break_after + 1;
            } else if line_start < cursor {
                push_line(
                    &mut lines,
                    clusters,
                    line_start,
                    cursor,
                    width,
                    false,
                    line_initial_column.saturating_add(width) > columns,
                );
            } else {
                push_line(&mut lines, clusters, line_start, cursor, 0, false, false);
            }
            line_start = cursor;
            width = 0;
            line_initial_column = 0;
            last_allowed = None;
            continue;
        }

        width = next_width;
        if cursor + 1 < clusters.len()
            && break_opportunity(cluster, &clusters[cursor + 1]) == LineBreakOpportunity::Allowed
        {
            last_allowed = Some((cursor, width));
        }
        cursor += 1;
    }

    if line_start < clusters.len() {
        push_line(
            &mut lines,
            clusters,
            line_start,
            clusters.len(),
            width,
            false,
            line_initial_column.saturating_add(width) > columns,
        );
    } else if clusters.last().is_some_and(|cluster| cluster.kind == UnicodeClusterKind::HardBreak) {
        push_line(&mut lines, clusters, clusters.len(), clusters.len(), 0, false, false);
    }
    lines
}

fn push_line(
    lines: &mut Vec<WrappedLine>,
    clusters: &[UnicodeCluster],
    start: usize,
    end: usize,
    width: usize,
    hard_break: bool,
    overflow: bool,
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
    let text = clusters[start..end]
        .iter()
        .filter(|cluster| cluster.kind != UnicodeClusterKind::HardBreak)
        .map(|cluster| cluster.text.as_str())
        .collect::<String>();
    lines.push(WrappedLine { text, source_start, source_end, width, hard_break, overflow });
}

fn prefix_to_cells(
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
        text.push_str(&cluster.text);
        width = width.saturating_add(cluster_width);
    }
    (text, width, false)
}

fn materialized_marker(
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
        text.push_str(&cluster.text);
        width = width.saturating_add(cluster.width);
    }
    Ok((text, width))
}

fn line_fits(clusters: &[UnicodeCluster], columns: usize, profile: UnicodeProfile) -> bool {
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
    } else {
        cluster.width
    }
}

fn break_opportunity(left: &UnicodeCluster, right: &UnicodeCluster) -> LineBreakOpportunity {
    if left.kind == UnicodeClusterKind::HardBreak {
        return LineBreakOpportunity::Mandatory;
    }
    if right.kind == UnicodeClusterKind::HardBreak {
        return LineBreakOpportunity::Prohibited;
    }
    if left.kind == UnicodeClusterKind::Tab || left.text.chars().all(char::is_whitespace) {
        return LineBreakOpportunity::Allowed;
    }
    let left_character = left.text.chars().last();
    let right_character = right.text.chars().next();
    if right_character.is_some_and(is_opening_punctuation)
        || left_character.is_some_and(is_opening_punctuation)
    {
        return LineBreakOpportunity::Prohibited;
    }
    if left_character.is_some_and(is_break_after_punctuation)
        || (is_cjk_cluster(left) && is_cjk_cluster(right))
        || left.kind == UnicodeClusterKind::Control
    {
        return LineBreakOpportunity::Allowed;
    }
    LineBreakOpportunity::Prohibited
}

fn is_break_after_punctuation(character: char) -> bool {
    matches!(character, '-' | '\u{2010}'..='\u{2015}' | '/' | '\\' | ',' | ';' | ':' | '!' | '?')
}

fn is_opening_punctuation(character: char) -> bool {
    matches!(
        character,
        '(' | '['
            | '{'
            | '<'
            | '«'
            | '‹'
            | '“'
            | '‘'
            | '「'
            | '『'
            | '【'
            | '〔'
            | '〈'
            | '《'
            | '（'
            | '［'
            | '｛'
    )
}

fn is_cjk_cluster(cluster: &UnicodeCluster) -> bool {
    cluster.text.chars().any(|character| {
        matches!(
            character,
            '\u{1100}'..='\u{11ff}'
                | '\u{2e80}'..='\u{9fff}'
                | '\u{ac00}'..='\u{d7ff}'
                | '\u{f900}'..='\u{faff}'
                | '\u{fe30}'..='\u{fe6f}'
                | '\u{ff01}'..='\u{ffef}'
                | '\u{20000}'..='\u{3ffff}'
        )
    })
}

fn validate_columns(columns: usize) -> Result<(), LineLayoutError> {
    if columns == 0 || columns > MAX_LINE_COLUMNS {
        return Err(LineLayoutError::InvalidColumns { actual: columns, maximum: MAX_LINE_COLUMNS });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{hard_bound, truncate_text, wrap_text};
    use crate::{CJK_WIDE_UNICODE_PROFILE, default_unicode_profile};

    #[test]
    fn wraps_at_words_then_falls_back_to_grapheme_boundaries() {
        let lines = wrap_text("ab cd", 3, default_unicode_profile()).expect("wrap");
        assert_eq!(lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(), ["ab ", "cd"]);
        let long = wrap_text("a\u{301}bc", 1, default_unicode_profile()).expect("grapheme wrap");
        assert_eq!(
            long.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(),
            ["a\u{301}", "b", "c"]
        );
    }

    #[test]
    fn wide_clusters_report_overflow_without_invalid_cell_geometry() {
        let lines = wrap_text("界a", 1, default_unicode_profile()).expect("narrow wrap");
        assert_eq!(lines[0].text, "界");
        assert!(lines[0].overflow);
        assert_eq!(lines[1].text, "a");
        let repeated = wrap_text("界界", 1, default_unicode_profile()).expect("repeated wide wrap");
        assert_eq!(repeated.len(), 2);
        assert!(repeated.iter().all(|line| line.overflow));
        let wide = wrap_text("·a", 2, CJK_WIDE_UNICODE_PROFILE).expect("wide profile");
        assert_eq!(wide.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(), ["·", "a"]);
    }

    #[test]
    fn hard_breaks_produce_multiline_ranges_and_truncation_is_safe() {
        let lines = wrap_text("A\r\nB", 4, default_unicode_profile()).expect("multiline wrap");
        assert_eq!(lines.len(), 2);
        assert!(lines[0].hard_break);
        assert_eq!((lines[0].source_start, lines[0].source_end), (0, 1));
        assert_eq!(lines[1].text, "B");
        assert_eq!(
            truncate_text("界abcdef", 5, default_unicode_profile()).expect("truncate"),
            "界..."
        );
        assert_eq!(hard_bound("界abcdef", 1, default_unicode_profile()).expect("hard bound"), "�");
    }
}
