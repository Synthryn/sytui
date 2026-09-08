//! Bounded terminal line layout over the engine's Unicode profile.
//!
//! Line layout consumes the already materialized grapheme clusters from the
//! Unicode seam.  It never creates a boundary inside a cluster, and every
//! decision is made from the selected profile rather than the host runtime.

use std::fmt;

use crate::{UnicodeCluster, UnicodeClusterKind, UnicodeInputError, UnicodeProfile};
use unicode_width::UnicodeWidthChar;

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
///
/// # Errors
///
/// Returns an error when `input` or the requested columns exceed layout bounds.
pub fn wrap_text<T: AsRef<[u8]>>(
    input: T,
    columns: usize,
    profile: UnicodeProfile,
) -> Result<Vec<WrappedLine>, LineLayoutError> {
    wrap_text_at(input, columns, 0, profile)
}

/// Wrap bounded UTF-8 with an explicitly occupied first-line column.
///
/// # Errors
///
/// Returns an error when `input` or the requested columns exceed layout bounds.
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
///
/// # Errors
///
/// Returns an error when `input` or the requested columns exceed layout bounds.
pub fn wrap_line_breaks<T: AsRef<[u8]>>(
    input: T,
    columns: usize,
    profile: UnicodeProfile,
) -> Result<Vec<WrappedLine>, LineLayoutError> {
    wrap_text(input, columns, profile)
}

/// Return the longest grapheme-safe prefix that fits one terminal line.
///
/// # Errors
///
/// Returns an error when `input` or the requested columns exceed layout bounds.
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
///
/// # Errors
///
/// Returns an error when the input, marker, or requested columns exceed layout bounds.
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
///
/// # Errors
///
/// Returns an error when `input` or the requested columns exceed layout bounds.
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
        if cluster.kind == UnicodeClusterKind::Tab {
            text.push_str(&" ".repeat(cluster_width));
        } else {
            text.push_str(&cluster.text);
        }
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
    } else if is_zero_width_structural(cluster) {
        0
    } else {
        cluster.width
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum BreakClass {
    AK,
    AL,
    AP,
    AS,
    B2,
    BA,
    BB,
    BK,
    CB,
    CJ,
    CL,
    CM,
    CP,
    CR,
    EB,
    EM,
    EX,
    GL,
    HH,
    H2,
    H3,
    HL,
    HY,
    ID,
    IN,
    IS,
    JL,
    JT,
    JV,
    LF,
    NL,
    NS,
    NU,
    OP,
    PO,
    PR,
    QU,
    RI,
    SA,
    SP,
    SY,
    VF,
    VI,
    WJ,
    ZW,
    Zwj,
}

#[derive(Clone, Copy, Debug)]
struct BreakInfo {
    original: BreakClass,
    resolved: BreakClass,
    code_point: u32,
}

#[derive(Debug)]
struct BreakContext {
    infos: Vec<BreakInfo>,
    previous_non_space: Vec<Option<BreakClass>>,
    numeric_before: Vec<bool>,
    numeric_after: Vec<bool>,
    regional_indicator_run: Vec<usize>,
}

fn classify_boundaries(clusters: &[UnicodeCluster]) -> Vec<LineBreakOpportunity> {
    let context = build_break_context(clusters);
    (0..clusters.len().saturating_sub(1))
        .map(|index| classify_boundary(clusters, index, &context))
        .collect()
}

#[expect(
    clippy::too_many_lines,
    reason = "Unicode line-break rule precedence is intentionally kept in one ordered dispatcher"
)]
fn classify_boundary(
    clusters: &[UnicodeCluster],
    left_index: usize,
    context: &BreakContext,
) -> LineBreakOpportunity {
    let Some(left) = clusters.get(left_index) else {
        return LineBreakOpportunity::Prohibited;
    };
    let Some(right) = clusters.get(left_index + 1) else {
        return LineBreakOpportunity::Prohibited;
    };
    let previous_info = context.infos[left_index];
    let next_info = context.infos[left_index + 1];
    let previous = previous_info.resolved;
    let next = next_info.resolved;

    // LB4-LB6: hard breaks are resolved before any other rule.
    if previous == BreakClass::CR && next == BreakClass::LF {
        return LineBreakOpportunity::Prohibited;
    }
    if is_mandatory_class(previous) {
        return LineBreakOpportunity::Mandatory;
    }
    if is_mandatory_class(next) {
        return LineBreakOpportunity::Prohibited;
    }
    if is_marked_space(right) {
        return LineBreakOpportunity::Prohibited;
    }

    // LB28a also applies when a Brahmic base and its virama/visual-form mark
    // are folded into one grapheme cluster by the renderer. Preserve the
    // no-break boundary using the code points inside the clusters.
    if is_brahmic_cluster_boundary(left, right, previous, next, previous_info, next_info) {
        return LineBreakOpportunity::Prohibited;
    }

    // LB7-LB12a: explicit spaces, zero-width controls, combining marks, and
    // non-breaking characters are non-tailorable.
    if matches!(next, BreakClass::SP | BreakClass::ZW) {
        return LineBreakOpportunity::Prohibited;
    }
    if previous == BreakClass::ZW || context.previous_non_space[left_index] == Some(BreakClass::ZW)
    {
        return LineBreakOpportunity::Allowed;
    }
    if previous_info.original == BreakClass::Zwj {
        return LineBreakOpportunity::Prohibited;
    }
    if (matches!(next_info.original, BreakClass::CM | BreakClass::Zwj)
        || (next_info.original == BreakClass::SA && is_mark_category(next_info.code_point)))
        && !matches!(
            previous,
            BreakClass::BK
                | BreakClass::CR
                | BreakClass::LF
                | BreakClass::NL
                | BreakClass::SP
                | BreakClass::ZW
        )
    {
        return LineBreakOpportunity::Prohibited;
    }
    if previous == BreakClass::WJ || next == BreakClass::WJ || previous == BreakClass::GL {
        return LineBreakOpportunity::Prohibited;
    }
    if next == BreakClass::GL
        && !matches!(previous, BreakClass::SP | BreakClass::BA | BreakClass::HY | BreakClass::HH)
    {
        return LineBreakOpportunity::Prohibited;
    }

    // LB13-LB18: punctuation and spaces. These rules deliberately precede
    // the ordinary space rule so that spaces cannot permit a break before a
    // closing mark, nonstarter, or fixed-width break-after character.
    if matches!(next, BreakClass::CL | BreakClass::CP | BreakClass::EX | BreakClass::SY) {
        return LineBreakOpportunity::Prohibited;
    }
    if context.previous_non_space[left_index] == Some(BreakClass::OP) {
        return LineBreakOpportunity::Prohibited;
    }
    if is_initial_quote(next_info, context, left_index, previous) {
        return LineBreakOpportunity::Prohibited;
    }
    if is_final_quote(next_info, context, left_index) {
        return LineBreakOpportunity::Prohibited;
    }
    if next == BreakClass::IS {
        return if previous == BreakClass::SP
            && context.infos.get(left_index + 2).is_some_and(|info| info.resolved == BreakClass::NU)
        {
            LineBreakOpportunity::Allowed
        } else {
            LineBreakOpportunity::Prohibited
        };
    }
    if is_before_nonstarter(context, left_index, next)
        || is_between_double_hyphen(context, left_index, next)
        || is_after_initial_quote(context, left_index)
    {
        return LineBreakOpportunity::Prohibited;
    }
    if previous == BreakClass::SP {
        return LineBreakOpportunity::Allowed;
    }
    if is_unresolved_quote_boundary(context, left_index, previous, next) {
        return LineBreakOpportunity::Prohibited;
    }
    if previous == BreakClass::CB || next == BreakClass::CB {
        return LineBreakOpportunity::Allowed;
    }

    // LB20a-LB25: punctuation, letters, and numeric expressions.
    if is_word_initial_hyphen(context, left_index, previous, next)
        || matches!(next, BreakClass::BA | BreakClass::HH | BreakClass::HY | BreakClass::NS)
        || previous == BreakClass::BB
        || is_hebrew_hyphen_boundary(context, left_index, previous, next)
        || (previous == BreakClass::SY && next == BreakClass::HL)
        || next == BreakClass::IN
        || is_numeric_boundary(context, left_index, previous, next)
    {
        return LineBreakOpportunity::Prohibited;
    }

    // LB26-LB29: Korean syllable blocks, alphabetic words, Brahmic syllables,
    // and infix punctuation.
    if is_hangul_boundary(previous, next)
        || (is_hangul(previous) && next == BreakClass::PO)
        || (previous == BreakClass::PR && is_hangul(next))
        || (is_word(previous) && is_word(next))
        || (is_brahmic_boundary(context, left_index, previous, next)
            && !(previous == BreakClass::AP && has_brahmic_start_after_first(left)))
        || (previous == BreakClass::IS && is_word(next))
    {
        return LineBreakOpportunity::Prohibited;
    }

    // LB30: retain the UAX East_Asian_Width distinction instead of using a
    // script-range approximation for fullwidth opening and closing marks.
    if is_letter_or_number(previous)
        && next == BreakClass::OP
        && !is_east_asian(context.infos[left_index + 1].code_point)
    {
        return LineBreakOpportunity::Prohibited;
    }
    if previous == BreakClass::CP
        && is_letter_or_number(next)
        && !is_east_asian(previous_info.code_point)
    {
        return LineBreakOpportunity::Prohibited;
    }
    if previous == BreakClass::RI && next == BreakClass::RI {
        return if context.regional_indicator_run[left_index] % 2 == 0 {
            LineBreakOpportunity::Allowed
        } else {
            LineBreakOpportunity::Prohibited
        };
    }
    if is_emoji_modifier_boundary(left, right, previous, next) {
        return LineBreakOpportunity::Prohibited;
    }

    LineBreakOpportunity::Allowed
}

fn build_break_context(clusters: &[UnicodeCluster]) -> BreakContext {
    let mut infos = Vec::with_capacity(clusters.len());
    let mut previous_original = None;
    for cluster in clusters {
        let original = line_break_class(cluster);
        let code_point = first_code_point(Some(cluster));
        let resolved = resolve_class(
            original,
            code_point,
            previous_original,
            infos.last().map(|info: &BreakInfo| info.resolved),
        );
        infos.push(BreakInfo { original, resolved, code_point });
        previous_original = Some(original);
    }

    let mut previous_non_space = Vec::with_capacity(clusters.len());
    let mut numeric_before = Vec::with_capacity(clusters.len());
    let mut numeric_after = vec![false; clusters.len()];
    let mut regional_indicator_run = Vec::with_capacity(clusters.len());

    let mut nearest_non_space = None;
    let mut nearest_numeric_before = None;
    let mut regional_count = 0;
    for (index, cluster) in clusters.iter().enumerate() {
        let value = infos[index].resolved;
        numeric_before.push(nearest_numeric_before == Some(BreakClass::NU));
        if !is_numeric_separator(value) {
            nearest_numeric_before = Some(value);
        }

        if infos[index].original == BreakClass::RI {
            regional_count += cluster
                .text
                .chars()
                .filter(|character| {
                    line_break_class_for_code_point(u32::from(*character)) == BreakClass::RI
                })
                .count();
        } else {
            regional_count = 0;
        }
        regional_indicator_run.push(regional_count);
        if value != BreakClass::SP {
            nearest_non_space = Some(value);
        }
        previous_non_space.push(nearest_non_space);
    }

    let mut nearest_numeric_after = None;
    for index in (0..clusters.len()).rev() {
        numeric_after[index] = nearest_numeric_after == Some(BreakClass::NU);
        let value = infos[index].resolved;
        if !is_numeric_after_separator(value) {
            nearest_numeric_after = Some(value);
        }
    }

    BreakContext {
        infos,
        previous_non_space,
        numeric_before,
        numeric_after,
        regional_indicator_run,
    }
}

fn resolve_class(
    original: BreakClass,
    code_point: u32,
    previous_original: Option<BreakClass>,
    previous_resolved: Option<BreakClass>,
) -> BreakClass {
    match original {
        BreakClass::CJ => BreakClass::NS,
        BreakClass::SA => {
            if is_mark_category(code_point)
                && previous_original.is_some_and(|value| {
                    !matches!(
                        value,
                        BreakClass::BK
                            | BreakClass::CR
                            | BreakClass::LF
                            | BreakClass::NL
                            | BreakClass::SP
                            | BreakClass::ZW
                    )
                })
            {
                previous_resolved.unwrap_or(BreakClass::AL)
            } else {
                BreakClass::AL
            }
        }
        BreakClass::CM | BreakClass::Zwj => {
            if previous_original.is_some_and(|value| {
                !matches!(
                    value,
                    BreakClass::BK
                        | BreakClass::CR
                        | BreakClass::LF
                        | BreakClass::NL
                        | BreakClass::SP
                        | BreakClass::ZW
                )
            }) {
                previous_resolved.unwrap_or(BreakClass::AL)
            } else {
                BreakClass::AL
            }
        }
        value => value,
    }
}

fn line_break_class(cluster: &UnicodeCluster) -> BreakClass {
    let first = first_code_point(Some(cluster));
    let has_following_mark = cluster.text.chars().skip(1).any(|character| {
        matches!(
            line_break_class_for_code_point(u32::from(character)),
            BreakClass::CM | BreakClass::Zwj
        )
    });
    if has_following_mark && matches!(first, 0x20 | 0x200d) {
        // LB9/LB10 move marks following SPACE or ZWJ onto the cluster's
        // effective class so a grapheme-safe boundary remains non-breaking.
        return BreakClass::CM;
    }
    match cluster.kind {
        UnicodeClusterKind::HardBreak => BreakClass::BK,
        UnicodeClusterKind::Tab => BreakClass::BA,
        _ => line_break_class_for_code_point(first),
    }
}

fn is_marked_space(cluster: &UnicodeCluster) -> bool {
    first_code_point(Some(cluster)) == 0x20
        && cluster.text.chars().skip(1).any(|character| {
            matches!(
                line_break_class_for_code_point(u32::from(character)),
                BreakClass::CM | BreakClass::Zwj
            )
        })
}

fn is_zero_width_structural(cluster: &UnicodeCluster) -> bool {
    matches!(line_break_class(cluster), BreakClass::WJ | BreakClass::ZW | BreakClass::Zwj)
        && cluster.text.chars().all(|character| character.width().unwrap_or(0) == 0)
}

fn is_mandatory_class(value: BreakClass) -> bool {
    matches!(value, BreakClass::BK | BreakClass::CR | BreakClass::LF | BreakClass::NL)
}

fn is_before_nonstarter(context: &BreakContext, left_index: usize, next: BreakClass) -> bool {
    next == BreakClass::NS
        && matches!(context.previous_non_space[left_index], Some(BreakClass::CL | BreakClass::CP))
}

fn is_between_double_hyphen(context: &BreakContext, left_index: usize, next: BreakClass) -> bool {
    next == BreakClass::B2 && context.previous_non_space[left_index] == Some(BreakClass::B2)
}

fn is_word_initial_hyphen(
    context: &BreakContext,
    left_index: usize,
    previous: BreakClass,
    next: BreakClass,
) -> bool {
    if !matches!(previous, BreakClass::HY | BreakClass::HH) || !is_word(next) {
        return false;
    }
    let before = left_index
        .checked_sub(1)
        .and_then(|index| context.infos.get(index))
        .map(|info| info.resolved);
    before.is_none()
        || before.is_some_and(|value| {
            matches!(
                value,
                BreakClass::BK
                    | BreakClass::CR
                    | BreakClass::LF
                    | BreakClass::NL
                    | BreakClass::SP
                    | BreakClass::ZW
                    | BreakClass::CB
                    | BreakClass::GL
            )
        })
}

fn is_hebrew_hyphen_boundary(
    context: &BreakContext,
    left_index: usize,
    previous: BreakClass,
    next: BreakClass,
) -> bool {
    matches!(previous, BreakClass::HY | BreakClass::HH)
        && next != BreakClass::HL
        && left_index > 0
        && context.infos[left_index - 1].resolved == BreakClass::HL
}

fn is_numeric_boundary(
    context: &BreakContext,
    left_index: usize,
    previous: BreakClass,
    next: BreakClass,
) -> bool {
    if (is_word(previous) && next == BreakClass::NU)
        || (previous == BreakClass::NU && is_word(next))
        || (previous == BreakClass::PR && is_ideographic(next))
        || (is_ideographic(previous) && next == BreakClass::PO)
        || ((previous == BreakClass::PR || previous == BreakClass::PO) && is_word(next))
        || (is_word(previous) && matches!(next, BreakClass::PR | BreakClass::PO))
    {
        return true;
    }
    if matches!(next, BreakClass::PO | BreakClass::PR) {
        if previous == BreakClass::NU {
            return true;
        }
        if matches!(previous, BreakClass::CL | BreakClass::CP) && context.numeric_before[left_index]
        {
            return true;
        }
        if matches!(previous, BreakClass::IS | BreakClass::SY) && context.numeric_before[left_index]
        {
            return true;
        }
    }
    if next == BreakClass::NU {
        if matches!(previous, BreakClass::HY | BreakClass::IS)
            || (previous == BreakClass::SY && context.numeric_before[left_index])
        {
            return true;
        }
        if matches!(previous, BreakClass::PR | BreakClass::PO) && context.numeric_after[left_index]
        {
            return true;
        }
        if matches!(previous, BreakClass::OP | BreakClass::PR | BreakClass::PO)
            && context.numeric_after[left_index]
        {
            return true;
        }
        if previous == BreakClass::NU {
            return true;
        }
    }
    matches!(previous, BreakClass::PR | BreakClass::PO)
        && next == BreakClass::OP
        && context.numeric_after[left_index]
}

