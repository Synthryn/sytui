use super::selected_js_context::{JsContext, LexicalContext};
use super::state::LexicalWork;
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
    work: &mut LexicalWork,
) -> Option<StringOpening> {
    if !work.charge(8) {
        return None;
    }
    let bytes = source.as_bytes();
    let byte = *bytes.get(cursor)?;
    if matches!(byte, b'\'' | b'"' | b'`') {
        if byte != b'`'
            && !(work.selected && language == SourceLanguage::JavaScript)
            && inside_bracket_text(source, cursor, work)
        {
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
            if !work.charge(16) {
                return None;
            }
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
    (language == SourceLanguage::Python).then(|| prefixed_string_opening(source, cursor, work))?
}

pub(super) fn inside_bracket_text(source: &str, cursor: usize, work: &mut LexicalWork) -> bool {
    let mut depth = 0_u8;
    for character in source[..cursor].chars().rev() {
        if !work.charge(character.len_utf8()) {
            return false;
        }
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

pub(super) fn prefixed_string_opening(
    source: &str,
    cursor: usize,
    work: &mut LexicalWork,
) -> Option<StringOpening> {
    let bytes = source.as_bytes();
    let mut marker = cursor;
    let mut formatted = false;
    let mut count = 0;
    while count < 3 {
        if !work.charge(16) {
            return None;
        }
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

fn scan_string_inner(
    source: &str,
    opening: StringOpening,
    language: SourceLanguage,
    exclusions: &mut LexicalContext<'_>,
    work: &mut LexicalWork,
) -> Option<StringEnding> {
    if opening.raw {
        return scan_raw_string(source, opening, work);
    }
    if opening.template {
        return scan_template(source, opening, language, exclusions, work);
    }

    let bytes = source.as_bytes();
    let mut cursor = opening.content_start;
    let mut dynamic = false;
    while cursor < bytes.len() {
        if !work.charge(16) {
            return None;
        }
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
            cursor = scan_braced_expression(source, cursor + 1, language, 1, exclusions, work)?;
            continue;
        }
        if !opening.triple && opening.delimiter != b'`' && bytes.get(cursor) == Some(&b'\n') {
            return None;
        }
        cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
    }
    None
}

pub(super) fn scan_raw_string(
    source: &str,
    opening: StringOpening,
    work: &mut LexicalWork,
) -> Option<StringEnding> {
    if opening.raw_hashes > MAX_RAW_STRING_HASHES {
        if work.selected {
            work.exhausted = true;
        }
        return None;
    }
    let bytes = source.as_bytes();
    let mut cursor = opening.content_start;
    while cursor < bytes.len() {
        if !work.charge(16) {
            return None;
        }
        if bytes[cursor] == b'"'
            && bytes.get(cursor + 1..cursor + 1 + opening.raw_hashes).is_some_and(|suffix| {
                work.charge(suffix.len()) && suffix.iter().all(|byte| *byte == b'#')
            })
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
    exclusions: &mut LexicalContext<'_>,
    work: &mut LexicalWork,
) -> Option<StringEnding> {
    let bytes = source.as_bytes();
    let mut cursor = opening.content_start;
    let mut dynamic = false;
    while cursor < bytes.len() {
        if !work.charge(16) {
            return None;
        }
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
            cursor = scan_braced_expression(source, cursor + 2, language, 1, exclusions, work)?;
            continue;
        }
        cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
    }
    None
}

fn scan_braced_expression_inner(
    source: &str,
    mut cursor: usize,
    language: SourceLanguage,
    mut depth: usize,
    exclusions: &mut LexicalContext<'_>,
    work: &mut LexicalWork,
) -> Option<usize> {
    if depth > MAX_LEXICAL_NESTING {
        if work.selected {
            work.exhausted = true;
        }
        return None;
    }
    let selected_js = work.selected && language == SourceLanguage::JavaScript;
    let mut context = JsContext::new(exclusions.scope, true);
    context.enable_jsx(exclusions.jsx);
    let bytes = source.as_bytes();
    while cursor < bytes.len() {
        if !work.charge(16) {
            return None;
        }
        if let Some(next) =
            skip_lexical_island(source, cursor, language, &mut context, exclusions, work)
        {
            if work.exhausted || work.incomplete_regex.is_some() || work.unresolved_regex.is_some()
            {
                return None;
            }
            cursor = next;
            continue;
        }
        if let Some(opening) = string_opening(source, cursor, language, work) {
            exclusions.scope = context.scope();
            let ending = scan_string(source, opening, language, exclusions, work)?;
            if selected_js {
                context.operand();
            }
            cursor = ending.end;
            continue;
        }
        match bytes[cursor] {
            b'{' => {
                depth = depth.checked_add(1)?;
                if depth > MAX_LEXICAL_NESTING {
                    if work.selected {
                        work.exhausted = true;
                    }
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
        cursor = if selected_js {
            context.token(source, cursor, work)
        } else {
            cursor + source[cursor..].chars().next().map_or(1, char::len_utf8)
        };
    }
    None
}

pub(super) fn skip_lexical_island(
    source: &str,
    cursor: usize,
    language: SourceLanguage,
    context: &mut JsContext,
    exclusions: &mut LexicalContext<'_>,
    work: &mut LexicalWork,
) -> Option<usize> {
    let selected_js = work.selected && language == SourceLanguage::JavaScript;
    if selected_js {
        if let Some(end) = context.jsx(source, cursor, work) {
            return Some(end);
        }
    }
    let comment_end = if selected_js {
        context.comment(source, cursor, work)
    } else {
        skip_comment(source, cursor, language, work)
    };
    if comment_end.is_some() {
        return comment_end;
    }
    if selected_js && source.as_bytes().get(cursor) == Some(&b'/') {
        // Repeated slot/attribute walks may encounter an already-proved regex island.
        let proved = exclusions.mask.as_deref().is_some_and(|mask| mask.get(cursor) == Some(&1));
        return Some(match if proved { Some(true) } else { context.regex_start(cursor, work) } {
            Some(true) => {
                let end = consume_regex_literal(source, cursor, exclusions, work);
                context.operand();
                end
            }
            Some(false) => context.division(source, cursor, work),
            None => cursor,
        });
    }
    if language.has_regex_literals()
        && source.as_bytes().get(cursor) == Some(&b'/')
        && regex_can_start(source, cursor, work)
    {
        return Some(consume_regex_literal(source, cursor, exclusions, work));
    }
    if language.has_char_literals() && source.as_bytes().get(cursor) == Some(&b'\'') {
        return Some(skip_apostrophe(source, cursor, language, work));
    }
    None
}

pub(super) fn skip_comment(
    source: &str,
    cursor: usize,
    language: SourceLanguage,
    work: &mut LexicalWork,
) -> Option<usize> {
    if work.selected && language == SourceLanguage::JavaScript {
        return super::selected_js_context::scan_comment(source, cursor, work)
            .map(|comment| comment.end);
    }
    let bytes = source.as_bytes();
    if language.has_line_comments() && bytes.get(cursor..cursor + 2) == Some(b"//") {
        return Some(
            work.find(&source[cursor + 2..], "\n")
                .map_or(source.len(), |offset| cursor + 2 + offset + 1),
        );
    }
    if language.has_block_comments() && bytes.get(cursor..cursor + 2) == Some(b"/*") {
        let mut depth = 1_usize;
        let mut index = cursor + 2;
        while index < bytes.len() {
            if !work.charge(16) {
                return None;
            }
            if bytes.get(index..index + 2) == Some(b"/*") {
                depth = depth.checked_add(1)?;
                if depth > MAX_LEXICAL_NESTING {
                    if work.selected {
                        work.exhausted = true;
                    }
                    return Some(resync_after_incomplete(source, index, work));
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
            work.find(&source[cursor + 1..], "\n")
                .map_or(source.len(), |offset| cursor + 1 + offset + 1),
        );
    }
    if language == SourceLanguage::Other && bytes.get(cursor..cursor + 4) == Some(b"<!--") {
        return Some(
            work.find(&source[cursor + 4..], "-->")
                .map_or(source.len(), |offset| cursor + 4 + offset + 3),
        );
    }
    None
}

pub(super) fn regex_can_start(source: &str, cursor: usize, work: &mut LexicalWork) -> bool {
    let before = work.trim_end(&source[..cursor]);
    let Some(previous) = before.chars().next_back() else {
        return true;
    };
    if matches!(previous, ')' | ']' | '}' | '_' | '$') || previous.is_ascii_alphanumeric() {
        let word_start = before
            .char_indices()
            .rev()
            .find(|(_, character)| {
                !work.charge(character.len_utf8())
                    || (!character.is_ascii_alphanumeric() && *character != '_')
            })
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

struct RegexEnding {
    end: usize,
    closed: bool,
}

pub(super) fn skip_regex_literal(source: &str, cursor: usize, work: &mut LexicalWork) -> usize {
    scan_regex_literal(source, cursor, work).end
}

pub(super) fn consume_regex_literal(
    source: &str,
    cursor: usize,
    exclusions: &mut LexicalContext<'_>,
    work: &mut LexicalWork,
) -> usize {
    if !work.selected {
        return skip_regex_literal(source, cursor, work);
    }
    let ending = scan_regex_literal(source, cursor, work);
    if !work.exhausted {
        if ending.closed {
            exclude_span(cursor, ending.end, exclusions, work);
        } else {
            work.incomplete_regex = super::ByteSpan::new(cursor, ending.end);
        }
    }
    ending.end
}

pub(super) fn exclude_span(
    start: usize,
    end: usize,
    exclusions: &mut LexicalContext<'_>,
    work: &mut LexicalWork,
) {
    if let Some(mask) = exclusions.mask.as_deref_mut() {
        if work.charge(end - start) {
            mask[start..end].fill(1);
        }
    }
}

fn scan_regex_literal(source: &str, cursor: usize, work: &mut LexicalWork) -> RegexEnding {
    let bytes = source.as_bytes();
    let mut index = cursor + 1;
    let mut in_class = false;
    while index < bytes.len() {
        if !work.charge(16) {
            return RegexEnding { end: source.len(), closed: false };
        }
        if work.selected && source[index..].starts_with(['\u{2028}', '\u{2029}']) {
            return RegexEnding { end: index, closed: false };
        }
        match bytes[index] {
            b'\\' => {
                index += 1;
                if work.selected
                    && source
                        .get(index..)
                        .is_some_and(|tail| tail.starts_with(['\n', '\r', '\u{2028}', '\u{2029}']))
                {
                    return RegexEnding { end: index, closed: false };
                }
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
                    if !work.charge(1) {
                        return RegexEnding { end: source.len(), closed: false };
                    }
                    index += 1;
                }
                return RegexEnding { end: index, closed: true };
            }
            b';' if !in_class && !regex_has_closing_delimiter(source, index + 1, work) => {
                return RegexEnding { end: index + 1, closed: false };
            }
            b'\n' | b'\r' => return RegexEnding { end: index, closed: false },
            _ => index += source[index..].chars().next().map_or(1, char::len_utf8),
        }
    }
    RegexEnding { end: source.len(), closed: false }
}

pub(super) fn regex_has_closing_delimiter(
    source: &str,
    mut index: usize,
    work: &mut LexicalWork,
) -> bool {
    let bytes = source.as_bytes();
    let mut in_class = false;
    while index < bytes.len() {
        if !work.charge(16) {
            return false;
        }
        if work.selected && source[index..].starts_with(['\u{2028}', '\u{2029}']) {
            return false;
        }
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

pub(super) fn skip_char_literal(source: &str, cursor: usize, work: &mut LexicalWork) -> usize {
    let bytes = source.as_bytes();
    let mut index = cursor + 1;
    while index < bytes.len() {
        if !work.charge(16) {
            return source.len();
        }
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

pub(super) fn skip_apostrophe(
    source: &str,
    cursor: usize,
    language: SourceLanguage,
    work: &mut LexicalWork,
) -> usize {
    if language != SourceLanguage::Rust {
        return skip_char_literal(source, cursor, work);
    }
    let bytes = source.as_bytes();
    let Some(first) = bytes.get(cursor + 1).copied() else {
        return source.len();
    };
    if first.is_ascii_alphabetic() || first == b'_' {
        let mut index = cursor + 2;
        while bytes.get(index).is_some_and(|byte| byte.is_ascii_alphanumeric() || *byte == b'_') {
            if !work.charge(1) {
                return source.len();
            }
            index += 1;
        }
        if bytes.get(index) == Some(&b'\'') {
            return index + 1;
        }
        return index + usize::from(bytes.get(index) == Some(&b':'));
    }
    skip_char_literal(source, cursor, work)
}

pub(super) fn resync_after_incomplete(source: &str, start: usize, work: &mut LexicalWork) -> usize {
    source[start.saturating_add(1)..]
        .char_indices()
        .find(|(_, character)| {
            !work.charge(character.len_utf8()) || matches!(character, '\n' | ';')
        })
        .map_or(source.len(), |(offset, character)| start + 1 + offset + character.len_utf8())
}

pub(super) fn adjacent_plus(
    source: &str,
    start: usize,
    end: usize,
    work: &mut LexicalWork,
) -> bool {
    let before = source[..start]
        .chars()
        .rev()
        .find(|character| !work.charge(character.len_utf8()) || !character.is_whitespace());
    let after = source[end..]
        .chars()
        .find(|character| !work.charge(character.len_utf8()) || !character.is_whitespace());
    before == Some('+') || after == Some('+')
}

pub(super) fn constructed_call(
    source: &str,
    start: usize,
    end: usize,
    work: &mut LexicalWork,
) -> bool {
    let before = work.trim_end(&source[..start]);
    let after = work.trim_start(&source[end..]);
    ["format!(", "format_args!(", "concat!(", "sprintf(", "Sprintf(", "fmt.Sprintf("]
        .iter()
        .any(|prefix| before.ends_with(prefix))
        || after.starts_with(".format(")
}
use super::{MAX_LEXICAL_NESTING, MAX_RAW_STRING_HASHES, lexical::SourceLanguage};

pub(super) fn scan_string(
    source: &str,
    opening: StringOpening,
    language: SourceLanguage,
    exclusions: &mut LexicalContext<'_>,
    work: &mut LexicalWork,
) -> Option<StringEnding> {
    if !work.enter() {
        return None;
    }
    let scope = exclusions.scope;
    let result = scan_string_inner(source, opening, language, exclusions, work);
    exclusions.scope = scope;
    work.leave();
    if work.exhausted || work.unresolved_regex.is_some() { None } else { result }
}

pub(super) fn scan_braced_expression(
    source: &str,
    cursor: usize,
    language: SourceLanguage,
    depth: usize,
    exclusions: &mut LexicalContext<'_>,
    work: &mut LexicalWork,
) -> Option<usize> {
    if !work.enter() {
        return None;
    }
    let scope = exclusions.scope;
    let result = scan_braced_expression_inner(source, cursor, language, depth, exclusions, work);
    exclusions.scope = scope;
    work.leave();
    if work.exhausted || work.unresolved_regex.is_some() { None } else { result }
}

#[cfg(test)]
mod regex_tests {
    use super::*;

    #[test]
    fn legacy_regex_wrapper_keeps_cursor_and_selected_requires_positive_closure() {
        for (source, end, closed) in [
            ("/x/", 3, true),
            ("/x/g", 4, true),
            ("/[\"']/u", 7, true),
            ("/x;", 3, false),
            ("/x\n", 2, false),
            ("/[x/", 4, false),
            ("/x\\", 3, false),
        ] {
            let mut generic = LexicalWork::default();
            assert_eq!(skip_regex_literal(source, 0, &mut generic), end);
            let mut selected = LexicalWork::default();
            selected.selected = true;
            let mut mask = vec![0; source.len()];
            assert_eq!(
                consume_regex_literal(
                    source,
                    0,
                    &mut LexicalContext::new(&mut mask),
                    &mut selected
                ),
                end
            );
            assert_eq!(selected.incomplete_regex.is_none(), closed);
            assert_eq!(mask.iter().all(|byte| *byte == 1), closed);
        }
        let source = "/x\\\n/u";
        assert_eq!(skip_regex_literal(source, 0, &mut LexicalWork::default()), source.len());
        let mut selected = LexicalWork::default();
        selected.selected = true;
        assert_eq!(
            consume_regex_literal(source, 0, &mut LexicalContext::default(), &mut selected),
            3
        );
        assert!(selected.incomplete_regex.is_some());
    }
    #[test]
    fn generic_regex_recognition_retains_raw_prefix_behavior() {
        for (prefix, expected) in [
            ("count++ ", true),
            ("count-- ", true),
            ("return ++ ", true),
            ("object.return++ ", true),
            ("[0, // note.\n ", false),
        ] {
            let source = format!("{prefix}/pattern/");
            assert_eq!(
                regex_can_start(&source, prefix.len(), &mut LexicalWork::default()),
                expected
            );
        }
    }
}
