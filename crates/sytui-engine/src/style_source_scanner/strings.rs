#[derive(Clone, Copy)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "Independent delimiter flags keep the lexical state compact."
)]
pub(super) struct StringOpening {
    pub(super) start: usize,
    pub(super) content_start: usize,
    pub(super) delimiter: u8,
    pub(super) triple: bool,
    pub(super) raw_hashes: usize,
    pub(super) raw: bool,
    pub(super) template: bool,
    pub(super) formatted: bool,
}

#[derive(Clone, Copy)]
pub(super) struct StringEnding {
    pub(super) end: usize,
    pub(super) content_end: usize,
    pub(super) dynamic: bool,
}

pub(super) fn string_opening(
    source: &str,
    cursor: usize,
    language: SourceLanguage,
) -> Option<StringOpening> {
    let bytes = source.as_bytes();
    let byte = *bytes.get(cursor)?;
    if matches!(byte, b'\'' | b'"' | b'`') {
        if byte != b'`' && inside_bracket_text(source, cursor) {
            return None;
        }
        if byte == b'\'' && language.has_char_literals() {
            return None;
        }
        if byte == b'\''
            && source[..cursor]
                .chars()
                .next_back()
                .is_some_and(|character| character.is_alphanumeric() || character == '_')
        {
            return None;
        }
        let triple = bytes.get(cursor..cursor + 3) == Some([byte, byte, byte].as_slice());
        return Some(StringOpening {
            start: cursor,
            content_start: cursor + if triple { 3 } else { 1 },
            delimiter: byte,
            triple,
            raw_hashes: 0,
            raw: false,
            template: byte == b'`' && language == SourceLanguage::JavaScript,
            formatted: false,
        });
    }

    if language == SourceLanguage::Rust {
        let mut prefix_start = cursor;
        if byte == b'b' && bytes.get(cursor + 1) == Some(&b'r') {
            prefix_start += 1;
        }
        if bytes.get(prefix_start) != Some(&b'r') {
            return None;
        }
        let mut marker = prefix_start + 1;
        let mut hashes = 0_usize;
        while bytes.get(marker) == Some(&b'#') {
            hashes = hashes.saturating_add(1);
            marker += 1;
        }
        if bytes.get(marker) != Some(&b'"') {
            return None;
        }
        return Some(StringOpening {
            start: cursor,
            content_start: marker + 1,
            delimiter: b'"',
            triple: false,
            raw_hashes: hashes,
            raw: true,
            template: false,
            formatted: false,
        });
    }
    (language == SourceLanguage::Python).then(|| prefixed_string_opening(source, cursor))?
}

pub(super) fn inside_bracket_text(source: &str, cursor: usize) -> bool {
    let mut depth = 0_u8;
    for character in source[..cursor].chars().rev() {
        if character.is_whitespace() {
            break;
        }
        match character {
            ']' => depth = depth.saturating_add(1),
            '[' if depth > 0 => depth -= 1,
            '[' if depth == 0 => return true,
            _ => {}
        }
    }
    false
}

pub(super) fn prefixed_string_opening(source: &str, cursor: usize) -> Option<StringOpening> {
    let bytes = source.as_bytes();
    let mut marker = cursor;
    let mut formatted = false;
    let mut count = 0;
    while count < 3 {
        let byte = *bytes.get(marker)?;
        if !matches!(byte, b'b' | b'B' | b'f' | b'F' | b'r' | b'R' | b'u' | b'U') {
            break;
        }
        formatted |= matches!(byte, b'f' | b'F');
        marker += 1;
        count += 1;
    }
    let delimiter = *bytes.get(marker)?;
    if !matches!(delimiter, b'\'' | b'"') {
        return None;
    }
    let triple =
        bytes.get(marker..marker + 3) == Some([delimiter, delimiter, delimiter].as_slice());
    Some(StringOpening {
        start: cursor,
        content_start: marker + if triple { 3 } else { 1 },
        delimiter,
        triple,
        raw_hashes: 0,
        raw: false,
        template: false,
        formatted,
    })
}

pub(super) fn scan_string(
    source: &str,
    opening: StringOpening,
    language: SourceLanguage,
) -> Option<StringEnding> {
    if opening.raw {
        return scan_raw_string(source, opening);
    }
    if opening.template {
        return scan_template(source, opening, language);
    }

    let bytes = source.as_bytes();
    let mut cursor = opening.content_start;
    let mut dynamic = false;
    while cursor < bytes.len() {
        if opening.triple {
            if bytes.get(cursor..cursor + 3)
                == Some([opening.delimiter, opening.delimiter, opening.delimiter].as_slice())
            {
                return Some(StringEnding { end: cursor + 3, content_end: cursor, dynamic });
            }
        } else if bytes.get(cursor) == Some(&opening.delimiter) {
            return Some(StringEnding { end: cursor + 1, content_end: cursor, dynamic });
        }
        if bytes.get(cursor) == Some(&b'\\') {
            cursor += 1;
            if cursor >= bytes.len() {
                return None;
            }
            cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
            continue;
        }
        if opening.formatted && bytes.get(cursor) == Some(&b'{') {
            if bytes.get(cursor + 1) == Some(&b'{') {
                cursor += 2;
                continue;
            }
            dynamic = true;
            cursor = scan_braced_expression(source, cursor + 1, language, 1)?;
            continue;
        }
        if !opening.triple && opening.delimiter != b'`' && bytes.get(cursor) == Some(&b'\n') {
            return None;
        }
        cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
    }
    None
}