fn is_numeric_separator(value: BreakClass) -> bool {
    matches!(value, BreakClass::SY | BreakClass::IS)
}

fn is_numeric_after_separator(value: BreakClass) -> bool {
    matches!(value, BreakClass::OP | BreakClass::IS | BreakClass::SY)
}

fn is_hangul_boundary(previous: BreakClass, next: BreakClass) -> bool {
    match previous {
        BreakClass::JL => {
            matches!(next, BreakClass::JL | BreakClass::JV | BreakClass::H2 | BreakClass::H3)
        }
        BreakClass::JV | BreakClass::H2 => matches!(next, BreakClass::JV | BreakClass::JT),
        BreakClass::JT | BreakClass::H3 => next == BreakClass::JT,
        _ => false,
    }
}

fn is_hangul(value: BreakClass) -> bool {
    matches!(
        value,
        BreakClass::JL | BreakClass::JV | BreakClass::JT | BreakClass::H2 | BreakClass::H3
    )
}

fn is_brahmic_boundary(
    context: &BreakContext,
    left_index: usize,
    previous: BreakClass,
    next: BreakClass,
) -> bool {
    let previous_is_dotted_circle = context.infos[left_index].code_point == 0x25cc;
    let next_is_dotted_circle = context.infos[left_index + 1].code_point == 0x25cc;
    let previous_start =
        matches!(previous, BreakClass::AK | BreakClass::AS) || previous_is_dotted_circle;
    let next_start = matches!(next, BreakClass::AK | BreakClass::AS) || next_is_dotted_circle;
    if previous == BreakClass::AP && next_start {
        return true;
    }
    if previous_start && matches!(next, BreakClass::VF | BreakClass::VI) {
        return true;
    }
    if previous == BreakClass::VI && next_start {
        let before = left_index.checked_sub(1).and_then(|index| context.infos.get(index));
        if before.is_some_and(|info| {
            matches!(info.resolved, BreakClass::AK | BreakClass::AS) || info.code_point == 0x25cc
        }) {
            return true;
        }
    }
    if previous_start && next_start {
        let after = context.infos.get(left_index + 2);
        if after.is_some_and(|info| info.resolved == BreakClass::VF) {
            return true;
        }
    }
    false
}

fn has_brahmic_start_after_first(cluster: &UnicodeCluster) -> bool {
    cluster.text.chars().skip(1).any(|character| {
        matches!(
            line_break_class_for_code_point(u32::from(character)),
            BreakClass::AK | BreakClass::AS
        )
    })
}

fn has_brahmic_mark_after_first(cluster: &UnicodeCluster, class: BreakClass) -> bool {
    let mut found = false;
    for character in cluster.text.chars().skip(1) {
        let code_point = u32::from(character);
        let value = line_break_class_for_code_point(code_point);
        if value == class {
            found = true;
        } else if found
            && (matches!(value, BreakClass::AK | BreakClass::AS) || code_point == 0x25cc)
        {
            return false;
        }
    }
    found
}

fn is_brahmic_cluster_boundary(
    left: &UnicodeCluster,
    right: &UnicodeCluster,
    previous: BreakClass,
    next: BreakClass,
    previous_info: BreakInfo,
    next_info: BreakInfo,
) -> bool {
    let previous_start =
        matches!(previous, BreakClass::AK | BreakClass::AS) || previous_info.code_point == 0x25cc;
    let next_start =
        matches!(next, BreakClass::AK | BreakClass::AS) || next_info.code_point == 0x25cc;
    previous_start
        && next_start
        && (has_brahmic_mark_after_first(left, BreakClass::VI)
            || has_brahmic_mark_after_first(right, BreakClass::VF))
}

fn is_letter_or_number(value: BreakClass) -> bool {
    is_word(value) || value == BreakClass::NU
}

fn is_word(value: BreakClass) -> bool {
    matches!(value, BreakClass::AL | BreakClass::HL)
}

fn is_ideographic(value: BreakClass) -> bool {
    matches!(value, BreakClass::ID | BreakClass::EB | BreakClass::EM)
}

fn is_initial_quote(
    right: BreakInfo,
    context: &BreakContext,
    left_index: usize,
    previous: BreakClass,
) -> bool {
    if right.original != BreakClass::QU || !is_pi(right.code_point) {
        return false;
    }
    if matches!(
        previous,
        BreakClass::BK
            | BreakClass::CR
            | BreakClass::LF
            | BreakClass::NL
            | BreakClass::OP
            | BreakClass::QU
            | BreakClass::GL
    ) {
        return true;
    }
    if matches!(previous, BreakClass::SP | BreakClass::ZW) {
        return false;
    }
    let left_east_asian = is_east_asian(context.infos[left_index].code_point);
    let following_east_asian =
        context.infos.get(left_index + 2).is_some_and(|info| is_east_asian(info.code_point));
    !left_east_asian || !following_east_asian
}

fn is_after_initial_quote(context: &BreakContext, left_index: usize) -> bool {
    let mut quote_index = left_index;
    while quote_index > 0 && context.infos[quote_index].resolved == BreakClass::SP {
        quote_index -= 1;
    }
    let quote = context.infos[quote_index];
    if quote.original != BreakClass::QU || !is_pi(quote.code_point) || quote_index >= left_index {
        return false;
    }
    quote_index == 0
        || context.infos.get(quote_index - 1).is_some_and(|info| {
            matches!(
                info.resolved,
                BreakClass::BK
                    | BreakClass::CR
                    | BreakClass::LF
                    | BreakClass::NL
                    | BreakClass::OP
                    | BreakClass::QU
                    | BreakClass::GL
                    | BreakClass::SP
                    | BreakClass::ZW
            )
        })
}

fn is_final_quote(right: BreakInfo, context: &BreakContext, left_index: usize) -> bool {
    if right.original != BreakClass::QU || !is_pf(right.code_point) {
        return false;
    }
    context.infos.get(left_index + 2).is_none_or(|info| {
        matches!(
            info.resolved,
            BreakClass::SP
                | BreakClass::GL
                | BreakClass::WJ
                | BreakClass::CL
                | BreakClass::QU
                | BreakClass::CP
                | BreakClass::EX
                | BreakClass::IS
                | BreakClass::SY
                | BreakClass::BK
                | BreakClass::CR
                | BreakClass::LF
                | BreakClass::NL
                | BreakClass::ZW
        )
    })
}

fn is_unresolved_quote_boundary(
    context: &BreakContext,
    left_index: usize,
    previous: BreakClass,
    next: BreakClass,
) -> bool {
    let left = context.infos[left_index];
    let right = context.infos[left_index + 1];
    if next == BreakClass::QU
        && !is_pi(right.code_point)
        && previous != BreakClass::SP
        && previous != BreakClass::ZW
    {
        return true;
    }
    if previous == BreakClass::QU && !is_pf(left.code_point) {
        return true;
    }
    if next == BreakClass::QU
        && !is_pi(right.code_point)
        && !is_pf(right.code_point)
        && (!is_east_asian(left.code_point)
            || context.infos.get(left_index + 2).is_none_or(|info| !is_east_asian(info.code_point)))
    {
        return true;
    }
    previous == BreakClass::QU
        && (left_index == 0 || !is_east_asian(context.infos[left_index - 1].code_point))
}

fn is_emoji_modifier_boundary(
    _left: &UnicodeCluster,
    _right: &UnicodeCluster,
    previous: BreakClass,
    next: BreakClass,
) -> bool {
    previous == BreakClass::EB && next == BreakClass::EM
}

fn first_code_point(cluster: Option<&UnicodeCluster>) -> u32 {
    let Some(cluster) = cluster else {
        return 0xfffd;
    };
    if cluster.kind == UnicodeClusterKind::Control {
        if let Some(value) = cluster.text.strip_prefix("\\x") {
            return u32::from_str_radix(value, 16).unwrap_or(0xfffd);
        }
        if let Some(value) =
            cluster.text.strip_prefix("\\u{").and_then(|value| value.strip_suffix('}'))
        {
            return u32::from_str_radix(value, 16).unwrap_or(0xfffd);
        }
    }
    cluster.text.chars().next().map_or(0xfffd, u32::from)
}

fn is_mark_category(code_point: u32) -> bool {
    MARK_CATEGORY_RANGES.iter().any(|&(start, end)| (start..=end).contains(&code_point))
}

fn is_east_asian(code_point: u32) -> bool {
    EAST_ASIAN_BREAK_RANGES.iter().any(|&(start, end)| (start..=end).contains(&code_point))
        || matches!(
            code_point,
            0x1100..=0x115f
                | 0x2329..=0x232a
                | 0x2e80..=0xa4cf
                | 0xac00..=0xd7a3
                | 0xf900..=0xfaff
                | 0xfe10..=0xfe19
                | 0xfe30..=0xfe6f
                | 0xff00..=0xff60
                | 0xffe0..=0xffe6
                | 0x20000..=0x3fffd
        )
}

fn is_pi(code_point: u32) -> bool {
    QUOTE_PI_RANGES.iter().any(|&(start, end)| (start..=end).contains(&code_point))
}

fn is_pf(code_point: u32) -> bool {
    QUOTE_PF_RANGES.iter().any(|&(start, end)| (start..=end).contains(&code_point))
}

const MARK_CATEGORY_RANGES: &[(u32, u32)] = &[
    (3633, 3633),
    (3636, 3642),
    (3655, 3662),
    (3761, 3761),
    (3764, 3772),
    (3784, 3790),
    (4139, 4158),
    (4182, 4185),
    (4190, 4192),
    (4194, 4196),
    (4199, 4205),
    (4209, 4212),
    (4226, 4237),
    (4239, 4239),
    (4250, 4253),
    (6068, 6099),
    (6109, 6109),
    (6741, 6750),
    (6752, 6780),
    (43493, 43493),
    (43643, 43645),
    (43696, 43696),
    (43698, 43700),
    (43703, 43704),
    (43710, 43711),
    (43713, 43713),
    (71453, 71467),
];

const EAST_ASIAN_BREAK_RANGES: &[(u32, u32)] = &[
    (9001, 9001),
    (12296, 12296),
    (12298, 12298),
    (12300, 12300),
    (12302, 12302),
    (12304, 12304),
    (12308, 12308),
    (12310, 12310),
    (12312, 12312),
    (12314, 12314),
    (12317, 12317),
    (65047, 65047),
    (65077, 65077),
    (65079, 65079),
    (65081, 65081),
    (65083, 65083),
    (65085, 65085),
    (65087, 65087),
    (65089, 65089),
    (65091, 65091),
    (65095, 65095),
    (65113, 65113),
    (65115, 65115),
    (65117, 65117),
    (65288, 65288),
    (65339, 65339),
    (65371, 65371),
    (65375, 65375),
    (65378, 65378),
];

const QUOTE_PI_RANGES: &[(u32, u32)] = &[
    (171, 171),
    (8216, 8216),
    (8219, 8220),
    (8223, 8223),
    (8249, 8249),
    (11778, 11778),
    (11780, 11780),
    (11785, 11785),
    (11788, 11788),
    (11804, 11804),
    (11808, 11808),
];

const QUOTE_PF_RANGES: &[(u32, u32)] = &[
    (187, 187),
    (8217, 8217),
    (8221, 8221),
    (8250, 8250),
    (11779, 11779),
    (11781, 11781),
    (11786, 11786),
    (11789, 11789),
    (11805, 11805),
    (11809, 11809),
];

fn line_break_class_for_code_point(code_point: u32) -> BreakClass {
    let mut low = 0;
    let mut high = LINE_BREAK_RANGES.len();
    while low < high {
        let middle = low + (high - low) / 2;
        let (start, end, value) = LINE_BREAK_RANGES[middle];
        if code_point < start {
            high = middle;
        } else if code_point > end {
            low = middle + 1;
        } else {
            return value;
        }
    }
    BreakClass::AL
}

