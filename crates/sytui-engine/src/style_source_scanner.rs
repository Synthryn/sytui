//! Bounded, language-agnostic discovery of complete style source strings.
//!
//! The scanner intentionally does not parse a host language or compile a
//! utility.  It finds complete quoted values (and plain-text tokens in text
//! files), retains their UTF-8 byte spans, and leaves utility admission to the
//! existing [`crate::style_utility`] tokenizer.

use std::{
    collections::BTreeSet,
    fmt, fs,
    io::{self, Read},
    path::{Path, PathBuf},
};

use crate::style_utility::{ByteSpan, ParsedUtilityList, UtilityParseError, tokenize_utility_list};

/// Source globs used when no explicit set is supplied.
pub const DEFAULT_SOURCE_GLOBS: &[&str] = &[
    "**/*.ts",
    "**/*.tsx",
    "**/*.js",
    "**/*.jsx",
    "**/*.mjs",
    "**/*.cjs",
    "**/*.py",
    "**/*.go",
    "**/*.rs",
    "**/*.html",
    "**/*.md",
    "**/*.text",
    "**/*.txt",
];

/// Default ignored paths.  Explicit ignore globs are applied in addition to
/// these rules and always win over a source glob.
pub const DEFAULT_IGNORE_GLOBS: &[&str] = &[
    "**/.git/**",
    "**/.cache/**",
    "**/.venv/**",
    "**/__pycache__/**",
    "**/build/**",
    "**/coverage/**",
    "**/dist/**",
    "**/generated/**",
    "**/node_modules/**",
    "**/out/**",
    "**/target/**",
    "**/vendor/**",
    "**/venv/**",
];

/// Maximum bytes read from one source file by the default scanner.
pub const DEFAULT_MAX_FILE_BYTES: usize = 1_048_576;
/// Maximum static candidates retained by one scan.
pub const DEFAULT_MAX_CANDIDATES: usize = 16_384;
/// Maximum bytes retained by one extracted candidate.
pub const DEFAULT_MAX_TOKEN_BYTES: usize = 128;
/// Maximum dynamic expressions retained by one scan.
pub const DEFAULT_MAX_DYNAMIC_SLOTS: usize = 16_384;
/// Maximum UTF-8 bytes retained by all dynamic expressions in one scan.
pub const DEFAULT_MAX_DYNAMIC_SLOT_BYTES: usize = 1_048_576;
/// Maximum source files retained by one scan.
pub const DEFAULT_MAX_FILES: usize = 16_384;
/// Maximum UTF-8 bytes retained in one normalized source path.
pub const DEFAULT_MAX_PATH_BYTES: usize = 4_096;
/// Maximum directory nesting visited by one scan.
pub const DEFAULT_MAX_DIRECTORY_DEPTH: usize = 64;
/// Maximum directory entries buffered while preserving deterministic order.
pub const DEFAULT_MAX_DIRECTORY_ENTRIES: usize = 4_096;
/// Maximum configured source and ignore globs accepted by one scan.
pub const DEFAULT_MAX_GLOBS: usize = 256;
/// Maximum UTF-8 bytes in one configured source or ignore glob.
pub const DEFAULT_MAX_GLOB_BYTES: usize = 512;
/// Maximum diagnostics retained by one scan.
pub const DEFAULT_MAX_DIAGNOSTICS: usize = 1_024;
/// Maximum brace expansions attempted for one glob.
const MAX_GLOB_EXPANSIONS: usize = 256;
const MAX_GLOB_MATCH_STATES: usize = 65_536;
/// Maximum nesting handled by interpolation and nested comments.
const MAX_LEXICAL_NESTING: usize = 64;
/// Maximum raw-string hash markers inspected before treating the opener as malformed.
const MAX_RAW_STRING_HASHES: usize = 256;
const ABSOLUTE_MAX_FILE_BYTES: usize = 64 * 1024 * 1024;
const ABSOLUTE_MAX_CANDIDATES: usize = 1_048_576;
const ABSOLUTE_MAX_TOKEN_BYTES: usize = 1 << 20;
const ABSOLUTE_MAX_DYNAMIC_SLOTS: usize = 1_048_576;
const ABSOLUTE_MAX_DYNAMIC_SLOT_BYTES: usize = 64 * 1024 * 1024;
const ABSOLUTE_MAX_FILES: usize = 1_048_576;
const ABSOLUTE_MAX_PATH_BYTES: usize = 1 << 20;
const ABSOLUTE_MAX_DIRECTORY_DEPTH: usize = 256;
const ABSOLUTE_MAX_DIRECTORY_ENTRIES: usize = 1_048_576;
const ABSOLUTE_MAX_GLOBS: usize = 4_096;
const ABSOLUTE_MAX_GLOB_BYTES: usize = 16 * 1024;
const ABSOLUTE_MAX_DIAGNOSTICS: usize = 1_048_576;
const SOURCE_SCAN_HASH_OFFSET: u64 = 14_695_981_039_346_656_037;
const SOURCE_SCAN_HASH_PRIME: u64 = 1_099_511_628_211;

/// Scanner configuration.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceScannerOptions {
    /// Relative source globs.  An empty list uses [`DEFAULT_SOURCE_GLOBS`].
    pub source_globs: Vec<String>,
    /// Additional relative ignore globs.  Ignore rules always win.
    pub ignore_globs: Vec<String>,
    /// Utility tokens to admit even when no source file contains them.
    pub safelist: Vec<String>,
    /// Utility token patterns to omit from source and safelist extraction.
    pub blocklist: Vec<String>,
    /// Maximum bytes accepted for one file.
    pub max_file_bytes: usize,
    /// Maximum candidates retained over the complete scan.
    pub max_candidates: usize,
    /// Maximum bytes accepted for one candidate token.
    pub max_token_bytes: usize,
    /// Maximum dynamic expressions retained over the complete scan.
    pub max_dynamic_slots: usize,
    /// Maximum UTF-8 bytes retained by dynamic expressions over the complete scan.
    pub max_dynamic_slot_bytes: usize,
    /// Maximum source files retained over the complete scan.
    pub max_files: usize,
    /// Maximum UTF-8 bytes retained in one normalized source path.
    pub max_path_bytes: usize,
    /// Maximum directory nesting visited by one scan.
    pub max_directory_depth: usize,
    /// Maximum entries buffered from one directory.
    pub max_directory_entries: usize,
    /// Maximum configured source and ignore globs accepted by one scan.
    pub max_globs: usize,
    /// Maximum UTF-8 bytes in one configured source or ignore glob.
    pub max_glob_bytes: usize,
    /// Maximum diagnostics retained over the complete scan.
    pub max_diagnostics: usize,
}

impl Default for SourceScannerOptions {
    fn default() -> Self {
        Self {
            source_globs: DEFAULT_SOURCE_GLOBS.iter().map(|glob| (*glob).to_owned()).collect(),
            ignore_globs: Vec::new(),
            safelist: Vec::new(),
            blocklist: Vec::new(),
            max_file_bytes: DEFAULT_MAX_FILE_BYTES,
            max_candidates: DEFAULT_MAX_CANDIDATES,
            max_token_bytes: DEFAULT_MAX_TOKEN_BYTES,
            max_dynamic_slots: DEFAULT_MAX_DYNAMIC_SLOTS,
            max_dynamic_slot_bytes: DEFAULT_MAX_DYNAMIC_SLOT_BYTES,
            max_files: DEFAULT_MAX_FILES,
            max_path_bytes: DEFAULT_MAX_PATH_BYTES,
            max_directory_depth: DEFAULT_MAX_DIRECTORY_DEPTH,
            max_directory_entries: DEFAULT_MAX_DIRECTORY_ENTRIES,
            max_globs: DEFAULT_MAX_GLOBS,
            max_glob_bytes: DEFAULT_MAX_GLOB_BYTES,
            max_diagnostics: DEFAULT_MAX_DIAGNOSTICS,
        }
    }
}

impl SourceScannerOptions {
    /// Construct the default bounded options.
    pub fn new() -> Self {
        Self::default()
    }

    /// Replace source globs using a builder-style call.
    #[must_use]
    pub fn with_source_globs<I, S>(mut self, globs: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.source_globs = globs.into_iter().map(Into::into).collect();
        self
    }

    /// Replace additional ignore globs using a builder-style call.
    #[must_use]
    pub fn with_ignore_globs<I, S>(mut self, globs: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.ignore_globs = globs.into_iter().map(Into::into).collect();
        self
    }

    /// Replace explicit safelist entries. Entries may contain a complete
    /// class list or bounded brace alternatives such as `text-{red,blue}-500`.
    #[must_use]
    pub fn with_safelist<I, S>(mut self, entries: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.safelist = entries.into_iter().map(Into::into).collect();
        self
    }

    /// Alias for callers that name safelist values as patterns.
    #[must_use]
    pub fn with_safelist_patterns<I, S>(self, entries: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.with_safelist(entries)
    }

    /// Replace explicit blocklist patterns. Glob `*`, `?`, and brace
    /// alternatives use the same bounded matcher as source paths.
    #[must_use]
    pub fn with_blocklist<I, S>(mut self, entries: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.blocklist = entries.into_iter().map(Into::into).collect();
        self
    }

    /// Alias for callers that name blocklist values as patterns.
    #[must_use]
    pub fn with_blocklist_patterns<I, S>(self, entries: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.with_blocklist(entries)
    }

    /// Alias for callers that describe configured files as source paths.
    #[must_use]
    pub fn with_source_paths<I, S>(self, paths: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.with_source_globs(paths)
    }

