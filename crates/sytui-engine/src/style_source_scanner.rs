//! Bounded, language-agnostic discovery of complete style source strings.
//!
//! The scanner intentionally does not parse a host language or compile a
//! utility.  It finds complete quoted values (and plain-text tokens in text
//! files), retains their UTF-8 byte spans, and leaves utility admission to the
//! existing `crate::style_utility` tokenizer.

use std::{fs, path::Path};

use crate::style_utility::ByteSpan;

mod candidates;
mod config;
mod filesystem;
mod filesystem_security;
mod glob;
mod lexical;
mod model;
mod selected_js_context;
mod state;
mod strings;
mod text;

pub use config::{SourceScannerConfig, SourceScannerOptions};
pub use model::{
    SourceCandidate, SourceCandidateKind, SourceConstructedFragment, SourceDiagnostic,
    SourceDiagnosticKind, SourceDynamicSlot, SourceFile, SourceScan, SourceScanResult,
    SourceScannerError,
};

use candidates::append_safelist;
pub(crate) use filesystem::implementation_identity;
use filesystem::{collect_files, scan_file_path};
use glob::{is_default_ignored, matches_any, validate_glob_limits, validate_scan_limits};
use state::ScanState;
pub(crate) use state::{SourceAdmission, SourceSelector};

#[cfg(all(test, windows))]
use filesystem_security::{
    open_file_nofollow, validate_windows_pre_open_identity, windows_file_identity,
    windows_file_identity_with_extended_query, windows_legacy_file_identity,
    windows_legacy_file_index,
};

pub(crate) const SELECTED_CONTRACT_REVISION: &str = "0.3";
pub(crate) const SELECTED_CONTRACT_DIGEST: &str =
    "bafcfd74e205b3c941c144daeef3dcc91ec2bf6d496a5d0d7ba161e931189588";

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
        self.scan_impl(root.as_ref(), None)
    }

    pub(crate) fn scan_selected(
        &self,
        root: &Path,
        selector: state::SourceSelector,
        semantic_identity: Vec<u8>,
    ) -> Result<SourceScanResult, SourceScannerError> {
        if self.options.max_file_bytes != DEFAULT_MAX_FILE_BYTES
            || self.options.max_candidates != DEFAULT_MAX_CANDIDATES
            || self.options.max_token_bytes != DEFAULT_MAX_TOKEN_BYTES
            || self.options.max_dynamic_slots != DEFAULT_MAX_DYNAMIC_SLOTS
            || self.options.max_dynamic_slot_bytes != DEFAULT_MAX_DYNAMIC_SLOT_BYTES
            || self.options.max_files != DEFAULT_MAX_FILES
            || self.options.max_path_bytes != DEFAULT_MAX_PATH_BYTES
            || self.options.max_directory_depth != DEFAULT_MAX_DIRECTORY_DEPTH
            || self.options.max_directory_entries != DEFAULT_MAX_DIRECTORY_ENTRIES
            || self.options.max_globs != DEFAULT_MAX_GLOBS
            || self.options.max_glob_bytes != DEFAULT_MAX_GLOB_BYTES
            || self.options.max_diagnostics != DEFAULT_MAX_DIAGNOSTICS
        {
            return Err(SourceScannerError::Admission {
                limit: true,
                message: "selected source scanning requires the default resource guards".to_owned(),
            });
        }
        self.scan_impl(root, Some((selector, semantic_identity)))
    }

    fn scan_impl(
        &self,
        root: &Path,
        selector: Option<(state::SourceSelector, Vec<u8>)>,
    ) -> Result<SourceScanResult, SourceScannerError> {
        let metadata = fs::symlink_metadata(root)
            .map_err(|source| SourceScannerError::Io { path: root.to_owned(), source })?;
        if !metadata.is_file() && !metadata.is_dir() {
            return Err(SourceScannerError::InvalidRoot(root.to_owned()));
        }

        let root_canonical = fs::canonicalize(root)
            .map_err(|source| SourceScannerError::Io { path: root.to_owned(), source })?;
        let mut state = ScanState::new(self.options.max_diagnostics);
        if let Some((selector, semantic_identity)) = selector {
            state.select(selector, semantic_identity);
            state.trace_limit = self.options.max_dynamic_slots.min(DEFAULT_MAX_DYNAMIC_SLOTS);
            if let Some(selected) = state.selected.as_mut() {
                selected.implementation_identity = implementation_identity()?;
            }
        }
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
                if state.selected.is_some() {
                    state.scan_limit();
                }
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
        state.finish_checked()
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
        DEFAULT_MAX_CANDIDATES, SourceCandidate, SourceCandidateKind, SourceDiagnosticKind,
        SourceScanner, SourceScannerOptions,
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
    fn literal_span_transitions_preserve_later_dynamic_attributes()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = fixture_root("literal-span-transitions");
        let source = r#"
const fake = "className={fake}";
const empty = "";
const unicode = "é";
const nested = `${"hidden"}`;
const view = <Box className={styles} />;
"#;
        write(&root, "src/view.tsx", source.as_bytes());

        let result = SourceScanner::default().scan(&root)?;
        let fake_start = source
            .find("className={fake}")
            .ok_or_else(|| std::io::Error::other("missing fake attribute"))?;
        let unicode_start =
            source.find("é").ok_or_else(|| std::io::Error::other("missing unicode literal"))?;
        let hidden_start = source
            .find("\"hidden\"")
            .ok_or_else(|| std::io::Error::other("missing nested string"))?;
        let styles_start = source
            .find("styles")
            .ok_or_else(|| std::io::Error::other("missing dynamic attribute"))?;
        let template_start =
            source.find("`${").ok_or_else(|| std::io::Error::other("missing template literal"))?;
        let template_end = source[template_start + 1..]
            .find('`')
            .map(|offset| offset + template_start + 2)
            .ok_or_else(|| std::io::Error::other("missing template ending"))?;
        let attribute_start = source
            .rfind("className={styles}")
            .ok_or_else(|| std::io::Error::other("missing real attribute"))?;

        assert_eq!(
            result
                .candidates()
                .iter()
                .map(|candidate| {
                    (
                        candidate.source(),
                        candidate.kind(),
                        candidate.span().start(),
                        candidate.span().end(),
                    )
                })
                .collect::<Vec<_>>(),
            [
                (
                    "className={fake}",
                    super::SourceCandidateKind::String,
                    fake_start,
                    fake_start + "className={fake}".len(),
                ),
                ("é", super::SourceCandidateKind::String, unicode_start, unicode_start + "é".len(),),
            ]
        );
        assert_eq!(
            result
                .dynamic_slots()
                .iter()
                .map(|slot| (slot.source(), slot.span().start(), slot.span().end()))
                .collect::<Vec<_>>(),
            [
                ("\"hidden\"", hidden_start, hidden_start + "\"hidden\"".len()),
                ("styles", styles_start, styles_start + "styles".len()),
            ]
        );
        assert_eq!(
            result
                .diagnostics()
                .iter()
                .map(|diagnostic| {
                    (diagnostic.kind(), diagnostic.span().map(|span| (span.start(), span.end())))
                })
                .collect::<Vec<_>>(),
            [
                (SourceDiagnosticKind::ConstructedFragment, Some((template_start, template_end)),),
                (
                    SourceDiagnosticKind::ConstructedFragment,
                    Some((attribute_start, attribute_start + "className={styles}".len())),
                ),
            ]
        );
        cleanup(&root);
        Ok(())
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
        let values = result.candidates().iter().map(SourceCandidate::source).collect::<Vec<_>>();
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