// Generated from Unicode 17.0.0 LineBreak.txt (SHA-256
// e6a18fa91f8f6a6f8e534b1d3f128c21ada45bfe152eb6b1bcc5e15fd8ac92e6).
// The omitted classes (AL, AI, SG, and XX) all resolve to AL above.
const LINE_BREAK_RANGES: &[(u32, u32, BreakClass)] = &[
    (0, 8, BreakClass::CM),
    (9, 9, BreakClass::BA),
    (10, 10, BreakClass::LF),
    (11, 12, BreakClass::BK),
    (13, 13, BreakClass::CR),
    (14, 31, BreakClass::CM),
    (32, 32, BreakClass::SP),
    (33, 33, BreakClass::EX),
    (34, 34, BreakClass::QU),
    (36, 36, BreakClass::PR),
    (37, 37, BreakClass::PO),
    (39, 39, BreakClass::QU),
    (40, 40, BreakClass::OP),
    (41, 41, BreakClass::CP),
    (43, 43, BreakClass::PR),
    (44, 44, BreakClass::IS),
    (45, 45, BreakClass::HY),
    (46, 46, BreakClass::IS),
    (47, 47, BreakClass::SY),
    (48, 57, BreakClass::NU),
    (58, 59, BreakClass::IS),
    (63, 63, BreakClass::EX),
    (91, 91, BreakClass::OP),
    (92, 92, BreakClass::PR),
    (93, 93, BreakClass::CP),
    (123, 123, BreakClass::OP),
    (124, 124, BreakClass::BA),
    (125, 125, BreakClass::CL),
    (127, 132, BreakClass::CM),
    (133, 133, BreakClass::NL),
    (134, 159, BreakClass::CM),
    (160, 160, BreakClass::GL),
    (161, 161, BreakClass::OP),
    (162, 162, BreakClass::PO),
    (163, 165, BreakClass::PR),
    (171, 171, BreakClass::QU),
    (173, 173, BreakClass::BA),
    (176, 176, BreakClass::PO),
    (177, 177, BreakClass::PR),
    (180, 180, BreakClass::BB),
    (187, 187, BreakClass::QU),
    (191, 191, BreakClass::OP),
    (712, 712, BreakClass::BB),
    (716, 716, BreakClass::BB),
    (735, 735, BreakClass::BB),
    (768, 859, BreakClass::CM),
    (860, 866, BreakClass::GL),
    (867, 879, BreakClass::CM),
    (894, 894, BreakClass::IS),
    (1155, 1161, BreakClass::CM),
    (1417, 1417, BreakClass::IS),
    (1418, 1418, BreakClass::HH),
    (1423, 1423, BreakClass::PR),
    (1425, 1469, BreakClass::CM),
    (1470, 1470, BreakClass::HH),
    (1471, 1471, BreakClass::CM),
    (1473, 1474, BreakClass::CM),
    (1476, 1477, BreakClass::CM),
    (1478, 1478, BreakClass::EX),
    (1479, 1479, BreakClass::CM),
    (1488, 1514, BreakClass::HL),
    (1519, 1522, BreakClass::HL),
    (1536, 1541, BreakClass::NU),
    (1545, 1547, BreakClass::PO),
    (1548, 1549, BreakClass::IS),
    (1552, 1562, BreakClass::CM),
    (1563, 1563, BreakClass::EX),
    (1564, 1564, BreakClass::CM),
    (1565, 1567, BreakClass::EX),
    (1611, 1631, BreakClass::CM),
    (1632, 1641, BreakClass::NU),
    (1642, 1642, BreakClass::PO),
    (1643, 1644, BreakClass::NU),
    (1648, 1648, BreakClass::CM),
    (1748, 1748, BreakClass::EX),
    (1750, 1756, BreakClass::CM),
    (1757, 1757, BreakClass::NU),
    (1759, 1764, BreakClass::CM),
    (1767, 1768, BreakClass::CM),
    (1770, 1773, BreakClass::CM),
    (1776, 1785, BreakClass::NU),
    (1809, 1809, BreakClass::CM),
    (1840, 1866, BreakClass::CM),
    (1958, 1968, BreakClass::CM),
    (1984, 1993, BreakClass::NU),
    (2027, 2035, BreakClass::CM),
    (2040, 2040, BreakClass::IS),
    (2041, 2041, BreakClass::EX),
    (2045, 2045, BreakClass::CM),
    (2046, 2047, BreakClass::PR),
    (2070, 2073, BreakClass::CM),
    (2075, 2083, BreakClass::CM),
    (2085, 2087, BreakClass::CM),
    (2089, 2093, BreakClass::CM),
    (2137, 2139, BreakClass::CM),
    (2192, 2193, BreakClass::NU),
    (2199, 2207, BreakClass::CM),
    (2250, 2273, BreakClass::CM),
    (2274, 2274, BreakClass::NU),
    (2275, 2307, BreakClass::CM),
    (2362, 2364, BreakClass::CM),
    (2366, 2383, BreakClass::CM),
    (2385, 2391, BreakClass::CM),
    (2402, 2403, BreakClass::CM),
    (2404, 2405, BreakClass::BA),
    (2406, 2415, BreakClass::NU),
    (2433, 2435, BreakClass::CM),
    (2492, 2492, BreakClass::CM),
    (2494, 2500, BreakClass::CM),
    (2503, 2504, BreakClass::CM),
    (2507, 2509, BreakClass::CM),
    (2519, 2519, BreakClass::CM),
    (2530, 2531, BreakClass::CM),
    (2534, 2543, BreakClass::NU),
    (2546, 2547, BreakClass::PO),
    (2553, 2553, BreakClass::PO),
    (2555, 2555, BreakClass::PR),
    (2558, 2558, BreakClass::CM),
    (2561, 2563, BreakClass::CM),
    (2620, 2620, BreakClass::CM),
    (2622, 2626, BreakClass::CM),
    (2631, 2632, BreakClass::CM),
    (2635, 2637, BreakClass::CM),
    (2641, 2641, BreakClass::CM),
    (2662, 2671, BreakClass::NU),
    (2672, 2673, BreakClass::CM),
    (2677, 2677, BreakClass::CM),
    (2689, 2691, BreakClass::CM),
    (2748, 2748, BreakClass::CM),
    (2750, 2757, BreakClass::CM),
    (2759, 2761, BreakClass::CM),
    (2763, 2765, BreakClass::CM),
    (2786, 2787, BreakClass::CM),
    (2790, 2799, BreakClass::NU),
    (2801, 2801, BreakClass::PR),
    (2810, 2815, BreakClass::CM),
    (2817, 2819, BreakClass::CM),
    (2876, 2876, BreakClass::CM),
    (2878, 2884, BreakClass::CM),
    (2887, 2888, BreakClass::CM),
    (2891, 2893, BreakClass::CM),
    (2901, 2903, BreakClass::CM),
    (2914, 2915, BreakClass::CM),
    (2918, 2927, BreakClass::NU),
    (2946, 2946, BreakClass::CM),
    (3006, 3010, BreakClass::CM),
    (3014, 3016, BreakClass::CM),
    (3018, 3021, BreakClass::CM),
    (3031, 3031, BreakClass::CM),
    (3046, 3055, BreakClass::NU),
    (3065, 3065, BreakClass::PR),
    (3072, 3076, BreakClass::CM),
    (3132, 3132, BreakClass::CM),
    (3134, 3140, BreakClass::CM),
    (3142, 3144, BreakClass::CM),
    (3146, 3149, BreakClass::CM),
    (3157, 3158, BreakClass::CM),
    (3170, 3171, BreakClass::CM),
    (3174, 3183, BreakClass::NU),
    (3191, 3191, BreakClass::BB),
    (3201, 3203, BreakClass::CM),
    (3204, 3204, BreakClass::BB),
    (3260, 3260, BreakClass::CM),
    (3262, 3268, BreakClass::CM),
    (3270, 3272, BreakClass::CM),
    (3274, 3277, BreakClass::CM),
    (3285, 3286, BreakClass::CM),
    (3298, 3299, BreakClass::CM),
    (3302, 3311, BreakClass::NU),
    (3315, 3315, BreakClass::CM),
    (3328, 3331, BreakClass::CM),
    (3387, 3388, BreakClass::CM),
    (3390, 3396, BreakClass::CM),
    (3398, 3400, BreakClass::CM),
    (3402, 3405, BreakClass::CM),
    (3415, 3415, BreakClass::CM),
    (3426, 3427, BreakClass::CM),
    (3430, 3439, BreakClass::NU),
    (3449, 3449, BreakClass::PO),
    (3457, 3459, BreakClass::CM),
    (3530, 3530, BreakClass::CM),
    (3535, 3540, BreakClass::CM),
    (3542, 3542, BreakClass::CM),
    (3544, 3551, BreakClass::CM),
    (3558, 3567, BreakClass::NU),
    (3570, 3571, BreakClass::CM),
    (3585, 3642, BreakClass::SA),
    (3647, 3647, BreakClass::PR),
    (3648, 3662, BreakClass::SA),
    (3664, 3673, BreakClass::NU),
    (3674, 3675, BreakClass::BA),
    (3713, 3714, BreakClass::SA),
    (3716, 3716, BreakClass::SA),
    (3718, 3722, BreakClass::SA),
    (3724, 3747, BreakClass::SA),
    (3749, 3749, BreakClass::SA),
    (3751, 3773, BreakClass::SA),
    (3776, 3780, BreakClass::SA),
    (3782, 3782, BreakClass::SA),
    (3784, 3790, BreakClass::SA),
    (3792, 3801, BreakClass::NU),
    (3804, 3807, BreakClass::SA),
    (3841, 3844, BreakClass::BB),
    (3846, 3847, BreakClass::BB),
    (3848, 3848, BreakClass::GL),
    (3849, 3850, BreakClass::BB),
    (3851, 3851, BreakClass::BA),
    (3852, 3852, BreakClass::GL),
    (3853, 3857, BreakClass::EX),
    (3858, 3858, BreakClass::GL),
    (3860, 3860, BreakClass::EX),
    (3864, 3865, BreakClass::CM),
    (3872, 3881, BreakClass::NU),
    (3892, 3892, BreakClass::BA),
    (3893, 3893, BreakClass::CM),
    (3895, 3895, BreakClass::CM),
    (3897, 3897, BreakClass::CM),
    (3898, 3898, BreakClass::OP),
    (3899, 3899, BreakClass::CL),
    (3900, 3900, BreakClass::OP),
    (3901, 3901, BreakClass::CL),
    (3902, 3903, BreakClass::CM),
    (3953, 3966, BreakClass::CM),
    (3967, 3967, BreakClass::BA),
    (3968, 3972, BreakClass::CM),
    (3973, 3973, BreakClass::BA),
    (3974, 3975, BreakClass::CM),
    (3981, 3991, BreakClass::CM),
    (3993, 4028, BreakClass::CM),
    (4030, 4031, BreakClass::BA),
    (4038, 4038, BreakClass::CM),
    (4048, 4049, BreakClass::BB),
    (4050, 4050, BreakClass::BA),
    (4051, 4051, BreakClass::BB),
    (4057, 4058, BreakClass::GL),
    (4096, 4159, BreakClass::SA),
    (4160, 4169, BreakClass::NU),
    (4170, 4171, BreakClass::BA),
    (4176, 4239, BreakClass::SA),
    (4240, 4249, BreakClass::NU),
    (4250, 4255, BreakClass::SA),
    (4352, 4447, BreakClass::JL),
    (4448, 4519, BreakClass::JV),
    (4520, 4607, BreakClass::JT),
    (4957, 4959, BreakClass::CM),
    (4961, 4961, BreakClass::BA),
    (5120, 5120, BreakClass::HH),
    (5760, 5760, BreakClass::BA),
    (5787, 5787, BreakClass::OP),
    (5788, 5788, BreakClass::CL),
    (5867, 5869, BreakClass::BA),
    (5906, 5909, BreakClass::CM),
    (5938, 5940, BreakClass::CM),
    (5941, 5942, BreakClass::BA),
    (5970, 5971, BreakClass::CM),
    (6002, 6003, BreakClass::CM),
    (6016, 6099, BreakClass::SA),
    (6100, 6101, BreakClass::BA),
    (6102, 6102, BreakClass::NS),
    (6103, 6103, BreakClass::SA),
    (6104, 6104, BreakClass::BA),
    (6106, 6106, BreakClass::BA),
    (6107, 6107, BreakClass::PR),
    (6108, 6109, BreakClass::SA),
    (6112, 6121, BreakClass::NU),
    (6146, 6147, BreakClass::EX),
    (6148, 6149, BreakClass::BA),
    (6150, 6150, BreakClass::BB),
    (6152, 6153, BreakClass::EX),
    (6155, 6157, BreakClass::CM),
    (6158, 6158, BreakClass::GL),
    (6159, 6159, BreakClass::CM),
    (6160, 6169, BreakClass::NU),
    (6277, 6278, BreakClass::CM),
    (6313, 6313, BreakClass::CM),
    (6432, 6443, BreakClass::CM),
    (6448, 6459, BreakClass::CM),
    (6468, 6469, BreakClass::EX),
    (6470, 6479, BreakClass::NU),
    (6480, 6509, BreakClass::SA),
    (6512, 6516, BreakClass::SA),
    (6528, 6571, BreakClass::SA),
    (6576, 6601, BreakClass::SA),
    (6608, 6618, BreakClass::NU),
    (6622, 6623, BreakClass::SA),
    (6679, 6683, BreakClass::CM),
    (6688, 6750, BreakClass::SA),
    (6752, 6780, BreakClass::SA),
    (6783, 6783, BreakClass::CM),
    (6784, 6793, BreakClass::NU),
    (6800, 6809, BreakClass::NU),
    (6816, 6829, BreakClass::SA),
    (6832, 6877, BreakClass::CM),
    (6880, 6890, BreakClass::CM),
    (6891, 6891, BreakClass::GL),
    (6912, 6916, BreakClass::CM),
    (6917, 6963, BreakClass::AK),
    (6964, 6979, BreakClass::CM),
    (6980, 6980, BreakClass::VI),
    (6981, 6988, BreakClass::AK),
    (6990, 6991, BreakClass::BA),
    (6992, 7001, BreakClass::AS),
    (7002, 7003, BreakClass::BA),
    (7004, 7004, BreakClass::ID),
    (7005, 7008, BreakClass::BA),
    (7009, 7018, BreakClass::ID),
    (7019, 7027, BreakClass::CM),
    (7028, 7036, BreakClass::ID),
    (7037, 7039, BreakClass::BA),
    (7040, 7042, BreakClass::CM),
    (7073, 7085, BreakClass::CM),
    (7088, 7097, BreakClass::NU),
    (7104, 7141, BreakClass::AS),
    (7142, 7153, BreakClass::CM),
    (7154, 7155, BreakClass::VF),
    (7204, 7223, BreakClass::CM),
    (7227, 7231, BreakClass::BA),
    (7232, 7241, BreakClass::NU),
    (7248, 7257, BreakClass::NU),
    (7294, 7295, BreakClass::BA),
    (7376, 7378, BreakClass::CM),
    (7380, 7400, BreakClass::CM),
    (7405, 7405, BreakClass::CM),
    (7412, 7412, BreakClass::CM),
    (7415, 7417, BreakClass::CM),
    (7616, 7628, BreakClass::CM),
    (7629, 7629, BreakClass::GL),
    (7630, 7675, BreakClass::CM),
    (7676, 7676, BreakClass::GL),
    (7677, 7679, BreakClass::CM),
    (8189, 8189, BreakClass::BB),
    (8192, 8198, BreakClass::BA),
    (8199, 8199, BreakClass::GL),
    (8200, 8202, BreakClass::BA),
    (8203, 8203, BreakClass::ZW),
    (8204, 8204, BreakClass::CM),
    (8205, 8205, BreakClass::Zwj),
    (8206, 8207, BreakClass::CM),
    (8208, 8208, BreakClass::HH),
    (8209, 8209, BreakClass::GL),
    (8210, 8211, BreakClass::HH),
    (8212, 8212, BreakClass::B2),
    (8216, 8217, BreakClass::QU),
    (8218, 8218, BreakClass::OP),
    (8219, 8221, BreakClass::QU),
    (8222, 8222, BreakClass::OP),
    (8223, 8223, BreakClass::QU),
    (8228, 8230, BreakClass::IN),
    (8231, 8231, BreakClass::BA),
    (8232, 8233, BreakClass::BK),
    (8234, 8238, BreakClass::CM),
    (8239, 8239, BreakClass::GL),
    (8240, 8247, BreakClass::PO),
    (8249, 8250, BreakClass::QU),
    (8252, 8253, BreakClass::NS),
    (8260, 8260, BreakClass::IS),
    (8261, 8261, BreakClass::OP),
    (8262, 8262, BreakClass::CL),
    (8263, 8265, BreakClass::NS),
    (8278, 8278, BreakClass::BA),
    (8279, 8279, BreakClass::PO),
    (8280, 8283, BreakClass::BA),
    (8285, 8287, BreakClass::BA),
    (8288, 8288, BreakClass::WJ),
    (8294, 8303, BreakClass::CM),
    (8317, 8317, BreakClass::OP),
    (8318, 8318, BreakClass::CL),
    (8333, 8333, BreakClass::OP),
    (8334, 8334, BreakClass::CL),
    (8352, 8358, BreakClass::PR),
    (8359, 8359, BreakClass::PO),
    (8360, 8373, BreakClass::PR),
    (8374, 8374, BreakClass::PO),
    (8375, 8378, BreakClass::PR),
    (8379, 8379, BreakClass::PO),
    (8380, 8381, BreakClass::PR),
    (8382, 8382, BreakClass::PO),
    (8383, 8383, BreakClass::PR),
    (8384, 8384, BreakClass::PO),
    (8385, 8399, BreakClass::PR),
    (8400, 8432, BreakClass::CM),
    (8451, 8451, BreakClass::PO),
    (8457, 8457, BreakClass::PO),
    (8470, 8470, BreakClass::PR),
    (8722, 8723, BreakClass::PR),
    (8943, 8943, BreakClass::IN),
    (8968, 8968, BreakClass::OP),
    (8969, 8969, BreakClass::CL),
    (8970, 8970, BreakClass::OP),
    (8971, 8971, BreakClass::CL),
    (8986, 8987, BreakClass::ID),
    (9001, 9001, BreakClass::OP),
    (9002, 9002, BreakClass::CL),
    (9200, 9203, BreakClass::ID),
    (9728, 9731, BreakClass::ID),
    (9748, 9749, BreakClass::ID),
    (9752, 9752, BreakClass::ID),
    (9754, 9756, BreakClass::ID),
    (9757, 9757, BreakClass::EB),
    (9758, 9759, BreakClass::ID),
    (9785, 9787, BreakClass::ID),
    (9832, 9832, BreakClass::ID),
    (9855, 9855, BreakClass::ID),
    (9917, 9928, BreakClass::ID),
    (9933, 9933, BreakClass::ID),
    (9935, 9937, BreakClass::ID),
    (9939, 9940, BreakClass::ID),
    (9944, 9945, BreakClass::ID),
    (9948, 9948, BreakClass::ID),
    (9951, 9953, BreakClass::ID),
    (9962, 9962, BreakClass::ID),
    (9969, 9973, BreakClass::ID),
    (9975, 9976, BreakClass::ID),
    (9977, 9977, BreakClass::EB),
    (9978, 9978, BreakClass::ID),
    (9981, 9988, BreakClass::ID),
    (9992, 9993, BreakClass::ID),
    (9994, 9997, BreakClass::EB),
    (10_075, 10_080, BreakClass::QU),
    (10_082, 10_083, BreakClass::EX),
    (10_084, 10_084, BreakClass::ID),
    (10_088, 10_088, BreakClass::OP),
    (10_089, 10_089, BreakClass::CL),
    (10_090, 10_090, BreakClass::OP),
    (10_091, 10_091, BreakClass::CL),
    (10_092, 10_092, BreakClass::OP),
    (10_093, 10_093, BreakClass::CL),
    (10_094, 10_094, BreakClass::OP),
    (10_095, 10_095, BreakClass::CL),
    (10_096, 10_096, BreakClass::OP),
    (10_097, 10_097, BreakClass::CL),
    (10_098, 10_098, BreakClass::OP),
    (10_099, 10_099, BreakClass::CL),
    (10_100, 10_100, BreakClass::OP),
    (10_101, 10_101, BreakClass::CL),
    (10_181, 10_181, BreakClass::OP),
    (10_182, 10_182, BreakClass::CL),
    (10_214, 10_214, BreakClass::OP),
    (10_215, 10_215, BreakClass::CL),
    (10_216, 10_216, BreakClass::OP),
    (10_217, 10_217, BreakClass::CL),
    (10_218, 10_218, BreakClass::OP),
    (10_219, 10_219, BreakClass::CL),
    (10_220, 10_220, BreakClass::OP),
    (10_221, 10_221, BreakClass::CL),
    (10_222, 10_222, BreakClass::OP),
    (10_223, 10_223, BreakClass::CL),
    (10_240, 10_240, BreakClass::BA),
    (10_627, 10_627, BreakClass::OP),
    (10_628, 10_628, BreakClass::CL),
    (10_629, 10_629, BreakClass::OP),
    (10_630, 10_630, BreakClass::CL),
    (10_631, 10_631, BreakClass::OP),
    (10_632, 10_632, BreakClass::CL),
    (10_633, 10_633, BreakClass::OP),
    (10_634, 10_634, BreakClass::CL),
    (10_635, 10_635, BreakClass::OP),
    (10_636, 10_636, BreakClass::CL),
    (10_637, 10_637, BreakClass::OP),
    (10_638, 10_638, BreakClass::CL),
    (10_639, 10_639, BreakClass::OP),
    (10_640, 10_640, BreakClass::CL),
    (10_641, 10_641, BreakClass::OP),
    (10_642, 10_642, BreakClass::CL),
    (10_643, 10_643, BreakClass::OP),
    (10_644, 10_644, BreakClass::CL),
    (10_645, 10_645, BreakClass::OP),
    (10_646, 10_646, BreakClass::CL),
    (10_647, 10_647, BreakClass::OP),
    (10_648, 10_648, BreakClass::CL),
    (10_712, 10_712, BreakClass::OP),
    (10_713, 10_713, BreakClass::CL),
    (10_714, 10_714, BreakClass::OP),
    (10_715, 10_715, BreakClass::CL),
    (10_748, 10_748, BreakClass::OP),
    (10_749, 10_749, BreakClass::CL),
    (11_503, 11_505, BreakClass::CM),
    (11_513, 11_513, BreakClass::EX),
    (11_514, 11_516, BreakClass::BA),
    (11_518, 11_518, BreakClass::EX),
    (11_519, 11_519, BreakClass::BA),
    (11_632, 11_632, BreakClass::BA),
    (11_647, 11_647, BreakClass::CM),
    (11_744, 11_775, BreakClass::CM),
    (11_776, 11_789, BreakClass::QU),
    (11_790, 11_797, BreakClass::BA),
    (11_799, 11_799, BreakClass::HH),
    (11_800, 11_800, BreakClass::OP),
    (11_801, 11_801, BreakClass::BA),
    (11_804, 11_805, BreakClass::QU),
    (11_808, 11_809, BreakClass::QU),
    (11_810, 11_810, BreakClass::OP),
    (11_811, 11_811, BreakClass::CL),
    (11_812, 11_812, BreakClass::OP),
    (11_813, 11_813, BreakClass::CL),
    (11_814, 11_814, BreakClass::OP),
    (11_815, 11_815, BreakClass::CL),
    (11_816, 11_816, BreakClass::OP),
    (11_817, 11_817, BreakClass::CL),
    (11_818, 11_821, BreakClass::BA),
    (11_822, 11_822, BreakClass::EX),
    (11_824, 11_825, BreakClass::BA),
    (11_827, 11_828, BreakClass::BA),
    (11_834, 11_835, BreakClass::B2),
    (11_836, 11_838, BreakClass::BA),
    (11_840, 11_840, BreakClass::HH),
    (11_841, 11_841, BreakClass::BA),
    (11_842, 11_842, BreakClass::OP),
    (11_843, 11_850, BreakClass::BA),
    (11_852, 11_852, BreakClass::BA),
    (11_854, 11_855, BreakClass::BA),
    (11_859, 11_860, BreakClass::EX),
    (11_861, 11_861, BreakClass::OP),
    (11_862, 11_862, BreakClass::CP),
    (11_863, 11_863, BreakClass::OP),
    (11_864, 11_864, BreakClass::CP),
    (11_865, 11_865, BreakClass::OP),
    (11_866, 11_866, BreakClass::CP),
    (11_867, 11_867, BreakClass::OP),
    (11_868, 11_868, BreakClass::CP),
    (11_869, 11_869, BreakClass::HH),
    (11_904, 11_929, BreakClass::ID),
    (11_931, 12_019, BreakClass::ID),
    (12_032, 12_245, BreakClass::ID),
    (12_272, 12_287, BreakClass::ID),
    (12_288, 12_288, BreakClass::BA),
    (12_289, 12_290, BreakClass::CL),
    (12_291, 12_292, BreakClass::ID),
    (12_293, 12_293, BreakClass::NS),
    (12_294, 12_295, BreakClass::ID),
    (12_296, 12_296, BreakClass::OP),
    (12_297, 12_297, BreakClass::CL),
    (12_298, 12_298, BreakClass::OP),
    (12_299, 12_299, BreakClass::CL),
    (12_300, 12_300, BreakClass::OP),
    (12_301, 12_301, BreakClass::CL),
    (12_302, 12_302, BreakClass::OP),
    (12_303, 12_303, BreakClass::CL),
    (12_304, 12_304, BreakClass::OP),
    (12_305, 12_305, BreakClass::CL),
    (12_306, 12_307, BreakClass::ID),
    (12_308, 12_308, BreakClass::OP),
    (12_309, 12_309, BreakClass::CL),
    (12_310, 12_310, BreakClass::OP),
    (12_311, 12_311, BreakClass::CL),
    (12_312, 12_312, BreakClass::OP),
    (12_313, 12_313, BreakClass::CL),
    (12_314, 12_314, BreakClass::OP),
    (12_315, 12_315, BreakClass::CL),
    (12_316, 12_316, BreakClass::NS),
    (12_317, 12_317, BreakClass::OP),
    (12_318, 12_319, BreakClass::CL),
    (12_320, 12_329, BreakClass::ID),
    (12_330, 12_335, BreakClass::CM),
    (12_336, 12_340, BreakClass::ID),
    (12_341, 12_341, BreakClass::CM),
    (12_342, 12_346, BreakClass::ID),
    (12_347, 12_348, BreakClass::NS),
    (12_349, 12_351, BreakClass::ID),
    (12_353, 12_353, BreakClass::CJ),
    (12_354, 12_354, BreakClass::ID),
    (12_355, 12_355, BreakClass::CJ),
    (12_356, 12_356, BreakClass::ID),
    (12_357, 12_357, BreakClass::CJ),
    (12_358, 12_358, BreakClass::ID),
    (12_359, 12_359, BreakClass::CJ),
    (12_360, 12_360, BreakClass::ID),
    (12_361, 12_361, BreakClass::CJ),
    (12_362, 12_386, BreakClass::ID),
    (12_387, 12_387, BreakClass::CJ),
    (12_388, 12_418, BreakClass::ID),
    (12_419, 12_419, BreakClass::CJ),
    (12_420, 12_420, BreakClass::ID),
    (12_421, 12_421, BreakClass::CJ),
    (12_422, 12_422, BreakClass::ID),
    (12_423, 12_423, BreakClass::CJ),
    (12_424, 12_429, BreakClass::ID),
    (12_430, 12_430, BreakClass::CJ),
    (12_431, 12_436, BreakClass::ID),
    (12_437, 12_438, BreakClass::CJ),
    (12_441, 12_442, BreakClass::CM),
    (12_443, 12_446, BreakClass::NS),
    (12_447, 12_447, BreakClass::ID),
    (12_448, 12_448, BreakClass::NS),
    (12_449, 12_449, BreakClass::CJ),
    (12_450, 12_450, BreakClass::ID),
    (12_451, 12_451, BreakClass::CJ),
    (12_452, 12_452, BreakClass::ID),
    (12_453, 12_453, BreakClass::CJ),
    (12_454, 12_454, BreakClass::ID),
    (12_455, 12_455, BreakClass::CJ),
    (12_456, 12_456, BreakClass::ID),
    (12_457, 12_457, BreakClass::CJ),
    (12_458, 12_482, BreakClass::ID),
    (12_483, 12_483, BreakClass::CJ),
    (12_484, 12_514, BreakClass::ID),
    (12_515, 12_515, BreakClass::CJ),
    (12_516, 12_516, BreakClass::ID),
    (12_517, 12_517, BreakClass::CJ),
    (12_518, 12_518, BreakClass::ID),
    (12_519, 12_519, BreakClass::CJ),
    (12_520, 12_525, BreakClass::ID),
    (12_526, 12_526, BreakClass::CJ),
    (12_527, 12_532, BreakClass::ID),
    (12_533, 12_534, BreakClass::CJ),
    (12_535, 12_538, BreakClass::ID),
    (12_539, 12_539, BreakClass::NS),
    (12_540, 12_540, BreakClass::CJ),
    (12_541, 12_542, BreakClass::NS),
    (12_543, 12_543, BreakClass::ID),
    (12_549, 12_591, BreakClass::ID),
    (12_593, 12_686, BreakClass::ID),
    (12_688, 12_773, BreakClass::ID),
    (12_783, 12_783, BreakClass::ID),
    (12_784, 12_799, BreakClass::CJ),
    (12_800, 12_830, BreakClass::ID),
    (12_832, 12_871, BreakClass::ID),
    (12_880, 19_903, BreakClass::ID),
    (19_968, 40_980, BreakClass::ID),
    (40_981, 40_981, BreakClass::NS),
    (40_982, 42_124, BreakClass::ID),
    (42_128, 42_182, BreakClass::ID),
    (42_238, 42_239, BreakClass::BA),
    (42_509, 42_509, BreakClass::BA),
    (42_510, 42_510, BreakClass::EX),
    (42_511, 42_511, BreakClass::BA),
    (42_528, 42_537, BreakClass::NU),
    (42_607, 42_610, BreakClass::CM),
    (42_612, 42_621, BreakClass::CM),
    (42_654, 42_655, BreakClass::CM),
    (42_736, 42_737, BreakClass::CM),
    (42_739, 42_743, BreakClass::BA),
    (43_010, 43_010, BreakClass::CM),
    (43_014, 43_014, BreakClass::CM),
    (43_019, 43_019, BreakClass::CM),
    (43_043, 43_047, BreakClass::CM),
    (43_052, 43_052, BreakClass::CM),
    (43_064, 43_064, BreakClass::PO),
    (43_124, 43_125, BreakClass::BB),
    (43_126, 43_127, BreakClass::EX),
    (43_136, 43_137, BreakClass::CM),
    (43_188, 43_205, BreakClass::CM),
    (43_214, 43_215, BreakClass::BA),
    (43_216, 43_225, BreakClass::NU),
    (43_232, 43_249, BreakClass::CM),
    (43_260, 43_260, BreakClass::BB),
    (43_263, 43_263, BreakClass::CM),
    (43_264, 43_273, BreakClass::NU),
    (43_302, 43_309, BreakClass::CM),
    (43_310, 43_311, BreakClass::BA),
    (43_335, 43_347, BreakClass::CM),
    (43_360, 43_388, BreakClass::JL),
    (43_392, 43_395, BreakClass::CM),
    (43_396, 43_442, BreakClass::AK),
    (43_443, 43_455, BreakClass::CM),
    (43_456, 43_456, BreakClass::VI),
    (43_457, 43_462, BreakClass::ID),
    (43_463, 43_465, BreakClass::BA),
    (43_466, 43_469, BreakClass::ID),
    (43_471, 43_471, BreakClass::BA),
    (43_472, 43_481, BreakClass::AS),
    (43_486, 43_487, BreakClass::ID),
    (43_488, 43_503, BreakClass::SA),
    (43_504, 43_513, BreakClass::NU),
    (43_514, 43_518, BreakClass::SA),
    (43_520, 43_560, BreakClass::AS),
    (43_561, 43_574, BreakClass::CM),
    (43_584, 43_586, BreakClass::BA),
    (43_587, 43_587, BreakClass::CM),
    (43_588, 43_595, BreakClass::BA),
    (43_596, 43_597, BreakClass::CM),
    (43_600, 43_609, BreakClass::AS),
    (43_612, 43_612, BreakClass::ID),
    (43_613, 43_615, BreakClass::BA),
    (43_616, 43_714, BreakClass::SA),
    (43_739, 43_743, BreakClass::SA),
    (43_755, 43_759, BreakClass::CM),
    (43_760, 43_761, BreakClass::BA),
    (43_765, 43_766, BreakClass::CM),
    (44_003, 44_010, BreakClass::CM),
    (44_011, 44_011, BreakClass::BA),
    (44_012, 44_013, BreakClass::CM),
    (44_016, 44_025, BreakClass::NU),
    (44_032, 44_032, BreakClass::H2),
    (44_033, 44_059, BreakClass::H3),
    (44_060, 44_060, BreakClass::H2),
    (44_061, 44_087, BreakClass::H3),
    (44_088, 44_088, BreakClass::H2),
    (44_089, 44_115, BreakClass::H3),
    (44_116, 44_116, BreakClass::H2),
    (44_117, 44_143, BreakClass::H3),
    (44_144, 44_144, BreakClass::H2),
    (44_145, 44_171, BreakClass::H3),
    (44_172, 44_172, BreakClass::H2),
    (44_173, 44_199, BreakClass::H3),
    (44_200, 44_200, BreakClass::H2),
    (44_201, 44_227, BreakClass::H3),
    (44_228, 44_228, BreakClass::H2),
    (44_229, 44_255, BreakClass::H3),
    (44_256, 44_256, BreakClass::H2),
    (44_257, 44_283, BreakClass::H3),
    (44_284, 44_284, BreakClass::H2),
    (44_285, 44_311, BreakClass::H3),
    (44_312, 44_312, BreakClass::H2),
    (44_313, 44_339, BreakClass::H3),
    (44_340, 44_340, BreakClass::H2),
    (44_341, 44_367, BreakClass::H3),
    (44_368, 44_368, BreakClass::H2),
    (44_369, 44_395, BreakClass::H3),
    (44_396, 44_396, BreakClass::H2),
    (44_397, 44_423, BreakClass::H3),
    (44_424, 44_424, BreakClass::H2),
    (44_425, 44_451, BreakClass::H3),
    (44_452, 44_452, BreakClass::H2),
    (44_453, 44_479, BreakClass::H3),
    (44_480, 44_480, BreakClass::H2),
    (44_481, 44_507, BreakClass::H3),
    (44_508, 44_508, BreakClass::H2),
    (44_509, 44_535, BreakClass::H3),
    (44_536, 44_536, BreakClass::H2),
    (44_537, 44_563, BreakClass::H3),
    (44_564, 44_564, BreakClass::H2),
    (44_565, 44_591, BreakClass::H3),
    (44_592, 44_592, BreakClass::H2),
    (44_593, 44_619, BreakClass::H3),
    (44_620, 44_620, BreakClass::H2),
    (44_621, 44_647, BreakClass::H3),
    (44_648, 44_648, BreakClass::H2),
    (44_649, 44_675, BreakClass::H3),
    (44_676, 44_676, BreakClass::H2),
    (44_677, 44_703, BreakClass::H3),
    (44_704, 44_704, BreakClass::H2),
    (44_705, 44_731, BreakClass::H3),
    (44_732, 44_732, BreakClass::H2),
    (44_733, 44_759, BreakClass::H3),
    (44_760, 44_760, BreakClass::H2),
    (44_761, 44_787, BreakClass::H3),
    (44_788, 44_788, BreakClass::H2),
    (44_789, 44_815, BreakClass::H3),
    (44_816, 44_816, BreakClass::H2),
    (44_817, 44_843, BreakClass::H3),
    (44_844, 44_844, BreakClass::H2),
    (44_845, 44_871, BreakClass::H3),
    (44_872, 44_872, BreakClass::H2),
    (44_873, 44_899, BreakClass::H3),
    (44_900, 44_900, BreakClass::H2),
    (44_901, 44_927, BreakClass::H3),
    (44_928, 44_928, BreakClass::H2),
    (44_929, 44_955, BreakClass::H3),
    (44_956, 44_956, BreakClass::H2),
    (44_957, 44_983, BreakClass::H3),
    (44_984, 44_984, BreakClass::H2),
    (44_985, 45_011, BreakClass::H3),
    (45_012, 45_012, BreakClass::H2),
    (45_013, 45_039, BreakClass::H3),
    (45_040, 45_040, BreakClass::H2),
    (45_041, 45_067, BreakClass::H3),
    (45_068, 45_068, BreakClass::H2),
    (45_069, 45_095, BreakClass::H3),
    (45_096, 45_096, BreakClass::H2),
    (45_097, 45_123, BreakClass::H3),
    (45_124, 45_124, BreakClass::H2),
    (45_125, 45_151, BreakClass::H3),
    (45_152, 45_152, BreakClass::H2),
    (45_153, 45_179, BreakClass::H3),
    (45_180, 45_180, BreakClass::H2),
    (45_181, 45_207, BreakClass::H3),
    (45_208, 45_208, BreakClass::H2),
    (45_209, 45_235, BreakClass::H3),
    (45_236, 45_236, BreakClass::H2),
    (45_237, 45_263, BreakClass::H3),
    (45_264, 45_264, BreakClass::H2),
    (45_265, 45_291, BreakClass::H3),
    (45_292, 45_292, BreakClass::H2),
    (45_293, 45_319, BreakClass::H3),
    (45_320, 45_320, BreakClass::H2),
    (45_321, 45_347, BreakClass::H3),
    (45_348, 45_348, BreakClass::H2),
    (45_349, 45_375, BreakClass::H3),
    (45_376, 45_376, BreakClass::H2),
    (45_377, 45_403, BreakClass::H3),
    (45_404, 45_404, BreakClass::H2),
    (45_405, 45_431, BreakClass::H3),
    (45_432, 45_432, BreakClass::H2),
    (45_433, 45_459, BreakClass::H3),
    (45_460, 45_460, BreakClass::H2),
    (45_461, 45_487, BreakClass::H3),
    (45_488, 45_488, BreakClass::H2),
    (45_489, 45_515, BreakClass::H3),
    (45_516, 45_516, BreakClass::H2),
    (45_517, 45_543, BreakClass::H3),
    (45_544, 45_544, BreakClass::H2),
    (45_545, 45_571, BreakClass::H3),
    (45_572, 45_572, BreakClass::H2),
    (45_573, 45_599, BreakClass::H3),
    (45_600, 45_600, BreakClass::H2),
    (45_601, 45_627, BreakClass::H3),
    (45_628, 45_628, BreakClass::H2),
    (45_629, 45_655, BreakClass::H3),
    (45_656, 45_656, BreakClass::H2),
    (45_657, 45_683, BreakClass::H3),
    (45_684, 45_684, BreakClass::H2),
    (45_685, 45_711, BreakClass::H3),
    (45_712, 45_712, BreakClass::H2),
    (45_713, 45_739, BreakClass::H3),
    (45_740, 45_740, BreakClass::H2),
    (45_741, 45_767, BreakClass::H3),
    (45_768, 45_768, BreakClass::H2),
    (45_769, 45_795, BreakClass::H3),
    (45_796, 45_796, BreakClass::H2),
    (45_797, 45_823, BreakClass::H3),
    (45_824, 45_824, BreakClass::H2),
    (45_825, 45_851, BreakClass::H3),
    (45_852, 45_852, BreakClass::H2),
    (45_853, 45_879, BreakClass::H3),
    (45_880, 45_880, BreakClass::H2),
    (45_881, 45_907, BreakClass::H3),
    (45_908, 45_908, BreakClass::H2),
    (45_909, 45_935, BreakClass::H3),
    (45_936, 45_936, BreakClass::H2),
    (45_937, 45_963, BreakClass::H3),
    (45_964, 45_964, BreakClass::H2),
    (45_965, 45_991, BreakClass::H3),
    (45_992, 45_992, BreakClass::H2),
    (45_993, 46_019, BreakClass::H3),
    (46_020, 46_020, BreakClass::H2),
    (46_021, 46_047, BreakClass::H3),
    (46_048, 46_048, BreakClass::H2),
    (46_049, 46_075, BreakClass::H3),
    (46_076, 46_076, BreakClass::H2),
    (46_077, 46_103, BreakClass::H3),
    (46_104, 46_104, BreakClass::H2),
    (46_105, 46_131, BreakClass::H3),
    (46_132, 46_132, BreakClass::H2),
    (46_133, 46_159, BreakClass::H3),
    (46_160, 46_160, BreakClass::H2),
    (46_161, 46_187, BreakClass::H3),
    (46_188, 46_188, BreakClass::H2),
    (46_189, 46_215, BreakClass::H3),
    (46_216, 46_216, BreakClass::H2),
    (46_217, 46_243, BreakClass::H3),
    (46_244, 46_244, BreakClass::H2),
    (46_245, 46_271, BreakClass::H3),
    (46_272, 46_272, BreakClass::H2),
    (46_273, 46_299, BreakClass::H3),
    (46_300, 46_300, BreakClass::H2),
    (46_301, 46_327, BreakClass::H3),
    (46_328, 46_328, BreakClass::H2),
    (46_329, 46_355, BreakClass::H3),
    (46_356, 46_356, BreakClass::H2),
    (46_357, 46_383, BreakClass::H3),
    (46_384, 46_384, BreakClass::H2),
    (46_385, 46_411, BreakClass::H3),
    (46_412, 46_412, BreakClass::H2),
    (46_413, 46_439, BreakClass::H3),
    (46_440, 46_440, BreakClass::H2),
    (46_441, 46_467, BreakClass::H3),
    (46_468, 46_468, BreakClass::H2),
    (46_469, 46_495, BreakClass::H3),
    (46_496, 46_496, BreakClass::H2),
    (46_497, 46_523, BreakClass::H3),
    (46_524, 46_524, BreakClass::H2),
    (46_525, 46_551, BreakClass::H3),
    (46_552, 46_552, BreakClass::H2),
    (46_553, 46_579, BreakClass::H3),
    (46_580, 46_580, BreakClass::H2),
    (46_581, 46_607, BreakClass::H3),
    (46_608, 46_608, BreakClass::H2),
    (46_609, 46_635, BreakClass::H3),
    (46_636, 46_636, BreakClass::H2),
    (46_637, 46_663, BreakClass::H3),
    (46_664, 46_664, BreakClass::H2),
    (46_665, 46_691, BreakClass::H3),
    (46_692, 46_692, BreakClass::H2),
    (46_693, 46_719, BreakClass::H3),
    (46_720, 46_720, BreakClass::H2),
    (46_721, 46_747, BreakClass::H3),
    (46_748, 46_748, BreakClass::H2),
    (46_749, 46_775, BreakClass::H3),
    (46_776, 46_776, BreakClass::H2),
    (46_777, 46_803, BreakClass::H3),
    (46_804, 46_804, BreakClass::H2),
    (46_805, 46_831, BreakClass::H3),
    (46_832, 46_832, BreakClass::H2),
    (46_833, 46_859, BreakClass::H3),
    (46_860, 46_860, BreakClass::H2),
    (46_861, 46_887, BreakClass::H3),
    (46_888, 46_888, BreakClass::H2),
    (46_889, 46_915, BreakClass::H3),
    (46_916, 46_916, BreakClass::H2),
    (46_917, 46_943, BreakClass::H3),
    (46_944, 46_944, BreakClass::H2),
    (46_945, 46_971, BreakClass::H3),
    (46_972, 46_972, BreakClass::H2),
    (46_973, 46_999, BreakClass::H3),
    (47_000, 47_000, BreakClass::H2),
    (47_001, 47_027, BreakClass::H3),
    (47_028, 47_028, BreakClass::H2),
    (47_029, 47_055, BreakClass::H3),
    (47_056, 47_056, BreakClass::H2),
    (47_057, 47_083, BreakClass::H3),
    (47_084, 47_084, BreakClass::H2),
    (47_085, 47_111, BreakClass::H3),
    (47_112, 47_112, BreakClass::H2),
    (47_113, 47_139, BreakClass::H3),
    (47_140, 47_140, BreakClass::H2),
    (47_141, 47_167, BreakClass::H3),
    (47_168, 47_168, BreakClass::H2),
    (47_169, 47_195, BreakClass::H3),
    (47_196, 47_196, BreakClass::H2),
    (47_197, 47_223, BreakClass::H3),
    (47_224, 47_224, BreakClass::H2),
    (47_225, 47_251, BreakClass::H3),
    (47_252, 47_252, BreakClass::H2),
    (47_253, 47_279, BreakClass::H3),
    (47_280, 47_280, BreakClass::H2),
    (47_281, 47_307, BreakClass::H3),
    (47_308, 47_308, BreakClass::H2),
    (47_309, 47_335, BreakClass::H3),
    (47_336, 47_336, BreakClass::H2),
    (47_337, 47_363, BreakClass::H3),
    (47_364, 47_364, BreakClass::H2),
    (47_365, 47_391, BreakClass::H3),
    (47_392, 47_392, BreakClass::H2),
    (47_393, 47_419, BreakClass::H3),
    (47_420, 47_420, BreakClass::H2),
    (47_421, 47_447, BreakClass::H3),
    (47_448, 47_448, BreakClass::H2),
    (47_449, 47_475, BreakClass::H3),
    (47_476, 47_476, BreakClass::H2),
    (47_477, 47_503, BreakClass::H3),
    (47_504, 47_504, BreakClass::H2),
    (47_505, 47_531, BreakClass::H3),
    (47_532, 47_532, BreakClass::H2),
    (47_533, 47_559, BreakClass::H3),
    (47_560, 47_560, BreakClass::H2),
    (47_561, 47_587, BreakClass::H3),
    (47_588, 47_588, BreakClass::H2),
    (47_589, 47_615, BreakClass::H3),
    (47_616, 47_616, BreakClass::H2),
    (47_617, 47_643, BreakClass::H3),
    (47_644, 47_644, BreakClass::H2),
    (47_645, 47_671, BreakClass::H3),
    (47_672, 47_672, BreakClass::H2),
    (47_673, 47_699, BreakClass::H3),
    (47_700, 47_700, BreakClass::H2),
    (47_701, 47_727, BreakClass::H3),
    (47_728, 47_728, BreakClass::H2),
    (47_729, 47_755, BreakClass::H3),
    (47_756, 47_756, BreakClass::H2),
    (47_757, 47_783, BreakClass::H3),
    (47_784, 47_784, BreakClass::H2),
    (47_785, 47_811, BreakClass::H3),
    (47_812, 47_812, BreakClass::H2),
    (47_813, 47_839, BreakClass::H3),
    (47_840, 47_840, BreakClass::H2),
    (47_841, 47_867, BreakClass::H3),
    (47_868, 47_868, BreakClass::H2),
    (47_869, 47_895, BreakClass::H3),
    (47_896, 47_896, BreakClass::H2),
    (47_897, 47_923, BreakClass::H3),
    (47_924, 47_924, BreakClass::H2),
    (47_925, 47_951, BreakClass::H3),
    (47_952, 47_952, BreakClass::H2),
    (47_953, 47_979, BreakClass::H3),
    (47_980, 47_980, BreakClass::H2),
    (47_981, 48_007, BreakClass::H3),
    (48_008, 48_008, BreakClass::H2),
    (48_009, 48_035, BreakClass::H3),
    (48_036, 48_036, BreakClass::H2),
    (48_037, 48_063, BreakClass::H3),
    (48_064, 48_064, BreakClass::H2),
    (48_065, 48_091, BreakClass::H3),
    (48_092, 48_092, BreakClass::H2),
    (48_093, 48_119, BreakClass::H3),
    (48_120, 48_120, BreakClass::H2),
    (48_121, 48_147, BreakClass::H3),
    (48_148, 48_148, BreakClass::H2),
    (48_149, 48_175, BreakClass::H3),
    (48_176, 48_176, BreakClass::H2),
    (48_177, 48_203, BreakClass::H3),
    (48_204, 48_204, BreakClass::H2),
    (48_205, 48_231, BreakClass::H3),
    (48_232, 48_232, BreakClass::H2),
    (48_233, 48_259, BreakClass::H3),
    (48_260, 48_260, BreakClass::H2),
    (48_261, 48_287, BreakClass::H3),
    (48_288, 48_288, BreakClass::H2),
    (48_289, 48_315, BreakClass::H3),
    (48_316, 48_316, BreakClass::H2),
    (48_317, 48_343, BreakClass::H3),
    (48_344, 48_344, BreakClass::H2),
    (48_345, 48_371, BreakClass::H3),
    (48_372, 48_372, BreakClass::H2),
    (48_373, 48_399, BreakClass::H3),
    (48_400, 48_400, BreakClass::H2),
    (48_401, 48_427, BreakClass::H3),
    (48_428, 48_428, BreakClass::H2),
    (48_429, 48_455, BreakClass::H3),
    (48_456, 48_456, BreakClass::H2),
    (48_457, 48_483, BreakClass::H3),
    (48_484, 48_484, BreakClass::H2),
    (48_485, 48_511, BreakClass::H3),
    (48_512, 48_512, BreakClass::H2),
    (48_513, 48_539, BreakClass::H3),
    (48_540, 48_540, BreakClass::H2),
    (48_541, 48_567, BreakClass::H3),
    (48_568, 48_568, BreakClass::H2),
    (48_569, 48_595, BreakClass::H3),
    (48_596, 48_596, BreakClass::H2),
    (48_597, 48_623, BreakClass::H3),
    (48_624, 48_624, BreakClass::H2),
    (48_625, 48_651, BreakClass::H3),
    (48_652, 48_652, BreakClass::H2),
    (48_653, 48_679, BreakClass::H3),
    (48_680, 48_680, BreakClass::H2),
    (48_681, 48_707, BreakClass::H3),
    (48_708, 48_708, BreakClass::H2),
    (48_709, 48_735, BreakClass::H3),
    (48_736, 48_736, BreakClass::H2),
    (48_737, 48_763, BreakClass::H3),
    (48_764, 48_764, BreakClass::H2),
    (48_765, 48_791, BreakClass::H3),
    (48_792, 48_792, BreakClass::H2),
    (48_793, 48_819, BreakClass::H3),
    (48_820, 48_820, BreakClass::H2),
    (48_821, 48_847, BreakClass::H3),
    (48_848, 48_848, BreakClass::H2),
    (48_849, 48_875, BreakClass::H3),
    (48_876, 48_876, BreakClass::H2),
    (48_877, 48_903, BreakClass::H3),
    (48_904, 48_904, BreakClass::H2),
    (48_905, 48_931, BreakClass::H3),
    (48_932, 48_932, BreakClass::H2),
    (48_933, 48_959, BreakClass::H3),
    (48_960, 48_960, BreakClass::H2),
    (48_961, 48_987, BreakClass::H3),
    (48_988, 48_988, BreakClass::H2),
    (48_989, 49_015, BreakClass::H3),
    (49_016, 49_016, BreakClass::H2),
    (49_017, 49_043, BreakClass::H3),
    (49_044, 49_044, BreakClass::H2),
    (49_045, 49_071, BreakClass::H3),
    (49_072, 49_072, BreakClass::H2),
    (49_073, 49_099, BreakClass::H3),
    (49_100, 49_100, BreakClass::H2),
    (49_101, 49_127, BreakClass::H3),
    (49_128, 49_128, BreakClass::H2),
    (49_129, 49_155, BreakClass::H3),
    (49_156, 49_156, BreakClass::H2),
    (49_157, 49_183, BreakClass::H3),
    (49_184, 49_184, BreakClass::H2),
    (49_185, 49_211, BreakClass::H3),
    (49_212, 49_212, BreakClass::H2),
    (49_213, 49_239, BreakClass::H3),
    (49_240, 49_240, BreakClass::H2),
    (49_241, 49_267, BreakClass::H3),
    (49_268, 49_268, BreakClass::H2),
    (49_269, 49_295, BreakClass::H3),
    (49_296, 49_296, BreakClass::H2),
    (49_297, 49_323, BreakClass::H3),
    (49_324, 49_324, BreakClass::H2),
    (49_325, 49_351, BreakClass::H3),
    (49_352, 49_352, BreakClass::H2),
    (49_353, 49_379, BreakClass::H3),
    (49_380, 49_380, BreakClass::H2),
    (49_381, 49_407, BreakClass::H3),
    (49_408, 49_408, BreakClass::H2),
    (49_409, 49_435, BreakClass::H3),
    (49_436, 49_436, BreakClass::H2),
    (49_437, 49_463, BreakClass::H3),
    (49_464, 49_464, BreakClass::H2),
    (49_465, 49_491, BreakClass::H3),
    (49_492, 49_492, BreakClass::H2),
    (49_493, 49_519, BreakClass::H3),
    (49_520, 49_520, BreakClass::H2),
    (49_521, 49_547, BreakClass::H3),
    (49_548, 49_548, BreakClass::H2),
    (49_549, 49_575, BreakClass::H3),
    (49_576, 49_576, BreakClass::H2),
    (49_577, 49_603, BreakClass::H3),
    (49_604, 49_604, BreakClass::H2),
    (49_605, 49_631, BreakClass::H3),
    (49_632, 49_632, BreakClass::H2),
    (49_633, 49_659, BreakClass::H3),
    (49_660, 49_660, BreakClass::H2),
    (49_661, 49_687, BreakClass::H3),
    (49_688, 49_688, BreakClass::H2),
    (49_689, 49_715, BreakClass::H3),
    (49_716, 49_716, BreakClass::H2),
    (49_717, 49_743, BreakClass::H3),
    (49_744, 49_744, BreakClass::H2),
    (49_745, 49_771, BreakClass::H3),
    (49_772, 49_772, BreakClass::H2),
    (49_773, 49_799, BreakClass::H3),
    (49_800, 49_800, BreakClass::H2),
    (49_801, 49_827, BreakClass::H3),
    (49_828, 49_828, BreakClass::H2),
    (49_829, 49_855, BreakClass::H3),
    (49_856, 49_856, BreakClass::H2),
    (49_857, 49_883, BreakClass::H3),
    (49_884, 49_884, BreakClass::H2),
    (49_885, 49_911, BreakClass::H3),
    (49_912, 49_912, BreakClass::H2),
    (49_913, 49_939, BreakClass::H3),
    (49_940, 49_940, BreakClass::H2),
    (49_941, 49_967, BreakClass::H3),
    (49_968, 49_968, BreakClass::H2),
    (49_969, 49_995, BreakClass::H3),
    (49_996, 49_996, BreakClass::H2),
    (49_997, 50_023, BreakClass::H3),
    (50_024, 50_024, BreakClass::H2),
    (50_025, 50_051, BreakClass::H3),
    (50_052, 50_052, BreakClass::H2),
    (50_053, 50_079, BreakClass::H3),
    (50_080, 50_080, BreakClass::H2),
    (50_081, 50_107, BreakClass::H3),
    (50_108, 50_108, BreakClass::H2),
    (50_109, 50_135, BreakClass::H3),
    (50_136, 50_136, BreakClass::H2),
    (50_137, 50_163, BreakClass::H3),
    (50_164, 50_164, BreakClass::H2),
    (50_165, 50_191, BreakClass::H3),
    (50_192, 50_192, BreakClass::H2),
    (50_193, 50_219, BreakClass::H3),
    (50_220, 50_220, BreakClass::H2),
    (50_221, 50_247, BreakClass::H3),
    (50_248, 50_248, BreakClass::H2),
    (50_249, 50_275, BreakClass::H3),
    (50_276, 50_276, BreakClass::H2),
    (50_277, 50_303, BreakClass::H3),
    (50_304, 50_304, BreakClass::H2),
    (50_305, 50_331, BreakClass::H3),
    (50_332, 50_332, BreakClass::H2),
    (50_333, 50_359, BreakClass::H3),
    (50_360, 50_360, BreakClass::H2),
    (50_361, 50_387, BreakClass::H3),
    (50_388, 50_388, BreakClass::H2),
    (50_389, 50_415, BreakClass::H3),
    (50_416, 50_416, BreakClass::H2),
    (50_417, 50_443, BreakClass::H3),
    (50_444, 50_444, BreakClass::H2),
    (50_445, 50_471, BreakClass::H3),
    (50_472, 50_472, BreakClass::H2),
    (50_473, 50_499, BreakClass::H3),
    (50_500, 50_500, BreakClass::H2),
    (50_501, 50_527, BreakClass::H3),
    (50_528, 50_528, BreakClass::H2),
    (50_529, 50_555, BreakClass::H3),
    (50_556, 50_556, BreakClass::H2),
    (50_557, 50_583, BreakClass::H3),
    (50_584, 50_584, BreakClass::H2),
    (50_585, 50_611, BreakClass::H3),
    (50_612, 50_612, BreakClass::H2),
    (50_613, 50_639, BreakClass::H3),
    (50_640, 50_640, BreakClass::H2),
    (50_641, 50_667, BreakClass::H3),
    (50_668, 50_668, BreakClass::H2),
    (50_669, 50_695, BreakClass::H3),
    (50_696, 50_696, BreakClass::H2),
    (50_697, 50_723, BreakClass::H3),
    (50_724, 50_724, BreakClass::H2),
    (50_725, 50_751, BreakClass::H3),
    (50_752, 50_752, BreakClass::H2),
    (50_753, 50_779, BreakClass::H3),
    (50_780, 50_780, BreakClass::H2),
    (50_781, 50_807, BreakClass::H3),
    (50_808, 50_808, BreakClass::H2),
    (50_809, 50_835, BreakClass::H3),
    (50_836, 50_836, BreakClass::H2),
    (50_837, 50_863, BreakClass::H3),
    (50_864, 50_864, BreakClass::H2),
    (50_865, 50_891, BreakClass::H3),
    (50_892, 50_892, BreakClass::H2),
    (50_893, 50_919, BreakClass::H3),
    (50_920, 50_920, BreakClass::H2),
    (50_921, 50_947, BreakClass::H3),
    (50_948, 50_948, BreakClass::H2),
    (50_949, 50_975, BreakClass::H3),
    (50_976, 50_976, BreakClass::H2),
    (50_977, 51_003, BreakClass::H3),
    (51_004, 51_004, BreakClass::H2),
    (51_005, 51_031, BreakClass::H3),
    (51_032, 51_032, BreakClass::H2),
    (51_033, 51_059, BreakClass::H3),
    (51_060, 51_060, BreakClass::H2),
    (51_061, 51_087, BreakClass::H3),
    (51_088, 51_088, BreakClass::H2),
    (51_089, 51_115, BreakClass::H3),
    (51_116, 51_116, BreakClass::H2),
    (51_117, 51_143, BreakClass::H3),
    (51_144, 51_144, BreakClass::H2),
    (51_145, 51_171, BreakClass::H3),
    (51_172, 51_172, BreakClass::H2),
    (51_173, 51_199, BreakClass::H3),
    (51_200, 51_200, BreakClass::H2),
    (51_201, 51_227, BreakClass::H3),
    (51_228, 51_228, BreakClass::H2),
    (51_229, 51_255, BreakClass::H3),
    (51_256, 51_256, BreakClass::H2),
    (51_257, 51_283, BreakClass::H3),
    (51_284, 51_284, BreakClass::H2),
    (51_285, 51_311, BreakClass::H3),
    (51_312, 51_312, BreakClass::H2),
    (51_313, 51_339, BreakClass::H3),
    (51_340, 51_340, BreakClass::H2),
    (51_341, 51_367, BreakClass::H3),
    (51_368, 51_368, BreakClass::H2),
    (51_369, 51_395, BreakClass::H3),
    (51_396, 51_396, BreakClass::H2),
    (51_397, 51_423, BreakClass::H3),
    (51_424, 51_424, BreakClass::H2),
    (51_425, 51_451, BreakClass::H3),
    (51_452, 51_452, BreakClass::H2),
    (51_453, 51_479, BreakClass::H3),
    (51_480, 51_480, BreakClass::H2),
    (51_481, 51_507, BreakClass::H3),
    (51_508, 51_508, BreakClass::H2),
    (51_509, 51_535, BreakClass::H3),
    (51_536, 51_536, BreakClass::H2),
    (51_537, 51_563, BreakClass::H3),
    (51_564, 51_564, BreakClass::H2),
    (51_565, 51_591, BreakClass::H3),
    (51_592, 51_592, BreakClass::H2),
    (51_593, 51_619, BreakClass::H3),
    (51_620, 51_620, BreakClass::H2),
    (51_621, 51_647, BreakClass::H3),
    (51_648, 51_648, BreakClass::H2),
    (51_649, 51_675, BreakClass::H3),
    (51_676, 51_676, BreakClass::H2),
    (51_677, 51_703, BreakClass::H3),
    (51_704, 51_704, BreakClass::H2),
    (51_705, 51_731, BreakClass::H3),
    (51_732, 51_732, BreakClass::H2),
    (51_733, 51_759, BreakClass::H3),
    (51_760, 51_760, BreakClass::H2),
    (51_761, 51_787, BreakClass::H3),
    (51_788, 51_788, BreakClass::H2),
    (51_789, 51_815, BreakClass::H3),
    (51_816, 51_816, BreakClass::H2),
    (51_817, 51_843, BreakClass::H3),
    (51_844, 51_844, BreakClass::H2),
    (51_845, 51_871, BreakClass::H3),
    (51_872, 51_872, BreakClass::H2),
    (51_873, 51_899, BreakClass::H3),
    (51_900, 51_900, BreakClass::H2),
    (51_901, 51_927, BreakClass::H3),
    (51_928, 51_928, BreakClass::H2),
    (51_929, 51_955, BreakClass::H3),
    (51_956, 51_956, BreakClass::H2),
    (51_957, 51_983, BreakClass::H3),
    (51_984, 51_984, BreakClass::H2),
    (51_985, 52_011, BreakClass::H3),
    (52_012, 52_012, BreakClass::H2),
    (52_013, 52_039, BreakClass::H3),
    (52_040, 52_040, BreakClass::H2),
    (52_041, 52_067, BreakClass::H3),
    (52_068, 52_068, BreakClass::H2),
    (52_069, 52_095, BreakClass::H3),
    (52_096, 52_096, BreakClass::H2),
    (52_097, 52_123, BreakClass::H3),
    (52_124, 52_124, BreakClass::H2),
    (52_125, 52_151, BreakClass::H3),
    (52_152, 52_152, BreakClass::H2),
    (52_153, 52_179, BreakClass::H3),
    (52_180, 52_180, BreakClass::H2),
    (52_181, 52_207, BreakClass::H3),
    (52_208, 52_208, BreakClass::H2),
    (52_209, 52_235, BreakClass::H3),
    (52_236, 52_236, BreakClass::H2),
    (52_237, 52_263, BreakClass::H3),
    (52_264, 52_264, BreakClass::H2),
    (52_265, 52_291, BreakClass::H3),
    (52_292, 52_292, BreakClass::H2),
    (52_293, 52_319, BreakClass::H3),
    (52_320, 52_320, BreakClass::H2),
    (52_321, 52_347, BreakClass::H3),
    (52_348, 52_348, BreakClass::H2),
    (52_349, 52_375, BreakClass::H3),
    (52_376, 52_376, BreakClass::H2),
    (52_377, 52_403, BreakClass::H3),
    (52_404, 52_404, BreakClass::H2),
    (52_405, 52_431, BreakClass::H3),
    (52_432, 52_432, BreakClass::H2),
    (52_433, 52_459, BreakClass::H3),
    (52_460, 52_460, BreakClass::H2),
    (52_461, 52_487, BreakClass::H3),
    (52_488, 52_488, BreakClass::H2),
    (52_489, 52_515, BreakClass::H3),
    (52_516, 52_516, BreakClass::H2),
    (52_517, 52_543, BreakClass::H3),
    (52_544, 52_544, BreakClass::H2),
    (52_545, 52_571, BreakClass::H3),
    (52_572, 52_572, BreakClass::H2),
    (52_573, 52_599, BreakClass::H3),
    (52_600, 52_600, BreakClass::H2),
    (52_601, 52_627, BreakClass::H3),
    (52_628, 52_628, BreakClass::H2),
    (52_629, 52_655, BreakClass::H3),
    (52_656, 52_656, BreakClass::H2),
    (52_657, 52_683, BreakClass::H3),
    (52_684, 52_684, BreakClass::H2),
    (52_685, 52_711, BreakClass::H3),
    (52_712, 52_712, BreakClass::H2),
    (52_713, 52_739, BreakClass::H3),
    (52_740, 52_740, BreakClass::H2),
    (52_741, 52_767, BreakClass::H3),
    (52_768, 52_768, BreakClass::H2),
    (52_769, 52_795, BreakClass::H3),
    (52_796, 52_796, BreakClass::H2),
    (52_797, 52_823, BreakClass::H3),
    (52_824, 52_824, BreakClass::H2),
    (52_825, 52_851, BreakClass::H3),
    (52_852, 52_852, BreakClass::H2),
    (52_853, 52_879, BreakClass::H3),
    (52_880, 52_880, BreakClass::H2),
    (52_881, 52_907, BreakClass::H3),
    (52_908, 52_908, BreakClass::H2),
    (52_909, 52_935, BreakClass::H3),
    (52_936, 52_936, BreakClass::H2),
    (52_937, 52_963, BreakClass::H3),
    (52_964, 52_964, BreakClass::H2),
    (52_965, 52_991, BreakClass::H3),
    (52_992, 52_992, BreakClass::H2),
    (52_993, 53_019, BreakClass::H3),
    (53_020, 53_020, BreakClass::H2),
    (53_021, 53_047, BreakClass::H3),
    (53_048, 53_048, BreakClass::H2),
    (53_049, 53_075, BreakClass::H3),
    (53_076, 53_076, BreakClass::H2),
    (53_077, 53_103, BreakClass::H3),
    (53_104, 53_104, BreakClass::H2),
    (53_105, 53_131, BreakClass::H3),
    (53_132, 53_132, BreakClass::H2),
    (53_133, 53_159, BreakClass::H3),
    (53_160, 53_160, BreakClass::H2),
    (53_161, 53_187, BreakClass::H3),
    (53_188, 53_188, BreakClass::H2),
    (53_189, 53_215, BreakClass::H3),
    (53_216, 53_216, BreakClass::H2),
    (53_217, 53_243, BreakClass::H3),
    (53_244, 53_244, BreakClass::H2),
    (53_245, 53_271, BreakClass::H3),
    (53_272, 53_272, BreakClass::H2),
    (53_273, 53_299, BreakClass::H3),
    (53_300, 53_300, BreakClass::H2),
    (53_301, 53_327, BreakClass::H3),
    (53_328, 53_328, BreakClass::H2),
    (53_329, 53_355, BreakClass::H3),
    (53_356, 53_356, BreakClass::H2),
    (53_357, 53_383, BreakClass::H3),
    (53_384, 53_384, BreakClass::H2),
    (53_385, 53_411, BreakClass::H3),
    (53_412, 53_412, BreakClass::H2),
    (53_413, 53_439, BreakClass::H3),
    (53_440, 53_440, BreakClass::H2),
    (53_441, 53_467, BreakClass::H3),
    (53_468, 53_468, BreakClass::H2),
    (53_469, 53_495, BreakClass::H3),
    (53_496, 53_496, BreakClass::H2),
    (53_497, 53_523, BreakClass::H3),
    (53_524, 53_524, BreakClass::H2),
    (53_525, 53_551, BreakClass::H3),
    (53_552, 53_552, BreakClass::H2),
    (53_553, 53_579, BreakClass::H3),
    (53_580, 53_580, BreakClass::H2),
    (53_581, 53_607, BreakClass::H3),
    (53_608, 53_608, BreakClass::H2),
    (53_609, 53_635, BreakClass::H3),
    (53_636, 53_636, BreakClass::H2),
    (53_637, 53_663, BreakClass::H3),
    (53_664, 53_664, BreakClass::H2),
    (53_665, 53_691, BreakClass::H3),
    (53_692, 53_692, BreakClass::H2),
    (53_693, 53_719, BreakClass::H3),
    (53_720, 53_720, BreakClass::H2),
    (53_721, 53_747, BreakClass::H3),
    (53_748, 53_748, BreakClass::H2),
    (53_749, 53_775, BreakClass::H3),
    (53_776, 53_776, BreakClass::H2),
    (53_777, 53_803, BreakClass::H3),
    (53_804, 53_804, BreakClass::H2),
    (53_805, 53_831, BreakClass::H3),
    (53_832, 53_832, BreakClass::H2),
    (53_833, 53_859, BreakClass::H3),
    (53_860, 53_860, BreakClass::H2),
    (53_861, 53_887, BreakClass::H3),
    (53_888, 53_888, BreakClass::H2),
    (53_889, 53_915, BreakClass::H3),
    (53_916, 53_916, BreakClass::H2),
    (53_917, 53_943, BreakClass::H3),
    (53_944, 53_944, BreakClass::H2),
    (53_945, 53_971, BreakClass::H3),
    (53_972, 53_972, BreakClass::H2),
    (53_973, 53_999, BreakClass::H3),
    (54_000, 54_000, BreakClass::H2),
    (54_001, 54_027, BreakClass::H3),
    (54_028, 54_028, BreakClass::H2),
    (54_029, 54_055, BreakClass::H3),
    (54_056, 54_056, BreakClass::H2),
    (54_057, 54_083, BreakClass::H3),
    (54_084, 54_084, BreakClass::H2),
    (54_085, 54_111, BreakClass::H3),
    (54_112, 54_112, BreakClass::H2),
    (54_113, 54_139, BreakClass::H3),
    (54_140, 54_140, BreakClass::H2),
    (54_141, 54_167, BreakClass::H3),
    (54_168, 54_168, BreakClass::H2),
    (54_169, 54_195, BreakClass::H3),
    (54_196, 54_196, BreakClass::H2),
    (54_197, 54_223, BreakClass::H3),
    (54_224, 54_224, BreakClass::H2),
    (54_225, 54_251, BreakClass::H3),
    (54_252, 54_252, BreakClass::H2),
    (54_253, 54_279, BreakClass::H3),
    (54_280, 54_280, BreakClass::H2),
    (54_281, 54_307, BreakClass::H3),
    (54_308, 54_308, BreakClass::H2),
    (54_309, 54_335, BreakClass::H3),
    (54_336, 54_336, BreakClass::H2),
    (54_337, 54_363, BreakClass::H3),
    (54_364, 54_364, BreakClass::H2),
    (54_365, 54_391, BreakClass::H3),
    (54_392, 54_392, BreakClass::H2),
    (54_393, 54_419, BreakClass::H3),
    (54_420, 54_420, BreakClass::H2),
    (54_421, 54_447, BreakClass::H3),
    (54_448, 54_448, BreakClass::H2),
    (54_449, 54_475, BreakClass::H3),
    (54_476, 54_476, BreakClass::H2),
    (54_477, 54_503, BreakClass::H3),
    (54_504, 54_504, BreakClass::H2),
    (54_505, 54_531, BreakClass::H3),
    (54_532, 54_532, BreakClass::H2),
    (54_533, 54_559, BreakClass::H3),
    (54_560, 54_560, BreakClass::H2),
    (54_561, 54_587, BreakClass::H3),
    (54_588, 54_588, BreakClass::H2),
    (54_589, 54_615, BreakClass::H3),
    (54_616, 54_616, BreakClass::H2),
    (54_617, 54_643, BreakClass::H3),
    (54_644, 54_644, BreakClass::H2),
    (54_645, 54_671, BreakClass::H3),
    (54_672, 54_672, BreakClass::H2),
    (54_673, 54_699, BreakClass::H3),
    (54_700, 54_700, BreakClass::H2),
    (54_701, 54_727, BreakClass::H3),
    (54_728, 54_728, BreakClass::H2),
    (54_729, 54_755, BreakClass::H3),
    (54_756, 54_756, BreakClass::H2),
    (54_757, 54_783, BreakClass::H3),
    (54_784, 54_784, BreakClass::H2),
    (54_785, 54_811, BreakClass::H3),
    (54_812, 54_812, BreakClass::H2),
    (54_813, 54_839, BreakClass::H3),
    (54_840, 54_840, BreakClass::H2),
    (54_841, 54_867, BreakClass::H3),
    (54_868, 54_868, BreakClass::H2),
    (54_869, 54_895, BreakClass::H3),
    (54_896, 54_896, BreakClass::H2),
    (54_897, 54_923, BreakClass::H3),
    (54_924, 54_924, BreakClass::H2),
    (54_925, 54_951, BreakClass::H3),
    (54_952, 54_952, BreakClass::H2),
    (54_953, 54_979, BreakClass::H3),
    (54_980, 54_980, BreakClass::H2),
    (54_981, 55_007, BreakClass::H3),
    (55_008, 55_008, BreakClass::H2),
    (55_009, 55_035, BreakClass::H3),
    (55_036, 55_036, BreakClass::H2),
    (55_037, 55_063, BreakClass::H3),
    (55_064, 55_064, BreakClass::H2),
    (55_065, 55_091, BreakClass::H3),
    (55_092, 55_092, BreakClass::H2),
    (55_093, 55_119, BreakClass::H3),
    (55_120, 55_120, BreakClass::H2),
    (55_121, 55_147, BreakClass::H3),
    (55_148, 55_148, BreakClass::H2),
    (55_149, 55_175, BreakClass::H3),
    (55_176, 55_176, BreakClass::H2),
    (55_177, 55_203, BreakClass::H3),
    (55_216, 55_238, BreakClass::JV),
    (55_243, 55_291, BreakClass::JT),
    (63_744, 64_255, BreakClass::ID),
    (64_285, 64_285, BreakClass::HL),
    (64_286, 64_286, BreakClass::CM),
    (64_287, 64_296, BreakClass::HL),
    (64_298, 64_310, BreakClass::HL),
    (64_312, 64_316, BreakClass::HL),
    (64_318, 64_318, BreakClass::HL),
    (64_320, 64_321, BreakClass::HL),
    (64_323, 64_324, BreakClass::HL),
    (64_326, 64_335, BreakClass::HL),
    (64_830, 64_830, BreakClass::CL),
    (64_831, 64_831, BreakClass::OP),
    (65_020, 65_020, BreakClass::PO),
    (65_024, 65_039, BreakClass::CM),
    (65_040, 65_042, BreakClass::CL),
    (65_043, 65_044, BreakClass::NS),
    (65_045, 65_046, BreakClass::EX),
    (65_047, 65_047, BreakClass::OP),
    (65_048, 65_048, BreakClass::CL),
    (65_049, 65_049, BreakClass::IN),
    (65_056, 65_056, BreakClass::GL),
    (65_057, 65_057, BreakClass::CM),
    (65_058, 65_058, BreakClass::GL),
    (65_059, 65_059, BreakClass::CM),
    (65_060, 65_060, BreakClass::GL),
    (65_061, 65_061, BreakClass::CM),
    (65_062, 65_063, BreakClass::GL),
    (65_064, 65_064, BreakClass::CM),
    (65_065, 65_065, BreakClass::GL),
    (65_066, 65_066, BreakClass::CM),
    (65_067, 65_067, BreakClass::GL),
    (65_068, 65_068, BreakClass::CM),
    (65_069, 65_070, BreakClass::GL),
    (65_071, 65_071, BreakClass::CM),
    (65_072, 65_076, BreakClass::ID),
    (65_077, 65_077, BreakClass::OP),
    (65_078, 65_078, BreakClass::CL),
    (65_079, 65_079, BreakClass::OP),
    (65_080, 65_080, BreakClass::CL),
    (65_081, 65_081, BreakClass::OP),
    (65_082, 65_082, BreakClass::CL),
    (65_083, 65_083, BreakClass::OP),
    (65_084, 65_084, BreakClass::CL),
    (65_085, 65_085, BreakClass::OP),
    (65_086, 65_086, BreakClass::CL),
    (65_087, 65_087, BreakClass::OP),
    (65_088, 65_088, BreakClass::CL),
    (65_089, 65_089, BreakClass::OP),
    (65_090, 65_090, BreakClass::CL),
    (65_091, 65_091, BreakClass::OP),
    (65_092, 65_092, BreakClass::CL),
    (65_093, 65_094, BreakClass::ID),
    (65_095, 65_095, BreakClass::OP),
    (65_096, 65_096, BreakClass::CL),
    (65_097, 65_103, BreakClass::ID),
    (65_104, 65_104, BreakClass::CL),
    (65_105, 65_105, BreakClass::ID),
    (65_106, 65_106, BreakClass::CL),
    (65_108, 65_109, BreakClass::NS),
    (65_110, 65_111, BreakClass::EX),
    (65_112, 65_112, BreakClass::ID),
    (65_113, 65_113, BreakClass::OP),
    (65_114, 65_114, BreakClass::CL),
    (65_115, 65_115, BreakClass::OP),
    (65_116, 65_116, BreakClass::CL),
    (65_117, 65_117, BreakClass::OP),
    (65_118, 65_118, BreakClass::CL),
    (65_119, 65_126, BreakClass::ID),
    (65_128, 65_128, BreakClass::ID),
    (65_129, 65_129, BreakClass::PR),
    (65_130, 65_130, BreakClass::PO),
    (65_131, 65_131, BreakClass::ID),
    (65_279, 65_279, BreakClass::WJ),
    (65_281, 65_281, BreakClass::EX),
    (65_282, 65_283, BreakClass::ID),
    (65_284, 65_284, BreakClass::PR),
    (65_285, 65_285, BreakClass::PO),
    (65_286, 65_287, BreakClass::ID),
    (65_288, 65_288, BreakClass::OP),
    (65_289, 65_289, BreakClass::CL),
    (65_290, 65_291, BreakClass::ID),
    (65_292, 65_292, BreakClass::CL),
    (65_293, 65_293, BreakClass::ID),
    (65_294, 65_294, BreakClass::CL),
    (65_295, 65_305, BreakClass::ID),
    (65_306, 65_307, BreakClass::NS),
    (65_308, 65_310, BreakClass::ID),
    (65_311, 65_311, BreakClass::EX),
    (65_312, 65_338, BreakClass::ID),
    (65_339, 65_339, BreakClass::OP),
    (65_340, 65_340, BreakClass::ID),
    (65_341, 65_341, BreakClass::CL),
    (65_342, 65_370, BreakClass::ID),
    (65_371, 65_371, BreakClass::OP),
    (65_372, 65_372, BreakClass::ID),
    (65_373, 65_373, BreakClass::CL),
    (65_374, 65_374, BreakClass::ID),
    (65_375, 65_375, BreakClass::OP),
    (65_376, 65_377, BreakClass::CL),
    (65_378, 65_378, BreakClass::OP),
    (65_379, 65_380, BreakClass::CL),
    (65_381, 65_381, BreakClass::NS),
    (65_382, 65_382, BreakClass::ID),
    (65_383, 65_392, BreakClass::CJ),
    (65_393, 65_437, BreakClass::ID),
    (65_438, 65_439, BreakClass::NS),
    (65_440, 65_470, BreakClass::ID),
    (65_474, 65_479, BreakClass::ID),
    (65_482, 65_487, BreakClass::ID),
    (65_490, 65_495, BreakClass::ID),
    (65_498, 65_500, BreakClass::ID),
    (65_504, 65_504, BreakClass::PO),
    (65_505, 65_505, BreakClass::PR),
    (65_506, 65_508, BreakClass::ID),
    (65_509, 65_510, BreakClass::PR),
    (65_529, 65_531, BreakClass::CM),
    (65_532, 65_532, BreakClass::CB),
    (65_792, 65_794, BreakClass::BA),
    (66_045, 66_045, BreakClass::CM),
    (66_272, 66_272, BreakClass::CM),
    (66_422, 66_426, BreakClass::CM),
    (66_463, 66_463, BreakClass::BA),
    (66_512, 66_512, BreakClass::BA),
    (66_720, 66_729, BreakClass::NU),
    (67_671, 67_671, BreakClass::BA),
    (67_871, 67_871, BreakClass::BA),
    (68_097, 68_099, BreakClass::CM),
    (68_101, 68_102, BreakClass::CM),
    (68_108, 68_111, BreakClass::CM),
    (68_152, 68_154, BreakClass::CM),
    (68_159, 68_159, BreakClass::CM),
    (68_176, 68_183, BreakClass::BA),
    (68_325, 68_326, BreakClass::CM),
    (68_336, 68_341, BreakClass::BA),
    (68_342, 68_342, BreakClass::IN),
    (68_409, 68_415, BreakClass::BA),
    (68_900, 68_903, BreakClass::CM),
    (68_912, 68_921, BreakClass::NU),
    (68_928, 68_937, BreakClass::NU),
    (68_969, 68_973, BreakClass::CM),
    (68_974, 68_974, BreakClass::HH),
    (69_291, 69_292, BreakClass::CM),
    (69_293, 69_293, BreakClass::HH),
    (69_328, 69_328, BreakClass::BA),
    (69_370, 69_375, BreakClass::CM),
    (69_446, 69_456, BreakClass::CM),
    (69_506, 69_509, BreakClass::CM),
    (69_632, 69_634, BreakClass::CM),
    (69_635, 69_636, BreakClass::AP),
    (69_637, 69_687, BreakClass::AK),
    (69_688, 69_701, BreakClass::CM),
    (69_702, 69_702, BreakClass::VI),
    (69_703, 69_704, BreakClass::BA),
    (69_705, 69_709, BreakClass::ID),
    (69_714, 69_733, BreakClass::ID),
    (69_734, 69_743, BreakClass::AS),
    (69_744, 69_744, BreakClass::CM),
    (69_745, 69_746, BreakClass::AK),
    (69_747, 69_748, BreakClass::CM),
    (69_749, 69_749, BreakClass::AK),
    (69_759, 69_759, BreakClass::GL),
    (69_760, 69_762, BreakClass::CM),
    (69_808, 69_818, BreakClass::CM),
    (69_821, 69_821, BreakClass::NU),
    (69_822, 69_825, BreakClass::BA),
    (69_826, 69_826, BreakClass::CM),
    (69_837, 69_837, BreakClass::NU),
    (69_872, 69_881, BreakClass::NU),
    (69_888, 69_890, BreakClass::CM),
    (69_927, 69_940, BreakClass::CM),
    (69_942, 69_951, BreakClass::NU),
    (69_952, 69_955, BreakClass::BA),
    (69_957, 69_958, BreakClass::CM),
    (70_003, 70_003, BreakClass::CM),
    (70_005, 70_005, BreakClass::BB),
    (70_016, 70_018, BreakClass::CM),
    (70_067, 70_080, BreakClass::CM),
    (70_085, 70_086, BreakClass::BA),
    (70_088, 70_088, BreakClass::BA),
    (70_089, 70_092, BreakClass::CM),
    (70_094, 70_095, BreakClass::CM),
    (70_096, 70_105, BreakClass::NU),
    (70_107, 70_107, BreakClass::BB),
    (70_109, 70_111, BreakClass::BA),
    (70_188, 70_199, BreakClass::CM),
    (70_200, 70_201, BreakClass::BA),
    (70_203, 70_204, BreakClass::BA),
    (70_206, 70_206, BreakClass::CM),
    (70_209, 70_209, BreakClass::CM),
    (70_313, 70_313, BreakClass::BA),
    (70_367, 70_378, BreakClass::CM),
    (70_384, 70_393, BreakClass::NU),
    (70_400, 70_403, BreakClass::CM),
    (70_405, 70_412, BreakClass::AK),
    (70_415, 70_416, BreakClass::AK),
    (70_419, 70_440, BreakClass::AK),
    (70_442, 70_448, BreakClass::AK),
    (70_450, 70_451, BreakClass::AK),
    (70_453, 70_457, BreakClass::AK),
    (70_459, 70_460, BreakClass::CM),
    (70_461, 70_461, BreakClass::BA),
    (70_462, 70_468, BreakClass::CM),
    (70_471, 70_472, BreakClass::CM),
    (70_475, 70_476, BreakClass::CM),
    (70_477, 70_477, BreakClass::VI),
    (70_480, 70_480, BreakClass::AS),
    (70_487, 70_487, BreakClass::CM),
    (70_493, 70_493, BreakClass::BA),
    (70_494, 70_495, BreakClass::AS),
    (70_496, 70_497, BreakClass::AK),
    (70_498, 70_499, BreakClass::CM),
    (70_502, 70_508, BreakClass::CM),
    (70_512, 70_516, BreakClass::CM),
    (70_528, 70_537, BreakClass::AS),
    (70_539, 70_539, BreakClass::AS),
    (70_542, 70_542, BreakClass::AS),
    (70_544, 70_545, BreakClass::AS),
    (70_546, 70_581, BreakClass::AK),
    (70_583, 70_583, BreakClass::ID),
    (70_584, 70_592, BreakClass::CM),
    (70_594, 70_594, BreakClass::CM),
    (70_597, 70_597, BreakClass::CM),
    (70_599, 70_602, BreakClass::CM),
    (70_604, 70_607, BreakClass::CM),
    (70_608, 70_608, BreakClass::VI),
    (70_609, 70_609, BreakClass::AP),
    (70_610, 70_610, BreakClass::CM),
    (70_611, 70_613, BreakClass::ID),
    (70_615, 70_616, BreakClass::ID),
    (70_625, 70_626, BreakClass::CM),
    (70_709, 70_726, BreakClass::CM),
    (70_731, 70_734, BreakClass::BA),
    (70_736, 70_745, BreakClass::NU),
    (70_746, 70_747, BreakClass::BA),
    (70_750, 70_750, BreakClass::CM),
    (70_832, 70_851, BreakClass::CM),
    (70_864, 70_873, BreakClass::NU),
    (71_087, 71_093, BreakClass::CM),
    (71_096, 71_104, BreakClass::CM),
    (71_105, 71_105, BreakClass::BB),
    (71_106, 71_107, BreakClass::BA),
    (71_108, 71_109, BreakClass::EX),
    (71_113, 71_127, BreakClass::BA),
    (71_132, 71_133, BreakClass::CM),
    (71_216, 71_232, BreakClass::CM),
    (71_233, 71_234, BreakClass::BA),
    (71_248, 71_257, BreakClass::NU),
    (71_264, 71_276, BreakClass::BB),
    (71_339, 71_351, BreakClass::CM),
    (71_360, 71_369, BreakClass::NU),
    (71_376, 71_395, BreakClass::NU),
    (71_424, 71_450, BreakClass::SA),
    (71_453, 71_467, BreakClass::SA),
    (71_472, 71_481, BreakClass::NU),
    (71_482, 71_483, BreakClass::SA),
    (71_484, 71_486, BreakClass::BA),
    (71_487, 71_494, BreakClass::SA),
    (71_724, 71_738, BreakClass::CM),
    (71_904, 71_913, BreakClass::NU),
    (71_936, 71_942, BreakClass::AK),
    (71_945, 71_945, BreakClass::AK),
    (71_948, 71_955, BreakClass::AK),
    (71_957, 71_958, BreakClass::AK),
    (71_960, 71_983, BreakClass::AK),
    (71_984, 71_989, BreakClass::CM),
    (71_991, 71_992, BreakClass::CM),
    (71_995, 71_997, BreakClass::CM),
    (71_998, 71_998, BreakClass::VI),
    (71_999, 71_999, BreakClass::AP),
    (72_000, 72_000, BreakClass::CM),
    (72_001, 72_001, BreakClass::AP),
    (72_002, 72_003, BreakClass::CM),
    (72_004, 72_006, BreakClass::BA),
    (72_016, 72_025, BreakClass::AS),
    (72_145, 72_151, BreakClass::CM),
    (72_154, 72_160, BreakClass::CM),
    (72_162, 72_162, BreakClass::BB),
    (72_164, 72_164, BreakClass::CM),
    (72_193, 72_202, BreakClass::CM),
    (72_243, 72_249, BreakClass::CM),
    (72_251, 72_254, BreakClass::CM),
    (72_255, 72_255, BreakClass::BB),
    (72_257, 72_260, BreakClass::BA),
    (72_261, 72_261, BreakClass::BB),
    (72_263, 72_263, BreakClass::CM),
    (72_273, 72_283, BreakClass::CM),
    (72_330, 72_345, BreakClass::CM),
    (72_346, 72_348, BreakClass::BA),
    (72_350, 72_352, BreakClass::BB),
    (72_353, 72_354, BreakClass::BA),
    (72_448, 72_457, BreakClass::BB),
    (72_544, 72_551, BreakClass::CM),
    (72_688, 72_697, BreakClass::NU),
    (72_751, 72_758, BreakClass::CM),
    (72_760, 72_767, BreakClass::CM),
    (72_769, 72_773, BreakClass::BA),
    (72_784, 72_793, BreakClass::NU),
    (72_816, 72_816, BreakClass::BB),
    (72_817, 72_817, BreakClass::EX),
    (72_850, 72_871, BreakClass::CM),
    (72_873, 72_886, BreakClass::CM),
    (73_009, 73_014, BreakClass::CM),
    (73_018, 73_018, BreakClass::CM),
    (73_020, 73_021, BreakClass::CM),
    (73_023, 73_029, BreakClass::CM),
    (73_031, 73_031, BreakClass::CM),
    (73_040, 73_049, BreakClass::NU),
    (73_098, 73_102, BreakClass::CM),
    (73_104, 73_105, BreakClass::CM),
    (73_107, 73_111, BreakClass::CM),
    (73_120, 73_129, BreakClass::NU),
    (73_184, 73_193, BreakClass::NU),
    (73_440, 73_457, BreakClass::AS),
    (73_458, 73_458, BreakClass::BA),
    (73_459, 73_462, BreakClass::CM),
    (73_463, 73_464, BreakClass::BA),
    (73_472, 73_473, BreakClass::CM),
    (73_474, 73_474, BreakClass::AP),
    (73_475, 73_475, BreakClass::CM),
    (73_476, 73_488, BreakClass::AK),
    (73_490, 73_523, BreakClass::AK),
    (73_524, 73_530, BreakClass::CM),
    (73_534, 73_537, BreakClass::CM),
    (73_538, 73_538, BreakClass::VI),
    (73_539, 73_540, BreakClass::BA),
    (73_541, 73_551, BreakClass::ID),
    (73_552, 73_561, BreakClass::AS),
    (73_562, 73_562, BreakClass::CM),
    (73_693, 73_696, BreakClass::PO),
    (73_727, 73_727, BreakClass::BA),
    (74_864, 74_868, BreakClass::BA),
    (78_424, 78_426, BreakClass::OP),
    (78_427, 78_429, BreakClass::CL),
    (78_466, 78_466, BreakClass::CL),
    (78_470, 78_470, BreakClass::OP),
    (78_471, 78_471, BreakClass::CL),
    (78_472, 78_472, BreakClass::OP),
    (78_473, 78_473, BreakClass::CL),
    (78_713, 78_713, BreakClass::OP),
    (78_714, 78_715, BreakClass::CL),
    (78_895, 78_895, BreakClass::OP),
    (78_896, 78_902, BreakClass::GL),
    (78_903, 78_903, BreakClass::OP),
    (78_904, 78_904, BreakClass::CL),
    (78_905, 78_907, BreakClass::GL),
    (78_908, 78_908, BreakClass::OP),
    (78_909, 78_909, BreakClass::CL),
    (78_910, 78_910, BreakClass::OP),
    (78_911, 78_911, BreakClass::CL),
    (78_912, 78_912, BreakClass::CM),
    (78_919, 78_933, BreakClass::CM),
    (83_406, 83_406, BreakClass::OP),
    (83_407, 83_407, BreakClass::CL),
    (90_368, 90_397, BreakClass::AS),
    (90_398, 90_415, BreakClass::CM),
    (90_416, 90_425, BreakClass::AS),
    (92_768, 92_777, BreakClass::NU),
    (92_782, 92_783, BreakClass::BA),
    (92_864, 92_873, BreakClass::NU),
    (92_912, 92_916, BreakClass::CM),
    (92_917, 92_917, BreakClass::BA),
    (92_976, 92_982, BreakClass::CM),
    (92_983, 92_985, BreakClass::BA),
    (92_996, 92_996, BreakClass::BA),
    (93_008, 93_017, BreakClass::NU),
    (93_550, 93_551, BreakClass::BA),
    (93_552, 93_561, BreakClass::NU),
    (93_847, 93_848, BreakClass::BA),
    (94_031, 94_031, BreakClass::CM),
    (94_033, 94_087, BreakClass::CM),
    (94_095, 94_098, BreakClass::CM),
    (94_176, 94_179, BreakClass::NS),
    (94_180, 94_180, BreakClass::GL),
    (94_192, 94_193, BreakClass::CM),
    (94_194, 94_195, BreakClass::NS),
    (94_196, 94_198, BreakClass::ID),
    (94_208, 101_119, BreakClass::ID),
    (101_632, 101_662, BreakClass::ID),
    (101_760, 101_874, BreakClass::ID),
    (110_592, 110_882, BreakClass::ID),
    (110_898, 110_898, BreakClass::CJ),
    (110_928, 110_930, BreakClass::CJ),
    (110_933, 110_933, BreakClass::CJ),
    (110_948, 110_951, BreakClass::CJ),
    (110_960, 111_355, BreakClass::ID),
    (113_821, 113_822, BreakClass::CM),
    (113_823, 113_823, BreakClass::BA),
    (113_824, 113_827, BreakClass::CM),
    (118_000, 118_009, BreakClass::NU),
    (118_528, 118_573, BreakClass::CM),
    (118_576, 118_598, BreakClass::CM),
    (119_141, 119_145, BreakClass::CM),
    (119_149, 119_170, BreakClass::CM),
    (119_173, 119_179, BreakClass::CM),
    (119_210, 119_213, BreakClass::CM),
    (119_362, 119_364, BreakClass::CM),
    (120_782, 120_831, BreakClass::NU),
    (121_344, 121_398, BreakClass::CM),
    (121_403, 121_452, BreakClass::CM),
    (121_461, 121_461, BreakClass::CM),
    (121_476, 121_476, BreakClass::CM),
    (121_479, 121_482, BreakClass::BA),
    (121_499, 121_503, BreakClass::CM),
    (121_505, 121_519, BreakClass::CM),
    (122_880, 122_886, BreakClass::CM),
    (122_888, 122_904, BreakClass::CM),
    (122_907, 122_913, BreakClass::CM),
    (122_915, 122_916, BreakClass::CM),
    (122_918, 122_922, BreakClass::CM),
    (123_023, 123_023, BreakClass::CM),
    (123_184, 123_190, BreakClass::CM),
    (123_200, 123_209, BreakClass::NU),
    (123_566, 123_566, BreakClass::CM),
    (123_628, 123_631, BreakClass::CM),
    (123_632, 123_641, BreakClass::NU),
    (123_647, 123_647, BreakClass::PR),
    (124_140, 124_143, BreakClass::CM),
    (124_144, 124_153, BreakClass::NU),
    (124_398, 124_399, BreakClass::CM),
    (124_401, 124_410, BreakClass::NU),
    (124_643, 124_643, BreakClass::CM),
    (124_646, 124_646, BreakClass::CM),
    (124_654, 124_655, BreakClass::CM),
    (124_661, 124_661, BreakClass::CM),
    (125_136, 125_142, BreakClass::CM),
    (125_252, 125_258, BreakClass::CM),
    (125_264, 125_273, BreakClass::NU),
    (125_278, 125_279, BreakClass::OP),
    (126_124, 126_124, BreakClass::PO),
    (126_128, 126_128, BreakClass::PO),
    (126_976, 127_231, BreakClass::ID),
    (127_406, 127_461, BreakClass::ID),
    (127_462, 127_487, BreakClass::RI),
    (127_488, 127_876, BreakClass::ID),
    (127_877, 127_877, BreakClass::EB),
    (127_878, 127_899, BreakClass::ID),
    (127_902, 127_924, BreakClass::ID),
    (127_927, 127_931, BreakClass::ID),
    (127_933, 127_937, BreakClass::ID),
    (127_938, 127_940, BreakClass::EB),
    (127_941, 127_942, BreakClass::ID),
    (127_943, 127_943, BreakClass::EB),
    (127_944, 127_945, BreakClass::ID),
    (127_946, 127_948, BreakClass::EB),
    (127_949, 127_994, BreakClass::ID),
    (127_995, 127_999, BreakClass::EM),
    (128_000, 128_065, BreakClass::ID),
    (128_066, 128_067, BreakClass::EB),
    (128_068, 128_069, BreakClass::ID),
    (128_070, 128_080, BreakClass::EB),
    (128_081, 128_101, BreakClass::ID),
    (128_102, 128_120, BreakClass::EB),
    (128_121, 128_123, BreakClass::ID),
    (128_124, 128_124, BreakClass::EB),
    (128_125, 128_128, BreakClass::ID),
    (128_129, 128_131, BreakClass::EB),
    (128_132, 128_132, BreakClass::ID),
    (128_133, 128_135, BreakClass::EB),
    (128_136, 128_142, BreakClass::ID),
    (128_143, 128_143, BreakClass::EB),
    (128_144, 128_144, BreakClass::ID),
    (128_145, 128_145, BreakClass::EB),
    (128_146, 128_159, BreakClass::ID),
    (128_161, 128_161, BreakClass::ID),
    (128_163, 128_163, BreakClass::ID),
    (128_165, 128_169, BreakClass::ID),
    (128_170, 128_170, BreakClass::EB),
    (128_171, 128_174, BreakClass::ID),
    (128_176, 128_176, BreakClass::ID),
    (128_179, 128_255, BreakClass::ID),
    (128_263, 128_278, BreakClass::ID),
    (128_293, 128_305, BreakClass::ID),
    (128_330, 128_371, BreakClass::ID),
    (128_372, 128_373, BreakClass::EB),
    (128_374, 128_377, BreakClass::ID),
    (128_378, 128_378, BreakClass::EB),
    (128_379, 128_399, BreakClass::ID),
    (128_400, 128_400, BreakClass::EB),
    (128_401, 128_404, BreakClass::ID),
    (128_405, 128_406, BreakClass::EB),
    (128_407, 128_467, BreakClass::ID),
    (128_476, 128_499, BreakClass::ID),
    (128_506, 128_580, BreakClass::ID),
    (128_581, 128_583, BreakClass::EB),
    (128_584, 128_586, BreakClass::ID),
    (128_587, 128_591, BreakClass::EB),
    (128_630, 128_632, BreakClass::QU),
    (128_633, 128_635, BreakClass::NS),
    (128_640, 128_674, BreakClass::ID),
    (128_675, 128_675, BreakClass::EB),
    (128_676, 128_691, BreakClass::ID),
    (128_692, 128_694, BreakClass::EB),
    (128_695, 128_703, BreakClass::ID),
    (128_704, 128_704, BreakClass::EB),
    (128_705, 128_715, BreakClass::ID),
    (128_716, 128_716, BreakClass::EB),
    (128_717, 128_767, BreakClass::ID),
    (128_884, 128_886, BreakClass::ID),
    (128_891, 128_895, BreakClass::ID),
    (128_981, 129_023, BreakClass::ID),
    (129_292, 129_292, BreakClass::EB),
    (129_293, 129_294, BreakClass::ID),
    (129_295, 129_295, BreakClass::EB),
    (129_296, 129_303, BreakClass::ID),
    (129_304, 129_311, BreakClass::EB),
    (129_312, 129_317, BreakClass::ID),
    (129_318, 129_318, BreakClass::EB),
    (129_319, 129_327, BreakClass::ID),
    (129_328, 129_337, BreakClass::EB),
    (129_338, 129_339, BreakClass::ID),
    (129_340, 129_342, BreakClass::EB),
    (129_343, 129_398, BreakClass::ID),
    (129_399, 129_399, BreakClass::EB),
    (129_400, 129_460, BreakClass::ID),
    (129_461, 129_462, BreakClass::EB),
    (129_463, 129_463, BreakClass::ID),
    (129_464, 129_465, BreakClass::EB),
    (129_466, 129_466, BreakClass::ID),
    (129_467, 129_467, BreakClass::EB),
    (129_468, 129_484, BreakClass::ID),
    (129_485, 129_487, BreakClass::EB),
    (129_488, 129_488, BreakClass::ID),
    (129_489, 129_501, BreakClass::EB),
    (129_502, 129_535, BreakClass::ID),
    (129_624, 129_730, BreakClass::ID),
    (129_731, 129_733, BreakClass::EB),
    (129_734, 129_775, BreakClass::ID),
    (129_776, 129_784, BreakClass::EB),
    (129_785, 129_791, BreakClass::ID),
    (130_032, 130_041, BreakClass::NU),
    (130_048, 131_069, BreakClass::ID),
    (131_072, 196_605, BreakClass::ID),
    (196_608, 262_141, BreakClass::ID),
    (917_505, 917_505, BreakClass::CM),
    (917_536, 917_631, BreakClass::CM),
    (917_760, 917_999, BreakClass::CM),
];