    /// Set the file, candidate, and token limits.
    #[must_use]
    pub fn with_limits(
        mut self,
        max_file_bytes: usize,
        max_candidates: usize,
        max_token_bytes: usize,
    ) -> Self {
        self.max_file_bytes = max_file_bytes;
        self.max_candidates = max_candidates;
        self.max_token_bytes = max_token_bytes;
        self
    }

    /// Set explicit dynamic-expression retention bounds.
    #[must_use]
    pub fn with_dynamic_limits(mut self, max_slots: usize, max_bytes: usize) -> Self {
        self.max_dynamic_slots = max_slots;
        self.max_dynamic_slot_bytes = max_bytes;
        self
    }
}

/// Compatibility spelling for callers that use a configuration name.
pub type SourceScannerConfig = SourceScannerOptions;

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
    file: Option<String>,
    span: Option<ByteSpan>,
    kind: SourceDiagnosticKind,
}

impl SourceDiagnostic {
    fn new(file: Option<String>, span: Option<ByteSpan>, kind: SourceDiagnosticKind) -> Self {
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
    file: String,
    span: ByteSpan,
    source: String,
    kind: SourceCandidateKind,
}

impl SourceCandidate {
    fn new(file: &str, span: ByteSpan, source: &str, kind: SourceCandidateKind) -> Self {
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
    file: String,
    span: ByteSpan,
    source: String,
}

impl SourceDynamicSlot {
    fn new(file: &str, span: ByteSpan, source: &str) -> Self {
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
    identity: String,
    bytes: usize,
    digest: u64,
}

impl SourceFile {
    fn new(identity: String, bytes: usize, digest: u64) -> Self {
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
    files: Vec<SourceFile>,
    candidates: Vec<SourceCandidate>,
    dynamic_slots: Vec<SourceDynamicSlot>,
    dynamic_slot_bytes: usize,
    diagnostics: Vec<SourceDiagnostic>,
}

impl SourceScanResult {
    fn new(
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

/// Bounded source scanner.  Construct one per scan configuration and reuse it
/// for deterministic scans of different roots.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceScanner {
    options: SourceScannerOptions,
}

impl Default for SourceScanner {
    fn default() -> Self {
        Self::new(SourceScannerOptions::default())
    }
}

impl SourceScanner {
    /// Construct a scanner from bounded options.
    pub fn new(options: SourceScannerOptions) -> Self {
        Self { options }
    }

    /// Return the scanner options.
    pub const fn options(&self) -> &SourceScannerOptions {
        &self.options
    }

    /// Scan one directory or regular file.
    ///
    /// Files are selected by source globs, default generated/vendor rules,
    /// and explicit ignore globs.  Ignore rules always win.
    ///
    /// # Errors
    ///
    /// Returns an error when the root is missing or a required filesystem
    /// operation fails.
    pub fn scan(&self, root: impl AsRef<Path>) -> Result<SourceScanResult, SourceScannerError> {
        let root = root.as_ref();
        let metadata = fs::symlink_metadata(root)
            .map_err(|source| SourceScannerError::Io { path: root.to_owned(), source })?;
        if !metadata.is_file() && !metadata.is_dir() {
            return Err(SourceScannerError::InvalidRoot(root.to_owned()));
        }

        let root_canonical = fs::canonicalize(root)
            .map_err(|source| SourceScannerError::Io { path: root.to_owned(), source })?;
        let mut state = ScanState::new(self.options.max_diagnostics);
        if validate_scan_limits(&self.options) || validate_glob_limits(&self.options) {
            state.scan_limit();
            return Ok(state.finish());
        }
        for glob in self.options.source_globs.iter().chain(self.options.ignore_globs.iter()) {
            if !glob.trim().is_empty() {
                continue;
            }
            state.diagnostic(SourceDiagnostic::new(None, None, SourceDiagnosticKind::EmptyGlob));
            if state.stopped() {
                return Ok(state.finish());
            }
        }

        if metadata.is_file() {
            let Some(identity) = root.file_name().and_then(|name| name.to_str()) else {
                return Ok(state.finish());
            };
            if identity.len() > self.options.max_path_bytes {
                state.scan_limit();
            } else if self.admits_path(identity) {
                scan_file_path(root, &root_canonical, true, identity, &self.options, &mut state)?;
            }
        } else {
            collect_files(root, &root_canonical, root, &self.options, &mut state, 0)?;
        }
        append_safelist(&self.options, &mut state);

        Ok(state.finish())
    }

    /// Alias for [`Self::scan`] emphasizing directory-oriented callers.
    ///
    /// # Errors
    ///
    /// Returns the same filesystem errors as [`Self::scan`].
    pub fn scan_root(
        &self,
        root: impl AsRef<Path>,
    ) -> Result<SourceScanResult, SourceScannerError> {
        self.scan(root)
    }

