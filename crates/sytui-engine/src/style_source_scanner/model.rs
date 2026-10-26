use std::{fmt, io, path::PathBuf};

use crate::style_utility::{ParsedUtilityList, UtilityParseError, tokenize_utility_list};

use super::{ByteSpan, SOURCE_SCAN_HASH_OFFSET, update_scan_digest};

/// Stable diagnostic category emitted while scanning source.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum SourceDiagnosticKind {
    /// The source file exceeded the configured byte bound.
    FileTooLarge,
    /// The file could not be decoded as UTF-8.
    InvalidUtf8,
    /// The configured candidate bound was reached.
    TooManyCandidates,
    /// One complete candidate exceeded the configured token bound.
    TokenTooLong,
    /// A quote or raw string delimiter was not closed.
    IncompleteString,
    /// A candidate uses interpolation or concatenation and is not static.
    ConstructedFragment,
    /// A configured source or ignore glob is empty.
    EmptyGlob,
    /// The requested scan root is not a directory or file.
    InvalidRoot,
    /// A configured or traversal resource bound stopped the scan.
    ScanLimitExceeded,
}

impl SourceDiagnosticKind {
    /// Compatibility alias for callers that call constructed values dynamic.
    #[expect(
        non_upper_case_globals,
        reason = "Compatibility alias preserves the dynamic naming used by callers."
    )]
    pub const DynamicFragment: Self = Self::ConstructedFragment;

    /// Return the stable human-readable diagnostic text.
    pub const fn message(self) -> &'static str {
        match self {
            Self::FileTooLarge => "source file exceeds its byte limit",
            Self::InvalidUtf8 => "source file is not valid UTF-8",
            Self::TooManyCandidates => "source candidate count exceeds its limit",
            Self::TokenTooLong => "source candidate exceeds its byte limit",
            Self::IncompleteString => "source string is incomplete",
            Self::ConstructedFragment => {
                "constructed style fragment is not statically discoverable; use complete class names or safelist the values"
            }
            Self::EmptyGlob => "source glob must not be empty",
            Self::InvalidRoot => "source scan root must be an existing file or directory",
            Self::ScanLimitExceeded => "source scan exceeds its resource limit",
        }
    }

    /// Return the stable remediation for a diagnostic, when one exists.
    pub const fn remedy(self) -> Option<&'static str> {
        match self {
            Self::ConstructedFragment => {
                Some("use complete class names or add the dynamic values to the safelist")
            }
            Self::FileTooLarge
            | Self::InvalidUtf8
            | Self::TooManyCandidates
            | Self::TokenTooLong
            | Self::IncompleteString
            | Self::EmptyGlob
            | Self::InvalidRoot
            | Self::ScanLimitExceeded => None,
        }
    }
}

/// A bounded source diagnostic with an optional file and UTF-8 byte span.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceDiagnostic {
    pub(super) file: Option<String>,
    pub(super) span: Option<ByteSpan>,
    pub(super) kind: SourceDiagnosticKind,
    pub(super) proof: Option<(&'static str, &'static str, ByteSpan)>,
}

impl SourceDiagnostic {
    pub(super) fn new(
        file: Option<String>,
        span: Option<ByteSpan>,
        kind: SourceDiagnosticKind,
    ) -> Self {
        Self { file, span, kind, proof: None }
    }

    /// Whether this diagnostic prevents complete selected discovery.
    pub const fn prevents_completion(&self) -> bool {
        !matches!(self.kind, SourceDiagnosticKind::ConstructedFragment) && self.proof.is_none()
    }

    /// Canonical non-style evidence for an informational length diagnostic.
    pub fn rejection_proof(&self) -> Option<(&str, &str, ByteSpan)> {
        self.proof
    }

    /// Return the normalized source identity when the diagnostic is file-local.
    pub fn file(&self) -> Option<&str> {
        self.file.as_deref()
    }

    /// Return the offending UTF-8 byte span when one exists.
    pub const fn span(&self) -> Option<ByteSpan> {
        self.span
    }

    /// Return the stable diagnostic category.
    pub const fn kind(&self) -> SourceDiagnosticKind {
        self.kind
    }

