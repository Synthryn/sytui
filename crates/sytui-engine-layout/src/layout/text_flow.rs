//! `text-transform`, wrapping, `truncate` and `line-clamp`, shared by measurement and cell paint
//! so the measured height equals the painted height.

use std::borrow::Cow;

use sytui_engine_core::SaturatingFrom;

use crate::{MAX_LINE_COLUMNS, break_segments, is_line_break, wrap_text};
use crate::{UnicodeCluster, UnicodeClusterKind, default_unicode_profile, segment_utf8};

use super::style::{
    LayoutOverflowWrap, LayoutTextPolicy, LayoutTextTransform, LayoutTextWrap, LayoutWhiteSpace,
    LayoutWordBreak, TextMeasure,
};

/// Terminal cells occupied by one logical line.
pub(crate) fn cells(text: &str) -> usize {
    if text.bytes().all(|byte| (0x20..0x7f).contains(&byte)) {
        return text.len();
    }
    segment_utf8(text.as_bytes(), default_unicode_profile())
        .clusters()
        .iter()
        .map(|cluster| cluster.width)
        .sum()
}

/// Width of `text` on one line, in cells: a column per grapheme, or the shaped advance of
/// proportional text.
fn advance(text: &str, measure: Option<&TextMeasure>) -> f32 {
    measure.map_or_else(|| f32::saturating_from(cells(text)), |measure| measure.0.advance(text))
}

/// Whole cells `text` takes on one line; a hair of slack keeps an exact multiple of a cell
/// from rounding up a whole extra cell.
fn width(text: &str, measure: Option<&TextMeasure>) -> usize {
    match measure {
        None => cells(text),
        Some(_) if text.is_empty() => 0,
        Some(measure) => {
            usize::saturating_from(f64::from(measure.0.advance(text) - 1e-3).ceil().max(1.0))
        }
    }
}

/// How many leading `clusters` take at most `columns` cells.
fn fitting_cells(clusters: &[UnicodeCluster], columns: usize) -> usize {
    let tab_size = default_unicode_profile().tab_size.max(1);
    let mut used = 0_usize;
    clusters
        .iter()
        .take_while(|cluster| {
            // A tab runs to the next stop of the piece it is on.
            used = used.saturating_add(if cluster.kind == UnicodeClusterKind::Tab {
                tab_size - used % tab_size
            } else {
                cluster.width
            });
            cluster.kind != UnicodeClusterKind::HardBreak && used <= columns.max(1)
        })
        .count()
}

/// How many leading `clusters` of `line[start..]` take at most `columns` cells of proportional
/// text. Widths grow with the prefix: the search doubles up to the first prefix too wide, so
/// every probe is about one piece long.
fn fitting_advance(
    line: &str,
    start: usize,
    clusters: &[UnicodeCluster],
    columns: usize,
    measure: &TextMeasure,
) -> usize {
    let fits = |end: usize| width(&line[start..end], Some(measure)) <= columns;
    let mut high = 1_usize;
    while high <= clusters.len() && fits(clusters[high - 1].source_end) {
        high = high.saturating_mul(2);
    }
    let low = high / 2;
    low + clusters[low..high.min(clusters.len())].partition_point(|c| fits(c.source_end))
}

pub(crate) fn wraps(policy: &LayoutTextPolicy) -> bool {
    !policy.truncate
        && policy.wrap != LayoutTextWrap::NoWrap
        && !matches!(policy.white_space, LayoutWhiteSpace::NoWrap | LayoutWhiteSpace::Pre)
}

/// The characters CSS collapses. A no-break or ideographic space is part of its word.
pub(crate) const fn collapsible(character: char) -> bool {
    matches!(character, ' ' | '\t' | '\n' | '\r' | '\u{c}')
}

