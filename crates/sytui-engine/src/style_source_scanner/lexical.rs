use super::selected_js_context::{JsContext, LexicalContext};
use super::state::LexicalWork;
use super::{
    ByteSpan, ScanState, SourceCandidate, SourceCandidateKind, SourceDiagnostic,
    SourceDiagnosticKind, SourceScannerOptions,
    strings::{
        adjacent_plus, constructed_call, exclude_span, resync_after_incomplete,
        scan_braced_expression, scan_string, skip_lexical_island, string_opening,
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

pub(super) fn has_jsx(identity: &str) -> bool {
    identity.rsplit_once('.').is_some_and(|(_, extension)| {
        matches!(extension.to_ascii_lowercase().as_str(), "jsx" | "tsx" | "js" | "mjs" | "cjs")
    })
}

pub(super) fn extract_literals(
    identity: &str,
    source: &str,
    candidate_limit: usize,
    options: &SourceScannerOptions,
    literals: &mut Vec<SourceCandidate>,
    state: &mut ScanState,
    work: &mut LexicalWork,
) {
    walk_literals(
        identity,
        source,
        options,
        state,
        |span, content, state, _work| {
            if literals.len() >= candidate_limit {
                state.stop_with(SourceDiagnostic::new(
                    Some(identity.to_owned()),
                    Some(span),
                    SourceDiagnosticKind::TooManyCandidates,
                ));
            } else {
                literals.push(SourceCandidate::new(
                    identity,
                    span,
                    content,
                    SourceCandidateKind::String,
                ));
            }
        },
        &mut LexicalContext::default().with_jsx(has_jsx(identity)),
        work,
    );
}

pub(super) fn walk_literals(
    identity: &str,
    source: &str,
    options: &SourceScannerOptions,
    state: &mut ScanState,
    mut literal: impl FnMut(ByteSpan, &str, &mut ScanState, &mut LexicalWork),
    exclusions: &mut LexicalContext<'_>,
    work: &mut LexicalWork,
) {
    let language = source_language(identity);
    let selected_js = work.selected && language == SourceLanguage::JavaScript;
    let mut context = JsContext::new(exclusions.scope, false);
    context.enable_jsx(exclusions.jsx);
    let mut cursor = 0;
    while cursor < source.len() {
        if !work.charge(4) {
            state.stop_with(SourceDiagnostic::new(
                Some(identity.to_owned()),
                ByteSpan::new(cursor, cursor),
                SourceDiagnosticKind::ScanLimitExceeded,
            ));
            return;
        }
        if state.stopped() {
            return;
        }
        if let Some(next) =
            skip_lexical_island(source, cursor, language, &mut context, exclusions, work)
        {
            cursor = next;
            if stop_for_regex(identity, cursor, state, work) {
                return;
            }
            continue;
        }
        let Some(opening) = string_opening(source, cursor, language, work) else {
            cursor = if selected_js {
                context.token(source, cursor, work)
            } else {
                cursor + source[cursor..].chars().next().map_or(1, char::len_utf8)
            };
            continue;
        };
        exclusions.scope = context.scope();
        let Some(ending) = scan_string(source, opening, language, exclusions, work) else {
            if stop_for_regex(identity, cursor, state, work) {
                return;
            }
            state.diagnostic(SourceDiagnostic::new(
                Some(identity.to_owned()),
                ByteSpan::new(opening.start, source.len()),
                SourceDiagnosticKind::IncompleteString,
            ));
            cursor = resync_after_incomplete(source, opening.start, work);
            continue;
        };
        if selected_js {
            context.operand();
        }
        let full_span = ByteSpan::new(opening.start, ending.end);
        let Some(content_span) = ByteSpan::new(opening.content_start, ending.content_end) else {
            cursor = ending.end;
            continue;
        };
        let literal_source = &source[content_span.as_range()];
        if ending.dynamic
            || adjacent_plus(source, opening.start, ending.end, work)
            || constructed_call(source, opening.start, ending.end, work)
        {
            if ending.dynamic {
                record_template_slots(
                    identity,
                    source,
                    content_span,
                    options,
                    state,
                    exclusions,
                    work,
                );
            }
            state.diagnostic(SourceDiagnostic::new(
                Some(identity.to_owned()),
                full_span,
                SourceDiagnosticKind::ConstructedFragment,
            ));
        } else {
            exclude_span(content_span.start(), content_span.end(), exclusions, work);
            if work.exhausted {
                stop_for_regex(identity, cursor, state, work);
                return;
            }
            literal(content_span, literal_source, state, work);
        }
        if selected_js && stop_for_regex(identity, cursor, state, work) {
            return;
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
    exclusions: &mut LexicalContext<'_>,
    work: &mut LexicalWork,
) {
    let bytes = source.as_bytes();
    let mut cursor = content.start();
    while cursor + 2 <= content.end() {
        if state.stopped() || !work.charge(4) {
            if work.exhausted {
                state.stop_with(SourceDiagnostic::new(
                    Some(identity.to_owned()),
                    ByteSpan::new(cursor, cursor),
                    SourceDiagnosticKind::ScanLimitExceeded,
                ));
            }
            return;
        }
        if bytes.get(cursor..cursor + 2) != Some(b"${") {
            cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
            continue;
        }
        let expression_start = cursor + 2;
        let Some(expression_end) = scan_braced_expression(
            source,
            expression_start,
            SourceLanguage::JavaScript,
            1,
            exclusions,
            work,
        ) else {
            return;
        };
        let expression_end = expression_end.saturating_sub(1);
        if expression_end <= content.end() {
            if !work.charge(expression_end.saturating_sub(expression_start) * 2) {
                state.stop_with(SourceDiagnostic::new(
                    Some(identity.to_owned()),
                    ByteSpan::new(cursor, cursor),
                    SourceDiagnosticKind::ScanLimitExceeded,
                ));
                return;
            }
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
    mut contains_literal: impl FnMut(usize) -> bool,
    options: &SourceScannerOptions,
    state: &mut ScanState,
    exclusions: &mut LexicalContext<'_>,
    work: &mut LexicalWork,
) {
    let bytes = source.as_bytes();
    let language = source_language(identity);
    let mut cursor = 0;
    while cursor < source.len() {
        if work.selected {
            match dispatch_dynamic_attribute_name(identity, source, &mut cursor, state, work) {
                Some(true) => {}
                Some(false) => continue,
                None => return,
            }
        }
        if !work.charge(4) {
            state.stop_with(SourceDiagnostic::new(
                Some(identity.to_owned()),
                ByteSpan::new(cursor, cursor),
                SourceDiagnosticKind::ScanLimitExceeded,
            ));
            return;
        }
        if contains_literal(cursor)
            || exclusions.mask.as_deref().is_some_and(|mask| mask.get(cursor) == Some(&1))
        {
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
        let Some(end) = scan_braced_expression(source, marker + 1, language, 1, exclusions, work)
        else {
            if stop_for_incomplete_expression(identity, cursor, marker, source.len(), state, work) {
                return;
            }
            cursor = name_end;
            continue;
        };
        let expression_end = end.saturating_sub(1);
        if !work.charge(expression_end.saturating_sub(marker) * 4) {
            state.stop_with(SourceDiagnostic::new(
                Some(identity.to_owned()),
                ByteSpan::new(cursor, cursor),
                SourceDiagnosticKind::ScanLimitExceeded,
            ));
            return;
        }
        let expression = source[marker + 1..expression_end].trim();
        let is_template_expression = expression.contains('`') || expression.contains("${");
        let expression_start =
            marker + 1 + source[marker + 1..expression_end].find(expression).unwrap_or(0);
        let is_static_string_expression = string_opening(source, expression_start, language, work)
            .and_then(|opening| scan_string(source, opening, language, exclusions, work))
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

fn dispatch_dynamic_attribute_name(
    identity: &str,
    source: &str,
    cursor: &mut usize,
    state: &mut ScanState,
    work: &mut LexicalWork,
) -> Option<bool> {
    let character = source[*cursor..].chars().next()?;
    let width = character.len_utf8();
    if !work.charge(width) {
        state.stop_with(SourceDiagnostic::new(
            Some(identity.to_owned()),
            ByteSpan::new(*cursor, *cursor),
            SourceDiagnosticKind::ScanLimitExceeded,
        ));
        return None;
    }
    if character != 'c' {
        *cursor += width;
        return Some(false);
    }
    Some(true)
}

fn stop_for_regex(
    identity: &str,
    cursor: usize,
    state: &mut ScanState,
    work: &LexicalWork,
) -> bool {
    if !work.exhausted {
        if let Some(span) = work.unresolved_regex {
            state.unresolved_lexical_context(identity, span);
            return true;
        }
    }
    if work.exhausted || work.incomplete_regex.is_some() {
        state.stop_with(SourceDiagnostic::new(
            Some(identity.to_owned()),
            work.incomplete_regex.or_else(|| ByteSpan::new(cursor, cursor)),
            if work.exhausted {
                SourceDiagnosticKind::ScanLimitExceeded
            } else {
                SourceDiagnosticKind::IncompleteString
            },
        ));
        true
    } else {
        false
    }
}

fn stop_for_incomplete_expression(
    identity: &str,
    cursor: usize,
    marker: usize,
    source_end: usize,
    state: &mut ScanState,
    work: &LexicalWork,
) -> bool {
    if stop_for_regex(identity, cursor, state, work) {
        return true;
    }
    if work.selected {
        state.stop_with(SourceDiagnostic::new(
            Some(identity.to_owned()),
            ByteSpan::new(marker, source_end),
            SourceDiagnosticKind::IncompleteString,
        ));
        true
    } else {
        false
    }
}