    /// Return the stable human-readable diagnostic text.
    pub const fn message(&self) -> &'static str {
        self.kind.message()
    }

    /// Return a deterministic remediation for the diagnostic, when one
    /// applies.
    pub const fn remedy(&self) -> Option<&'static str> {
        self.kind.remedy()
    }
}

impl fmt::Display for SourceDiagnostic {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match (self.file(), self.span) {
            (Some(file), Some(span)) => {
                write!(
                    formatter,
                    "{} at {file} bytes {}..{}",
                    self.message(),
                    span.start(),
                    span.end()
                )
            }
            (Some(file), None) => write!(formatter, "{} at {file}", self.message()),
            (None, Some(span)) => {
                write!(formatter, "{} at bytes {}..{}", self.message(), span.start(), span.end())
            }
            (None, None) => formatter.write_str(self.message()),
        }
    }
}

impl std::error::Error for SourceDiagnostic {}

/// Whether a candidate came from a quoted source value or a text file token.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum SourceCandidateKind {
    /// A complete quoted string or raw string literal.
    String,
    /// A token discovered in a plain-text source file.
    Text,
    /// A configured safelist entry rather than source text.
    Safelist,
}

/// One complete source candidate with file identity and a UTF-8 byte span.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceCandidate {
    pub(super) file: String,
    pub(super) span: ByteSpan,
    pub(super) source: String,
    pub(super) kind: SourceCandidateKind,
}

impl SourceCandidate {
    pub(super) fn new(file: &str, span: ByteSpan, source: &str, kind: SourceCandidateKind) -> Self {
        Self { file: file.to_owned(), span, source: source.to_owned(), kind }
    }

    /// Return the normalized source file identity.
    pub fn file(&self) -> &str {
        &self.file
    }

    /// Alias for [`Self::file`] used by provenance consumers.
    pub fn path(&self) -> &str {
        self.file()
    }

    /// Return the original UTF-8 byte span in the source file.
    pub const fn span(&self) -> ByteSpan {
        self.span
    }

    /// Return the exact source spelling without quote delimiters.
    pub fn source(&self) -> &str {
        &self.source
    }

    /// Alias for [`Self::source`] used by token-oriented consumers.
    pub fn raw(&self) -> &str {
        self.source()
    }

    /// Return whether this candidate came from a quoted literal or text.
    pub const fn kind(&self) -> SourceCandidateKind {
        self.kind
    }

    /// Tokenize this complete candidate with the existing bounded utility
    /// tokenizer.  The scanner itself never compiles a style.
    ///
    /// # Errors
    ///
    /// Returns the tokenizer's bounded lexical error when the extracted
    /// candidate is not a valid utility list.
    pub fn tokenize(&self) -> Result<ParsedUtilityList, UtilityParseError> {
        tokenize_utility_list(self.source())
    }
}

/// One selected informational constructed-fragment occurrence.
/// Fixed semantics come from `SourceDiagnosticKind::ConstructedFragment`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceConstructedFragment {
    pub(super) file: String,
    pub(super) span: ByteSpan,
}

impl SourceConstructedFragment {
    /// Return the normalized source file identity.
    pub fn file(&self) -> &str {
        &self.file
    }

    /// Return the original UTF-8 byte span.
    pub const fn span(&self) -> ByteSpan {
        self.span
    }
}

/// A dynamic expression discovered without evaluating host-language code.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceDynamicSlot {
    pub(super) file: String,
    pub(super) span: ByteSpan,
    pub(super) source: String,
}

impl SourceDynamicSlot {
    pub(super) fn new(file: &str, span: ByteSpan, source: &str) -> Self {
        Self { file: file.to_owned(), span, source: source.to_owned() }
    }

    /// Return the normalized source file identity.
    pub fn file(&self) -> &str {
        &self.file
    }

    /// Alias for [`Self::file`].
    pub fn path(&self) -> &str {
        self.file()
    }

    /// Return the source span of the expression, excluding delimiters.
    pub const fn span(&self) -> ByteSpan {
        self.span
    }

    /// Return the exact expression source without evaluating it.
    pub fn source(&self) -> &str {
        &self.source
    }

    /// Alias for [`Self::source`] using expression-oriented terminology.
    pub fn expression(&self) -> &str {
        self.source()
    }
}

/// A source file admitted by the configured globs.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceFile {
    pub(super) identity: String,
    pub(super) bytes: usize,
    pub(super) digest: u64,
}

