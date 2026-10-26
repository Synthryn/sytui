use super::{
    DEFAULT_MAX_CANDIDATES, DEFAULT_MAX_DIAGNOSTICS, DEFAULT_MAX_DIRECTORY_DEPTH,
    DEFAULT_MAX_DIRECTORY_ENTRIES, DEFAULT_MAX_DYNAMIC_SLOT_BYTES, DEFAULT_MAX_DYNAMIC_SLOTS,
    DEFAULT_MAX_FILE_BYTES, DEFAULT_MAX_FILES, DEFAULT_MAX_GLOB_BYTES, DEFAULT_MAX_GLOBS,
    DEFAULT_MAX_PATH_BYTES, DEFAULT_MAX_TOKEN_BYTES, DEFAULT_SOURCE_GLOBS,
};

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
    /// Selected reporting shares this count with constructed-fragment occurrences,
    /// capped at 16384. Constructor-heavy input therefore reduces dynamic headroom.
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
