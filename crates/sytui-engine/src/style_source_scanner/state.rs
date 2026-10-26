use super::{
    ByteSpan, SourceCandidate, SourceDiagnostic, SourceDiagnosticKind, SourceDynamicSlot,
    SourceFile, SourceScanResult, SourceScannerOptions,
};

pub(crate) enum SourceAdmission {
    Admit,
    Reject { stage: &'static str, code: &'static str, span: ByteSpan },
}

pub(crate) type SourceSelector =
    Box<dyn FnMut(&str) -> Result<SourceAdmission, super::SourceScannerError>>;

#[derive(Default)]
pub(super) struct LexicalWork {
    pub(super) selected: bool,
    steps: usize,
    depth: usize,
    pub(super) exhausted: bool,
    pub(super) incomplete_regex: Option<ByteSpan>,
    pub(super) unresolved_regex: Option<ByteSpan>,
}

impl LexicalWork {
    pub(super) fn charge(&mut self, bytes: usize) -> bool {
        if !self.selected {
            return true;
        }
        match self.steps.checked_add(bytes) {
            Some(steps) if steps <= 67_108_864 => {
                self.steps = steps;
                !self.exhausted
            }
            _ => {
                self.exhausted = true;
                false
            }
        }
    }

    pub(super) fn trim_end<'a>(&mut self, source: &'a str) -> &'a str {
        let mut end = source.len();
        for character in source.chars().rev() {
            if !self.charge(character.len_utf8()) || !character.is_whitespace() {
                break;
            }
            end -= character.len_utf8();
        }
        &source[..end]
    }

    pub(super) fn trim_start<'a>(&mut self, source: &'a str) -> &'a str {
        let mut start = 0;
        for character in source.chars() {
            if !self.charge(character.len_utf8()) || !character.is_whitespace() {
                break;
            }
            start += character.len_utf8();
        }
        &source[start..]
    }

    pub(super) fn find(&mut self, source: &str, needle: &str) -> Option<usize> {
        for (index, _) in source.char_indices() {
            if !self.charge(needle.len()) {
                return None;
            }
            if source[index..].starts_with(needle) {
                return Some(index);
            }
        }
        None
    }

    pub(super) fn enter(&mut self) -> bool {
        if !self.selected {
            return true;
        }
        if self.depth >= 64 {
            self.exhausted = true;
            return false;
        }
        self.depth += 1;
        !self.exhausted
    }

    pub(super) fn leave(&mut self) {
        if self.selected {
            self.depth = self.depth.saturating_sub(1);
        }
    }
}

pub(super) struct ScanState {
    pub(super) files: Vec<SourceFile>,
    pub(super) candidates: Vec<SourceCandidate>,
    pub(super) dynamic_slots: Vec<SourceDynamicSlot>,
    pub(super) dynamic_slot_bytes: usize,
    constructed_fragments: Vec<super::SourceConstructedFragment>,
    pub(super) trace_limit: usize,
    diagnostics: DiagnosticSink,
    pub(super) scanned_files: usize,
    stopped: bool,
    pub(super) selector: Option<SourceSelector>,
    pub(super) work: LexicalWork,
    pub(super) selected: Option<super::model::SelectedScan>,
    pub(super) fatal: Option<super::SourceScannerError>,
}

impl ScanState {
    pub(super) fn new(max_diagnostics: usize) -> Self {
        Self {
            files: Vec::new(),
            candidates: Vec::new(),
            dynamic_slots: Vec::new(),
            dynamic_slot_bytes: 0,
            constructed_fragments: Vec::new(),
            trace_limit: super::DEFAULT_MAX_DYNAMIC_SLOTS,
            diagnostics: DiagnosticSink::new(max_diagnostics),
            scanned_files: 0,
            stopped: false,
            selector: None,
            work: LexicalWork::default(),
            selected: None,
            fatal: None,
        }
    }

    pub(super) fn select(&mut self, selector: SourceSelector, semantic_identity: Vec<u8>) {
        self.selector = Some(selector);
        self.work.selected = true;
        self.selected = Some(super::model::SelectedScan {
            semantic_identity,
            ..super::model::SelectedScan::default()
        });
    }

    pub(super) fn visited_entry(&mut self) -> bool {
        let Some(selected) = self.selected.as_mut() else {
            return true;
        };
        if selected.visited_entries >= 65_536 {
            self.scan_limit();
            return false;
        }
        selected.visited_entries += 1;
        true
    }

    pub(super) fn source_bytes(&mut self, bytes: usize) -> bool {
        let Some(selected) = self.selected.as_mut() else {
            return true;
        };
        let Some(total) = selected.source_bytes.checked_add(bytes) else {
            self.scan_limit();
            return false;
        };
        if total > 16_777_216 {
            self.scan_limit();
            return false;
        }
        selected.source_bytes = total;
        true
    }