impl SourceFile {
    pub(super) fn new(identity: String, bytes: usize, digest: u64) -> Self {
        Self { identity, bytes, digest }
    }

    /// Return the normalized relative source identity.
    pub fn identity(&self) -> &str {
        &self.identity
    }

    /// Alias for [`Self::identity`].
    pub fn path(&self) -> &str {
        self.identity()
    }

    /// Return the source file byte length.
    pub const fn bytes(&self) -> usize {
        self.bytes
    }

    /// Return the stable digest of the admitted source bytes.
    pub const fn digest(&self) -> u64 {
        self.digest
    }
}

static ORDINARY_REJECTION_CATEGORIES: [(&str, &str); 20] = [
    ("tokenizer", "ControlCharacter"),
    ("tokenizer", "DanglingEscape"),
    ("tokenizer", "EmptyArbitraryValue"),
    ("tokenizer", "EmptyUtility"),
    ("tokenizer", "EmptyVariant"),
    ("tokenizer", "ImportantMarkerUnsupported"),
    ("tokenizer", "InvalidCharacter"),
    ("tokenizer", "MultipleTokens"),
    ("tokenizer", "NonAsciiIdentifier"),
    ("tokenizer", "UnclosedDelimiter"),
    ("tokenizer", "UnmatchedClosingDelimiter"),
    ("value", "SYTUI_STYLE_AMBIGUOUS_VALUE"),
    ("value", "SYTUI_STYLE_CONTEXT_ONLY_PROPERTY"),
    ("value", "SYTUI_STYLE_INVALID_VALUE"),
    ("value", "SYTUI_STYLE_INVALID_VARIABLE"),
    ("value", "SYTUI_STYLE_INVALID_VARIANT"),
    ("value", "SYTUI_STYLE_UNKNOWN_PROPERTY"),
    ("value", "SYTUI_STYLE_UNKNOWN_UTILITY"),
    ("value", "SYTUI_STYLE_UNSUPPORTED_FUNCTION"),
    ("value", "SYTUI_STYLE_UNSUPPORTED_PROPERTY"),
];

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(super) struct SelectedScan {
    pub(super) semantic_identity: Vec<u8>,
    pub(super) implementation_identity: u64,
    pub(super) admission_attempts: usize,
    pub(super) admission_bytes: usize,
    pub(super) rejected: usize,
    pub(super) ordinary_rejections: [(usize, usize); 20],
    pub(super) visited_entries: usize,
    pub(super) source_bytes: usize,
    pub(super) rejected_files: Vec<(String, u64, usize, &'static str)>,
}

impl SelectedScan {
    pub(super) fn record_ordinary_rejection(
        &mut self,
        stage: &str,
        code: &str,
        overlong: bool,
    ) -> Result<(), SourceScannerError> {
        let Some(index) =
            ORDINARY_REJECTION_CATEGORIES.iter().position(|label| *label == (stage, code))
        else {
            return Err(SourceScannerError::Admission {
                limit: false,
                message: "canonical ordinary rejection category is unknown".to_owned(),
            });
        };
        let failure = || SourceScannerError::Admission {
            limit: true,
            message: "ordinary rejection accounting exceeds its limit".to_owned(),
        };
        let rejected = self
            .rejected
            .checked_add(1)
            .filter(|count| *count <= self.admission_attempts && *count <= 1_048_576)
            .ok_or_else(failure)?;
        let (count, overlong_count) = self.ordinary_rejections[index];
        let count = count.checked_add(1).filter(|count| *count <= rejected).ok_or_else(failure)?;
        let overlong_count = overlong_count
            .checked_add(usize::from(overlong))
            .filter(|overlong_count| *overlong_count <= count)
            .ok_or_else(failure)?;
        self.rejected = rejected;
        self.ordinary_rejections[index] = (count, overlong_count);
        Ok(())
    }

    fn ordinary_rejections(
        &self,
    ) -> impl Iterator<Item = (&'static str, &'static str, usize, usize)> + '_ {
        ORDINARY_REJECTION_CATEGORIES.iter().enumerate().filter_map(|(index, &(stage, code))| {
            let (count, overlong_count) = self.ordinary_rejections[index];
            (count > 0).then_some((stage, code, count, overlong_count))
        })
    }
}

