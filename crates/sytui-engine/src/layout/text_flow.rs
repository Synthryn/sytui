//! Width-dependent text flow shared by layout measurement and cell paint.
//!
//! One implementation of `white-space`, `text-wrap`, `overflow-wrap`,
//! `word-break`, `truncate` and `line-clamp` keeps the measured height equal to
//! the painted height.

use crate::line_layout::{MAX_LINE_COLUMNS, hard_bound, wrap_text};
use crate::{UnicodeProfile, default_unicode_profile, segment_utf8};

use super::style::{
    LayoutOverflowWrap, LayoutTextPolicy, LayoutTextWrap, LayoutWhiteSpace, LayoutWordBreak,
};

fn profile() -> UnicodeProfile {
    default_unicode_profile()
}

/// Terminal cells occupied by one logical line.
pub(crate) fn cells(text: &str) -> usize {
    if text.bytes().all(|byte| (0x20..0x7f).contains(&byte)) {
        return text.len();
    }
    segment_utf8(text.as_bytes(), profile()).clusters().iter().map(|cluster| cluster.width).sum()
}

fn wraps(policy: &LayoutTextPolicy) -> bool {
    !policy.truncate
        && policy.wrap != LayoutTextWrap::NoWrap
        && !matches!(policy.white_space, LayoutWhiteSpace::NoWrap | LayoutWhiteSpace::Pre)
}

fn collapse_spaces(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut previous_space = false;
    for character in line.chars() {
        if character.is_whitespace() {
            if !previous_space {
                out.push(' ');
            }
            previous_space = true;
        } else {
            out.push(character);
            previous_space = false;
        }
    }
    out
}

fn logical_lines(text: &str, white_space: LayoutWhiteSpace) -> Vec<String> {
    match white_space {
        LayoutWhiteSpace::Legacy | LayoutWhiteSpace::Pre | LayoutWhiteSpace::PreWrap => {
            text.split('\n').map(str::to_owned).collect()
        }
        LayoutWhiteSpace::PreLine => text.split('\n').map(collapse_spaces).collect(),
        LayoutWhiteSpace::Normal | LayoutWhiteSpace::NoWrap => {
            vec![collapse_spaces(&text.replace('\n', " ")).trim().to_owned()]
        }
    }
}

/// Cut `line` into pieces of at most `columns` cells at any grapheme boundary.
fn chunk_cells(line: &str, columns: usize) -> Vec<String> {
    let mut rest = line;
    let mut out = Vec::new();
    while !rest.is_empty() {
        let mut head = hard_bound(rest, columns, profile()).unwrap_or_default();
        if head.is_empty() {
            // A glyph wider than the box still advances one cluster.
            head = rest.chars().next().map(String::from).unwrap_or_default();
        }
        rest = &rest[head.len()..];
        out.push(head);
    }
    if out.is_empty() {
        out.push(String::new());
    }
    out
}

/// Greedy whitespace wrapping where an over-long word overflows its own line.
fn words_overflow(line: &str, columns: usize) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    let mut current = String::new();
    for word in line.split_inclusive(' ') {
        let trimmed = word.trim_end_matches(' ');
        if !current.is_empty() && cells(&current) + cells(trimmed) > columns {
            lines.push(current.trim_end_matches(' ').to_owned());
            current = String::new();
        }
        current.push_str(word);
    }
    lines.push(current.trim_end_matches(' ').to_owned());
    lines
}

fn wrap_line(line: &str, columns: usize, policy: &LayoutTextPolicy) -> Vec<String> {
    if cells(line) <= columns {
        return vec![line.to_owned()];
    }
    if policy.word_break == LayoutWordBreak::BreakAll
        || policy.overflow_wrap == LayoutOverflowWrap::Anywhere
    {
        return chunk_cells(line, columns);
    }
    if policy.overflow_wrap == LayoutOverflowWrap::Normal {
        return words_overflow(line, columns);
    }
    match wrap_text(line, columns.clamp(1, MAX_LINE_COLUMNS), profile()) {
        Ok(lines) => lines.into_iter().map(|wrapped| wrapped.text).collect(),
        Err(_) => chunk_cells(line, columns),
    }
}

fn longest_word(text: &str) -> usize {
    text.split_whitespace().map(cells).max().unwrap_or(0)
}

/// Unclipped display lines when `columns` are available. `columns == 0` asks
/// for the min-content layout (every break opportunity taken).
#[must_use]
pub(crate) fn flow_lines(text: &str, policy: &LayoutTextPolicy, columns: usize) -> Vec<String> {
    let logical = logical_lines(text, policy.white_space);
    if !wraps(policy) {
        return logical;
    }
    let columns = if columns == 0 { longest_word(text).max(1) } else { columns };
    let mut lines = Vec::new();
    for line in &logical {
        lines.extend(wrap_line(line, columns, policy));
    }
    lines
}

/// Measured `(width, height)` in cells; `line-clamp` bounds the height.
#[must_use]
pub(crate) fn measure(text: &str, policy: &LayoutTextPolicy, columns: usize) -> (usize, usize) {
    let lines = flow_lines(text, policy, columns);
    let width = lines.iter().map(|line| cells(line)).max().unwrap_or(0);
    let height = policy
        .line_clamp
        .map_or(lines.len(), |clamp| lines.len().min(usize::try_from(clamp).unwrap_or(usize::MAX)));
    (width, height)
}