    pub(super) fn admit(
        &mut self,
        identity: &str,
        span: ByteSpan,
        source: &str,
        kind: super::SourceCandidateKind,
        options: &SourceScannerOptions,
    ) {
        if self.stopped() || source.is_empty() {
            return;
        }
        let Some(selected) = self.selected.as_mut() else {
            return;
        };
        let Some(bytes) = selected.admission_bytes.checked_add(source.len()) else {
            self.scan_limit();
            return;
        };
        if selected.admission_attempts >= 1_048_576 || bytes > 67_108_864 {
            self.scan_limit();
            return;
        }
        selected.admission_attempts += 1;
        selected.admission_bytes = bytes;
        let Some(selector) = self.selector.as_mut() else {
            self.scan_limit();
            return;
        };
        let decision = selector(source);
        let long = super::candidates::long_token_span(source, options.max_token_bytes);
        match decision {
            Ok(SourceAdmission::Reject { stage, code, span: relative }) => {
                if relative.end() > source.len()
                    || !source.is_char_boundary(relative.start())
                    || !source.is_char_boundary(relative.end())
                {
                    self.fatal = Some(super::SourceScannerError::Admission {
                        limit: false,
                        message: "canonical non-style proof is outside its source".to_owned(),
                    });
                    self.stopped = true;
                    return;
                }
                if let Some(selected) = self.selected.as_mut() {
                    if let Err(error) =
                        selected.record_ordinary_rejection(stage, code, long.is_some())
                    {
                        self.fatal = Some(error);
                        self.stopped = true;
                    }
                }
            }
            Ok(SourceAdmission::Admit) => {
                if let Some((start, end)) = long {
                    self.stop_with(SourceDiagnostic::new(
                        Some(identity.to_owned()),
                        ByteSpan::new(span.start() + start, span.start() + end),
                        SourceDiagnosticKind::TokenTooLong,
                    ));
                } else if self.candidates.len() >= options.max_candidates {
                    self.stop_with(SourceDiagnostic::new(
                        Some(identity.to_owned()),
                        Some(span),
                        SourceDiagnosticKind::TooManyCandidates,
                    ));
                } else {
                    self.candidates.push(SourceCandidate::new(identity, span, source, kind));
                }
            }
            Err(error) => {
                self.fatal = Some(match error {
                    super::SourceScannerError::Admission { limit, message } => {
                        super::SourceScannerError::Admission {
                            limit,
                            message: format!(
                                "{message} (source {identity:?}, candidate bytes {}..{})",
                                span.start(),
                                span.end()
                            ),
                        }
                    }
                    error => error,
                });
                self.stopped = true;
            }
        }
    }

    pub(super) fn unresolved_lexical_context(&mut self, identity: &str, span: ByteSpan) {
        self.fatal = Some(super::SourceScannerError::Admission {
            limit: false,
            message: format!(
                "selected JavaScript slash has unresolved lexical context (source {identity:?}, bytes {}..{})",
                span.start(),
                span.end()
            ),
        });
        self.stopped = true;
    }

    pub(super) fn diagnostic(&mut self, diagnostic: SourceDiagnostic) {
        if self.stopped {
            return;
        }
        if self.selected.is_some() && diagnostic.kind() == SourceDiagnosticKind::ConstructedFragment
        {
            let valid = diagnostic.proof.is_none()
                && diagnostic.file().zip(diagnostic.span()).is_some_and(|(path, span)| {
                    self.files
                        .last()
                        .is_some_and(|file| file.identity == path && span.end() <= file.bytes)
                });
            if !valid {
                self.fatal = Some(super::SourceScannerError::Admission {
                    limit: false,
                    message: "selected constructed fragment metadata is invalid".to_owned(),
                });
                self.stopped = true;
                return;
            }
            if !self.trace_available(self.trace_limit) {
                self.scan_limit();
                return;
            }
            if let (Some(file), Some(span)) = (diagnostic.file, diagnostic.span) {
                self.constructed_fragments.push(super::SourceConstructedFragment { file, span });
            }
            return;
        }
        if !self.diagnostics.push(diagnostic) {
            self.stopped = true;
        }
    }

    pub(super) fn scan_limit(&mut self) {
        if self.stopped {
            return;
        }
        self.diagnostics.push_limit();
        self.stopped = true;
    }

    pub(super) fn stop_with(&mut self, diagnostic: SourceDiagnostic) {
        if self.stopped {
            return;
        }
        self.diagnostics.push_limit_or(diagnostic);
        self.stopped = true;
    }

    fn trace_available(&self, limit: usize) -> bool {
        trace_available(self.dynamic_slots.len(), self.constructed_fragments.len(), limit)
    }

    pub(super) fn dynamic_slot(
        &mut self,
        identity: &str,
        span: ByteSpan,
        source: &str,
        options: &SourceScannerOptions,
    ) -> bool {
        if self.stopped {
            return false;
        }
        let Some(bytes) = self.dynamic_slot_bytes.checked_add(source.len()) else {
            self.scan_limit();
            return false;
        };
        if (self.selected.is_some()
            && !self.trace_available(options.max_dynamic_slots.min(self.trace_limit)))
            || self.dynamic_slots.len() >= options.max_dynamic_slots
            || bytes > options.max_dynamic_slot_bytes
        {
            self.scan_limit();
            return false;
        }
        self.dynamic_slots.push(SourceDynamicSlot::new(identity, span, source));
        self.dynamic_slot_bytes = bytes;
        true
    }