/// Deterministic scanner output.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceScanResult {
    pub(super) selected: Option<SelectedScan>,
    pub(super) files: Vec<SourceFile>,
    pub(super) candidates: Vec<SourceCandidate>,
    pub(super) dynamic_slots: Vec<SourceDynamicSlot>,
    pub(super) dynamic_slot_bytes: usize,
    pub(super) constructed_fragments: Vec<SourceConstructedFragment>,
    pub(super) diagnostics: Vec<SourceDiagnostic>,
}

impl SourceScanResult {
    pub(super) fn new(
        files: Vec<SourceFile>,
        candidates: Vec<SourceCandidate>,
        dynamic_slots: Vec<SourceDynamicSlot>,
        dynamic_slot_bytes: usize,
        diagnostics: Vec<SourceDiagnostic>,
    ) -> Self {
        Self {
            files,
            candidates,
            dynamic_slots,
            dynamic_slot_bytes,
            constructed_fragments: Vec::new(),
            diagnostics,
            selected: None,
        }
    }

    /// Identity of the executing selected scanner implementation.
    pub fn selected_implementation_identity(&self) -> Option<u64> {
        self.selected.as_ref().map(|selected| selected.implementation_identity)
    }
    /// Selected semantic probes, absent for generic lexical scans.
    pub fn selected_admission_attempts(&self) -> Option<usize> {
        self.selected.as_ref().map(|selected| selected.admission_attempts)
    }
    /// Raw bytes charged to selected canonical admission.
    pub fn selected_admission_bytes(&self) -> Option<usize> {
        self.selected.as_ref().map(|selected| selected.admission_bytes)
    }
    /// Ordinary canonical non-style rejections.
    pub fn selected_rejections(&self) -> Option<usize> {
        self.selected.as_ref().map(|selected| selected.rejected)
    }
    /// Sorted, bounded ordinary rejection counts: stage, code, total, and overlong subset.
    pub fn selected_ordinary_rejections(
        &self,
    ) -> impl Iterator<Item = (&'static str, &'static str, usize, usize)> + '_ {
        self.selected.iter().flat_map(SelectedScan::ordinary_rejections)
    }
    /// Rejected file observations, never valid candidate provenance.
    pub fn rejected_files(&self) -> impl Iterator<Item = (&str, u64, usize, &str)> {
        self.selected
            .iter()
            .flat_map(|selected| selected.rejected_files.iter())
            .map(|(path, bytes, read, reason)| (path.as_str(), *bytes, *read, *reason))
    }
    /// Whether selected discovery visited its inventory without omitted input.
    pub fn selected_complete(&self) -> bool {
        self.selected.as_ref().is_some_and(|selected| selected.rejected_files.is_empty())
            && !self.diagnostics.iter().any(SourceDiagnostic::prevents_completion)
    }

    /// Return admitted files in normalized path order.
    pub fn files(&self) -> &[SourceFile] {
        &self.files
    }

    /// Return static candidates in file and byte order.
    pub fn candidates(&self) -> &[SourceCandidate] {
        &self.candidates
    }

    /// Return dynamic expressions retained as source slots. Values are never
    /// evaluated by the scanner.
    pub fn dynamic_slots(&self) -> &[SourceDynamicSlot] {
        &self.dynamic_slots
    }

    /// Alias for [`Self::dynamic_slots`].
    pub fn dynamic_values(&self) -> &[SourceDynamicSlot] {
        self.dynamic_slots()
    }

    /// Return the retained dynamic-expression count.
    pub fn dynamic_slot_count(&self) -> usize {
        self.dynamic_slots.len()
    }

    /// Return the retained dynamic-expression UTF-8 byte total.
    pub const fn dynamic_slot_bytes(&self) -> usize {
        self.dynamic_slot_bytes
    }

    /// Return every selected constructed-fragment occurrence, including duplicates.
    /// Generic scans leave this empty and retain their legacy diagnostics.
    /// This source-report trace is not retained by standalone style bundles.
    pub fn constructed_fragments(&self) -> &[SourceConstructedFragment] {
        &self.constructed_fragments
    }

    /// Return bounded discovery diagnostics in deterministic order.
    /// Selected reporting 0.3 excludes informational constructors; use
    /// `constructed_fragments` for those source-report events.
    pub fn diagnostics(&self) -> &[SourceDiagnostic] {
        &self.diagnostics
    }

    /// Return whether no candidate, dynamic slot, constructor trace, or diagnostic was produced.
    pub fn is_empty(&self) -> bool {
        self.candidates.is_empty()
            && self.dynamic_slots.is_empty()
            && self.constructed_fragments.is_empty()
            && self.diagnostics.is_empty()
    }

    /// Return the stable identity of the bounded scanner result.
    pub fn input_identity(&self) -> u64 {
        let mut digest = SOURCE_SCAN_HASH_OFFSET;
        if let Some(selected) = self.selected.as_ref() {
            digest = update_scan_digest(digest, b"sytui.style-source-scan\0");
            digest = update_scan_digest(digest, super::SELECTED_CONTRACT_REVISION.as_bytes());
            digest = update_scan_digest(digest, &[0]);
            digest = update_scan_digest(digest, super::SELECTED_CONTRACT_DIGEST.as_bytes());
            digest = update_scan_digest(digest, &[0]);
            digest = update_scan_digest(digest, &selected.semantic_identity);
            digest = update_scan_digest(digest, b"sdk-style-v1\0");
            digest = update_scan_digest(digest, &selected.implementation_identity.to_le_bytes());
            digest = update_scan_digest(digest, &selected.admission_attempts.to_le_bytes());
            digest = update_scan_digest(digest, &selected.admission_bytes.to_le_bytes());
            digest = update_scan_digest(digest, &selected.rejected.to_le_bytes());
            for (stage, code, count, overlong_count) in selected.ordinary_rejections() {
                digest = update_scan_digest(digest, stage.as_bytes());
                digest = update_scan_digest(digest, &[0]);
                digest = update_scan_digest(digest, code.as_bytes());
                digest = update_scan_digest(digest, &[0]);
                digest = update_scan_digest(digest, &count.to_le_bytes());
                digest = update_scan_digest(digest, &overlong_count.to_le_bytes());
                digest = update_scan_digest(digest, &[0xff]);
            }
        }
        if self.selected.is_some() {
            digest = update_scan_digest(digest, b"constructed-fragments\0");
            digest = update_scan_digest(
                digest,
                &(self.constructed_fragments.len() as u64).to_le_bytes(),
            );
            for fragment in &self.constructed_fragments {
                digest = update_scan_digest(digest, &(fragment.file.len() as u64).to_le_bytes());
                digest = update_scan_digest(digest, fragment.file.as_bytes());
                digest = update_scan_digest(digest, &(fragment.span.start() as u64).to_le_bytes());
                digest = update_scan_digest(digest, &(fragment.span.end() as u64).to_le_bytes());
            }
        }
        for file in &self.files {
            digest = update_scan_digest(digest, file.identity.as_bytes());
            digest = update_scan_digest(digest, &[0]);
            digest = update_scan_digest(digest, &file.bytes.to_le_bytes());
            digest = update_scan_digest(digest, &file.digest.to_le_bytes());
            digest = update_scan_digest(digest, &[0xff]);
        }
        for candidate in &self.candidates {
            digest = update_scan_digest(digest, candidate.file.as_bytes());
            digest = update_scan_digest(digest, &[0]);
            digest = update_scan_digest(digest, candidate.source.as_bytes());
            digest = update_scan_digest(digest, &candidate.span.start().to_le_bytes());
            digest = update_scan_digest(digest, &candidate.span.end().to_le_bytes());
            digest = update_scan_digest(
                digest,
                &[match candidate.kind {
                    SourceCandidateKind::String => 0,
                    SourceCandidateKind::Text => 1,
                    SourceCandidateKind::Safelist => 2,
                }],
            );
            digest = update_scan_digest(digest, &[0xfe]);
        }
        if digest == 0 { 1 } else { digest }
    }
}

