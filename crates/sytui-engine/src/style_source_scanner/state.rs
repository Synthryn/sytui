use super::{
    ByteSpan, SourceCandidate, SourceDiagnostic, SourceDiagnosticKind, SourceDynamicSlot,
    SourceFile, SourceScanResult, SourceScannerOptions,
};

pub(super) struct ScanState {
    pub(super) files: Vec<SourceFile>,
    pub(super) candidates: Vec<SourceCandidate>,
    pub(super) dynamic_slots: Vec<SourceDynamicSlot>,
    pub(super) dynamic_slot_bytes: usize,
    diagnostics: DiagnosticSink,
    pub(super) scanned_files: usize,
    stopped: bool,
}

impl ScanState {
    pub(super) fn new(max_diagnostics: usize) -> Self {
        Self {
            files: Vec::new(),
            candidates: Vec::new(),
            dynamic_slots: Vec::new(),
            dynamic_slot_bytes: 0,
            diagnostics: DiagnosticSink::new(max_diagnostics),
            scanned_files: 0,
            stopped: false,
        }
    }

    pub(super) fn diagnostic(&mut self, diagnostic: SourceDiagnostic) {
        if self.stopped {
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
        if self.dynamic_slots.len() >= options.max_dynamic_slots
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

    pub(super) fn finish(mut self) -> SourceScanResult {
        self.files.sort_by(|left, right| left.identity.cmp(&right.identity));
        self.candidates.sort_by(|left, right| {
            left.file.cmp(&right.file).then_with(|| left.span.cmp(&right.span))
        });
        self.dynamic_slots.sort_by(|left, right| {
            left.file.cmp(&right.file).then_with(|| left.span.cmp(&right.span))
        });
        let mut diagnostics = self.diagnostics.into_inner();
        diagnostics.sort_by(|left, right| {
            left.file
                .cmp(&right.file)
                .then_with(|| left.span.cmp(&right.span))
                .then_with(|| left.kind.cmp(&right.kind))
        });
        SourceScanResult::new(
            self.files,
            self.candidates,
            self.dynamic_slots,
            self.dynamic_slot_bytes,
            diagnostics,
        )
    }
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
