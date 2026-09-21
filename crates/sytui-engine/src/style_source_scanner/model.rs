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
}

impl SourceDiagnostic {
    pub(super) fn new(
        file: Option<String>,
        span: Option<ByteSpan>,
        kind: SourceDiagnosticKind,
    ) -> Self {
        Self { file, span, kind }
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

/// Deterministic scanner output.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceScanResult {
    pub(super) files: Vec<SourceFile>,
    pub(super) candidates: Vec<SourceCandidate>,
    pub(super) dynamic_slots: Vec<SourceDynamicSlot>,
    pub(super) dynamic_slot_bytes: usize,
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
        Self { files, candidates, dynamic_slots, dynamic_slot_bytes, diagnostics }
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

    /// Return bounded discovery diagnostics in deterministic order.
    pub fn diagnostics(&self) -> &[SourceDiagnostic] {
        &self.diagnostics
    }

    /// Return whether no candidate or diagnostic was produced.
    pub fn is_empty(&self) -> bool {
        self.candidates.is_empty() && self.dynamic_slots.is_empty() && self.diagnostics.is_empty()
    }

    /// Return the stable identity of the bounded scanner result.
    pub fn input_identity(&self) -> u64 {
        let mut digest = SOURCE_SCAN_HASH_OFFSET;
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
    /// The requested root is not an existing regular file or directory.
    InvalidRoot(PathBuf),
    /// A filesystem operation failed before a file could be scanned.
    Io { path: PathBuf, source: io::Error },
}

impl fmt::Display for SourceScannerError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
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
            Self::InvalidRoot(_) => None,
            Self::Io { source, .. } => Some(source),
        }
    }
}