    pub(super) const fn stopped(&self) -> bool {
        self.stopped
    }

    pub(super) fn finish_checked(mut self) -> Result<SourceScanResult, super::SourceScannerError> {
        if self.work.exhausted {
            self.scan_limit();
        }
        if let Some(error) = self.fatal.take() {
            return Err(error);
        }
        Ok(self.finish())
    }

    pub(super) fn finish(mut self) -> SourceScanResult {
        self.files.sort_by(|left, right| left.identity.cmp(&right.identity));
        self.candidates.sort_by(|left, right| {
            left.file.cmp(&right.file).then_with(|| left.span.cmp(&right.span))
        });
        self.dynamic_slots.sort_by(|left, right| {
            left.file.cmp(&right.file).then_with(|| left.span.cmp(&right.span))
        });
        self.constructed_fragments.sort_by(|left, right| {
            left.file.cmp(&right.file).then_with(|| left.span.cmp(&right.span))
        });
        let mut diagnostics = self.diagnostics.into_inner();
        diagnostics.sort_by(|left, right| {
            left.file
                .cmp(&right.file)
                .then_with(|| left.span.cmp(&right.span))
                .then_with(|| left.kind.cmp(&right.kind))
        });
        let mut result = SourceScanResult::new(
            self.files,
            self.candidates,
            self.dynamic_slots,
            self.dynamic_slot_bytes,
            diagnostics,
        );
        if let Some(selected) = self.selected.as_mut() {
            selected.rejected_files.sort_by(|left, right| left.0.cmp(&right.0));
        }
        result.constructed_fragments = self.constructed_fragments;
        result.selected = self.selected;
        result
    }
}

fn trace_available(dynamic: usize, constructed: usize, limit: usize) -> bool {
    dynamic
        .checked_add(constructed)
        .is_some_and(|count| count < limit.min(super::DEFAULT_MAX_DYNAMIC_SLOTS))
}

struct DiagnosticSink {
    values: Vec<SourceDiagnostic>,
    max: usize,
    limit_emitted: bool,
}

impl DiagnosticSink {
    fn new(max: usize) -> Self {
        Self { values: Vec::new(), max, limit_emitted: false }
    }

    fn push(&mut self, diagnostic: SourceDiagnostic) -> bool {
        if self.limit_emitted {
            return false;
        }
        if self.values.len() < self.max {
            self.values.push(diagnostic);
            return true;
        }
        self.push_limit();
        false
    }

    fn push_limit(&mut self) {
        if self.limit_emitted || self.max == 0 {
            return;
        }
        self.values.pop();
        self.values.push(SourceDiagnostic::new(
            None,
            None,
            SourceDiagnosticKind::ScanLimitExceeded,
        ));
        self.limit_emitted = true;
    }

    fn push_limit_or(&mut self, diagnostic: SourceDiagnostic) {
        if self.limit_emitted || self.max == 0 {
            return;
        }
        if self.values.len() >= self.max {
            self.values.pop();
        }
        self.values.push(diagnostic);
        self.limit_emitted = true;
    }

    fn into_inner(self) -> Vec<SourceDiagnostic> {
        self.values
    }
}

#[cfg(test)]
mod selected_tests {
    use super::super::selected_js_context::LexicalContext;
    use super::super::{SourceCandidateKind, SourceScannerError, candidates::scan_file_source};
    use super::*;

    fn trace_state(limit: usize) -> ScanState {
        let mut state = selected_state();
        state.trace_limit = limit;
        state.files.push(SourceFile::new("source.ts".to_owned(), 16, 1));
        state
    }

    fn constructor(state: &mut ScanState) {
        state.diagnostic(SourceDiagnostic::new(
            Some("source.ts".to_owned()),
            ByteSpan::new(0, 2),
            SourceDiagnosticKind::ConstructedFragment,
        ));
    }