    fn admits_path(&self, identity: &str) -> bool {
        if is_default_ignored(identity) || matches_any(self.options.ignore_globs.iter(), identity) {
            return false;
        }
        if self.options.source_globs.is_empty() {
            matches_any(DEFAULT_SOURCE_GLOBS.iter().copied(), identity)
        } else {
            matches_any(self.options.source_globs.iter(), identity)
        }
    }
}

struct ScanState {
    files: Vec<SourceFile>,
    candidates: Vec<SourceCandidate>,
    dynamic_slots: Vec<SourceDynamicSlot>,
    dynamic_slot_bytes: usize,
    diagnostics: DiagnosticSink,
    scanned_files: usize,
    stopped: bool,
}

impl ScanState {
    fn new(max_diagnostics: usize) -> Self {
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

    fn diagnostic(&mut self, diagnostic: SourceDiagnostic) {
        if self.stopped {
            return;
        }
        if !self.diagnostics.push(diagnostic) {
            self.stopped = true;
        }
    }

    fn scan_limit(&mut self) {
        if self.stopped {
            return;
        }
        self.diagnostics.push_limit();
        self.stopped = true;
    }

    fn stop_with(&mut self, diagnostic: SourceDiagnostic) {
        if self.stopped {
            return;
        }
        self.diagnostics.push_limit_or(diagnostic);
        self.stopped = true;
    }

    fn dynamic_slot(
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

    const fn stopped(&self) -> bool {
        self.stopped
    }

    fn finish(mut self) -> SourceScanResult {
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

fn scan_file_path(
    path: &Path,
    root: &Path,
    root_is_file: bool,
    identity: &str,
    options: &SourceScannerOptions,
    state: &mut ScanState,
) -> Result<(), SourceScannerError> {
    if state.stopped() {
        return Ok(());
    }
    if state.scanned_files >= options.max_files {
        state.scan_limit();
        return Ok(());
    }
    let expected = fs::symlink_metadata(path)
        .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
    if !expected.is_file() || expected.file_type().is_symlink() {
        return Ok(());
    }
    state.scanned_files += 1;
    #[cfg(windows)]
    let (baseline, baseline_metadata) = {
        let baseline = open_file_nofollow(path)
            .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
        let metadata = baseline
            .metadata()
            .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
        validate_opened_path(root, path, root_is_file, &expected, &metadata, &baseline)
            .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
        (baseline, metadata)
    };
    let file = open_file_nofollow(path)
        .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
    let opened = file
        .metadata()
        .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
    #[cfg(windows)]
    validate_windows_pre_open_identity(&baseline_metadata, &baseline, &opened, &file)
        .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
    validate_opened_path(root, path, root_is_file, &expected, &opened, &file)
        .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
    let file_size = usize::try_from(opened.len()).unwrap_or(usize::MAX);
    if file_size > options.max_file_bytes {
        state.diagnostic(SourceDiagnostic::new(
            Some(identity.to_owned()),
            ByteSpan::new(0, file_size),
            SourceDiagnosticKind::FileTooLarge,
        ));
        return Ok(());
    }
    let bytes = read_file_bounded(&file, options.max_file_bytes)
        .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
    let current = fs::symlink_metadata(path)
        .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
    validate_opened_path(root, path, root_is_file, &current, &opened, &file)
        .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
    if bytes.len() > options.max_file_bytes {
        state.diagnostic(SourceDiagnostic::new(
            Some(identity.to_owned()),
            ByteSpan::new(0, bytes.len()),
            SourceDiagnosticKind::FileTooLarge,
        ));
        return Ok(());
    }
    let source = match std::str::from_utf8(&bytes) {
        Ok(source) => source,
        Err(error) => {
            let end = error
                .error_len()
                .and_then(|length| error.valid_up_to().checked_add(length))
                .unwrap_or(bytes.len());
            state.diagnostic(SourceDiagnostic::new(
                Some(identity.to_owned()),
                ByteSpan::new(error.valid_up_to(), end),
                SourceDiagnosticKind::InvalidUtf8,
            ));
            return Ok(());
        }
    };
    state.files.push(SourceFile::new(identity.to_owned(), bytes.len(), source_digest(&bytes)));
    scan_file_source(identity, source, options, state);
    Ok(())
}

fn read_file_bounded(file: &fs::File, max_file_bytes: usize) -> io::Result<Vec<u8>> {
    let read_limit = u64::try_from(max_file_bytes).unwrap_or(u64::MAX).saturating_add(1);
    let mut bytes = Vec::with_capacity(max_file_bytes.min(64 * 1024));
    file.take(read_limit).read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn collect_files(
    root: &Path,
    root_canonical: &Path,
    directory: &Path,
    options: &SourceScannerOptions,
    state: &mut ScanState,
    depth: usize,
) -> Result<(), SourceScannerError> {
    if state.stopped() {
        return Ok(());
    }
    let expected = fs::symlink_metadata(directory)
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
    if expected.file_type().is_symlink() || !expected.is_dir() {
        return Err(SourceScannerError::Io {
            path: directory.to_owned(),
            source: io::Error::other("source directory was replaced while scanning"),
        });
    }
    #[cfg(windows)]
    let (baseline, baseline_metadata) = {
        let baseline = open_directory_nofollow(directory)
            .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
        let metadata = baseline
            .metadata()
            .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
        validate_opened_path(root_canonical, directory, false, &expected, &metadata, &baseline)
            .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
        (baseline, metadata)
    };
    let handle = open_directory_nofollow(directory)
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
    let opened = handle
        .metadata()
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
    #[cfg(windows)]
    validate_windows_pre_open_identity(&baseline_metadata, &baseline, &opened, &handle)
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
    validate_opened_path(root_canonical, directory, false, &expected, &opened, &handle)
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;

    let mut entries = Vec::new();
    let iterator = read_directory(directory, &handle)
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
    for entry in iterator {
        if entries.len() >= options.max_directory_entries {
            state.scan_limit();
            return Ok(());
        }
        entries.push(
            entry
                .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?,
        );
    }
    let current = fs::symlink_metadata(directory)
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
    validate_opened_path(root_canonical, directory, false, &current, &opened, &handle)
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
    entries.sort_by_key(std::fs::DirEntry::file_name);
    for entry in entries {
        if state.stopped() {
            return Ok(());
        }
        let file_type = entry.file_type().map_err(|source| SourceScannerError::Io {
            path: directory.join(entry.file_name()),
            source,
        })?;
        if file_type.is_symlink() {
            continue;
        }
        let path = directory.join(entry.file_name());
        let relative = path
            .strip_prefix(root)
            .map_err(|_| SourceScannerError::InvalidRoot(root.to_owned()))?;
        let identity = match normalize_relative_path(relative, options.max_path_bytes) {
            Ok(Some(identity)) => identity,
            Ok(None) => continue,
            Err(()) => {
                state.scan_limit();
                return Ok(());
            }
        };
        if file_type.is_dir() {
            if is_default_ignored_directory(&identity)
                || matches_any(options.ignore_globs.iter(), &identity)
            {
                continue;
            }
            if depth >= options.max_directory_depth {
                state.scan_limit();
                return Ok(());
            }
            collect_files(root, root_canonical, &path, options, state, depth + 1)?;
        } else if file_type.is_file()
            && !is_default_ignored(&identity)
            && !matches_any(options.ignore_globs.iter(), &identity)
            && matches_source_globs(options, &identity)
        {
            scan_file_path(&path, root_canonical, false, &identity, options, state)?;
        }
    }
    Ok(())
}

fn matches_source_globs(options: &SourceScannerOptions, identity: &str) -> bool {
    if options.source_globs.is_empty() {
        matches_any(DEFAULT_SOURCE_GLOBS.iter().copied(), identity)
    } else {
        matches_any(options.source_globs.iter(), identity)
    }
}

fn validate_glob_limits(options: &SourceScannerOptions) -> bool {
    let mut count = 0_usize;
    for glob in options
        .source_globs
        .iter()
        .chain(options.ignore_globs.iter())
        .chain(options.safelist.iter())
        .chain(options.blocklist.iter())
    {
        count = count.saturating_add(1);
        if count > options.max_globs
            || glob.len() > options.max_glob_bytes
            || (glob.contains('{') && expand_braces_bounded(glob, 0).is_none())
        {
            return true;
        }
    }
    if options.source_globs.is_empty() {
        DEFAULT_SOURCE_GLOBS.iter().any(|glob| {
            count = count.saturating_add(1);
            count > options.max_globs
                || glob.len() > options.max_glob_bytes
                || (glob.contains('{') && expand_braces_bounded(glob, 0).is_none())
        })
    } else {
        false
    }
}

fn validate_scan_limits(options: &SourceScannerOptions) -> bool {
    options.max_file_bytes > ABSOLUTE_MAX_FILE_BYTES
        || options.max_candidates > ABSOLUTE_MAX_CANDIDATES
        || options.max_token_bytes > ABSOLUTE_MAX_TOKEN_BYTES
        || options.max_dynamic_slots > ABSOLUTE_MAX_DYNAMIC_SLOTS
        || options.max_dynamic_slot_bytes > ABSOLUTE_MAX_DYNAMIC_SLOT_BYTES
        || options.max_files > ABSOLUTE_MAX_FILES
        || options.max_path_bytes > ABSOLUTE_MAX_PATH_BYTES
        || options.max_directory_depth > ABSOLUTE_MAX_DIRECTORY_DEPTH
        || options.max_directory_entries > ABSOLUTE_MAX_DIRECTORY_ENTRIES
        || options.max_globs > ABSOLUTE_MAX_GLOBS
        || options.max_glob_bytes > ABSOLUTE_MAX_GLOB_BYTES
        || options.max_diagnostics > ABSOLUTE_MAX_DIAGNOSTICS
}

fn validate_opened_path(
    root: &Path,
    path: &Path,
    root_is_file: bool,
    expected: &fs::Metadata,
    opened: &fs::Metadata,
    opened_handle: &fs::File,
) -> io::Result<()> {
    #[cfg(windows)]
    let identity_matches = same_file_identity(path, expected, opened, opened_handle)?;
    #[cfg(not(windows))]
    let identity_matches = {
        let _ = opened_handle;
        same_file_identity(expected, opened)
    };
    if !identity_matches {
        return Err(io::Error::other("source path changed while scanning"));
    }
    let canonical = fs::canonicalize(path)?;
    if (root_is_file && canonical != root) || (!root_is_file && !canonical.starts_with(root)) {
        return Err(io::Error::other("source path escaped scan root"));
    }
    Ok(())
}

#[cfg(unix)]
fn open_file_nofollow(path: &Path) -> io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;

    fs::OpenOptions::new().read(true).custom_flags(unix_no_follow_flag()).open(path)
}

#[cfg(windows)]
fn open_file_nofollow(path: &Path) -> io::Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;

    fs::OpenOptions::new().read(true).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(path)
}

#[cfg(all(not(unix), not(windows)))]
fn open_file_nofollow(path: &Path) -> io::Result<fs::File> {
    fs::File::open(path)
}

#[cfg(unix)]
fn open_directory_nofollow(path: &Path) -> io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;

    fs::OpenOptions::new().read(true).custom_flags(unix_no_follow_flag()).open(path)
}

#[cfg(windows)]
fn open_directory_nofollow(path: &Path) -> io::Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    };

    fs::OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
}

#[cfg(all(not(unix), not(windows)))]
fn open_directory_nofollow(path: &Path) -> io::Result<fs::File> {
    fs::File::open(path)
}

fn read_directory(path: &Path, _handle: &fs::File) -> io::Result<fs::ReadDir> {
    fs::read_dir(path)
}

#[cfg(unix)]
const fn unix_no_follow_flag() -> i32 {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        0x20000
    }
    #[cfg(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "freebsd",
        target_os = "openbsd",
        target_os = "netbsd",
        target_os = "dragonfly"
    ))]
    {
        0x100
    }
    #[cfg(not(any(
        target_os = "linux",
        target_os = "android",
        target_os = "macos",
        target_os = "ios",
        target_os = "freebsd",
        target_os = "openbsd",
        target_os = "netbsd",
        target_os = "dragonfly"
    )))]
    {
        0
    }
}

#[cfg(unix)]
fn same_file_identity(left: &fs::Metadata, right: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;

    left.dev() == right.dev() && left.ino() == right.ino()
}

#[cfg(windows)]
fn same_file_identity(
    path: &Path,
    expected: &fs::Metadata,
    opened: &fs::Metadata,
    opened_handle: &fs::File,
) -> io::Result<bool> {
    if expected.file_type() != opened.file_type() || expected.file_type().is_symlink() {
        return Ok(false);
    }
    let current_handle =
        if opened.is_dir() { open_directory_nofollow(path)? } else { open_file_nofollow(path)? };
    Ok(windows_file_identity(opened_handle)? == windows_file_identity(&current_handle)?)
}

#[cfg(windows)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum WindowsFileIdentity {
    Extended { volume_serial_number: u64, file_id: [u8; 16] },
    Legacy { volume_serial_number: u32, file_index: u64 },
}

#[cfg(windows)]
fn validate_windows_pre_open_identity(
    baseline_metadata: &fs::Metadata,
    baseline: &fs::File,
    opened_metadata: &fs::Metadata,
    opened: &fs::File,
) -> io::Result<()> {
    if baseline_metadata.file_type() != opened_metadata.file_type()
        || windows_file_identity(baseline)? != windows_file_identity(opened)?
    {
        return Err(io::Error::other("source path changed while scanning"));
    }
    Ok(())
}

#[cfg(windows)]
fn windows_file_identity(file: &fs::File) -> io::Result<WindowsFileIdentity> {
    windows_file_identity_with_extended_query(file, windows_extended_file_identity)
}

#[cfg(windows)]
fn windows_file_identity_with_extended_query(
    file: &fs::File,
    query_extended: impl FnOnce(&fs::File) -> io::Result<WindowsFileIdentity>,
) -> io::Result<WindowsFileIdentity> {
    match query_extended(file) {
        Ok(identity) => Ok(identity),
        Err(error) if windows_extended_identity_is_unsupported(&error) => {
            windows_legacy_file_identity(file)
        }
        Err(error) => Err(error),
    }
}

#[cfg(windows)]
fn windows_extended_identity_is_unsupported(error: &io::Error) -> bool {
    use windows_sys::Win32::Foundation::{ERROR_INVALID_PARAMETER, ERROR_NOT_SUPPORTED};

    error
        .raw_os_error()
        .and_then(|code| u32::try_from(code).ok())
        .is_some_and(|code| matches!(code, ERROR_NOT_SUPPORTED | ERROR_INVALID_PARAMETER))
}