pub(super) fn scan_raw_string(source: &str, opening: StringOpening) -> Option<StringEnding> {
    if opening.raw_hashes > MAX_RAW_STRING_HASHES {
        return None;
    }
    let bytes = source.as_bytes();
    let mut cursor = opening.content_start;
    while cursor < bytes.len() {
        if bytes[cursor] == b'"'
            && bytes
                .get(cursor + 1..cursor + 1 + opening.raw_hashes)
                .is_some_and(|suffix| suffix.iter().all(|byte| *byte == b'#'))
        {
            let end = cursor + 1 + opening.raw_hashes;
            return Some(StringEnding { end, content_end: cursor, dynamic: false });
        }
        cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
    }
    None
}

pub(super) fn scan_template(
    source: &str,
    opening: StringOpening,
    language: SourceLanguage,
) -> Option<StringEnding> {
    let bytes = source.as_bytes();
    let mut cursor = opening.content_start;
    let mut dynamic = false;
    while cursor < bytes.len() {
        if bytes.get(cursor) == Some(&b'`') {
            return Some(StringEnding { end: cursor + 1, content_end: cursor, dynamic });
        }
        if bytes.get(cursor) == Some(&b'\\') {
            cursor += 1;
            if cursor >= bytes.len() {
                return None;
            }
            cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
            continue;
        }
        if bytes.get(cursor..cursor + 2) == Some(b"${") {
            dynamic = true;
            cursor = scan_braced_expression(source, cursor + 2, language, 1)?;
            continue;
        }
        cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
    }
    None
}

pub(super) fn scan_braced_expression(
    source: &str,
    mut cursor: usize,
    language: SourceLanguage,
    mut depth: usize,
) -> Option<usize> {
    if depth > MAX_LEXICAL_NESTING {
        return None;
    }
    let bytes = source.as_bytes();
    while cursor < bytes.len() {
        if let Some(next) = skip_comment(source, cursor, language) {
            cursor = next;
            continue;
        }
        if language.has_regex_literals()
            && bytes.get(cursor) == Some(&b'/')
            && regex_can_start(source, cursor)
        {
            cursor = skip_regex_literal(source, cursor);
            continue;
        }
        if language.has_char_literals() && bytes.get(cursor) == Some(&b'\'') {
            cursor = skip_apostrophe(source, cursor, language);
            continue;
        }
        if let Some(opening) = string_opening(source, cursor, language) {
            let ending = scan_string(source, opening, language)?;
            cursor = ending.end;
            continue;
        }
        match bytes[cursor] {
            b'{' => {
                depth = depth.checked_add(1)?;
                if depth > MAX_LEXICAL_NESTING {
                    return None;
                }
            }
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(cursor + 1);
                }
            }
            _ => {}
        }
        cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
    }
    None
}

pub(super) fn skip_comment(source: &str, cursor: usize, language: SourceLanguage) -> Option<usize> {
    let bytes = source.as_bytes();
    if language.has_line_comments() && bytes.get(cursor..cursor + 2) == Some(b"//") {
        return Some(
            source[cursor + 2..].find('\n').map_or(source.len(), |offset| cursor + 2 + offset + 1),
        );
    }
    if language.has_block_comments() && bytes.get(cursor..cursor + 2) == Some(b"/*") {
        let mut depth = 1_usize;
        let mut index = cursor + 2;
        while index < bytes.len() {
            if bytes.get(index..index + 2) == Some(b"/*") {
                depth = depth.checked_add(1)?;
                if depth > MAX_LEXICAL_NESTING {
                    return Some(resync_after_incomplete(source, index));
                }
                index += 2;
            } else if bytes.get(index..index + 2) == Some(b"*/") {
                depth -= 1;
                index += 2;
                if depth == 0 {
                    return Some(index);
                }
            } else {
                index += source[index..].chars().next().map_or(1, char::len_utf8);
            }
        }
        return Some(source.len());
    }
    if language == SourceLanguage::Python && bytes.get(cursor) == Some(&b'#') {
        return Some(
            source[cursor + 1..].find('\n').map_or(source.len(), |offset| cursor + 1 + offset + 1),
        );
    }
    if language == SourceLanguage::Other && bytes.get(cursor..cursor + 4) == Some(b"<!--") {
        return Some(
            source[cursor + 4..].find("-->").map_or(source.len(), |offset| cursor + 4 + offset + 3),
        );
    }
    None
}