    #[test]
    fn selected_shared_trace_exact_and_overflow_both_orders_and_duplicates() {
        assert!(!trace_available(usize::MAX, 1, usize::MAX));
        assert!(!trace_available(0, 0, 0));
        assert!(!trace_available(super::super::DEFAULT_MAX_DYNAMIC_SLOTS, 0, usize::MAX));
        for limit in [0, 1, 2, 16_384] {
            for dynamic_first in [false, true] {
                let mut state = trace_state(limit);
                let options = SourceScannerOptions::default();
                let Some(span) = ByteSpan::new(0, 1) else {
                    return;
                };
                for index in 0..limit {
                    if (index % 2 == 0) == dynamic_first {
                        assert!(state.dynamic_slot("source.ts", span, "x", &options));
                    } else {
                        constructor(&mut state);
                    }
                }
                assert!(!state.stopped());
                let before = state.dynamic_slots.len() + state.constructed_fragments.len();
                if dynamic_first {
                    constructor(&mut state);
                } else {
                    assert!(!state.dynamic_slot("source.ts", span, "x", &options));
                }
                assert_eq!(state.dynamic_slots.len() + state.constructed_fragments.len(), before);
                assert_incomplete(state);
            }
        }
        let mut state = trace_state(2);
        constructor(&mut state);
        constructor(&mut state);
        let scan = state.finish();
        assert_eq!(scan.constructed_fragments()[0], scan.constructed_fragments()[1]);
        assert!(scan.selected_complete());
        assert!(!scan.is_empty());
        let identity = scan.input_identity();
        let mut changed = scan.clone();
        changed.constructed_fragments.pop();
        assert_ne!(identity, changed.input_identity());
        assert_ne!(scan, changed);
        let mut changed = scan.clone();
        changed.constructed_fragments[0].file = "other.ts".to_owned();
        assert_ne!(identity, changed.input_identity());
        let mut changed = scan;
        if let Some(span) = ByteSpan::new(0, 1) {
            changed.constructed_fragments[0].span = span;
        }
        assert_ne!(identity, changed.input_identity());
        assert!(
            std::mem::size_of::<super::super::SourceConstructedFragment>()
                <= std::mem::size_of::<SourceDynamicSlot>()
        );
    }

    #[test]
    fn selected_dynamic_only_capacity_remains_16384() {
        let mut state = trace_state(usize::MAX);
        let options = SourceScannerOptions::default();
        let Some(span) = ByteSpan::new(0, 1) else {
            return;
        };
        for _ in 0..16_384 {
            assert!(state.dynamic_slot("source.ts", span, "x", &options));
        }
        assert!(!state.dynamic_slot("source.ts", span, "x", &options));
        assert_eq!(state.dynamic_slots.len(), 16_384);
        assert_eq!(state.dynamic_slot_bytes, 16_384);
        assert_incomplete(state);
    }

    #[test]
    fn selected_constructor_only_capacity_retains_every_occurrence() {
        let mut state = trace_state(16_384);
        for _ in 0..16_384 {
            constructor(&mut state);
        }
        assert!(!state.stopped());
        assert_eq!(state.constructed_fragments.len(), 16_384);
        constructor(&mut state);
        assert_eq!(state.constructed_fragments.len(), 16_384);
        assert_incomplete(state);
    }

    #[test]
    fn selected_invalid_constructor_metadata_is_fatal_not_trace_or_rejection() {
        for (file, span) in [
            (None, ByteSpan::new(0, 1)),
            (Some("missing.ts"), ByteSpan::new(0, 1)),
            (Some("source.ts"), None),
            (Some("source.ts"), ByteSpan::new(0, 17)),
        ] {
            let mut state = trace_state(2);
            state.diagnostic(SourceDiagnostic::new(
                file.map(str::to_owned),
                span,
                SourceDiagnosticKind::ConstructedFragment,
            ));
            assert!(state.constructed_fragments.is_empty());
            assert!(state.finish_checked().is_err());
        }
    }

    #[test]
    fn selected_dynamic_bytes_do_not_charge_constructor_metadata() {
        let mut state = trace_state(4);
        constructor(&mut state);
        let options =
            SourceScannerOptions { max_dynamic_slot_bytes: 1, ..SourceScannerOptions::default() };
        let Some(span) = ByteSpan::new(0, 1) else {
            return;
        };
        assert!(state.dynamic_slot("source.ts", span, "x", &options));
        constructor(&mut state);
        assert_eq!(state.dynamic_slot_bytes, 1);
        assert!(!state.dynamic_slot("source.ts", span, "y", &options));
        assert_eq!(state.dynamic_slots.len(), 1);
        assert_eq!(state.constructed_fragments.len(), 2);
        assert_incomplete(state);
    }

    fn selected_state() -> ScanState {
        let mut state = ScanState::new(1024);
        state.select(Box::new(|_| Ok(SourceAdmission::Admit)), Vec::new());
        state
    }

    fn admit_byte(state: &mut ScanState, identity: &str) {
        if let Some(span) = ByteSpan::new(0, 1) {
            state.admit(
                identity,
                span,
                "p",
                SourceCandidateKind::String,
                &SourceScannerOptions::default(),
            );
        }
    }

    fn assert_incomplete(state: ScanState) {
        let result = state.finish_checked();
        assert!(result.as_ref().is_ok_and(|scan| {
            !scan.selected_complete()
                && scan
                    .diagnostics()
                    .iter()
                    .any(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::ScanLimitExceeded)
        }));
    }

    fn dynamic_attributes(
        source: &str,
        selected: bool,
        remaining: usize,
        masked: bool,
    ) -> (ScanState, LexicalWork, Vec<usize>) {
        use super::super::lexical::extract_dynamic_attribute_slots;
        use std::cell::RefCell;
        let mut state = ScanState::new(1024);
        let mut work =
            LexicalWork { selected, steps: 67_108_864 - remaining, ..LexicalWork::default() };
        let visits = RefCell::new(Vec::new());
        let mut mask = vec![u8::from(masked); source.len()];
        extract_dynamic_attribute_slots(
            "fixture.tsx",
            source,
            |cursor| {
                visits.borrow_mut().push(cursor);
                false
            },
            &SourceScannerOptions::default(),
            &mut state,
            &mut LexicalContext::new(&mut mask),
            &mut work,
        );
        (state, work, visits.into_inner())
    }

