use super::{
    ByteSpan, ScanState, SourceCandidate, SourceCandidateKind, SourceDiagnostic,
    SourceDiagnosticKind, SourceScannerOptions,
    strings::{
        adjacent_plus, constructed_call, regex_can_start, resync_after_incomplete,
        scan_braced_expression, scan_string, skip_apostrophe, skip_comment, skip_regex_literal,
        string_opening,
    },
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum SourceLanguage {
    JavaScript,
    Python,
    Rust,
    Go,
    Other,
}

impl SourceLanguage {
    pub(super) const fn has_line_comments(self) -> bool {
        matches!(self, Self::JavaScript | Self::Rust | Self::Go)
    }

    pub(super) const fn has_block_comments(self) -> bool {
        self.has_line_comments()
    }

    pub(super) const fn has_regex_literals(self) -> bool {
        matches!(self, Self::JavaScript)
    }

    pub(super) const fn has_char_literals(self) -> bool {
        matches!(self, Self::Rust | Self::Go)
    }
}

pub(super) fn source_language(identity: &str) -> SourceLanguage {
    let Some(extension) = identity.rsplit_once('.').map(|(_, extension)| extension) else {
        return SourceLanguage::Other;
    };
    if matches!(
        extension.to_ascii_lowercase().as_str(),
        "js" | "jsx" | "mjs" | "cjs" | "ts" | "tsx"
    ) {
        SourceLanguage::JavaScript
    } else if extension.eq_ignore_ascii_case("py") {
        SourceLanguage::Python
    } else if extension.eq_ignore_ascii_case("rs") {
        SourceLanguage::Rust
    } else if extension.eq_ignore_ascii_case("go") {
        SourceLanguage::Go
    } else {
        SourceLanguage::Other
    }
}

pub(super) fn extract_literals(
    identity: &str,
    source: &str,
    candidate_limit: usize,
    options: &SourceScannerOptions,
    literals: &mut Vec<SourceCandidate>,
    state: &mut ScanState,
) {
    let language = source_language(identity);
    let mut cursor = 0;
    while cursor < source.len() {
        if state.stopped() {
            return;
        }
        if let Some(next) = skip_comment(source, cursor, language) {
            cursor = next;
            continue;
        }
        if language.has_regex_literals()
            && source.as_bytes().get(cursor) == Some(&b'/')
            && regex_can_start(source, cursor)
        {
            cursor = skip_regex_literal(source, cursor);
            continue;
        }
        if language.has_char_literals() && source.as_bytes().get(cursor) == Some(&b'\'') {
            cursor = skip_apostrophe(source, cursor, language);
            continue;
        }
        let Some(opening) = string_opening(source, cursor, language) else {
            cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
            continue;
        };
        let Some(ending) = scan_string(source, opening, language) else {
            state.diagnostic(SourceDiagnostic::new(
                Some(identity.to_owned()),
                ByteSpan::new(opening.start, source.len()),
                SourceDiagnosticKind::IncompleteString,
            ));
            cursor = resync_after_incomplete(source, opening.start);
            continue;
        };
        let full_span = ByteSpan::new(opening.start, ending.end);
        let Some(content_span) = ByteSpan::new(opening.content_start, ending.content_end) else {
            cursor = ending.end;
            continue;
        };
        let content = &source[content_span.as_range()];
        if ending.dynamic
            || adjacent_plus(source, opening.start, ending.end)
            || constructed_call(source, opening.start, ending.end)
        {
            if ending.dynamic {
                record_template_slots(identity, source, content_span, options, state);
            }
            state.diagnostic(SourceDiagnostic::new(
                Some(identity.to_owned()),
                full_span,
                SourceDiagnosticKind::ConstructedFragment,
            ));
        } else {
            if literals.len() >= candidate_limit {
                state.stop_with(SourceDiagnostic::new(
                    Some(identity.to_owned()),
                    Some(content_span),
                    SourceDiagnosticKind::TooManyCandidates,
                ));
                return;
            }
            literals.push(SourceCandidate::new(
                identity,
                content_span,
                content,
                SourceCandidateKind::String,
            ));
        }
        cursor = ending.end;
    }
}

pub(super) fn record_template_slots(
    identity: &str,
    source: &str,
    content: ByteSpan,
    options: &SourceScannerOptions,
    state: &mut ScanState,
) {
    let bytes = source.as_bytes();
    let mut cursor = content.start();
    while cursor + 2 <= content.end() {
        if bytes.get(cursor..cursor + 2) != Some(b"${") {
            cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
            continue;
        }
        let expression_start = cursor + 2;
        let Some(expression_end) =
            scan_braced_expression(source, expression_start, SourceLanguage::JavaScript, 1)
        else {
            return;
        };
        let expression_end = expression_end.saturating_sub(1);
        if expression_end <= content.end() {
            let trimmed_start = source[expression_start..expression_end]
                .find(|character: char| !character.is_whitespace())
                .map_or(expression_end, |offset| expression_start + offset);
            let trimmed_end = source[expression_start..expression_end]
                .trim_end()
                .len()
                .saturating_add(expression_start);
            if let Some(span) = ByteSpan::new(trimmed_start, trimmed_end) {
                if !span.is_empty()
                    && !state.dynamic_slot(identity, span, &source[span.as_range()], options)
                {
                    return;
                }
            }
        }
        cursor = expression_end.saturating_add(1);
    }
}

pub(super) fn extract_dynamic_attribute_slots(
    identity: &str,
    source: &str,
    literals: &[SourceCandidate],
    options: &SourceScannerOptions,
    state: &mut ScanState,
) {
    let bytes = source.as_bytes();
    let language = source_language(identity);
    let mut cursor = 0;
    // Literal extraction emits ordered, disjoint spans.
    let mut literal_index = 0;
    while cursor < source.len() {
        while literals.get(literal_index).is_some_and(|literal| literal.span().end() <= cursor) {
            literal_index += 1;
        }
        if literals.get(literal_index).is_some_and(|literal| {
            literal.span().start() <= cursor && cursor < literal.span().end()
        }) {
            cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
            continue;
        }
        let Some(name) = ["className", "class"].iter().find(|name| {
            source[cursor..].starts_with(**name)
                && (cursor == 0
                    || !source[..cursor].chars().next_back().is_some_and(|character| {
                        character.is_ascii_alphanumeric() || character == '_'
                    }))
        }) else {
            cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
            continue;
        };
        let name_end = cursor + name.len();
        let mut marker = name_end;
        while marker < source.len()
            && source[marker..].chars().next().is_some_and(char::is_whitespace)
        {
            marker += source[marker..].chars().next().map_or(1, char::len_utf8);
        }
        if bytes.get(marker) != Some(&b'=') {
            cursor = name_end;
            continue;
        }
        marker += 1;
        while marker < source.len()
            && source[marker..].chars().next().is_some_and(char::is_whitespace)
        {
            marker += source[marker..].chars().next().map_or(1, char::len_utf8);
        }
        if bytes.get(marker) != Some(&b'{') {
            cursor = name_end;
            continue;
        }
        let Some(end) = scan_braced_expression(source, marker + 1, language, 1) else {
            cursor = name_end;
            continue;
        };
        let expression_end = end.saturating_sub(1);
        let expression = source[marker + 1..expression_end].trim();
        let is_template_expression = expression.contains('`') || expression.contains("${");
        let expression_start =
            marker + 1 + source[marker + 1..expression_end].find(expression).unwrap_or(0);
        let is_static_string_expression = string_opening(source, expression_start, language)
            .and_then(|opening| scan_string(source, opening, language))
            .is_some_and(|ending| {
                !ending.dynamic && ending.end == expression_start.saturating_add(expression.len())
            });
        if !expression.is_empty() && !is_template_expression && !is_static_string_expression {
            if let Some(span) =
                ByteSpan::new(expression_start, expression_start.saturating_add(expression.len()))
            {
                if !state.dynamic_slot(identity, span, expression, options) {
                    return;
                }
            }
        }
        if !is_template_expression && !is_static_string_expression {
            state.diagnostic(SourceDiagnostic::new(
                Some(identity.to_owned()),
                ByteSpan::new(cursor, end),
                SourceDiagnosticKind::ConstructedFragment,
            ));
        }
        cursor = end;
    }
}