#[cfg(windows)]
#[expect(
    unsafe_code,
    reason = "GetFileInformationByHandleEx is the stable Windows file-identity boundary."
)]
fn windows_extended_file_identity(file: &fs::File) -> io::Result<WindowsFileIdentity> {
    use std::{mem::size_of, os::windows::io::AsRawHandle};
    use windows_sys::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{FILE_ID_INFO, FileIdInfo, GetFileInformationByHandleEx},
    };

    let mut information = FILE_ID_INFO::default();
    let information_size = u32::try_from(size_of::<FILE_ID_INFO>())
        .map_err(|_| io::Error::other("Windows file identity buffer exceeds its API limit"))?;
    // SAFETY: `file` owns a live handle for this call, and `information` is a
    // correctly sized, writable FILE_ID_INFO destination.
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle() as HANDLE,
            FileIdInfo,
            std::ptr::from_mut(&mut information).cast(),
            information_size,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }

    Ok(WindowsFileIdentity::Extended {
        volume_serial_number: information.VolumeSerialNumber,
        file_id: information.FileId.Identifier,
    })
}

#[cfg(windows)]
#[expect(
    unsafe_code,
    reason = "GetFileInformationByHandle is the compatibility Windows file-identity boundary."
)]
fn windows_legacy_file_identity(file: &fs::File) -> io::Result<WindowsFileIdentity> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle},
    };

    let mut information = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: `file` owns a live handle for this call, and `information` is a
    // correctly sized, writable BY_HANDLE_FILE_INFORMATION destination.
    if unsafe {
        GetFileInformationByHandle(
            file.as_raw_handle() as HANDLE,
            std::ptr::from_mut(&mut information),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }

    Ok(WindowsFileIdentity::Legacy {
        volume_serial_number: information.dwVolumeSerialNumber,
        file_index: windows_legacy_file_index(
            information.nFileIndexHigh,
            information.nFileIndexLow,
        ),
    })
}

#[cfg(windows)]
fn windows_legacy_file_index(high: u32, low: u32) -> u64 {
    (u64::from(high) << 32) | u64::from(low)
}

#[cfg(all(not(unix), not(windows)))]
fn same_file_identity(left: &fs::Metadata, right: &fs::Metadata) -> bool {
    left.file_type() == right.file_type() && left.len() == right.len()
}

fn scan_file_source(
    identity: &str,
    source: &str,
    options: &SourceScannerOptions,
    state: &mut ScanState,
) {
    let mut literals = Vec::new();
    if state.candidates.len() >= options.max_candidates {
        state.stop_with(SourceDiagnostic::new(
            Some(identity.to_owned()),
            None,
            SourceDiagnosticKind::TooManyCandidates,
        ));
        return;
    }
    let remaining = options.max_candidates.saturating_sub(state.candidates.len());
    extract_literals(identity, source, remaining, options, &mut literals, state);
    extract_dynamic_attribute_slots(identity, source, &literals, options, state);
    for candidate in &literals {
        for candidate in filter_blocklisted_candidate(candidate, &options.blocklist) {
            if state.candidates.len() >= options.max_candidates {
                return;
            }
            if candidate.source().is_empty() {
                continue;
            }
            if let Some(relative_span) =
                long_token_span(candidate.source(), options.max_token_bytes)
            {
                let span = ByteSpan::new(
                    candidate.span().start().saturating_add(relative_span.0),
                    candidate.span().start().saturating_add(relative_span.1),
                )
                .or(Some(candidate.span()));
                state.diagnostic(SourceDiagnostic::new(
                    Some(identity.to_owned()),
                    span,
                    SourceDiagnosticKind::TokenTooLong,
                ));
                continue;
            }
            state.candidates.push(candidate);
        }
    }
    if !state.stopped() && is_plain_text_path(identity) {
        extract_text_tokens(identity, source, options, &literals, state);
    }
}

fn filter_blocklisted_candidate(
    candidate: &SourceCandidate,
    blocklist: &[String],
) -> Vec<SourceCandidate> {
    if blocklist.is_empty() {
        return vec![candidate.clone()];
    }
    let tokens = split_token_spans(candidate.source());
    if tokens.len() <= 1 {
        return is_blocklisted(candidate.source(), blocklist)
            .then(Vec::new)
            .unwrap_or_else(|| vec![candidate.clone()]);
    }
    let mut filtered = Vec::new();
    for span in tokens {
        let token = &candidate.source()[span.as_range()];
        if is_blocklisted(token, blocklist) {
            continue;
        }
        let start = candidate.span().start().saturating_add(span.start());
        let Some(absolute) = ByteSpan::new(start, start.saturating_add(span.len())) else {
            continue;
        };
        filtered.push(SourceCandidate::new(candidate.file(), absolute, token, candidate.kind()));
    }
    filtered
}

fn append_safelist(options: &SourceScannerOptions, state: &mut ScanState) {
    const SAFELIST_FILE: &str = "<safelist>";
    if state.stopped() {
        return;
    }
    let mut seen = BTreeSet::new();
    for pattern in &options.safelist {
        let expanded = expand_braces_bounded(pattern, 0).unwrap_or_default();
        for source in expanded {
            for span in split_token_spans(&source) {
                let token = &source[span.as_range()];
                if token.is_empty()
                    || is_blocklisted(token, &options.blocklist)
                    || !seen.insert(token.to_owned())
                {
                    continue;
                }
                if token.len() > options.max_token_bytes {
                    state.diagnostic(SourceDiagnostic::new(
                        Some(SAFELIST_FILE.to_owned()),
                        Some(span),
                        SourceDiagnosticKind::TokenTooLong,
                    ));
                    continue;
                }
                if state.candidates.len() >= options.max_candidates {
                    state.stop_with(SourceDiagnostic::new(
                        Some(SAFELIST_FILE.to_owned()),
                        Some(span),
                        SourceDiagnosticKind::TooManyCandidates,
                    ));
                    return;
                }
                state.candidates.push(SourceCandidate::new(
                    SAFELIST_FILE,
                    span,
                    token,
                    SourceCandidateKind::Safelist,
                ));
            }
        }
    }
}

fn is_blocklisted(token: &str, blocklist: &[String]) -> bool {
    blocklist.iter().any(|pattern| glob_matches(pattern, token))
}

fn split_token_spans(source: &str) -> Vec<ByteSpan> {
    let mut spans = Vec::new();
    let mut cursor = 0;
    while cursor < source.len() {
        while cursor < source.len()
            && source[cursor..].chars().next().is_some_and(char::is_whitespace)
        {
            cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
        }
        let start = cursor;
        let mut depth = 0_u8;
        while cursor < source.len() {
            let character = source[cursor..].chars().next().unwrap_or('\0');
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
            } else if depth == 0 && character.is_whitespace() {
                break;
            }
            cursor += character.len_utf8();
        }
        if cursor > start {
            if let Some(span) = ByteSpan::new(start, cursor) {
                spans.push(span);
            }
        }
    }
    spans
}

fn long_token_span(source: &str, max_token_bytes: usize) -> Option<(usize, usize)> {
    let bytes = source.as_bytes();
    let mut start = 0;
    let mut cursor = 0;
    let mut depth = 0_u8;
    while cursor < bytes.len() {
        let Some(character) = source[cursor..].chars().next() else {
            break;
        };
        if character == '\\' {
            cursor += character.len_utf8();
            if cursor < bytes.len() {
                cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
            }
            continue;
        }
        if matches!(character, '[' | '(') {
            depth = depth.saturating_add(1);
        } else if matches!(character, ']' | ')') {
            depth = depth.saturating_sub(1);
        } else if character.is_whitespace() && depth == 0 {
            if cursor.saturating_sub(start) > max_token_bytes {
                return Some((start, cursor));
            }
            cursor += character.len_utf8();
            start = cursor;
            continue;
        }
        cursor += character.len_utf8();
    }
    (cursor.saturating_sub(start) > max_token_bytes).then_some((start, cursor))
}

