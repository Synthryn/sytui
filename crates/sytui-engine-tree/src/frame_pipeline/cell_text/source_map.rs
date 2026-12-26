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

/// The line breaks of `painted` that wrapping made, as `TextRun::with_soft_breaks` takes them.
/// Stops where the two texts differ in anything else (collapsed, transformed or cut text): the
/// offsets before that point stay right.
pub(super) fn soft_breaks(source: &str, painted: &str) -> Vec<(usize, usize)> {
    let mut breaks = Vec::new();
    let mut rest = source;
    for (at, character) in painted.char_indices() {
        if let Some(after) = rest.strip_prefix(character) {
            rest = after;
        } else if character == '\n' {
            let after = rest.trim_start_matches(' ');
            let blanks = rest.len() - after.len();
            if blanks != 1 {
                breaks.push((at, blanks));
            }
            rest = after;
        } else {
            break;
        }
    }
    breaks
}

#[cfg(test)]
mod tests {
    use super::soft_breaks;

    #[test]
    fn only_breaks_that_are_not_one_source_character_are_named() {
        // A swallowed blank and a hard break are one source character each.
        assert_eq!(soft_breaks("one two\nthree", "one\ntwo\nthree"), []);
        // A cut word adds a break the source does not have; two swallowed blanks are two.
        assert_eq!(soft_breaks("abcdef  gh", "abc\ndef\ngh"), [(3, 0), (7, 2)]);
        assert_eq!(soft_breaks("abcdef", "ABC\ndef"), []);
    }
}
