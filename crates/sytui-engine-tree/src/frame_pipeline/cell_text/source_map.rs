//! Reads the `display start,display end,source start,source end;...` form of a text node's
//! source mapping.

use super::FramePipelineError;
use crate::{SourceMapRange, TextRunError};

pub(super) fn parse_source_map(value: &str) -> Result<Vec<SourceMapRange>, FramePipelineError> {
    if value.is_empty() {
        return Ok(Vec::new());
    }
    let mut ranges = Vec::new();
    for record in value.split(';') {
        let mut fields = record.split(',');
        let display_start = parse_source_offset(fields.next())?;
        let display_end = parse_source_offset(fields.next())?;
        let source_start = parse_source_offset(fields.next())?;
        let source_end = parse_source_offset(fields.next())?;
        if fields.next().is_some() {
            return Err(invalid_source_map_error());
        }
        ranges.push(SourceMapRange { display_start, display_end, source_start, source_end });
    }
    Ok(ranges)
}

fn parse_source_offset(value: Option<&str>) -> Result<usize, FramePipelineError> {
    let value = value.ok_or_else(invalid_source_map_error)?;
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(invalid_source_map_error());
    }
    value.parse::<usize>().map_err(|_| invalid_source_map_error())
}

fn invalid_source_map_error() -> FramePipelineError {
    FramePipelineError::Text(TextRunError::InvalidSourceMap)
}

/// The blanks of `source` that `painted` shows otherwise, as `TextRun::with_source_blanks` takes
/// them: those dropped before the text, and the blanks and line breaks of `painted` that stand for
/// none or several of them. Stops where the two texts differ in anything else (transformed or cut
/// text): the offsets before that point stay right.
pub(super) fn source_blanks(source: &str, painted: &str) -> (usize, Vec<(usize, usize)>) {
    let blank =
        |character: char| crate::is_line_break(character) || matches!(character, ' ' | '\t');
    let mut before = 0;
    let mut shown: Vec<(usize, usize)> = Vec::new();
    let mut rest = source;
    let mut characters = painted.char_indices().peekable();
    while let Some((at, character)) = characters.next() {
        // Right-to-left text shows the other side of a pair.
        let same =
            |shown: char| shown == character || crate::mirrored_mark(shown) == Some(character);
        if let Some(after) = rest.strip_prefix(same) {
            rest = after;
            if blank(character) {
                shown.push((at, 1));
            }
            continue;
        }
        if matches!(character, ' ' | '\n') {
            // A break before the blank itself, which is a part of its own, stands for nothing.
            let is_next = characters.peek().is_some_and(|(_, next)| rest.starts_with(*next));
            let after = rest.strip_prefix(blank).filter(|_| !(character == '\n' && is_next));
            shown.push((at, usize::from(after.is_some())));
            rest = after.unwrap_or(rest);
            continue;
        }
        // The blanks before a letter that the text does not show belong to the last one it does.
        let after = rest.trim_start_matches(blank);
        let Some(next) = after.strip_prefix(character) else { break };
        let dropped = rest.len() - after.len();
        match shown.last_mut() {
            Some((_, units)) => *units += dropped,
            None => before += dropped,
        }
        rest = next;
    }
    shown.retain(|(_, units)| *units != 1);
    (before, shown)
}

#[cfg(test)]
mod tests {
    use super::source_blanks;

    #[test]
    fn only_blanks_that_are_not_one_source_character_are_named() {
        // A swallowed blank and a hard break are one source character each.
        assert_eq!(source_blanks("one two\nthree", "one\ntwo\nthree"), (0, vec![]));
        // A cut word adds a break the source does not have; two swallowed blanks are two.
        assert_eq!(source_blanks("abcdef  gh", "abc\ndef\ngh"), (0, vec![(3, 0), (7, 2)]));
        assert_eq!(source_blanks("abcdef", "ABC\ndef"), (0, vec![]));
        // Each blank and mark of a right-to-left line is a part, with a break between the parts.
        assert_eq!(
            source_blanks("a (b)", "a\n \n)\nb\n("),
            (0, vec![(1, 0), (3, 0), (5, 0), (7, 0)])
        );
    }

    #[test]
    fn collapsed_and_dropped_blanks_count_for_the_text_after_them() {
        // The two blanks before "a" are not shown; one blank stands for "\n  ".
        assert_eq!(source_blanks("  a\n  b", "a b"), (2, vec![(1, 3)]));
        // A tab shown as three blanks is one character of the source.
        assert_eq!(source_blanks("a\tb", "a   b"), (0, vec![(2, 0), (3, 0)]));
    }
}