fn collapse_spaces(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut previous_space = false;
    for character in line.chars() {
        if collapsible(character) {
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

/// `text` split at every mandatory line break; CR LF is one break.
fn broken_lines(text: &str) -> impl Iterator<Item = &str> {
    let mut rest = Some(text);
    std::iter::from_fn(move || {
        let line = rest?;
        let Some(at) = line.find(is_line_break) else {
            rest = None;
            return Some(line);
        };
        let tail = &line[at..];
        let skip = if tail.starts_with("\r\n") {
            2
        } else {
            tail.chars().next().map_or(1, char::len_utf8)
        };
        rest = Some(&tail[skip..]);
        Some(&line[..at])
    })
}

/// The lines of `pre-line` text: spaces collapse and none stays beside a line break.
fn pre_lines(text: &str) -> Vec<String> {
    let mut lines: Vec<String> = broken_lines(text).map(collapse_spaces).collect();
    let last = lines.len().saturating_sub(1);
    for (index, line) in lines.iter_mut().enumerate() {
        if index > 0 && line.starts_with(' ') {
            line.remove(0);
        }
        if index < last && line.ends_with(' ') {
            line.pop();
        }
    }
    lines
}

fn logical_lines(text: &str, policy: &LayoutTextPolicy) -> Vec<String> {
    match policy.white_space {
        LayoutWhiteSpace::Unauthored | LayoutWhiteSpace::Pre | LayoutWhiteSpace::PreWrap => {
            broken_lines(text).map(str::to_owned).collect()
        }
        LayoutWhiteSpace::PreLine => pre_lines(text),
        LayoutWhiteSpace::Normal | LayoutWhiteSpace::NoWrap => {
            let collapsed = collapse_spaces(&text.replace("\r\n", " ").replace(is_line_break, " "));
            vec![collapsed.trim_matches(' ').to_owned()]
        }
    }
}

/// Characters a word too long for its line prefers to break after, such as in a path or identifier.
pub(crate) const WORD_BREAK_AFTER: [char; 4] = ['/', '-', '_', '.'];

/// Cut `line` into pieces of at most `columns` cells: after the last of `break_after` that fits
/// each piece, at a grapheme boundary when none does.
fn chunk(
    line: &str,
    columns: usize,
    break_after: &[char],
    measure: Option<&TextMeasure>,
) -> Vec<String> {
    let mut start = 0;
    chunk_ends(line, columns.max(1), columns, break_after, measure)
        .into_iter()
        .map(|end| line[std::mem::replace(&mut start, end)..end].to_owned())
        .collect()
}

/// Where the pieces of [`chunk`] end when the first has `first` cells and the others `columns`.
/// The first piece is empty when nothing fits it.
pub(crate) fn chunk_ends(
    line: &str,
    first: usize,
    columns: usize,
    break_after: &[char],
    measure: Option<&TextMeasure>,
) -> Vec<usize> {
    // Segmented once: a long run without spaces costs its length, not its square.
    let segmented = segment_utf8(line.as_bytes(), default_unicode_profile());
    let clusters = segmented.clusters();
    let (mut done, mut start) = (0_usize, 0_usize);
    let mut room = first;
    let mut out = Vec::new();
    while done < clusters.len() {
        let rest = &clusters[done..];
        let fitting = match (room, measure) {
            (0, _) => 0,
            (_, Some(measure)) => fitting_advance(line, start, rest, room, measure),
            (_, None) => fitting_cells(rest, room),
        };
        if fitting == 0 && out.is_empty() && room < columns {
            out.push(0);
            room = columns;
            continue;
        }
        room = columns;
        // A glyph wider than the box still advances one cluster.
        let mut count = fitting.max(1);
        let mut end = rest[count - 1].source_end;
        // A separator in the first cell would leave a piece of that cell alone.
        let separator =
            line[start..end].rfind(break_after).filter(|at| *at > 0 && end < line.len());
        if let Some(at) = separator {
            count = rest.partition_point(|cluster| cluster.source_end <= start + at + 1).max(1);
            end = rest[count - 1].source_end;
        }
        out.push(end);
        done += count;
        start = end;
    }
    out
}

/// The pieces of `line` a line may end after.
fn pieces<'a>(line: &'a str, policy: &LayoutTextPolicy) -> Vec<&'a str> {
    let keep_all = policy.word_break == LayoutWordBreak::KeepAll;
    break_segments(line, default_unicode_profile(), keep_all)
}

/// Greedy wrapping between pieces. An over-long word overflows its own line, or with `cut_long` is
/// cut at separators, its last piece starting the line the next words join.
fn words_wrap(
    words: &[&str],
    columns: usize,
    cut_long: bool,
    measure: Option<&TextMeasure>,
) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut used = 0.0_f32;
    let hair = measure.map_or(1e-3, |measure| measure.0.slack());
    let room = f32::saturating_from(columns) + hair;
    for &word in words {
        let trimmed = word.trim_end_matches(' ');
        let trimmed_advance = advance(trimmed, measure);
        if !current.is_empty() && used + trimmed_advance > room {
            lines.push(current.trim_end_matches(' ').to_owned());
            current = String::new();
            used = 0.0;
        }
        if cut_long && trimmed_advance > room {
            let mut pieces = chunk(trimmed, columns, &WORD_BREAK_AFTER, measure);
            let tail = pieces.pop().unwrap_or_default();
            lines.append(&mut pieces);
            current = tail;
            used = advance(&current, measure);
            current.push_str(&word[trimmed.len()..]);
            used += advance(&word[trimmed.len()..], measure);
            continue;
        }
        current.push_str(word);
        used += advance(word, measure);
    }
    lines.push(current.trim_end_matches(' ').to_owned());
    lines
}

