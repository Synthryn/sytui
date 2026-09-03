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

/// Scanner configuration.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceScannerOptions {
    /// Relative source globs.  An empty list uses [`DEFAULT_SOURCE_GLOBS`].
    pub source_globs: Vec<String>,
    /// Additional relative ignore globs.  Ignore rules always win.
    pub ignore_globs: Vec<String>,
    /// Maximum bytes accepted for one file.
    pub max_file_bytes: usize,
    /// Maximum candidates retained over the complete scan.
    pub max_candidates: usize,
    /// Maximum bytes accepted for one candidate token.
    pub max_token_bytes: usize,
}

impl Default for SourceScannerOptions {
    fn default() -> Self {
        Self {
            source_globs: DEFAULT_SOURCE_GLOBS.iter().map(|glob| (*glob).to_owned()).collect(),
            ignore_globs: Vec::new(),
            max_file_bytes: DEFAULT_MAX_FILE_BYTES,
            max_candidates: DEFAULT_MAX_CANDIDATES,
            max_token_bytes: DEFAULT_MAX_TOKEN_BYTES,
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
}

impl SourceDiagnosticKind {
    /// Return the stable human-readable diagnostic text.
    pub const fn message(self) -> &'static str {
        match self {
            Self::FileTooLarge => "source file exceeds its byte limit",
            Self::InvalidUtf8 => "source file is not valid UTF-8",
            Self::TooManyCandidates => "source candidate count exceeds its limit",
            Self::TokenTooLong => "source candidate exceeds its byte limit",
            Self::IncompleteString => "source string is incomplete",
            Self::ConstructedFragment => {
                "constructed style fragment is not statically discoverable"
            }
            Self::EmptyGlob => "source glob must not be empty",
            Self::InvalidRoot => "source scan root must be an existing file or directory",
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

/// A source file admitted by the configured globs.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceFile {
    identity: String,
    bytes: usize,
}

impl SourceFile {
    fn new(identity: String, bytes: usize) -> Self {
        Self { identity, bytes }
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
}

/// Deterministic scanner output.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceScanResult {
    files: Vec<SourceFile>,
    candidates: Vec<SourceCandidate>,
    diagnostics: Vec<SourceDiagnostic>,
}

impl SourceScanResult {
    fn new(
        files: Vec<SourceFile>,
        candidates: Vec<SourceCandidate>,
        diagnostics: Vec<SourceDiagnostic>,
    ) -> Self {
        Self { files, candidates, diagnostics }
    }

    /// Return admitted files in normalized path order.
    pub fn files(&self) -> &[SourceFile] {
        &self.files
    }

    /// Return static candidates in file and byte order.
    pub fn candidates(&self) -> &[SourceCandidate] {
        &self.candidates
    }

    /// Return bounded discovery diagnostics in deterministic order.
    pub fn diagnostics(&self) -> &[SourceDiagnostic] {
        &self.diagnostics
    }

    /// Return whether no candidate or diagnostic was produced.
    pub fn is_empty(&self) -> bool {
        self.candidates.is_empty() && self.diagnostics.is_empty()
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

        let root_name = if metadata.is_file() {
            root.file_name().and_then(|name| name.to_str()).map(str::to_owned)
        } else {
            None
        };
        let mut paths = Vec::new();
        if metadata.is_file() {
            if let Some(identity) = root_name {
                if self.admits_path(&identity) {
                    paths.push((root.to_owned(), identity));
                }
            }
        } else {
            collect_files(root, root, &self.options, &mut paths)?;
        }
        paths.sort_by(|left, right| left.1.cmp(&right.1));

        let mut files = Vec::new();
        let mut candidates = Vec::new();
        let mut diagnostics = invalid_glob_diagnostics(&self.options);
        for (path, identity) in paths {
            let metadata = fs::metadata(&path)
                .map_err(|source| SourceScannerError::Io { path: path.clone(), source })?;
            let file_size = usize::try_from(metadata.len()).unwrap_or(usize::MAX);
            if file_size > self.options.max_file_bytes {
                diagnostics.push(SourceDiagnostic::new(
                    Some(identity),
                    ByteSpan::new(0, file_size),
                    SourceDiagnosticKind::FileTooLarge,
                ));
                continue;
            }
            let bytes = read_file_bounded(&path, self.options.max_file_bytes)
                .map_err(|source| SourceScannerError::Io { path: path.clone(), source })?;
            if bytes.len() > self.options.max_file_bytes {
                diagnostics.push(SourceDiagnostic::new(
                    Some(identity),
                    ByteSpan::new(0, bytes.len()),
                    SourceDiagnosticKind::FileTooLarge,
                ));
                continue;
            }
            let source = match std::str::from_utf8(&bytes) {
                Ok(source) => source,
                Err(error) => {
                    diagnostics.push(SourceDiagnostic::new(
                        Some(identity),
                        ByteSpan::new(error.valid_up_to(), bytes.len()),
                        SourceDiagnosticKind::InvalidUtf8,
                    ));
                    continue;
                }
            };
            files.push(SourceFile::new(identity.clone(), bytes.len()));
            scan_file_source(&identity, source, &self.options, &mut candidates, &mut diagnostics);
            if candidates.len() >= self.options.max_candidates {
                break;
            }
        }
        files.sort_by(|left, right| left.identity.cmp(&right.identity));
        candidates.sort_by(|left, right| {
            left.file.cmp(&right.file).then_with(|| left.span.cmp(&right.span))
        });
        diagnostics.sort_by(|left, right| {
            left.file
                .cmp(&right.file)
                .then_with(|| left.span.cmp(&right.span))
                .then_with(|| left.kind.cmp(&right.kind))
        });
        Ok(SourceScanResult::new(files, candidates, diagnostics))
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
        if is_default_ignored(identity) || matches_any(&self.options.ignore_globs, identity) {
            return false;
        }
        let source_globs = if self.options.source_globs.is_empty() {
            DEFAULT_SOURCE_GLOBS.iter().map(|glob| (*glob).to_owned()).collect::<Vec<_>>()
        } else {
            self.options.source_globs.clone()
        };
        matches_any(&source_globs, identity)
    }
}

fn read_file_bounded(path: &Path, max_file_bytes: usize) -> io::Result<Vec<u8>> {
    let file = fs::File::open(path)?;
    let read_limit = u64::try_from(max_file_bytes).unwrap_or(u64::MAX).saturating_add(1);
    let mut bytes = Vec::with_capacity(max_file_bytes.min(64 * 1024));
    file.take(read_limit).read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn collect_files(
    root: &Path,
    directory: &Path,
    options: &SourceScannerOptions,
    paths: &mut Vec<(PathBuf, String)>,
) -> Result<(), SourceScannerError> {
    let mut entries = fs::read_dir(directory)
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
    entries.sort_by_key(std::fs::DirEntry::file_name);
    for entry in entries {
        let path = entry.path();
        let metadata = fs::symlink_metadata(&path)
            .map_err(|source| SourceScannerError::Io { path: path.clone(), source })?;
        if metadata.file_type().is_symlink() {
            continue;
        }
        let relative = path
            .strip_prefix(root)
            .map_err(|_| SourceScannerError::InvalidRoot(root.to_owned()))?;
        let Some(identity) = normalize_relative_path(relative) else {
            continue;
        };
        if metadata.is_dir() {
            if !is_default_ignored_directory(&identity)
                && !matches_any(&options.ignore_globs, &identity)
            {
                collect_files(root, &path, options, paths)?;
            }
            continue;
        }
        if metadata.is_file() {
            let ignored =
                is_default_ignored(&identity) || matches_any(&options.ignore_globs, &identity);
            let source_globs = if options.source_globs.is_empty() {
                DEFAULT_SOURCE_GLOBS.iter().map(|glob| (*glob).to_owned()).collect::<Vec<_>>()
            } else {
                options.source_globs.clone()
            };
            if !ignored && matches_any(&source_globs, &identity) {
                paths.push((path, identity));
            }
        }
    }
    Ok(())
}

fn invalid_glob_diagnostics(options: &SourceScannerOptions) -> Vec<SourceDiagnostic> {
    options
        .source_globs
        .iter()
        .chain(options.ignore_globs.iter())
        .filter(|glob| glob.trim().is_empty())
        .map(|_| SourceDiagnostic::new(None, None, SourceDiagnosticKind::EmptyGlob))
        .collect()
}

fn scan_file_source(
    identity: &str,
    source: &str,
    options: &SourceScannerOptions,
    candidates: &mut Vec<SourceCandidate>,
    diagnostics: &mut Vec<SourceDiagnostic>,
) {
    let mut literals = Vec::new();
    let remaining = options.max_candidates.saturating_sub(candidates.len());
    extract_literals(identity, source, remaining, &mut literals, diagnostics);
    for candidate in &literals {
        if candidates.len() >= options.max_candidates {
            diagnostics.push(SourceDiagnostic::new(
                Some(identity.to_owned()),
                Some(candidate.span()),
                SourceDiagnosticKind::TooManyCandidates,
            ));
            return;
        }
        if candidate.source().is_empty() {
            continue;
        }
        if let Some(relative_span) = long_token_span(candidate.source(), options.max_token_bytes) {
            let span = ByteSpan::new(
                candidate.span().start().saturating_add(relative_span.0),
                candidate.span().start().saturating_add(relative_span.1),
            )
            .or(Some(candidate.span()));
            diagnostics.push(SourceDiagnostic::new(
                Some(identity.to_owned()),
                span,
                SourceDiagnosticKind::TokenTooLong,
            ));
            continue;
        }
        candidates.push(candidate.clone());
    }
    if is_plain_text_path(identity) {
        extract_text_tokens(identity, source, options, &literals, candidates, diagnostics);
    }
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
        Some(extension) if matches!(extension.as_str(), "md" | "text" | "txt")
    )
}

fn extract_literals(
    identity: &str,
    source: &str,
    candidate_limit: usize,
    literals: &mut Vec<SourceCandidate>,
    diagnostics: &mut Vec<SourceDiagnostic>,
) {
    let mut cursor = 0;
    while cursor < source.len() {
        let Some(opening) = string_opening(source, cursor) else {
            cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
            continue;
        };
        let Some(ending) = scan_string(source, opening) else {
            diagnostics.push(SourceDiagnostic::new(
                Some(identity.to_owned()),
                ByteSpan::new(opening.start, source.len()),
                SourceDiagnosticKind::IncompleteString,
            ));
            break;
        };
        let full_span = ByteSpan::new(opening.start, ending.end);
        let Some(content_span) = ByteSpan::new(opening.content_start, ending.content_end) else {
            break;
        };
        let content = &source[content_span.as_range()];
        if ending.dynamic
            || adjacent_plus(source, opening.start, ending.end)
            || constructed_call(source, opening.start, ending.end)
        {
            diagnostics.push(SourceDiagnostic::new(
                Some(identity.to_owned()),
                full_span,
                SourceDiagnosticKind::ConstructedFragment,
            ));
        } else {
            if literals.len() >= candidate_limit {
                diagnostics.push(SourceDiagnostic::new(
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

fn string_opening(source: &str, cursor: usize) -> Option<StringOpening> {
    let bytes = source.as_bytes();
    let byte = *bytes.get(cursor)?;
    if matches!(byte, b'\'' | b'"' | b'`') {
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
            template: byte == b'`',
            formatted: false,
        });
    }

    // Rust raw strings, including byte raw strings, are the only raw syntax
    // whose delimiter length is not fixed.  Python prefixes are handled below.
    let mut prefix_start = cursor;
    if byte == b'b' && bytes.get(cursor + 1) == Some(&b'r') {
        prefix_start += 1;
    }
    if bytes.get(prefix_start) != Some(&b'r') {
        return prefixed_string_opening(source, cursor);
    }
    let mut marker = prefix_start + 1;
    let mut hashes = 0;
    while bytes.get(marker) == Some(&b'#') {
        hashes += 1;
        marker += 1;
    }
    if bytes.get(marker) != Some(&b'"') {
        return prefixed_string_opening(source, cursor);
    }
    Some(StringOpening {
        start: cursor,
        content_start: marker + 1,
        delimiter: b'"',
        triple: false,
        raw_hashes: hashes,
        raw: true,
        template: false,
        formatted: false,
    })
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

fn scan_string(source: &str, opening: StringOpening) -> Option<StringEnding> {
    if opening.raw {
        let marker = format!("\"{}", "#".repeat(opening.raw_hashes));
        let relative = source[opening.content_start..].find(&marker)?;
        let content_end = opening.content_start + relative;
        let end = content_end + marker.len();
        return Some(StringEnding { end, content_end, dynamic: false });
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
        if opening.template && bytes.get(cursor..cursor + 2) == Some(b"${") {
            dynamic = true;
        }
        if opening.formatted && bytes.get(cursor) == Some(&b'{') {
            if bytes.get(cursor + 1) == Some(&b'{') {
                cursor += 2;
                continue;
            }
            dynamic = true;
        }
        if !opening.triple && opening.delimiter != b'`' && bytes.get(cursor) == Some(&b'\n') {
            return None;
        }
        cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
    }
    None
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

fn extract_text_tokens(
    identity: &str,
    source: &str,
    options: &SourceScannerOptions,
    literals: &[SourceCandidate],
    candidates: &mut Vec<SourceCandidate>,
    diagnostics: &mut Vec<SourceDiagnostic>,
) {
    let mut cursor = 0;
    while cursor < source.len() {
        if literals
            .iter()
            .any(|literal| literal.span().start() <= cursor && cursor < literal.span().end())
        {
            cursor += 1;
            continue;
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
            if literals
                .iter()
                .any(|literal| literal.span().start() <= cursor && cursor < literal.span().end())
            {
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
        if token.is_empty() {
            continue;
        }
        if token.len() > options.max_token_bytes {
            diagnostics.push(SourceDiagnostic::new(
                Some(identity.to_owned()),
                Some(span),
                SourceDiagnosticKind::TokenTooLong,
            ));
            continue;
        }
        if candidates.len() >= options.max_candidates {
            diagnostics.push(SourceDiagnostic::new(
                Some(identity.to_owned()),
                Some(span),
                SourceDiagnosticKind::TooManyCandidates,
            ));
            return;
        }
        candidates.push(SourceCandidate::new(identity, span, token, SourceCandidateKind::Text));
    }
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
                | '='
                | '+'
                | '*'
                | '?'
                | '~'
        )
}

fn normalize_relative_path(path: &Path) -> Option<String> {
    let mut components = Vec::new();
    for component in path.components() {
        let component = component.as_os_str().to_str()?;
        if component.is_empty() || component == "." {
            continue;
        }
        if component == ".." {
            return None;
        }
        components.push(component);
    }
    Some(components.join("/"))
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

fn matches_any(patterns: &[String], path: &str) -> bool {
    patterns.iter().any(|pattern| glob_matches(pattern, path))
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
    match pattern.split_first() {
        None => path.is_empty(),
        Some((first, rest)) if *first == "**" => {
            match_segments(rest, path) || (!path.is_empty() && match_segments(pattern, &path[1..]))
        }
        Some((first, rest)) => {
            !path.is_empty() && segment_matches(first, path[0]) && match_segments(rest, &path[1..])
        }
    }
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
            states.insert((pattern_index + 1, value_index));
            if value_index < value.len() {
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
    let Some(open) = pattern.find('{') else {
        return vec![pattern.to_owned()];
    };
    let Some(close) = pattern[open + 1..].find('}') else {
        return vec![pattern.to_owned()];
    };
    let close = open + 1 + close;
    let alternatives = pattern[open + 1..close].split(',').collect::<Vec<_>>();
    if alternatives.len() < 2 {
        return vec![pattern.to_owned()];
    }
    alternatives
        .into_iter()
        .flat_map(|alternative| {
            expand_braces(&format!("{}{}{}", &pattern[..open], alternative, &pattern[close + 1..]))
        })
        .collect()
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
}
