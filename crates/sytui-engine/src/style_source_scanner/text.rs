use super::{
    ByteSpan, ScanState, SourceCandidate, SourceCandidateKind, SourceDiagnostic,
    SourceDiagnosticKind, SourceScannerOptions, candidates::is_blocklisted,
    lexical::source_language, strings::skip_comment,
};
#[expect(
    clippy::too_many_lines,
    reason = "One bounded pass keeps plain-text token spans deterministic."
)]
pub(super) fn extract_text_tokens(
    identity: &str,
    source: &str,
    options: &SourceScannerOptions,
    literals: &[SourceCandidate],
    state: &mut ScanState,
) {
    let mut cursor = 0;
    let mut literal_index = 0;
    while cursor < source.len() {
        if state.stopped() {
            return;
        }
        if let Some(next) = skip_comment(source, cursor, source_language(identity)) {
            cursor = next;
            continue;
        }
        while literals.get(literal_index).is_some_and(|literal| literal.span().end() <= cursor) {
            literal_index += 1;
        }
        if let Some(literal) = literals.get(literal_index) {
            if literal.span().start() <= cursor && cursor < literal.span().end() {
                cursor = literal.span().end();
                continue;
            }
        }
        let Some(character) = source[cursor..].chars().next() else {
            break;
        };
        if character.is_whitespace() {
            cursor += character.len_utf8();
            continue;
        }
        let start = cursor;
        let mut depth = 0_u8;
        while cursor < source.len() {
            if literals.get(literal_index).is_some_and(|literal| {
                literal.span().start() <= cursor && cursor < literal.span().end()
            }) {
                break;
            }
            let Some(character) = source[cursor..].chars().next() else {
                break;
            };
            if character == '\\' {
                cursor += character.len_utf8();
                if cursor < source.len() {
                    cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
                }
                continue;
            }
            if matches!(character, '[' | '(') {
                depth = depth.saturating_add(1);
            } else if matches!(character, ']' | ')') {
                depth = depth.saturating_sub(1);
            } else if depth == 0
                && (character.is_whitespace() || !is_text_token_character(character))
            {
                break;
            }
            cursor += character.len_utf8();
        }
        if cursor == start {
            cursor += character.len_utf8();
            continue;
        }
        let Some(span) = ByteSpan::new(start, cursor) else {
            break;
        };
        let token = &source[span.as_range()];
        if token.is_empty() || token.contains(['{', '}']) {
            continue;
        }
        if !plain_token_has_source_boundaries(source, start, cursor) {
            continue;
        }
        if token.len() > options.max_token_bytes {
            state.diagnostic(SourceDiagnostic::new(
                Some(identity.to_owned()),
                Some(span),
                SourceDiagnosticKind::TokenTooLong,
            ));
            continue;
        }
        let markup_boundary =
            matches!(source[..start].trim_end().chars().next_back(), Some('<' | '>'))
                || matches!(source[cursor..].trim_start().chars().next(), Some('<' | '>'));
        if is_blocklisted(token, &options.blocklist)
            || !(looks_like_plain_candidate(token)
                || (markup_boundary && is_singleton_utility(token)))
        {
            continue;
        }
        if state.candidates.len() >= options.max_candidates {
            state.stop_with(SourceDiagnostic::new(
                Some(identity.to_owned()),
                Some(span),
                SourceDiagnosticKind::TooManyCandidates,
            ));
            return;
        }
        state.candidates.push(SourceCandidate::new(
            identity,
            span,
            token,
            SourceCandidateKind::Text,
        ));
    }
}

pub(super) fn plain_token_has_source_boundaries(source: &str, start: usize, end: usize) -> bool {
    let before = source[..start].chars().next_back();
    let after = source[end..].chars().next();
    !matches!(before, Some('\'' | '"' | '`' | '{' | '}'))
        && !matches!(after, Some('\'' | '"' | '`' | '{' | '}'))
}

pub(super) fn is_text_token_character(character: char) -> bool {
    character.is_alphanumeric()
        || matches!(
            character,
            '@' | '#'
                | '['
                | ']'
                | '('
                | ')'
                | ':'
                | '/'
                | '%'
                | '.'
                | '_'
                | '-'
                | '!'
                | '\\'
                | '+'
                | '*'
                | '?'
                | '~'
        )
}

pub(super) fn looks_like_plain_candidate(token: &str) -> bool {
    token.contains('-')
        || token.contains(':')
        || token.contains('[')
        || token.contains(']')
        || token.contains('(')
        || token.contains(')')
        || token.starts_with('@')
}

pub(super) fn is_singleton_utility(token: &str) -> bool {
    matches!(
        token,
        "block"
            | "inline"
            | "inline-block"
            | "flex"
            | "inline-flex"
            | "grid"
            | "hidden"
            | "visible"
            | "static"
            | "fixed"
            | "absolute"
            | "relative"
            | "sticky"
            | "isolate"
            | "container"
            | "truncate"
            | "underline"
            | "overline"
            | "italic"
            | "uppercase"
            | "lowercase"
            | "capitalize"
            | "normal-case"
            | "antialiased"
            | "subpixel-antialiased"
    )
}