    #[test]
    fn selected_dynamic_dispatch_preserves_simple_generic_recognition() {
        for source in [
            "class={value}",
            "className={value}",
            "classNameX={value} classX={value}",
            "Class={value} CLASS={value}",
            "xclass={value} 1class={value} _class={value}",
            ".class={value} éclass={value} 🦀className={value}",
            "ccclass={value} c className = { value }",
            "class = {value}",
            "class classN className className= className=x",
            r#"class='p-1' className="p-2""#,
            "// class={value}\n /* className={other} */",
        ] {
            for masked in [false, true] {
                let (old, _, _) = dynamic_attributes(source, false, 67_108_864, masked);
                let (new, work, _) = dynamic_attributes(source, true, 67_108_864, masked);
                assert!(!work.exhausted, "{source}");
                assert_eq!(new.dynamic_slots, old.dynamic_slots, "{source}");
                assert_eq!(new.dynamic_slot_bytes, old.dynamic_slot_bytes, "{source}");
                assert_eq!(new.candidates, old.candidates, "{source}");
                assert_eq!(new.finish().diagnostics(), old.finish().diagnostics(), "{source}");
            }
        }
        let (state, _, visits) = dynamic_attributes("className={value}", true, 67_108_864, false);
        assert_eq!(visits, vec![0]);
        assert_eq!(state.dynamic_slots.len(), 1);
        assert_eq!(state.dynamic_slots[0].source(), "value");
        assert_eq!(Some(state.dynamic_slots[0].span()), ByteSpan::new(11, 16));
        for end in 0.."className=".len() {
            let source = &"className="[..end];
            let (old, _, _) = dynamic_attributes(source, false, 67_108_864, false);
            let (new, _, _) = dynamic_attributes(source, true, 67_108_864, false);
            assert_eq!(new.finish(), old.finish(), "{source}");
        }
    }

    #[test]
    fn selected_dynamic_dispatch_removes_non_name_recognition_work() {
        let source = "abde fghij\n".repeat(128);
        let (old, _, old_visits) = dynamic_attributes(&source, false, 67_108_864, false);
        let (new, work, new_visits) = dynamic_attributes(&source, true, 67_108_864, false);
        assert_eq!(old_visits, (0..source.len()).collect::<Vec<_>>());
        assert!(new_visits.is_empty());
        assert_eq!(work.steps, source.len());
        assert_eq!(new.finish(), old.finish());

        let source = "écx c!";
        let (_, work, visits) = dynamic_attributes(source, true, 67_108_864, false);
        assert_eq!(visits, vec![2, 5]);
        assert_eq!(work.steps, source.len() + 4 * visits.len());
    }

    #[test]
    fn selected_dynamic_dispatch_pays_exact_utf8_and_recognition_guards() {
        for (source, cost) in [("x", 1), ("é", 2), ("🦀", 4), ("c", 5), ("ccc", 15)] {
            let (state, work, visits) = dynamic_attributes(source, true, cost, false);
            assert!(!work.exhausted, "{source}");
            assert!(!state.stopped(), "{source}");
            assert_eq!(work.steps, 67_108_864);
            assert_eq!(visits.len(), source.matches('c').count());

            let (state, work, visits) = dynamic_attributes(source, true, cost - 1, false);
            assert!(work.exhausted, "{source}");
            assert!(state.stopped(), "{source}");
            assert!(state.dynamic_slots.is_empty());
            assert_eq!(visits.len(), source.matches('c').count().saturating_sub(1));
            let result = state.finish();
            let diagnostic = &result.diagnostics()[0];
            assert_eq!(diagnostic.kind(), SourceDiagnosticKind::ScanLimitExceeded);
            let cursor = if source == "ccc" { 2 } else { 0 };
            assert_eq!(diagnostic.span(), ByteSpan::new(cursor, cursor));
            assert!(source.is_char_boundary(cursor));
        }
        let (state, work, visits) = dynamic_attributes("éx", true, 2, false);
        assert!(work.exhausted);
        assert!(visits.is_empty());
        assert_eq!(state.finish().diagnostics()[0].span(), ByteSpan::new(2, 2));

        let (state, work, visits) = dynamic_attributes("class={value}", true, 5, false);
        assert_eq!(visits, vec![0]);
        assert!(work.exhausted);
        assert!(state.stopped());
        assert!(state.dynamic_slots.is_empty());
        let (state, work, visits) = dynamic_attributes("", true, 0, false);
        assert!(!work.exhausted);
        assert!(!state.stopped());
        assert!(visits.is_empty());
    }

    #[test]
    fn lexical_fuel_accepts_the_exact_boundary_and_rejects_one_more_byte() {
        let mut work = LexicalWork { selected: true, steps: 67_108_863, ..LexicalWork::default() };
        assert!(work.charge(1));
        assert_eq!(work.steps, 67_108_864);
        assert!(!work.exhausted);
        assert!(!work.charge(1));
        assert!(work.exhausted);
        assert_eq!(work.steps, 67_108_864);
        let mut state = selected_state();
        state.work = work;
        assert_incomplete(state);
    }

