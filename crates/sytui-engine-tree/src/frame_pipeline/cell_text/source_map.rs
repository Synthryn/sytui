//! Reads the `display start,display end,source start,source end;...` form of a text node's
//! source mapping.

use std::char::{ToLowercase, ToUppercase};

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

/// The characters of `painted` that stand for other than their own length of `source`, as
/// `TextRun::with_source_blanks` takes them: the blanks dropped before the text, the blanks and line
/// breaks that stand for none or several of them, and the letters of another case that take more or
/// fewer characters. Past a point where the two differ in anything else (cut text), offsets go on
/// by one character for each and end with the source.
pub(super) fn source_blanks(source: &str, painted: &str) -> (usize, Vec<(usize, usize)>) {
    let blank =
        |character: char| crate::is_line_break(character) || matches!(character, ' ' | '\t');
    let mut before = 0;
    let mut shown: Vec<(usize, usize)> = Vec::new();
    let mut rest = source;
    // What is still to come of a letter whose other case takes several.
    let mut other_case = OtherCase::None;
    let mut characters = painted.char_indices().peekable();
    while let Some((at, character)) = characters.next() {
        if other_case.peek().is_some() {
            // A narrow box can break a line between them.
            if other_case.peek() == Some(character) {
                other_case.next();
            }
            shown.push((at, 0));
            continue;
        }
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
        let next = after.chars().next();
        let Some((letter, more)) =
            next.and_then(|letter| OtherCase::after(letter, character).map(|more| (letter, more)))
        else {
            end_with_source(rest, &painted[at..], at, &mut shown);
            break;
        };
        let dropped = rest.len() - after.len();
        match shown.iter_mut().rev().find(|(at, _)| painted[*at..].starts_with(blank)) {
            Some((_, units)) => *units += dropped,
            None => before += dropped,
        }
        if letter.len_utf16() != character.len_utf16() {
            shown.push((at, letter.len_utf16()));
        }
        other_case = more;
        rest = &after[letter.len_utf8()..];
    }
    shown.retain(|&(at, units)| units != 1 || !painted[at..].starts_with(blank));
    (before, shown)
}

/// Names the characters of `painted`, from `start` of the whole text on, that are more than `rest`
/// of the source has.
fn end_with_source(rest: &str, painted: &str, start: usize, shown: &mut Vec<(usize, usize)>) {
    let mut left = rest.encode_utf16().count();
    for (at, character) in painted.char_indices() {
        let units = character.len_utf16();
        if units > left {
            shown.push((start + at, left));
        }
        left = left.saturating_sub(units);
    }
}

/// The characters still to come of a letter that is shown in its other case.
enum OtherCase {
    None,
    Upper(ToUppercase),
    Lower(ToLowercase),
}

impl OtherCase {
    /// What follows `shown` where it starts `letter` as it is, or in upper or lower case.
    fn after(letter: char, shown: char) -> Option<Self> {
        // The last sigma of a word has a form of its own.
        if letter == shown || (letter, shown) == ('Σ', 'ς') {
            return Some(Self::None);
        }
        let (mut upper, mut lower) = (letter.to_uppercase(), letter.to_lowercase());
        if upper.next() == Some(shown) {
            return Some(Self::Upper(upper));
        }
        (lower.next() == Some(shown)).then_some(Self::Lower(lower))
    }

    fn peek(&self) -> Option<char> {
        match self {
            Self::None => None,
            Self::Upper(more) => more.clone().next(),
            Self::Lower(more) => more.clone().next(),
        }
    }

    fn next(&mut self) {
        match self {
            Self::None => None,
            Self::Upper(more) => more.next(),
            Self::Lower(more) => more.next(),
        };
    }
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
    #[test]
    fn breaks_in_text_of_another_case_count_for_nothing() {
        assert_eq!(source_blanks("abcdef", "ABC\nDEF"), (0, vec![(3, 0)]));
        assert_eq!(source_blanks("ABC def", "abc\nd\nef"), (0, vec![(5, 0)]));
        // One letter shown as two, with a break between them, and the two blanks after it.
        assert_eq!(source_blanks("ß  a", "S\nS\nA"), (0, vec![(1, 0), (2, 0), (3, 2)]));
        assert_eq!(source_blanks("ΟΣ ΑΣ", "ος\nας"), (0, vec![]));
    }

    #[test]
    fn the_offsets_of_other_text_end_with_the_source() {
        assert_eq!(source_blanks("abcd", "ab\n…"), (0, vec![(2, 0)]));
        // The line is cut after this text, which is whole.
        assert_eq!(source_blanks("(", "(…"), (0, vec![(1, 0)]));
        assert_eq!(source_blanks("ab", "xy\nz"), (0, vec![(2, 0), (3, 0)]));
    }
}