fn wrap_line(
    line: &str,
    columns: usize,
    policy: &LayoutTextPolicy,
    measure: Option<&TextMeasure>,
) -> Vec<String> {
    if width(line, measure) <= columns {
        return vec![line.to_owned()];
    }
    if policy.word_break == LayoutWordBreak::BreakAll {
        return chunk(line, columns, &[], measure);
    }
    // A word wider than the box breaks only once nothing else fits, and only when allowed.
    let cut_long = policy.overflow_wrap != LayoutOverflowWrap::Normal;
    // Tabs run to the next stop of the whole line, which pieces measured alone cannot tell.
    if measure.is_none()
        && cut_long
        && line.contains('\t')
        && let Ok(lines) =
            wrap_text(line, columns.clamp(1, MAX_LINE_COLUMNS), default_unicode_profile())
    {
        return lines.into_iter().map(|wrapped| wrapped.text).collect();
    }
    words_wrap(&pieces(line, policy), columns, cut_long, measure)
}

/// Whether the author lets a word be cut to fit (`break-words`, `break-all`); without it a word
/// that is wider than its box overflows, as in CSS.
fn breaks_inside_words(policy: &LayoutTextPolicy) -> bool {
    policy.word_break == LayoutWordBreak::BreakAll
        || matches!(
            policy.overflow_wrap,
            LayoutOverflowWrap::BreakWord | LayoutOverflowWrap::Anywhere
        )
}

fn longest_word(text: &str, policy: &LayoutTextPolicy, measure: Option<&TextMeasure>) -> usize {
    broken_lines(text)
        .flat_map(|line| pieces(line, policy))
        .map(|piece| width(piece.trim_end_matches(collapsible), measure))
        .max()
        .unwrap_or(0)
}

/// The most lines `text-wrap: balance` evens out, as in browsers.
const BALANCED_LINES: usize = 6;

/// `lines`, made for `columns`, made again by `wrap` at the narrowest width from `longest` on that
/// takes no more rows.
pub(crate) fn fewest_columns<T>(
    longest: usize,
    columns: usize,
    mut lines: Vec<T>,
    wrap: impl Fn(usize) -> Vec<T>,
) -> Vec<T> {
    let rows = lines.len();
    if !(2..=BALANCED_LINES).contains(&rows) {
        return lines;
    }
    let mut low = longest.clamp(1, columns);
    let mut high = columns;
    while low < high {
        let middle = low + (high - low) / 2;
        let wrapped = wrap(middle);
        if wrapped.len() > rows {
            low = middle + 1;
        } else {
            lines = wrapped;
            high = middle;
        }
    }
    lines
}

/// `text` after `text-transform`; borrowed when the policy leaves it unchanged.
pub(crate) fn transformed<'a>(text: &'a str, policy: &LayoutTextPolicy) -> Cow<'a, str> {
    match policy.transform {
        LayoutTextTransform::None => Cow::Borrowed(text),
        LayoutTextTransform::Uppercase => Cow::Owned(text.to_uppercase()),
        LayoutTextTransform::Lowercase => Cow::Owned(text.to_lowercase()),
        LayoutTextTransform::Capitalize => {
            let mut at_word_start = true;
            Cow::Owned(
                text.chars()
                    .map(|c| {
                        let starts = std::mem::replace(&mut at_word_start, c.is_whitespace());
                        if starts && !c.is_whitespace() {
                            c.to_uppercase().collect::<String>()
                        } else {
                            c.to_string()
                        }
                    })
                    .collect(),
            )
        }
    }
}