    #[test]
    fn selected_text_length_boundaries_preserve_per_occurrence_rejections_and_blocklists() {
        for blocklist in [vec![], vec!["*".to_owned()]] {
            let options = SourceScannerOptions {
                max_token_bytes: 8,
                blocklist,
                ..SourceScannerOptions::default()
            };
            let source = "a-xxxxx a-xxxxxx a-xxxxxxx";
            let mut state = selected_state();
            state.selector = Some(Box::new(|token| {
                let span =
                    ByteSpan::new(0, token.len()).ok_or_else(|| SourceScannerError::Admission {
                        limit: false,
                        message: "empty fixture token".to_owned(),
                    })?;
                Ok(SourceAdmission::Reject {
                    stage: "value",
                    code: "SYTUI_STYLE_UNKNOWN_UTILITY",
                    span,
                })
            }));
            let mut work = LexicalWork { selected: true, ..LexicalWork::default() };
            super::super::text::extract_selected_text_tokens(
                "source.txt",
                source,
                &options,
                &[],
                &mut state,
                &mut work,
            );
            assert!(!work.exhausted);
            let selected = state.selected.as_ref();
            let (attempts, bytes) = if options.blocklist.is_empty() { (3, 24) } else { (1, 9) };
            assert_eq!(selected.map(|selected| selected.admission_attempts), Some(attempts));
            assert_eq!(selected.map(|selected| selected.admission_bytes), Some(bytes));
            let scan = state.finish_checked();
            assert!(scan.as_ref().is_ok_and(|scan| scan.selected_complete()
                && scan.candidates().is_empty()
                && scan.diagnostics().is_empty()
                && scan.selected_ordinary_rejections().collect::<Vec<_>>()
                    == vec![("value", "SYTUI_STYLE_UNKNOWN_UTILITY", attempts, 1)]));
        }
    }

    #[test]
    fn text_preparation_and_trim_fail_closed_before_admission() {
        for blocklist in [vec![], vec!["z*".to_owned()]] {
            let options = SourceScannerOptions { blocklist, ..SourceScannerOptions::default() };
            let preparation = 3 * (4 + options.blocklist.iter().map(String::len).sum::<usize>());
            // Outer traversal plus four inner iterations, including the trailing delimiter.
            let traversal = 20;
            for remaining in [traversal + preparation - 1, traversal + preparation] {
                let mut state = selected_state();
                let mut work = LexicalWork {
                    selected: true,
                    steps: 67_108_864 - remaining,
                    ..LexicalWork::default()
                };
                super::super::text::extract_selected_text_tokens(
                    "source.txt",
                    "p-1 ",
                    &options,
                    &[],
                    &mut state,
                    &mut work,
                );
                assert!(work.exhausted);
                assert!(state.candidates.is_empty());
                assert_eq!(
                    state.selected.as_ref().map(|selected| selected.admission_attempts),
                    Some(0)
                );
                state.work = work;
                assert_incomplete(state);
            }
        }
    }

    #[test]
    fn lexical_helpers_propagate_shared_fuel_exhaustion() {
        let mut state = selected_state();
        state.work.steps = 67_108_864 - 32;
        scan_file_source("nested.ts", "\"p-1\"", &SourceScannerOptions::default(), &mut state);
        assert!(state.work.exhausted);
        assert_eq!(state.work.depth, 0);
        assert!(state.candidates.is_empty());
        assert_incomplete(state);
    }

    #[test]
    fn recursive_helpers_accept_depth_64_and_reject_the_65th_call() {
        let mut state = selected_state();
        state.work.depth = 63;
        scan_file_source("plain.ts", "\"p-1\"", &SourceScannerOptions::default(), &mut state);
        assert!(!state.work.exhausted);
        assert_eq!(state.work.depth, 63);
        assert!(!state.stopped());
        let mut state = selected_state();
        state.work.depth = 63;
        state.files.push(SourceFile::new("nested.ts".to_owned(), 12, 1));
        scan_file_source("nested.ts", "`p-${value}`", &SourceScannerOptions::default(), &mut state);
        assert!(state.work.exhausted);
        assert_eq!(state.work.depth, 63);
        assert_incomplete(state);
    }

    #[test]
    fn unquoted_attribute_resource_exhaustion_is_not_an_ordinary_malformed_case() {
        let mut state = selected_state();
        state.work.depth = 63;
        scan_file_source(
            "nested.tsx",
            "<Text className={{child: \"p-1\"}}>",
            &SourceScannerOptions::default(),
            &mut state,
        );
        assert!(state.work.exhausted);
        let result = state.finish_checked();
        assert!(result.as_ref().is_ok_and(|scan| {
            !scan.selected_complete()
                && scan
                    .diagnostics()
                    .iter()
                    .any(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::ScanLimitExceeded)
                && !scan
                    .diagnostics()
                    .iter()
                    .any(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::IncompleteString)
        }));
    }