/// Compatibility spelling for scanner results.
pub type SourceScan = SourceScanResult;

/// Fatal scan setup or filesystem failure.
#[derive(Debug)]
pub enum SourceScannerError {
    /// Canonical selected admission failed; this is never ordinary non-style.
    Admission { limit: bool, message: String },
    /// The requested root is not an existing regular file or directory.
    InvalidRoot(PathBuf),
    /// A filesystem operation failed before a file could be scanned.
    Io { path: PathBuf, source: io::Error },
}

impl fmt::Display for SourceScannerError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Admission { message, .. } => formatter.write_str(message),
            Self::InvalidRoot(path) => write!(
                formatter,
                "{}: {}",
                SourceDiagnosticKind::InvalidRoot.message(),
                path.display()
            ),
            Self::Io { path, source } => {
                write!(formatter, "could not scan {}: {source}", path.display())
            }
        }
    }
}

impl std::error::Error for SourceScannerError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::InvalidRoot(_) | Self::Admission { .. } => None,
            Self::Io { source, .. } => Some(source),
        }
    }
}

#[cfg(test)]
mod reporting_tests {
    use super::*;

    #[test]
    fn ordinary_counter_categories_and_arithmetic_fail_closed_without_partial_updates() {
        for (stage, code) in [
            ("tokenizer", "TokenTooLong"),
            ("tokenizer", "TooManyTokens"),
            ("value", "SYTUI_STYLE_LIMIT_EXCEEDED"),
            ("program", "InvalidProgram"),
            ("unknown", "unknown"),
        ] {
            let mut selected = SelectedScan { admission_attempts: 1, ..SelectedScan::default() };
            let before = selected.clone();
            assert!(selected.record_ordinary_rejection(stage, code, true).is_err());
            assert_eq!(selected, before);
        }
        let mut selected = SelectedScan {
            admission_attempts: 1_048_576,
            rejected: 1_048_575,
            ..SelectedScan::default()
        };
        selected.ordinary_rejections[0] = (1_048_575, 1_048_575);
        assert!(selected.record_ordinary_rejection("tokenizer", "ControlCharacter", true).is_ok());
        assert_eq!(selected.ordinary_rejections[0], (1_048_576, 1_048_576));
        let before = selected.clone();
        assert!(matches!(
            selected.record_ordinary_rejection("tokenizer", "ControlCharacter", true),
            Err(SourceScannerError::Admission { limit: true, .. })
        ));
        assert_eq!(selected, before);
        for counters in [(usize::MAX, 0), (0, usize::MAX)] {
            let mut selected = SelectedScan { admission_attempts: 1, ..SelectedScan::default() };
            selected.ordinary_rejections[0] = counters;
            let before = selected.clone();
            assert!(
                selected.record_ordinary_rejection("tokenizer", "ControlCharacter", true).is_err()
            );
            assert_eq!(selected, before);
        }
    }