/// Unclipped display lines when `columns` are available. `columns == 0` asks
/// for the min-content layout (every break opportunity taken).
#[must_use]
pub(crate) fn flow_lines(
    text: &str,
    policy: &LayoutTextPolicy,
    columns: usize,
    measure: Option<&TextMeasure>,
) -> Vec<String> {
    let text = transformed(text, policy);
    let text = text.as_ref();
    let logical = logical_lines(text, policy);
    if !wraps(policy) {
        return logical;
    }
    let columns = if columns > 0 {
        columns
    } else if policy.inline && breaks_inside_words(policy) {
        1
    } else {
        longest_word(text, policy, measure).max(1)
    };
    let mut lines = Vec::new();
    for line in &logical {
        lines.extend(if policy.wrap == LayoutTextWrap::Balance {
            fewest_columns(
                longest_word(line, policy, measure),
                columns,
                wrap_line(line, columns, policy, measure),
                |narrower| wrap_line(line, narrower, policy, measure),
            )
        } else {
            wrap_line(line, columns, policy, measure)
        });
    }
    lines
}

/// Measured `(width, height)` in cells; `line-clamp` bounds the height.
#[must_use]
pub(crate) fn measure(
    text: &str,
    policy: &LayoutTextPolicy,
    columns: usize,
    measure: Option<&TextMeasure>,
) -> (usize, usize) {
    let lines = flow_lines(text, policy, columns, measure);
    let width = lines.iter().map(|line| width(line, measure)).max().unwrap_or(0);
    let height = policy
        .line_clamp
        .map_or(lines.len(), |clamp| lines.len().min(usize::try_from(clamp).unwrap_or(usize::MAX)));
    (width, height)
}

fn clip(line: &str, columns: usize, measure: Option<&TextMeasure>) -> String {
    if width(line, measure) <= columns {
        return line.to_owned();
    }
    let segmented = segment_utf8(line.as_bytes(), default_unicode_profile());
    let clusters = segmented.clusters();
    let count = match measure {
        Some(measure) => fitting_advance(line, 0, clusters, columns, measure),
        None => fitting_cells(clusters, columns),
    };
    count
        .checked_sub(1)
        .map_or_else(String::new, |last| line[..clusters[last].source_end].to_owned())
}

/// Cut `line` to `columns` cells and end it with `marker`; `force` appends the
/// marker even when the line already fits (a clamped line with hidden rows below).
pub(crate) fn ellipsize(
    line: &str,
    columns: usize,
    marker: &str,
    force: bool,
    measure: Option<&TextMeasure>,
) -> String {
    if !force && width(line, measure) <= columns {
        return line.to_owned();
    }
    let marker_width = width(marker, measure);
    if marker_width > columns {
        return clip(line, columns, measure);
    }
    let prefix = clip(line.trim_end(), columns - marker_width, measure);
    format!("{prefix}{marker}")
}