    #[test]
    fn aggregate_source_bytes_are_scan_wide_and_fail_one_over() {
        let mut state = selected_state();
        assert!(state.source_bytes(16_777_215));
        assert!(state.source_bytes(1));
        assert!(!state.stopped());
        assert_eq!(state.selected.as_ref().map(|selected| selected.source_bytes), Some(16_777_216));
        assert!(!state.source_bytes(1));
        assert_eq!(state.selected.as_ref().map(|selected| selected.source_bytes), Some(16_777_216));
        assert_incomplete(state);
    }

    #[test]
    fn aggregate_entries_accept_the_last_entry_and_stop_before_the_next() {
        let mut state = selected_state();
        if let Some(selected) = state.selected.as_mut() {
            selected.visited_entries = 65_535;
        }
        assert!(state.visited_entry());
        assert!(!state.stopped());
        assert_eq!(state.selected.as_ref().map(|selected| selected.visited_entries), Some(65_536));
        assert!(!state.visited_entry());
        assert_eq!(state.selected.as_ref().map(|selected| selected.visited_entries), Some(65_536));
        assert_incomplete(state);
    }

    #[test]
    fn admission_attempts_are_not_reset_between_files() {
        let mut state = selected_state();
        if let Some(selected) = state.selected.as_mut() {
            selected.admission_attempts = 1_048_575;
        }
        scan_file_source("first.ts", "\"p-1\"", &SourceScannerOptions::default(), &mut state);
        assert!(!state.stopped());
        assert_eq!(state.candidates.len(), 1);
        assert_eq!(
            state.selected.as_ref().map(|selected| selected.admission_attempts),
            Some(1_048_576)
        );
        scan_file_source("second.ts", "\"p-1\"", &SourceScannerOptions::default(), &mut state);
        assert_eq!(state.candidates.len(), 1);
        assert_eq!(
            state.selected.as_ref().map(|selected| selected.admission_attempts),
            Some(1_048_576)
        );
        assert_incomplete(state);
    }

    #[test]
    fn admission_bytes_accept_the_boundary_and_stop_before_one_more() {
        let mut state = selected_state();
        if let Some(selected) = state.selected.as_mut() {
            selected.admission_bytes = 67_108_863;
        }
        admit_byte(&mut state, "first.ts");
        assert!(!state.stopped());
        assert_eq!(state.candidates.len(), 1);
        assert_eq!(
            state.selected.as_ref().map(|selected| selected.admission_bytes),
            Some(67_108_864)
        );
        admit_byte(&mut state, "second.ts");
        assert_eq!(state.candidates.len(), 1);
        assert_eq!(
            state.selected.as_ref().map(|selected| selected.admission_bytes),
            Some(67_108_864)
        );
        assert_eq!(state.selected.as_ref().map(|selected| selected.admission_attempts), Some(1));
        assert_incomplete(state);
    }