pub(super) fn regex_can_start(source: &str, cursor: usize) -> bool {
    let before = source[..cursor].trim_end();
    let Some(previous) = before.chars().next_back() else {
        return true;
    };
    if matches!(previous, ')' | ']' | '}' | '_' | '$') || previous.is_ascii_alphanumeric() {
        let word_start = before
            .char_indices()
            .rev()
            .find(|(_, character)| !character.is_ascii_alphanumeric() && *character != '_')
            .map_or(0, |(index, _)| index + 1);
        return matches!(
            &before[word_start..],
            "return"
                | "throw"
                | "case"
                | "delete"
                | "void"
                | "typeof"
                | "instanceof"
                | "in"
                | "of"
                | "yield"
                | "await"
                | "else"
                | "do"
        );
    }
    matches!(
        previous,
        '(' | '['
            | '{'
            | ','
            | ';'
            | ':'
            | '='
            | '!'
            | '?'
            | '&'
            | '|'
            | '+'
            | '-'
            | '*'
            | '%'
            | '^'
            | '~'
            | '<'
            | '>'
    )
}

pub(super) fn skip_regex_literal(source: &str, cursor: usize) -> usize {
    let bytes = source.as_bytes();
    let mut index = cursor + 1;
    let mut in_class = false;
    while index < bytes.len() {
        match bytes[index] {
            b'\\' => {
                index += 1;
                if index < bytes.len() {
                    index += source[index..].chars().next().map_or(1, char::len_utf8);
                }
            }
            b'[' => {
                in_class = true;
                index += 1;
            }
            b']' => {
                in_class = false;
                index += 1;
            }
            b'/' if !in_class => {
                index += 1;
                while bytes.get(index).is_some_and(u8::is_ascii_alphabetic) {
                    index += 1;
                }
                return index;
            }
            b';' if !in_class && !regex_has_closing_delimiter(source, index + 1) => {
                return index + 1;
            }
            b'\n' | b'\r' => return index,
            _ => index += source[index..].chars().next().map_or(1, char::len_utf8),
        }
    }
    source.len()
}

pub(super) fn regex_has_closing_delimiter(source: &str, mut index: usize) -> bool {
    let bytes = source.as_bytes();
    let mut in_class = false;
    while index < bytes.len() {
        match bytes[index] {
            b'\\' => {
                index += 1;
                if index < bytes.len() {
                    index += source[index..].chars().next().map_or(1, char::len_utf8);
                }
            }
            b'[' => {
                in_class = true;
                index += 1;
            }
            b']' => {
                in_class = false;
                index += 1;
            }
            b'/' if !in_class => return true,
            b'\n' | b'\r' => return false,
            _ => index += source[index..].chars().next().map_or(1, char::len_utf8),
        }
    }
    false
}

pub(super) fn skip_char_literal(source: &str, cursor: usize) -> usize {
    let bytes = source.as_bytes();
    let mut index = cursor + 1;
    while index < bytes.len() {
        match bytes[index] {
            b'\\' => {
                index += 1;
                if index < bytes.len() {
                    index += source[index..].chars().next().map_or(1, char::len_utf8);
                }
            }
            b'\'' => return index + 1,
            b'\n' | b'\r' | b';' => return index,
            _ => index += source[index..].chars().next().map_or(1, char::len_utf8),
        }
    }
    source.len()
}

pub(super) fn skip_apostrophe(source: &str, cursor: usize, language: SourceLanguage) -> usize {
    if language != SourceLanguage::Rust {
        return skip_char_literal(source, cursor);
    }
    let bytes = source.as_bytes();
    let Some(first) = bytes.get(cursor + 1).copied() else {
        return source.len();
    };
    if first.is_ascii_alphabetic() || first == b'_' {
        let mut index = cursor + 2;
        while bytes.get(index).is_some_and(|byte| byte.is_ascii_alphanumeric() || *byte == b'_') {
            index += 1;
        }
        if bytes.get(index) == Some(&b'\'') {
            return index + 1;
        }
        return index + usize::from(bytes.get(index) == Some(&b':'));
    }
    skip_char_literal(source, cursor)
}

pub(super) fn resync_after_incomplete(source: &str, start: usize) -> usize {
    source[start.saturating_add(1)..]
        .char_indices()
        .find(|(_, character)| matches!(character, '\n' | ';'))
        .map_or(source.len(), |(offset, character)| start + 1 + offset + character.len_utf8())
}

pub(super) fn adjacent_plus(source: &str, start: usize, end: usize) -> bool {
    let before = source[..start].chars().rev().find(|character| !character.is_whitespace());
    let after = source[end..].chars().find(|character| !character.is_whitespace());
    before == Some('+') || after == Some('+')
}

pub(super) fn constructed_call(source: &str, start: usize, end: usize) -> bool {
    let before = source[..start].trim_end();
    let after = source[end..].trim_start();
    ["format!(", "format_args!(", "concat!(", "sprintf(", "Sprintf(", "fmt.Sprintf("]
        .iter()
        .any(|prefix| before.ends_with(prefix))
        || after.starts_with(".format(")
}
use super::{MAX_LEXICAL_NESTING, MAX_RAW_STRING_HASHES, lexical::SourceLanguage};