/// The display text cell paint draws.
///
/// It is `flow_lines` clipped to `columns`, with
/// `truncate` and `line-clamp` ellipses. Joined by `\n`, every row fits, and the
/// row count equals the height `measure` reports. `measure` is the width of
/// proportional text; `None` counts a column per grapheme.
#[must_use]
pub fn paint_text(
    text: &str,
    policy: &LayoutTextPolicy,
    columns: usize,
    ascii: bool,
    text_measure: Option<&TextMeasure>,
) -> String {
    let marker = if ascii { "..." } else { "\u{2026}" };
    let mut lines = flow_lines(text, policy, columns, text_measure);
    let clamp = policy.line_clamp.map(|rows| usize::try_from(rows).unwrap_or(usize::MAX));
    let hidden_rows = clamp.is_some_and(|rows| lines.len() > rows);
    if let Some(rows) = clamp {
        lines.truncate(rows);
    }
    let last = lines.len().saturating_sub(1);
    lines
        .iter()
        .enumerate()
        .map(|(index, line)| {
            let is_last = index == last;
            if policy.truncate || (clamp.is_some() && is_last) {
                ellipsize(line, columns, marker, hidden_rows && is_last, text_measure)
            } else {
                clip(line, columns, text_measure)
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEXT: &str =
        "Folder of user themes, one .json file per theme; empty means <home>/themes.";

    #[test]
    fn a_very_long_word_is_cut_without_reading_the_rest_for_every_piece() {
        let word = "x".repeat(200_000);
        let policy =
            LayoutTextPolicy { overflow_wrap: LayoutOverflowWrap::BreakWord, ..Default::default() };
        assert_eq!(flow_lines(&word, &policy, 40, None).len(), 5_000);
        let inline = LayoutTextPolicy { inline: true, ..policy };
        assert_eq!(flow_lines(&word, &inline, 0, None).len(), 200_000);
    }

    #[test]
    fn every_mandatory_break_is_one_row() {
        let policy = LayoutTextPolicy { white_space: LayoutWhiteSpace::Pre, ..Default::default() };
        for line_break in ["\n", "\r\n", "\r", "\u{b}", "\u{c}", "\u{85}", "\u{2028}", "\u{2029}"] {
            let text = format!("first{line_break}second");
            assert_eq!(flow_lines(&text, &policy, 40, None), ["first", "second"], "{line_break:?}");
        }
    }

    #[test]
    fn element_text_breaks_where_a_browser_breaks_it() {
        let policy = LayoutTextPolicy::default();
        let japanese = "日本語の長い文章";
        assert_eq!(flow_lines(japanese, &policy, 8, None), ["日本語の", "長い文章"]);
        assert_eq!(measure(japanese, &policy, 0, None).0, 2);
        assert_eq!(flow_lines("a well-known", &policy, 8, None), ["a well-", "known"]);
        assert_eq!(flow_lines("see https://x.dev", &policy, 13, None), ["see", "https://x.dev"]);
        let pre_line =
            LayoutTextPolicy { white_space: LayoutWhiteSpace::PreLine, ..Default::default() };
        assert_eq!(flow_lines("one \n two", &pre_line, 20, None), ["one", "two"]);
    }

    #[test]
    fn a_no_break_space_holds_its_words_together_in_collapsed_text() {
        let normal =
            LayoutTextPolicy { white_space: LayoutWhiteSpace::Normal, ..Default::default() };
        for columns in [13, 14] {
            let lines = flow_lines("Distance is 100\u{a0}km away", &normal, columns, None);
            let lines: Vec<&str> = lines.iter().map(|line| line.trim_end_matches(' ')).collect();
            assert_eq!(lines, ["Distance is", "100\u{a0}km away"], "{columns} columns");
        }
        assert_eq!(flow_lines(" a\t\n b\u{3000}c ", &normal, 20, None), ["a b\u{3000}c"]);
    }

    #[test]
    fn every_width_keeps_every_word() {
        for policy in [
            LayoutTextPolicy::default(),
            LayoutTextPolicy { overflow_wrap: LayoutOverflowWrap::BreakWord, ..Default::default() },
        ] {
            for columns in 20..=60 {
                let lines = flow_lines(TEXT, &policy, columns, None);
                let squash = |text: &str| text.split_whitespace().collect::<String>();
                assert_eq!(squash(&lines.join(" ")), squash(TEXT), "{columns} columns: {lines:?}");
                assert!(
                    lines.iter().all(|line| cells(line.trim_end()) <= columns),
                    "{columns}: {lines:?}"
                );
                let painted = paint_text(TEXT, &policy, columns, false, None);
                assert_eq!(painted.split('\n').count(), measure(TEXT, &policy, columns, None).1);
            }
        }
    }

    #[test]
    fn a_word_wider_than_the_line_breaks_after_a_separator_before_any_grapheme() {
        let policy =
            LayoutTextPolicy { overflow_wrap: LayoutOverflowWrap::BreakWord, ..Default::default() };
        let word = "/Users/me/some_deeply/nested.file-name.tsx";
        for columns in 8..=20 {
            let lines = flow_lines(word, &policy, columns, None);
            assert_eq!(lines.concat(), word, "{columns}: {lines:?}");
            for line in &lines[..lines.len() - 1] {
                assert!(cells(line) <= columns, "{columns}: {lines:?}");
                let tail = line.chars().last().expect("a line");
                // Only a stretch with no separator in reach is cut inside.
                assert!(
                    WORD_BREAK_AFTER.contains(&tail) || line[1..].find(WORD_BREAK_AFTER).is_none(),
                    "{columns}: {lines:?}"
                );
            }
        }
        assert_eq!(flow_lines("aaaaaaaaaa", &policy, 4, None), ["aaaa", "aaaa", "aa"]);
    }

    /// A control character is drawn as an escape longer than its source bytes. Cutting such a line
    /// must neither panic nor lose the ellipsis, whatever the width.
    #[test]
    fn cutting_a_line_with_escaped_controls_counts_source_bytes() {
        let truncate = LayoutTextPolicy { truncate: true, ..Default::default() };
        let pre = LayoutTextPolicy {
            truncate: true,
            white_space: LayoutWhiteSpace::Pre,
            ..Default::default()
        };
        let anywhere =
            LayoutTextPolicy { overflow_wrap: LayoutOverflowWrap::Anywhere, ..Default::default() };
        for hidden in ["\u{202e}", "\u{200f}", "\u{9b}", "\u{1b}", "\u{7}", "\t", "\u{200b}"] {
            for text in [format!("npm test {hidden}abcdefghij"), hidden.repeat(6)] {
                for columns in 1..=cells(&text) + 2 {
                    for policy in [&truncate, &pre, &anywhere] {
                        let painted = paint_text(&text, policy, columns, false, None);
                        for line in painted.split('\n') {
                            assert!(cells(line) <= columns.max(8), "{columns}: {line:?}");
                        }
                        if policy.truncate
                            && policy.white_space == LayoutWhiteSpace::Pre
                            && cells(&text) > columns
                        {
                            assert!(painted.ends_with('\u{2026}'), "{columns}: {painted:?}");
                        }
                    }
                }
            }
        }
    }

    /// Every text of the emoji matrix, cut at every small width: no panic, and no lost letters when
    /// the text only wraps.
    #[test]
    fn everyday_text_in_a_narrow_box_never_panics() {
        for text in [
            "\u{1f44d} ok",
            "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467} x",
            "\u{1f1ef}\u{1f1f5} x",
            "a\tb\tc",
            "\u{4e16}\u{754c}",
            "\u{2764}\u{fe0f}x",
            "a\u{1f44d}\t\u{202e}b",
        ] {
            for columns in 1..8 {
                for truncate in [false, true] {
                    for overflow_wrap in [LayoutOverflowWrap::Normal, LayoutOverflowWrap::Anywhere]
                    {
                        let policy =
                            LayoutTextPolicy { overflow_wrap, truncate, ..Default::default() };
                        let lines = flow_lines(text, &policy, columns, None);
                        assert!(!lines.is_empty(), "{text:?} at {columns}");
                    }
                }
            }
        }
    }

    /// A cluster wider than the box keeps its marks and joiners.
    #[test]
    fn a_cluster_wider_than_the_box_is_not_split() {
        let policy =
            LayoutTextPolicy { overflow_wrap: LayoutOverflowWrap::Anywhere, ..Default::default() };
        assert_eq!(flow_lines("\u{2764}\u{fe0f}x", &policy, 1, None), ["\u{2764}\u{fe0f}", "x"]);
        assert_eq!(
            flow_lines("\u{1f44d}\u{1f3fd}x", &policy, 1, None),
            ["\u{1f44d}\u{1f3fd}", "x"]
        );
    }
}

#[cfg(test)]
mod line_break_tests {
    use super::*;

    fn flow(text: &str, policy: &LayoutTextPolicy, columns: usize) -> Vec<String> {
        flow_lines(text, policy, columns, None)
    }

    #[test]
    fn lines_end_where_a_browser_ends_them() {
        let normal =
            LayoutTextPolicy { white_space: LayoutWhiteSpace::Normal, ..Default::default() };
        assert_eq!(flow("well-known", &normal, 6), ["well-", "known"]);
        assert_eq!(flow("\u{65e5}\u{672c}\u{8a9e}", &normal, 4), ["\u{65e5}\u{672c}", "\u{8a9e}"]);
        assert_eq!(flow("See https://x", &normal, 9), ["See", "https://x"]);
        assert_eq!(flow("a 100\u{a0}km", &normal, 6), ["a", "100\u{a0}km"]);
        assert_eq!(measure("aaaa bbbb", &normal, 0, None), (4, 2));
    }

    #[test]
    fn pre_line_trims_around_newlines_and_balance_evens_the_rows() {
        let pre_line =
            LayoutTextPolicy { white_space: LayoutWhiteSpace::PreLine, ..Default::default() };
        assert_eq!(flow("a  \n  b", &pre_line, 9), ["a", "b"]);
        let balance = LayoutTextPolicy { wrap: LayoutTextWrap::Balance, ..Default::default() };
        assert_eq!(flow("aaa bbb ccc ddd e", &balance, 15), ["aaa bbb", "ccc ddd e"]);
    }
}
