//! Scanner that splits a class list into utility tokens with their prefixes.

use super::{
    Arc, ByteSpan, MAX_ARBITRARY_NESTING, MAX_UTILITY_LENGTH, MAX_VARIANT_PREFIXES,
    UtilityParseError, UtilityParseErrorKind, UtilityPrefixKind, UtilityToken,
    UtilityVariantPrefix,
};

#[derive(Clone, Copy)]
pub(super) struct TokenScan {
    pub(super) end: usize,
    body_start: usize,
    separators: [ByteSpan; MAX_VARIANT_PREFIXES],
    separator_count: usize,
}

#[derive(Clone, Copy)]
pub(super) struct DelimiterFrame {
    opener: u8,
    offset: usize,
    content_start: usize,
}

fn skip_escape(
    source: &str,
    escape_start: usize,
    width: usize,
    top_level: bool,
) -> Result<usize, UtilityParseError> {
    let cursor = escape_start + width;
    if cursor == source.len() {
        return Err(UtilityParseError::new(
            UtilityParseErrorKind::DanglingEscape,
            ByteSpan::from_ordered(escape_start, cursor),
        ));
    }
    let (escaped, escaped_width) = next_char(source, cursor);
    if escaped.is_control() {
        return Err(UtilityParseError::new(
            UtilityParseErrorKind::ControlCharacter,
            ByteSpan::from_ordered(cursor, cursor + escaped_width),
        ));
    }
    if top_level && !escaped.is_ascii() && !is_class_whitespace(escaped) {
        return Err(UtilityParseError::new(
            UtilityParseErrorKind::NonAsciiIdentifier,
            ByteSpan::from_ordered(cursor, cursor + escaped_width),
        ));
    }
    Ok(cursor + escaped_width)
}

fn close_delimiter(
    source: &str,
    stack: &mut Vec<DelimiterFrame>,
    cursor: usize,
    character: char,
    width: usize,
) -> Result<(), UtilityParseError> {
    let Some(frame) = stack.pop() else {
        return Err(UtilityParseError::new(
            UtilityParseErrorKind::UnmatchedClosingDelimiter,
            ByteSpan::from_ordered(cursor, cursor + width),
        ));
    };
    let expected = if frame.opener == b'[' { b']' } else { b')' };
    if character as u8 != expected {
        return Err(UtilityParseError::new(
            UtilityParseErrorKind::UnmatchedClosingDelimiter,
            ByteSpan::from_ordered(cursor, cursor + width),
        ));
    }
    if source[frame.content_start..cursor].chars().all(is_class_whitespace) {
        return Err(UtilityParseError::new(
            UtilityParseErrorKind::EmptyArbitraryValue,
            ByteSpan::from_ordered(frame.offset, cursor + width),
        ));
    }
    Ok(())
}