    #[test]
    fn fatal_admission_context_preserves_classification_and_canonical_message()
    -> Result<(), &'static str> {
        for limit in [false, true] {
            let mut state = selected_state();
            state.selector = Some(Box::new(move |_| {
                Err(SourceScannerError::Admission {
                    limit,
                    message: "utility token exceeds its byte limit at bytes 0..129".to_owned(),
                })
            }));
            let source = "x".repeat(129);
            let span = ByteSpan::new(321, 450).ok_or("invalid test span")?;
            state.admit(
                "packages/ui/label.tsx",
                span,
                &source,
                SourceCandidateKind::String,
                &SourceScannerOptions::default(),
            );
            assert!(state.stopped());
            assert!(state.candidates.is_empty());
            assert!(matches!(
                state.finish_checked(),
                Err(SourceScannerError::Admission { limit: actual_limit, message })
                    if actual_limit == limit
                        && message == "utility token exceeds its byte limit at bytes 0..129 \
                            (source \"packages/ui/label.tsx\", candidate bytes 321..450)"
            ));
        }
        Ok(())
    }

    #[test]
    fn fatal_selector_errors_propagate_from_checked_finalization() {
        let mut state = selected_state();
        state.selector = Some(Box::new(|_| {
            Err(SourceScannerError::Admission {
                limit: true,
                message: "injected canonical limit".to_owned(),
            })
        }));
        admit_byte(&mut state, "source.ts");
        assert!(state.stopped());
        assert!(state.candidates.is_empty());
        assert!(matches!(
            state.finish_checked(),
            Err(SourceScannerError::Admission { limit: true, .. })
        ));
    }
    #[test]
    fn selected_quoted_arbitrary_slashes_remain_literal_content() {
        let mut state = selected_state();
        let source = r#"const value = "bg-[url('/a_b')]"; const late = "p-1";"#;
        scan_file_source("source.ts", source, &SourceScannerOptions::default(), &mut state);
        let result = state.finish_checked();
        assert!(result.as_ref().is_ok_and(|scan| {
            scan.selected_complete()
                && scan.candidates().iter().any(|candidate| {
                    candidate.source() == "bg-[url('/a_b')]"
                        && candidate.span().start() == source.find("bg-").unwrap_or(usize::MAX)
                })
        }));
    }

    #[test]
    fn nested_regex_mask_and_lookahead_share_exact_fuel_and_fail_one_over() {
        use super::super::lexical::SourceLanguage;
        use super::super::strings::scan_braced_expression;
        let source = "call(/;x/g)}";
        let mut baseline = LexicalWork { selected: true, ..LexicalWork::default() };
        let mut mask = vec![0; source.len()];
        assert_eq!(
            scan_braced_expression(
                source,
                0,
                SourceLanguage::JavaScript,
                1,
                &mut LexicalContext::new(&mut mask),
                &mut baseline
            ),
            Some(source.len())
        );
        let used = baseline.steps;
        assert!(used > 0);
        assert!(mask[5..10].iter().all(|byte| *byte == 1));
        for remaining in [used, used - 1] {
            let mut state = selected_state();
            state.work.steps = 67_108_864 - remaining;
            let mut mask = vec![0; source.len()];
            let end = scan_braced_expression(
                source,
                0,
                SourceLanguage::JavaScript,
                1,
                &mut LexicalContext::new(&mut mask),
                &mut state.work,
            );
            assert_eq!(state.work.depth, 0);
            if remaining == used {
                assert_eq!(end, Some(source.len()));
                assert!(!state.work.exhausted);
                assert_eq!(state.work.steps, 67_108_864);
                assert!(mask[5..10].iter().all(|byte| *byte == 1));
            } else {
                assert_eq!(end, None);
                assert!(state.work.exhausted);
                assert_incomplete(state);
            }
        }
    }

    #[test]
    fn regex_fuel_failure_wins_over_flags_mask_and_malformed_classification() {
        use super::super::strings::consume_regex_literal;
        // Two delimiter/body charges, one flag byte, and four exclusion bytes.
        for remaining in [15, 32, 33, 36, 37] {
            let mut state = selected_state();
            state.work.steps = 67_108_864 - remaining;
            let mut mask = [0; 4];
            assert_eq!(
                consume_regex_literal(
                    "/x/g",
                    0,
                    &mut LexicalContext::new(&mut mask),
                    &mut state.work
                ),
                4
            );
            assert!(state.work.incomplete_regex.is_none());
            if remaining == 37 {
                assert!(!state.work.exhausted);
                assert_eq!(state.work.steps, 67_108_864);
                assert_eq!(mask, [1; 4]);
            } else {
                assert!(state.work.exhausted);
                assert_eq!(mask, [0; 4]);
                assert_incomplete(state);
            }
        }
        let mut state = selected_state();
        state.work.steps = 67_108_864 - 15;
        consume_regex_literal("/x", 0, &mut LexicalContext::default(), &mut state.work);
        assert!(state.work.incomplete_regex.is_none());
        assert_incomplete(state);
    }
    fn context_prefix(prefix: &str, work: &mut LexicalWork) -> Option<bool> {
        use super::super::selected_js_context::{JsContext, Scope};
        let mut context = JsContext::new(Scope::default(), true);
        let mut cursor = 0;
        while cursor < prefix.len() && !work.exhausted {
            cursor = context
                .comment(prefix, cursor, work)
                .unwrap_or_else(|| context.token(prefix, cursor, work));
        }
        context.regex_start(prefix.len(), work)
    }

    #[test]
    fn token_context_comment_and_eof_fuel_accept_exact_and_reject_one_more() {
        for (prefix, expected) in [
            ("count++ /* note. */ ", false),
            ("count /* note.\u{2028} */ ++ ", true),
            ("count++ // note.\r\n", false),
        ] {
            let mut baseline = LexicalWork { selected: true, ..LexicalWork::default() };
            assert_eq!(context_prefix(prefix, &mut baseline), Some(expected));
            let used = baseline.steps;
            for remaining in [used, used - 1] {
                let mut state = selected_state();
                state.work.steps = 67_108_864 - remaining;
                let decision = context_prefix(prefix, &mut state.work);
                if remaining == used {
                    assert_eq!(decision, Some(expected));
                    assert_eq!(state.work.steps, 67_108_864);
                    assert!(!state.work.exhausted);
                } else {
                    assert_eq!(decision, None);
                    assert!(state.work.exhausted);
                    assert!(state.work.unresolved_regex.is_none());
                    assert_incomplete(state);
                }
            }
        }
    }
    #[test]
    fn incomplete_diagnostics_keep_exact_1024_retention_and_fail_one_over() {
        let mut state = selected_state();
        for _ in 0..1024 {
            state.diagnostic(SourceDiagnostic::new(
                Some("source.ts".to_owned()),
                ByteSpan::new(0, 1),
                SourceDiagnosticKind::IncompleteString,
            ));
        }
        assert!(!state.stopped());
        assert_eq!(state.diagnostics.values.len(), 1024);
        state.diagnostic(SourceDiagnostic::new(
            Some("source.ts".to_owned()),
            ByteSpan::new(0, 1),
            SourceDiagnosticKind::IncompleteString,
        ));
        assert!(state.stopped());
        assert_incomplete(state);
    }
}