    fn selected_scan(selected: SelectedScan) -> SourceScanResult {
        SourceScanResult {
            selected: Some(selected),
            files: Vec::new(),
            candidates: Vec::new(),
            dynamic_slots: Vec::new(),
            dynamic_slot_bytes: 0,
            constructed_fragments: Vec::new(),
            diagnostics: Vec::new(),
        }
    }

    #[test]
    fn library_selected_identity_binds_reporting_revision_counts_and_implementation() {
        let selected = SelectedScan {
            admission_attempts: 1,
            admission_bytes: 200,
            implementation_identity: 7,
            ..SelectedScan::default()
        };
        let mut first = selected.clone();
        assert!(first.record_ordinary_rejection("tokenizer", "ControlCharacter", false).is_ok());
        let mut second = selected;
        assert!(second.record_ordinary_rejection("tokenizer", "ControlCharacter", true).is_ok());
        let first = selected_scan(first);
        let second = selected_scan(second);
        assert_eq!(first.files(), second.files());
        assert_eq!(first.candidates(), second.candidates());
        assert_ne!(first.input_identity(), second.input_identity());
        let mut changed_implementation = first.clone();
        if let Some(selected) = changed_implementation.selected.as_mut() {
            selected.implementation_identity = 8;
        }
        assert_ne!(first.input_identity(), changed_implementation.input_identity());
        let empty = selected_scan(SelectedScan::default());
        let legacy = update_scan_digest(
            update_scan_digest(SOURCE_SCAN_HASH_OFFSET, b"sdk-style-v1\0"),
            b"7ed482dd93e4026b4a7c90a5eaeb8ec21e0a6f783dae0e1f09a501a5ce760219",
        );
        assert_ne!(empty.input_identity(), legacy);
        assert!(ORDINARY_REJECTION_CATEGORIES.windows(2).all(|rows| rows[0] < rows[1]));
    }
}