pub(super) fn scan_token(source: &str, start: usize) -> Result<TokenScan, UtilityParseError> {
    let bytes = source.as_bytes();
    let mut cursor = start;
    let mut stack: Vec<DelimiterFrame> = Vec::new();
    let mut separators = [ByteSpan::from_ordered(0, 0); MAX_VARIANT_PREFIXES];
    let mut separator_count = 0;
    let mut body_start = start;
    while cursor < bytes.len() {
        if cursor - start > MAX_UTILITY_LENGTH {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::TokenTooLong,
                ByteSpan::from_ordered(start, cursor),
            ));
        }
        let (character, width) = next_char(source, cursor);
        if stack.is_empty() && is_class_whitespace(character) {
            break;
        }
        if character.is_control() {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::ControlCharacter,
                ByteSpan::from_ordered(cursor, cursor + width),
            ));
        }
        if character == '\\' {
            cursor = skip_escape(source, cursor, width, stack.is_empty())?;
            continue;
        }

        if character == b'[' as char || character == b'(' as char {
            if stack.len() >= MAX_ARBITRARY_NESTING {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::NestingTooDeep,
                    ByteSpan::from_ordered(cursor, cursor + width),
                ));
            }
            if stack.is_empty() && cursor == start {
                body_start = cursor;
            }
            stack.push(DelimiterFrame {
                opener: character as u8,
                offset: cursor,
                content_start: cursor + width,
            });
            cursor += width;
            continue;
        }
        if character == b']' as char || character == b')' as char {
            close_delimiter(source, &mut stack, cursor, character, width)?;
            cursor += width;
            continue;
        }
        if stack.is_empty() && character == ':' {
            if cursor == start || body_start == cursor {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::EmptyVariant,
                    ByteSpan::from_ordered(cursor, cursor + width),
                ));
            }
            if separator_count >= MAX_VARIANT_PREFIXES {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::TooManyVariants,
                    ByteSpan::from_ordered(cursor, cursor + width),
                ));
            }
            separators[separator_count] = ByteSpan::from_ordered(body_start, cursor);
            separator_count += 1;
            body_start = cursor + width;
            cursor += width;
            continue;
        }

        if stack.is_empty() && character == '!' {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::ImportantMarkerUnsupported,
                ByteSpan::from_ordered(cursor, cursor + width),
            ));
        }
        if stack.is_empty() && character.is_ascii() {
            if !is_utility_character(character) {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::InvalidCharacter,
                    ByteSpan::from_ordered(cursor, cursor + width),
                ));
            }
        } else if stack.is_empty() {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::NonAsciiIdentifier,
                ByteSpan::from_ordered(cursor, cursor + width),
            ));
        }
        cursor += width;
    }

    finish_scan(source, start, cursor, &stack, &separators, separator_count, body_start)
}

fn finish_scan(
    source: &str,
    start: usize,
    cursor: usize,
    stack: &[DelimiterFrame],
    separators: &[ByteSpan; MAX_VARIANT_PREFIXES],
    separator_count: usize,
    body_start: usize,
) -> Result<TokenScan, UtilityParseError> {
    if let Some(frame) = stack.last() {
        return Err(UtilityParseError::new(
            UtilityParseErrorKind::UnclosedDelimiter,
            ByteSpan::from_ordered(frame.offset, cursor),
        ));
    }
    if cursor == start {
        return Err(UtilityParseError::new(
            UtilityParseErrorKind::EmptyUtility,
            ByteSpan::from_ordered(start, start),
        ));
    }
    let end = cursor;
    if end - start > MAX_UTILITY_LENGTH {
        return Err(UtilityParseError::new(
            UtilityParseErrorKind::TokenTooLong,
            ByteSpan::from_ordered(start, end),
        ));
    }
    if body_start == end {
        return Err(UtilityParseError::new(
            UtilityParseErrorKind::EmptyUtility,
            ByteSpan::from_ordered(body_start, end),
        ));
    }
    for separator in separators.iter().take(separator_count) {
        validate_prefix(source, *separator)?;
    }
    Ok(TokenScan { end, body_start, separators: *separators, separator_count })
}

pub(super) fn build_token(source: &Arc<str>, start: usize, scan: &TokenScan) -> UtilityToken {
    let token_span = ByteSpan::from_ordered(start, scan.end);
    let prefixes = scan
        .separators
        .iter()
        .take(scan.separator_count)
        .map(|span| UtilityVariantPrefix {
            source: Arc::clone(source),
            span: *span,
            kind: prefix_kind(&source[span.as_range()]),
        })
        .collect();
    UtilityToken {
        source: Arc::clone(source),
        span: token_span,
        body_span: ByteSpan::from_ordered(scan.body_start, scan.end),
        prefixes,
    }
}

fn validate_prefix(source: &str, span: ByteSpan) -> Result<(), UtilityParseError> {
    let value = &source[span.as_range()];
    if value.is_empty() {
        return Err(UtilityParseError::new(UtilityParseErrorKind::EmptyVariant, span));
    }
    if value == "@" {
        return Ok(());
    }
    if value.starts_with('[') || value.starts_with('(') {
        return Ok(());
    }
    let Some((_, first)) = value.char_indices().next() else {
        return Err(UtilityParseError::new(UtilityParseErrorKind::EmptyVariant, span));
    };
    if first == '@' {
        validate_identifier_segment(value, span, true)
    } else {
        validate_identifier_segment(value, span, false)
    }
}