fn validate_columns(columns: usize) -> Result<(), LineLayoutError> {
    if columns == 0 || columns > MAX_LINE_COLUMNS {
        return Err(LineLayoutError::InvalidColumns { actual: columns, maximum: MAX_LINE_COLUMNS });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{LineBreakOpportunity, hard_bound, truncate_text, wrap_text, wrap_text_at};
    use crate::{CJK_WIDE_UNICODE_PROFILE, default_unicode_profile, segment_utf8};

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

    #[test]
    fn bounded_unicode_17_line_break_vectors_match_the_adapter() {
        assert_line_break_fixture(
            include_str!("../tests/fixtures/LineBreakTest-17.0.0.bounded.txt"),
            14,
        );
    }

    #[test]
    fn full_unicode_17_line_break_corpus_matches_the_adapter() {
        assert_line_break_fixture(
            include_str!("../tests/fixtures/LineBreakTest-17.0.0.txt"),
            19_338,
        );
    }

    fn assert_line_break_fixture(fixture: &str, expected_vectors: usize) {
        let mut vector_count = 0;
        for line in fixture.lines() {
            let body = line.split('#').next().unwrap_or_default().trim();
            if body.is_empty() {
                continue;
            }
            let tokens = body.split_whitespace().collect::<Vec<_>>();
            let markers = tokens
                .iter()
                .filter(|token| **token == "×" || **token == "÷")
                .copied()
                .collect::<Vec<_>>();
            let code_points = tokens
                .iter()
                .filter(|token| **token != "×" && **token != "÷")
                .map(|token| u32::from_str_radix(token, 16).expect("code point"))
                .collect::<Vec<_>>();
            assert_eq!(markers.len(), code_points.len() + 1, "vector {line}");

            let source = code_points
                .iter()
                .map(|code_point| char::from_u32(*code_point).expect("scalar"))
                .collect::<String>();
            let segmented = segment_utf8(source.as_bytes(), default_unicode_profile());
            let boundaries = super::classify_boundaries(segmented.clusters());
            let mut offset = 0;
            for (index, code_point) in code_points.iter().enumerate() {
                offset += char::from_u32(*code_point).expect("scalar").len_utf8();
                let marker = if offset == source.len() {
                    "÷"
                } else if let Some(cluster_index) =
                    segmented.clusters().iter().position(|cluster| cluster.source_end == offset)
                {
                    match boundaries.get(cluster_index).copied() {
                        Some(LineBreakOpportunity::Allowed | LineBreakOpportunity::Mandatory) => {
                            "÷"
                        }
                        _ => "×",
                    }
                } else {
                    // Line-break data includes code-point boundaries inside a
                    // grapheme, while the renderer intentionally exposes only
                    // grapheme-safe opportunities.
                    continue;
                };
                assert_eq!(marker, markers[index + 1], "vector {line}");
            }
            vector_count += 1;
        }
        assert_eq!(vector_count, expected_vectors);
    }

    #[test]
    fn zero_width_controls_keep_their_structural_line_break_rules() {
        let zwsp = wrap_text("a\u{200b}b", 1, default_unicode_profile()).expect("ZWSP");
        assert_eq!(
            zwsp.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(),
            ["a\u{200b}", "b"]
        );
        assert_eq!(zwsp[0].width, 1);

        let word_joiner = wrap_text("a\u{2060}b", 1, default_unicode_profile()).expect("WJ");
        assert_eq!(word_joiner[0].text, "a\u{2060}");
        assert_eq!(word_joiner[0].width, 1);
    }

    #[test]
    fn paired_numeric_and_combining_boundaries_are_grapheme_safe() {
        let paired = segment_utf8("a(b)".as_bytes(), default_unicode_profile());
        assert!(
            super::classify_boundaries(paired.clusters())
                .iter()
                .all(|kind| *kind == LineBreakOpportunity::Prohibited)
        );

        let numeric = segment_utf8("12,34".as_bytes(), default_unicode_profile());
        assert!(
            super::classify_boundaries(numeric.clusters())
                .iter()
                .all(|kind| *kind == LineBreakOpportunity::Prohibited)
        );

        let combining = wrap_text("a\u{301}b", 1, default_unicode_profile()).expect("combining");
        assert_eq!(
            combining.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(),
            ["a\u{301}", "b"]
        );
    }

    #[test]
    fn tabs_materialize_at_the_actual_initial_column_and_after_wraps() {
        let initial = wrap_text_at("\tABC", 5, 1, default_unicode_profile()).expect("initial tab");
        assert_eq!(
            initial.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(),
            ["   ", "ABC"]
        );
        assert_eq!(initial.iter().map(|line| line.width).collect::<Vec<_>>(), [3, 3]);

        let wrapped = wrap_text("A\tX\tY", 4, default_unicode_profile()).expect("wrapped tab");
        assert_eq!(
            wrapped.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(),
            ["A   ", "X   ", "Y"]
        );
        assert_eq!(wrapped.iter().map(|line| line.width).collect::<Vec<_>>(), [4, 4, 1]);
    }

    #[test]
    fn hard_bound_accounts_for_tab_cell_geometry() {
        assert_eq!(
            hard_bound("A\tB", 4, default_unicode_profile()).expect("tab hard bound"),
            "A   "
        );
    }

    #[test]
    fn truncation_only_marks_lines_that_overshoot_cell_width() {
        let profile = default_unicode_profile();
        assert_eq!(truncate_text("abcd", 4, profile).expect("exact fit"), "abcd");
        assert_eq!(truncate_text("abc", 4, profile).expect("underfilled"), "abc");
        assert_eq!(truncate_text("A\tB", 4, profile).expect("tab overshoot"), "A...");
        assert_eq!(truncate_text("abc界", 4, profile).expect("wide overshoot"), "a...");
    }
}