fn is_plain_text_path(identity: &str) -> bool {
    matches!(
        identity.rsplit_once('.').map(|(_, extension)| extension.to_ascii_lowercase()),
        Some(extension)
            if matches!(
                extension.as_str(),
                "astro"
                    | "html"
                    | "htm"
                    | "js"
                    | "jsx"
                    | "md"
                    | "mdx"
                    | "mjs"
                    | "cjs"
                    | "svelte"
                    | "text"
                    | "ts"
                    | "tsx"
                    | "txt"
                    | "vue"
            )
    )
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum SourceLanguage {
    JavaScript,
    Python,
    Rust,
    Go,
    Other,
}

impl SourceLanguage {
    const fn has_line_comments(self) -> bool {
        matches!(self, Self::JavaScript | Self::Rust | Self::Go)
    }

    const fn has_block_comments(self) -> bool {
        self.has_line_comments()
    }

    const fn has_regex_literals(self) -> bool {
        matches!(self, Self::JavaScript)
    }

    const fn has_char_literals(self) -> bool {
        matches!(self, Self::Rust | Self::Go)
    }
}

fn source_language(identity: &str) -> SourceLanguage {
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

fn extract_literals(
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

fn record_template_slots(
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

fn extract_dynamic_attribute_slots(
    identity: &str,
    source: &str,
    literals: &[SourceCandidate],
    options: &SourceScannerOptions,
    state: &mut ScanState,
) {
    let bytes = source.as_bytes();
    let language = source_language(identity);
    let mut cursor = 0;
    while cursor < source.len() {
        if literals
            .iter()
            .any(|literal| literal.span().start() <= cursor && cursor < literal.span().end())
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

#[derive(Clone, Copy)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "Independent delimiter flags keep the lexical state compact."
)]
struct StringOpening {
    start: usize,
    content_start: usize,
    delimiter: u8,
    triple: bool,
    raw_hashes: usize,
    raw: bool,
    template: bool,
    formatted: bool,
}

#[derive(Clone, Copy)]
struct StringEnding {
    end: usize,
    content_end: usize,
    dynamic: bool,
}

fn string_opening(source: &str, cursor: usize, language: SourceLanguage) -> Option<StringOpening> {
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

fn inside_bracket_text(source: &str, cursor: usize) -> bool {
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

fn prefixed_string_opening(source: &str, cursor: usize) -> Option<StringOpening> {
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

fn scan_string(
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

fn scan_raw_string(source: &str, opening: StringOpening) -> Option<StringEnding> {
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

fn scan_template(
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

fn scan_braced_expression(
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

fn skip_comment(source: &str, cursor: usize, language: SourceLanguage) -> Option<usize> {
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

fn regex_can_start(source: &str, cursor: usize) -> bool {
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

fn skip_regex_literal(source: &str, cursor: usize) -> usize {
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

fn regex_has_closing_delimiter(source: &str, mut index: usize) -> bool {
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

fn skip_char_literal(source: &str, cursor: usize) -> usize {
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

fn skip_apostrophe(source: &str, cursor: usize, language: SourceLanguage) -> usize {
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

fn resync_after_incomplete(source: &str, start: usize) -> usize {
    source[start.saturating_add(1)..]
        .char_indices()
        .find(|(_, character)| matches!(character, '\n' | ';'))
        .map_or(source.len(), |(offset, character)| start + 1 + offset + character.len_utf8())
}

fn adjacent_plus(source: &str, start: usize, end: usize) -> bool {
    let before = source[..start].chars().rev().find(|character| !character.is_whitespace());
    let after = source[end..].chars().find(|character| !character.is_whitespace());
    before == Some('+') || after == Some('+')
}

fn constructed_call(source: &str, start: usize, end: usize) -> bool {
    let before = source[..start].trim_end();
    let after = source[end..].trim_start();
    ["format!(", "format_args!(", "concat!(", "sprintf(", "Sprintf(", "fmt.Sprintf("]
        .iter()
        .any(|prefix| before.ends_with(prefix))
        || after.starts_with(".format(")
}

#[expect(
    clippy::too_many_lines,
    reason = "One bounded pass keeps plain-text token spans deterministic."
)]
fn extract_text_tokens(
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

fn plain_token_has_source_boundaries(source: &str, start: usize, end: usize) -> bool {
    let before = source[..start].chars().next_back();
    let after = source[end..].chars().next();
    !matches!(before, Some('\'' | '"' | '`' | '{' | '}'))
        && !matches!(after, Some('\'' | '"' | '`' | '{' | '}'))
}

fn is_text_token_character(character: char) -> bool {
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

fn looks_like_plain_candidate(token: &str) -> bool {
    token.contains('-')
        || token.contains(':')
        || token.contains('[')
        || token.contains(']')
        || token.contains('(')
        || token.contains(')')
        || token.starts_with('@')
}

fn is_singleton_utility(token: &str) -> bool {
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

fn normalize_relative_path(path: &Path, max_path_bytes: usize) -> Result<Option<String>, ()> {
    let mut identity = String::new();
    for component in path.components() {
        let Some(component) = component.as_os_str().to_str() else {
            return Ok(None);
        };
        if component.is_empty() || component == "." {
            continue;
        }
        if component == ".." {
            return Ok(None);
        }
        let separator = usize::from(!identity.is_empty());
        let Some(new_length) = identity
            .len()
            .checked_add(separator)
            .and_then(|length| length.checked_add(component.len()))
        else {
            return Err(());
        };
        if new_length > max_path_bytes {
            return Err(());
        }
        if separator != 0 {
            identity.push('/');
        }
        identity.push_str(component);
    }
    Ok(Some(identity))
}

fn is_default_ignored_directory(identity: &str) -> bool {
    let Some(last) = identity.rsplit('/').next() else {
        return false;
    };
    matches!(
        last.to_ascii_lowercase().as_str(),
        ".cache"
            | ".git"
            | ".venv"
            | "__pycache__"
            | "build"
            | "coverage"
            | "dist"
            | "generated"
            | "node_modules"
            | "out"
            | "target"
            | "vendor"
            | "venv"
    )
}

fn is_default_ignored(identity: &str) -> bool {
    if DEFAULT_IGNORE_GLOBS.iter().any(|pattern| glob_matches(pattern, identity)) {
        return true;
    }
    let mut components = identity.split('/');
    if components.any(|component| {
        matches!(
            component.to_ascii_lowercase().as_str(),
            ".cache"
                | ".git"
                | ".venv"
                | "__pycache__"
                | "build"
                | "coverage"
                | "dist"
                | "generated"
                | "node_modules"
                | "out"
                | "target"
                | "vendor"
                | "venv"
        )
    }) {
        return true;
    }
    let Some(file) = identity.rsplit('/').next() else {
        return false;
    };
    let lower = file.to_ascii_lowercase();
    lower == "generated.rs"
        || lower == "generated.py"
        || lower == "generated.ts"
        || lower == "generated.tsx"
        || lower.starts_with("generated.")
        || Path::new(file)
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("map"))
        || lower.ends_with(".min.js")
        || lower.ends_with(".min.ts")
        || lower.contains(".gen.")
        || lower.contains(".generated.")
        || lower.ends_with("-generated.rs")
        || lower.ends_with("_generated.py")
}

fn matches_any<I, S>(patterns: I, path: &str) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    patterns.into_iter().any(|pattern| glob_matches(pattern.as_ref(), path))
}

fn glob_matches(pattern: &str, path: &str) -> bool {
    if pattern.trim().is_empty() {
        return false;
    }
    let normalized = pattern.replace('\\', "/");
    let normalized = normalized.trim_start_matches("./").trim_start_matches('/');
    for expanded in expand_braces(normalized) {
        let pattern_segments = expanded.split('/').collect::<Vec<_>>();
        let path_segments = path.split('/').collect::<Vec<_>>();
        if (pattern_segments.len() == 1
            && segment_matches(pattern_segments[0], path_segments.last().copied().unwrap_or("")))
            || match_segments(&pattern_segments, &path_segments)
        {
            return true;
        }
    }
    false
}

fn match_segments(pattern: &[&str], path: &[&str]) -> bool {
    let mut states = BTreeSet::from([(0_usize, 0_usize)]);
    while let Some((pattern_index, path_index)) = states.pop_first() {
        if pattern_index == pattern.len() && path_index == path.len() {
            return true;
        }
        if pattern.get(pattern_index) == Some(&"**") {
            if states.len() >= MAX_GLOB_MATCH_STATES {
                return false;
            }
            states.insert((pattern_index + 1, path_index));
            if path_index < path.len() {
                if states.len() >= MAX_GLOB_MATCH_STATES {
                    return false;
                }
                states.insert((pattern_index, path_index + 1));
            }
        } else if path_index < path.len()
            && pattern
                .get(pattern_index)
                .is_some_and(|segment| segment_matches(segment, path[path_index]))
        {
            if states.len() >= MAX_GLOB_MATCH_STATES {
                return false;
            }
            states.insert((pattern_index + 1, path_index + 1));
        }
    }
    false
}

fn segment_matches(pattern: &str, value: &str) -> bool {
    let pattern = pattern.as_bytes();
    let value = value.as_bytes();
    let mut states = BTreeSet::from([(0_usize, 0_usize)]);
    while let Some((pattern_index, value_index)) = states.pop_first() {
        if pattern_index == pattern.len() && value_index == value.len() {
            return true;
        }
        if pattern.get(pattern_index) == Some(&b'*') {
            if states.len() >= MAX_GLOB_MATCH_STATES {
                return false;
            }
            states.insert((pattern_index + 1, value_index));
            if value_index < value.len() {
                if states.len() >= MAX_GLOB_MATCH_STATES {
                    return false;
                }
                states.insert((pattern_index, value_index + 1));
            }
            continue;
        }
        if value_index >= value.len() {
            continue;
        }
        if pattern.get(pattern_index) == Some(&b'?')
            || pattern.get(pattern_index) == Some(&value[value_index])
        {
            states.insert((pattern_index + 1, value_index + 1));
        }
    }
    false
}

fn expand_braces(pattern: &str) -> Vec<String> {
    expand_braces_bounded(pattern, 0).unwrap_or_default()
}

fn expand_braces_bounded(pattern: &str, depth: usize) -> Option<Vec<String>> {
    if depth >= MAX_GLOB_EXPANSIONS {
        return None;
    }
    let Some(open) = find_unescaped(pattern, '{', 0) else {
        return Some(vec![pattern.to_owned()]);
    };
    let Some(close) = matching_brace(pattern, open) else {
        return Some(vec![pattern.to_owned()]);
    };
    let body = &pattern[open + 1..close];
    let alternatives = if let Some(range) = numeric_range(body) {
        range
    } else {
        let alternatives = split_brace_alternatives(body);
        if alternatives.len() <= 1 {
            if body.contains("..") {
                return None;
            }
            return Some(vec![pattern.to_owned()]);
        }
        alternatives
    };
    let mut expanded = Vec::new();
    for alternative in alternatives {
        let replacement = format!("{}{}{}", &pattern[..open], alternative, &pattern[close + 1..]);
        for value in expand_braces_bounded(&replacement, depth + 1)? {
            if expanded.len() >= MAX_GLOB_EXPANSIONS {
                return None;
            }
            expanded.push(value);
        }
    }
    if expanded.is_empty() { Some(vec![pattern.to_owned()]) } else { Some(expanded) }
}

fn find_unescaped(source: &str, needle: char, start: usize) -> Option<usize> {
    let mut escaped = false;
    for (offset, character) in source[start..].char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if character == '\\' {
            escaped = true;
        } else if character == needle {
            return Some(start + offset);
        }
    }
    None
}

fn matching_brace(source: &str, open: usize) -> Option<usize> {
    let mut depth = 0_usize;
    let mut escaped = false;
    for (offset, character) in source[open..].char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if character == '\\' {
            escaped = true;
            continue;
        }
        match character {
            '{' => depth = depth.checked_add(1)?,
            '}' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return Some(open + offset);
                }
            }
            _ => {}
        }
    }
    None
}

fn split_brace_alternatives(body: &str) -> Vec<String> {
    let mut alternatives = Vec::new();
    let mut start = 0;
    let mut depth = 0_usize;
    let mut escaped = false;
    for (offset, character) in body.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if character == '\\' {
            escaped = true;
            continue;
        }
        match character {
            '{' => depth = depth.saturating_add(1),
            '}' => depth = depth.saturating_sub(1),
            ',' if depth == 0 => {
                alternatives.push(body[start..offset].to_owned());
                start = offset + character.len_utf8();
            }
            _ => {}
        }
    }
    alternatives.push(body[start..].to_owned());
    alternatives
}

fn numeric_range(body: &str) -> Option<Vec<String>> {
    let parts = body.split("..").collect::<Vec<_>>();
    if parts.len() != 2 && parts.len() != 3 {
        return None;
    }
    let start = parts[0].parse::<i64>().ok()?;
    let end = parts[1].parse::<i64>().ok()?;
    let default_step = if start <= end { 1 } else { -1 };
    let step = parts.get(2).map_or(Some(default_step), |value| value.parse().ok())?;
    if step == 0 || (start < end && step < 0) || (start > end && step > 0) {
        return None;
    }
    if start == end {
        return Some(vec![start.to_string()]);
    }
    let distance = i128::from(end) - i128::from(start);
    let step = i128::from(step);
    let count = (distance.unsigned_abs() / step.unsigned_abs())
        + u128::from(distance.unsigned_abs() % step.unsigned_abs() != 0)
        + 1;
    if count > MAX_GLOB_EXPANSIONS as u128 {
        return None;
    }
    let mut values = Vec::with_capacity(count as usize);
    let mut current = start;
    loop {
        values.push(current.to_string());
        if current == end {
            break;
        }
        current = current.checked_add(i64::try_from(step).ok()?)?;
        if (step > 0 && current > end) || (step < 0 && current < end) {
            break;
        }
    }
    Some(values)
}

fn source_digest(bytes: &[u8]) -> u64 {
    let digest = update_scan_digest(SOURCE_SCAN_HASH_OFFSET, bytes);
    if digest == 0 { 1 } else { digest }
}

fn update_scan_digest(mut digest: u64, bytes: &[u8]) -> u64 {
    for byte in bytes {
        digest = (digest ^ u64::from(*byte)).wrapping_mul(SOURCE_SCAN_HASH_PRIME);
    }
    digest
}

#[cfg(test)]
mod tests {
    use std::{fs, path::PathBuf};

    use super::{
        DEFAULT_MAX_CANDIDATES, SourceCandidateKind, SourceDiagnosticKind, SourceScanner,
        SourceScannerOptions,
    };

    fn fixture_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("sytui-source-scanner-{name}"));
        let _ = fs::remove_dir_all(&root);
        assert!(fs::create_dir_all(&root).is_ok());
        root
    }

    fn write(root: &std::path::Path, path: &str, source: &[u8]) {
        let path = root.join(path);
        assert!(fs::create_dir_all(path.parent().unwrap_or(root)).is_ok());
        assert!(fs::write(path, source).is_ok());
    }

    fn cleanup(root: &PathBuf) {
        assert!(fs::remove_dir_all(root).is_ok());
    }

    #[test]
    fn fixture_corpus_covers_supported_languages_and_excludes_generated_vendor() {
        let root = fixture_root("corpus");
        write(&root, "src/component.ts", br#"const classes = "p-1 text-sm";"#);
        write(&root, "src/panel.tsx", br"export const panel = <Box className='bg-red p-2' />;");
        write(&root, "src/widget.py", br#"classes = r"hover:bg-blue p-3""#);
        write(&root, "src/main.go", b"const classes = `focus:bg-green p-4`\n");
        write(&root, "src/lib.rs", br##"const CLASSES: &str = r#"md:bg-yellow p-5"#;"##);
        write(&root, "src/classes.txt", b"don't use hover:bg-cyan p-6\n");
        write(&root, "generated/output.ts", br#"const ignored = "p-7";"#);
        write(&root, "vendor/library.ts", br#"const ignored = "p-8";"#);

        let result = SourceScanner::default().scan(&root);
        assert!(result.is_ok());
        let result = result.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        let files = result.files().iter().map(super::SourceFile::identity).collect::<Vec<_>>();
        assert_eq!(
            files,
            [
                "src/classes.txt",
                "src/component.ts",
                "src/lib.rs",
                "src/main.go",
                "src/panel.tsx",
                "src/widget.py",
            ]
        );
        let candidates = result
            .candidates()
            .iter()
            .map(|candidate| (candidate.file(), candidate.source(), candidate.kind()))
            .collect::<Vec<_>>();
        assert!(candidates.contains(&(
            "src/component.ts",
            "p-1 text-sm",
            SourceCandidateKind::String
        )));
        assert!(candidates.contains(&("src/panel.tsx", "bg-red p-2", SourceCandidateKind::String)));
        assert!(candidates.contains(&(
            "src/widget.py",
            "hover:bg-blue p-3",
            SourceCandidateKind::String
        )));
        assert!(candidates.contains(&(
            "src/main.go",
            "focus:bg-green p-4",
            SourceCandidateKind::String
        )));
        assert!(candidates.contains(&(
            "src/lib.rs",
            "md:bg-yellow p-5",
            SourceCandidateKind::String
        )));
        assert!(candidates.contains(&(
            "src/classes.txt",
            "hover:bg-cyan",
            SourceCandidateKind::Text
        )));
        assert!(candidates.contains(&("src/classes.txt", "p-6", SourceCandidateKind::Text)));
        assert!(result.diagnostics().is_empty());
        cleanup(&root);
    }

    #[test]
    fn plain_text_detection_covers_markup_and_string_raw_without_execution() {
        let root = fixture_root("plain-text");
        write(
            &root,
            "src/view.tsx",
            br"export const view = <Box>flex text-red-500 bg-[url('/a_b')]</Box>;",
        );
        write(&root, "src/template.html", br"<main class=text-blue-500>underline</main>");
        write(&root, "src/raw.js", br"const classes = String.raw`bg-[url('/a\_b')]`;");

        let result = SourceScanner::default().scan(&root).expect("scan");
        let candidates = result
            .candidates()
            .iter()
            .map(|candidate| (candidate.file(), candidate.source()))
            .collect::<Vec<_>>();
        assert!(candidates.contains(&("src/view.tsx", "flex")));
        assert!(candidates.contains(&("src/view.tsx", "text-red-500")));
        assert!(candidates.contains(&("src/view.tsx", "bg-[url('/a_b')]")));
        assert!(candidates.contains(&("src/template.html", "text-blue-500")));
        assert!(candidates.contains(&("src/template.html", "underline")));
        assert!(candidates.contains(&("src/raw.js", "bg-[url('/a\\_b')]")));
        cleanup(&root);
    }

    #[test]
    fn safelist_and_blocklist_apply_without_source_files() {
        let root = fixture_root("safelist");
        let options = SourceScannerOptions::default()
            .with_source_paths(["**/*.tsx"])
            .with_safelist(["p-1 text-{red,blue}-500"])
            .with_blocklist(["text-blue-500"]);
        let result = SourceScanner::new(options).scan(&root).expect("scan");
        let candidates = result
            .candidates()
            .iter()
            .map(|candidate| (candidate.file(), candidate.source(), candidate.kind()))
            .collect::<Vec<_>>();
        assert_eq!(
            candidates,
            [
                ("<safelist>", "p-1", SourceCandidateKind::Safelist),
                ("<safelist>", "text-red-500", SourceCandidateKind::Safelist),
            ]
        );
        cleanup(&root);
    }

    #[test]
    fn dynamic_values_are_slots_and_include_a_remedy() {
        let root = fixture_root("dynamic-slots");
        write(
            &root,
            "src/view.tsx",
            br"export const view = <Box className={classes}>{`bg-${color}`}</Box>;",
        );
        let result = SourceScanner::default().scan(&root).expect("scan");
        assert!(result.candidates().is_empty());
        assert!(result.dynamic_slots().iter().any(|slot| slot.source() == "classes"));
        assert!(result.dynamic_slots().iter().any(|slot| slot.source() == "color"));
        assert!(result.diagnostics().iter().any(|diagnostic| {
            diagnostic.kind() == SourceDiagnosticKind::ConstructedFragment
                && diagnostic.remedy().is_some()
        }));
        cleanup(&root);
    }

    #[test]
    fn braced_static_string_attributes_remain_exact_literal_candidates() {
        let root = fixture_root("braced-static-strings");
        write(
            &root,
            "src/view.tsx",
            br#"export const view = <><Box className={'bg-red p-2'} /><Box className={"text-blue-500"} /></>;"#,
        );
        let result = SourceScanner::default().scan(&root).expect("scan");
        let candidates = result
            .candidates()
            .iter()
            .map(|candidate| (candidate.file(), candidate.source(), candidate.kind()))
            .collect::<Vec<_>>();
        assert_eq!(
            candidates,
            [
                ("src/view.tsx", "bg-red p-2", SourceCandidateKind::String),
                ("src/view.tsx", "text-blue-500", SourceCandidateKind::String),
            ]
        );
        assert!(result.dynamic_slots().is_empty());
        assert!(result.diagnostics().is_empty());
        cleanup(&root);
    }

    #[test]
    fn safelist_supports_nested_numeric_ranges_and_deduplicates() {
        let root = fixture_root("safelist-range");
        let options =
            SourceScannerOptions::default().with_safelist(["bg-red-{50,{100..900..100},950}"]);
        let result = SourceScanner::new(options).scan(&root).expect("scan");
        let values =
            result.candidates().iter().map(|candidate| candidate.source()).collect::<Vec<_>>();
        assert_eq!(values.len(), 11);
        assert_eq!(values.first(), Some(&"bg-red-50"));
        assert_eq!(values.last(), Some(&"bg-red-950"));
        assert!(values.contains(&"bg-red-500"));
        cleanup(&root);
    }

    #[test]
    fn invalid_and_oversized_ranges_stop_with_a_stable_limit_diagnostic() {
        for (name, pattern) in [("invalid-step", "p-{1..5..0}"), ("overflow", "p-{1..100000..1}")] {
            let root = fixture_root(name);
            let options = SourceScannerOptions::default().with_safelist([pattern]);
            let result = SourceScanner::new(options).scan(&root).expect("scan");
            assert!(result.candidates().is_empty());
            assert!(
                result
                    .diagnostics()
                    .iter()
                    .any(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::ScanLimitExceeded)
            );
            cleanup(&root);
        }
    }

    #[test]
    fn dynamic_slot_limits_apply_across_files_and_bytes() {
        let root = fixture_root("dynamic-limits");
        write(&root, "a.tsx", br"<Box className={first} />;");
        write(&root, "b.tsx", br"<Box className={second} />;");
        let result = SourceScanner::new(SourceScannerOptions::default().with_dynamic_limits(1, 32))
            .scan(&root)
            .expect("scan");
        assert_eq!(result.dynamic_slots().len(), 1);
        assert_eq!(result.dynamic_slot_count(), 1);
        assert_eq!(result.dynamic_slot_bytes(), "first".len());
        assert_eq!(result.dynamic_slots()[0].source(), "first");
        assert!(
            result
                .diagnostics()
                .iter()
                .any(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::ScanLimitExceeded)
        );

        let result = SourceScanner::new(
            SourceScannerOptions::default().with_dynamic_limits(8, "first".len()),
        )
        .scan(&root)
        .expect("scan");
        assert_eq!(result.dynamic_slots().len(), 1);
        assert!(
            result
                .diagnostics()
                .iter()
                .any(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::ScanLimitExceeded)
        );
        cleanup(&root);
    }

    #[test]
    fn explicit_globs_and_ignores_are_normalized_and_ignore_wins() {
        let root = fixture_root("globs");
        write(&root, "src/keep.ts", br#"const value = "p-1";"#);
        write(&root, "src/drop.ts", br#"const value = "p-2";"#);
        write(&root, "generated/auto.ts", br#"const value = "p-3";"#);
        write(&root, "src/readme.txt", b"p-4\n");

        let options = SourceScannerOptions::default()
            .with_source_globs(["**/*.ts"])
            .with_ignore_globs(["src\\drop.ts"]);
        let result = SourceScanner::new(options).scan(&root);
        assert!(result.is_ok());
        let result = result.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        assert_eq!(
            result.files().iter().map(super::SourceFile::identity).collect::<Vec<_>>(),
            ["src/keep.ts"]
        );
        assert_eq!(result.candidates().len(), 1);
        assert_eq!(result.candidates()[0].file(), "src/keep.ts");
        cleanup(&root);
    }

    #[test]
    fn complete_strings_only_report_constructed_and_incomplete_fragments() {
        let root = fixture_root("fragments");
        write(
            &root,
            "src/fragments.ts",
            br#"const fixed = "p-1";
const joined = "p-" + size;
const templated = `bg-${color}`;
const formatted = format!("p-{}", size);
const broken = "p-2;
"#,
        );

        let result = SourceScanner::default().scan(&root);
        assert!(result.is_ok());
        let result = result.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        assert_eq!(result.candidates().len(), 1);
        assert_eq!(result.candidates()[0].source(), "p-1");
        let kinds =
            result.diagnostics().iter().map(super::SourceDiagnostic::kind).collect::<Vec<_>>();
        assert!(kinds.contains(&SourceDiagnosticKind::ConstructedFragment));
        assert!(kinds.contains(&SourceDiagnosticKind::IncompleteString));
        assert!(
            result
                .diagnostics()
                .iter()
                .all(|diagnostic| diagnostic.file() == Some("src/fragments.ts"))
        );
        cleanup(&root);
    }

    #[test]
    fn limits_and_invalid_utf8_are_reported_without_partial_candidates() {
        let root = fixture_root("limits");
        write(&root, "src/large.ts", b"const value = \"p-12345\";");
        write(&root, "src/invalid.ts", &[b'"', b'p', b'-', 0xff, b'"']);
        let options = SourceScannerOptions::default().with_limits(8, 1, 3);
        let result = SourceScanner::new(options).scan(&root);
        assert!(result.is_ok());
        let result = result.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        assert!(result.candidates().is_empty());
        let kinds =
            result.diagnostics().iter().map(super::SourceDiagnostic::kind).collect::<Vec<_>>();
        assert!(kinds.contains(&SourceDiagnosticKind::FileTooLarge));
        assert!(kinds.contains(&SourceDiagnosticKind::InvalidUtf8));
        cleanup(&root);
    }

    #[test]
    fn source_spans_are_utf8_byte_ranges_and_candidates_reuse_the_utility_tokenizer() {
        let root = fixture_root("spans");
        let source = "const marker = \"界\"; const classes = \"p-1 text-sm\";\n";
        write(&root, "src/unicode.ts", source.as_bytes());
        let result = SourceScanner::default().scan(&root);
        assert!(result.is_ok());
        let result = result.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        let candidate =
            result.candidates().iter().find(|candidate| candidate.source() == "p-1 text-sm");
        assert!(candidate.is_some());
        let candidate = candidate.unwrap_or_else(|| unreachable!("static string is present"));
        assert_eq!(candidate.source(), "p-1 text-sm");
        assert!(source.is_char_boundary(candidate.span().start()));
        assert!(source.is_char_boundary(candidate.span().end()));
        assert_eq!(candidate.source(), &source[candidate.span().as_range()]);
        let parsed = candidate.tokenize();
        assert!(parsed.is_ok());
        assert_eq!(parsed.map(|list| list.len()), Ok(2));

        let again = SourceScanner::default().scan(&root);
        assert!(again.is_ok());
        assert_eq!(result, again.unwrap_or_else(|_| unreachable!("fixture root is valid")));
        cleanup(&root);
    }

    #[test]
    fn candidate_limit_is_bounded() {
        let root = fixture_root("candidate-limit");
        write(&root, "src/one.ts", br#"const one = "p-1"; const two = "p-2";"#);
        let options = SourceScannerOptions::default().with_limits(
            SourceScannerOptions::default().max_file_bytes,
            DEFAULT_MAX_CANDIDATES.min(1),
            SourceScannerOptions::default().max_token_bytes,
        );
        let result = SourceScanner::new(options).scan(&root);
        assert!(result.is_ok());
        let result = result.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        assert_eq!(result.candidates().len(), 1);
        assert!(
            result
                .diagnostics()
                .iter()
                .any(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::TooManyCandidates)
        );
        cleanup(&root);
    }

    #[test]
    fn host_lexemes_do_not_hide_later_static_literals() {
        let root = fixture_root("lexemes");
        write(
            &root,
            "src/lexical.ts",
            br#"// "hidden in a comment
const malformed = /unterminated "quote
const fixed = "p-ts";
const broken = "unterminated;
const later = "p-ts-later";
const template = `p-ts-template`;
const escaped = `p-ts-escaped \${color}`;
const dynamic = `bg-${color}`;
const nested = `bg-${fn({value: "hidden"})}`;
"#,
        );
        write(
            &root,
            "src/lifetimes.rs",
            br####"fn render<'a>(value: &'a str) {
    'outer: loop {
        let rune = 'x';
        let escaped = '\\n';
        let classes = r###"p-rust-raw "###;
        let fixed = "p-rust";
        break 'outer;
    }
    let _ = value;
}"####,
        );
        write(
            &root,
            "src/runes.go",
            br#"package main
func render() { var rune = 'x'; var classes = "p-go" }
"#,
        );
        write(
            &root,
            "src/formatted.py",
            br#"# "hidden in a comment"
raw = r"p-python-raw"
formatted = f"bg-{color}"
fixed = "p-python"
"#,
        );

        let result = SourceScanner::default().scan(&root);
        assert!(result.is_ok());
        let result = result.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        let candidates = result
            .candidates()
            .iter()
            .map(|candidate| (candidate.file(), candidate.source()))
            .collect::<Vec<_>>();
        eprintln!("CANDIDATES: {candidates:?}");
        assert!(candidates.contains(&("src/lexical.ts", "p-ts")));
        assert!(candidates.contains(&("src/lexical.ts", "p-ts-later")));
        assert!(candidates.contains(&("src/lexical.ts", "p-ts-template")));
        assert!(candidates.contains(&("src/lexical.ts", "p-ts-escaped \\${color}")));
        assert!(candidates.contains(&("src/lifetimes.rs", "p-rust-raw ")));
        assert!(candidates.contains(&("src/lifetimes.rs", "p-rust")));
        assert!(candidates.contains(&("src/runes.go", "p-go")));
        assert!(candidates.contains(&("src/formatted.py", "p-python-raw")));
        assert!(candidates.contains(&("src/formatted.py", "p-python")));
        assert!(!candidates.iter().any(|(_, source)| source.contains("hidden")));
        assert!(
            result
                .diagnostics()
                .iter()
                .any(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::ConstructedFragment)
        );
        assert!(
            result
                .diagnostics()
                .iter()
                .any(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::IncompleteString)
        );
        cleanup(&root);
    }

    #[test]
    fn scan_limits_stop_streaming_traversal() {
        let root = fixture_root("streaming-limits");
        write(&root, "a.ts", br#"const classes = "p-a";"#);
        write(&root, "b.ts", br#"const classes = "p-b";"#);
        let options = SourceScannerOptions { max_files: 1, ..SourceScannerOptions::default() };
        let result = SourceScanner::new(options).scan(&root);
        assert!(result.is_ok());
        let result = result.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        assert_eq!(result.files().len(), 1);
        assert_eq!(result.diagnostics().len(), 1);
        assert_eq!(result.diagnostics()[0].kind(), SourceDiagnosticKind::ScanLimitExceeded);
        cleanup(&root);
    }

    #[test]
    fn traversal_depth_entries_paths_globs_and_diagnostics_are_bounded() {
        let root = fixture_root("bounds");
        write(&root, "nested/classes.ts", br#"const classes = "p-nested";"#);
        write(&root, "root.ts", br#"const classes = "p-root";"#);

        let options =
            SourceScannerOptions { max_directory_depth: 0, ..SourceScannerOptions::default() };
        let result = SourceScanner::new(options).scan(&root);
        assert!(result.is_ok());
        let result = result.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        assert_eq!(result.diagnostics().len(), 1);
        assert_eq!(result.diagnostics()[0].kind(), SourceDiagnosticKind::ScanLimitExceeded);

        let options =
            SourceScannerOptions { max_directory_entries: 1, ..SourceScannerOptions::default() };
        let result = SourceScanner::new(options).scan(&root);
        assert!(result.is_ok());
        let result = result.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        assert_eq!(result.diagnostics().len(), 1);
        assert_eq!(result.diagnostics()[0].kind(), SourceDiagnosticKind::ScanLimitExceeded);

        let options = SourceScannerOptions { max_path_bytes: 4, ..SourceScannerOptions::default() };
        let result = SourceScanner::new(options).scan(&root);
        assert!(result.is_ok());
        let result = result.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        assert_eq!(result.diagnostics().len(), 1);
        assert_eq!(result.diagnostics()[0].kind(), SourceDiagnosticKind::ScanLimitExceeded);

        let options = SourceScannerOptions { max_globs: 1, ..SourceScannerOptions::default() };
        let result = SourceScanner::new(options).scan(&root);
        assert!(result.is_ok());
        let result = result.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        assert_eq!(result.diagnostics().len(), 1);
        assert_eq!(result.diagnostics()[0].kind(), SourceDiagnosticKind::ScanLimitExceeded);

        let options = SourceScannerOptions { max_glob_bytes: 1, ..SourceScannerOptions::default() };
        let result = SourceScanner::new(options).scan(&root);
        assert!(result.is_ok());
        let result = result.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        assert_eq!(result.diagnostics().len(), 1);
        assert_eq!(result.diagnostics()[0].kind(), SourceDiagnosticKind::ScanLimitExceeded);

        let options = SourceScannerOptions {
            max_diagnostics: 1,
            max_file_bytes: 1,
            ..SourceScannerOptions::default()
        };
        let result = SourceScanner::new(options).scan(&root);
        assert!(result.is_ok());
        let result = result.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        assert_eq!(result.diagnostics().len(), 1);
        assert_eq!(result.diagnostics()[0].kind(), SourceDiagnosticKind::ScanLimitExceeded);
        cleanup(&root);
    }

    #[test]
    fn invalid_utf8_span_ends_at_the_invalid_sequence() {
        let root = fixture_root("invalid-span");
        write(&root, "invalid.ts", &[b'"', b'p', 0xff, b'\xe2', b'\x82', b'\xac', b'"']);
        let result = SourceScanner::default().scan(&root);
        assert!(result.is_ok());
        let result = result.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        let diagnostic = result
            .diagnostics()
            .iter()
            .find(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::InvalidUtf8);
        assert!(diagnostic.is_some());
        assert_eq!(diagnostic.and_then(super::SourceDiagnostic::span), super::ByteSpan::new(2, 3));
        cleanup(&root);
    }

    #[test]
    fn input_identity_tracks_same_size_source_changes() {
        let root = fixture_root("input-identity");
        write(&root, "src/classes.ts", br#"const classes = "p-1";"#);
        let first = SourceScanner::default().scan(&root);
        assert!(first.is_ok());
        let first = first.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        write(&root, "src/classes.ts", br#"const classes = "p-2";"#);
        let second = SourceScanner::default().scan(&root);
        assert!(second.is_ok());
        let second = second.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        assert_ne!(first.input_identity(), second.input_identity());
        assert_ne!(first.files()[0].digest(), second.files()[0].digest());
        cleanup(&root);
    }

    #[cfg(windows)]
    #[test]
    fn windows_file_identity_accepts_hard_links_and_rejects_distinct_files() -> std::io::Result<()>
    {
        let root = fixture_root("windows-file-identity");
        write(&root, "original.ts", br#"const classes = "p-1";"#);
        write(&root, "distinct.ts", br#"const classes = "p-1";"#);
        fs::hard_link(root.join("original.ts"), root.join("alias.ts"))?;

        let original = super::open_file_nofollow(&root.join("original.ts"))?;
        let alias = super::open_file_nofollow(&root.join("alias.ts"))?;
        let distinct = super::open_file_nofollow(&root.join("distinct.ts"))?;
        let original_identity = super::windows_file_identity(&original)?;
        let alias_identity = super::windows_file_identity(&alias)?;
        let distinct_identity = super::windows_file_identity(&distinct)?;

        assert_eq!(original_identity, alias_identity);
        assert_ne!(original_identity, distinct_identity);
        cleanup(&root);
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn windows_file_identity_falls_back_only_for_unsupported_extended_queries()
    -> std::io::Result<()> {
        use windows_sys::Win32::Foundation::{
            ERROR_ACCESS_DENIED, ERROR_INVALID_PARAMETER, ERROR_NOT_SUPPORTED,
        };

        let root = fixture_root("windows-file-identity-fallback");
        write(&root, "source.ts", br#"const classes = "p-1";"#);
        let file = super::open_file_nofollow(&root.join("source.ts"))?;
        let expected = super::windows_legacy_file_identity(&file)?;
        assert_eq!(
            super::windows_legacy_file_index(0x0123_4567, 0x89ab_cdef),
            0x0123_4567_89ab_cdef
        );
        for code in [ERROR_NOT_SUPPORTED, ERROR_INVALID_PARAMETER] {
            let code = i32::try_from(code)
                .map_err(|_| std::io::Error::other("Windows error code exceeds i32"))?;
            let identity = super::windows_file_identity_with_extended_query(&file, |_| {
                Err(std::io::Error::from_raw_os_error(code))
            })?;
            assert_eq!(identity, expected);
        }

        let access_denied = i32::try_from(ERROR_ACCESS_DENIED)
            .map_err(|_| std::io::Error::other("Windows error code exceeds i32"))?;
        let error = super::windows_file_identity_with_extended_query(&file, |_| {
            Err(std::io::Error::from_raw_os_error(access_denied))
        });
        assert_eq!(error.err().and_then(|error| error.raw_os_error()), Some(access_denied));
        drop(file);
        cleanup(&root);
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn windows_pre_open_identity_rejects_same_type_replacement() -> std::io::Result<()> {
        let root = fixture_root("windows-pre-open-replacement");
        let path = root.join("source.ts");
        write(&root, "source.ts", br#"const classes = "p-1";"#);
        let baseline = super::open_file_nofollow(&path)?;
        let baseline_metadata = baseline.metadata()?;

        fs::rename(&path, root.join("moved.ts"))?;
        write(&root, "source.ts", br#"const classes = "p-2";"#);
        let opened = super::open_file_nofollow(&path)?;
        let opened_metadata = opened.metadata()?;
        assert_eq!(baseline_metadata.file_type(), opened_metadata.file_type());
        assert_eq!(baseline_metadata.len(), opened_metadata.len());
        assert!(
            super::validate_windows_pre_open_identity(
                &baseline_metadata,
                &baseline,
                &opened_metadata,
                &opened,
            )
            .is_err()
        );

        drop(baseline);
        drop(opened);
        cleanup(&root);
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_files_are_not_scanned() {
        use std::os::unix::fs::symlink;

        let root = fixture_root("symlink-root");
        let outside = fixture_root("symlink-outside");
        write(&outside, "outside.ts", br#"const classes = "p-outside";"#);
        assert!(symlink(outside.join("outside.ts"), root.join("link.ts")).is_ok());

        let result = SourceScanner::default().scan(&root);
        assert!(result.is_ok());
        let result = result.unwrap_or_else(|_| unreachable!("fixture root is valid"));
        assert!(result.candidates().is_empty());
        assert!(result.files().is_empty());
        cleanup(&root);
        cleanup(&outside);
    }
}