fn validate_identifier_segment(
    value: &str,
    span: ByteSpan,
    named: bool,
) -> Result<(), UtilityParseError> {
    let mut cursor = 0;
    let mut depth = 0_usize;
    let mut first = true;
    let mut has_name = false;
    if named && value.starts_with('@') {
        cursor = 1;
    }
    while cursor < value.len() {
        let (character, width) = next_char(value, cursor);
        if character == '\\' {
            cursor += width;
            if cursor == value.len() {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::DanglingEscape,
                    ByteSpan::from_ordered(span.start() + cursor - width, span.start() + cursor),
                ));
            }
            let (escaped, escaped_width) = next_char(value, cursor);
            if escaped.is_control()
                || (depth == 0 && !escaped.is_ascii() && !is_class_whitespace(escaped))
            {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::InvalidCharacter,
                    ByteSpan::from_ordered(
                        span.start() + cursor,
                        span.start() + cursor + escaped_width,
                    ),
                ));
            }
            cursor += escaped_width;
            first = false;
            has_name = true;
            continue;
        }
        // The token scanner already checks delimiter pairing, depth and payload
        // content. Identifier restrictions apply only outside those payloads.
        if matches!(character, '[' | '(') {
            depth += 1;
            cursor += width;
            first = false;
            has_name = true;
            continue;
        }
        if matches!(character, ']' | ')') {
            depth = depth.checked_sub(1).ok_or_else(|| {
                UtilityParseError::new(UtilityParseErrorKind::UnmatchedClosingDelimiter, span)
            })?;
            cursor += width;
            continue;
        }
        if depth != 0 {
            cursor += width;
            continue;
        }
        if !character.is_ascii() {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::NonAsciiIdentifier,
                ByteSpan::from_ordered(span.start() + cursor, span.start() + cursor + width),
            ));
        }
        if named && first {
            if !character.is_ascii_alphanumeric() {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::InvalidCharacter,
                    ByteSpan::from_ordered(span.start() + cursor, span.start() + cursor + width),
                ));
            }
        } else if !is_utility_character(character) || matches!(character, ':' | '%') {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::InvalidCharacter,
                ByteSpan::from_ordered(span.start() + cursor, span.start() + cursor + width),
            ));
        }
        cursor += width;
        first = false;
        has_name = true;
    }
    if depth != 0 {
        return Err(UtilityParseError::new(UtilityParseErrorKind::UnclosedDelimiter, span));
    }
    if has_name {
        Ok(())
    } else {
        Err(UtilityParseError::new(UtilityParseErrorKind::EmptyVariant, span))
    }
}

fn prefix_kind(value: &str) -> UtilityPrefixKind {
    if value.starts_with('[') {
        UtilityPrefixKind::ArbitraryBracket
    } else if value.starts_with('(') {
        UtilityPrefixKind::ArbitraryParenthesis
    } else if value.starts_with('@') {
        UtilityPrefixKind::NamedCondition
    } else {
        UtilityPrefixKind::Identifier
    }
}

fn is_utility_character(character: char) -> bool {
    character.is_ascii_alphanumeric()
        || matches!(character, '@' | '*' | '.' | '_' | '/' | '+' | '-' | ':' | '%')
}

pub(super) fn is_class_whitespace(character: char) -> bool {
    character.is_whitespace() || character == '\u{feff}'
}

pub(super) fn next_char(source: &str, offset: usize) -> (char, usize) {
    let character = source[offset..].chars().next().unwrap_or('\0');
    (character, character.len_utf8())
}

/// Remove CSS backslash escapes from a class token.
#[must_use]
pub fn unescape(value: &str) -> String {
    let mut output = String::with_capacity(value.len());
    let mut cursor = 0;
    while cursor < value.len() {
        let (character, width) = next_char(value, cursor);
        if character == '\\' {
            cursor += width;
            if cursor < value.len() {
                let (escaped, escaped_width) = next_char(value, cursor);
                output.push(escaped);
                cursor += escaped_width;
            }
        } else {
            output.push(character);
            cursor += width;
        }
    }
    output
}
