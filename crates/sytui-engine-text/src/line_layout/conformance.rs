//! Unicode 17.0.0 `LineBreakTest.txt` conformance data.
//!
//! The 3 MB corpus is not stored in git. The full-corpus test reads it from a
//! cache directory, which is `$SYTUI_TEST_UNICODE_CACHE` when set and otherwise
//! `target/unicode-cache` in the workspace. A cold cache is filled by
//! downloading [`CORPUS_URL`] with `curl`; the bytes must match [`CORPUS_SHA256`]
//! or the test fails, so a changed corpus is never used silently.
//!
//! Populate the cache once, without running the corpus test:
//!
//! ```sh
//! mkdir -p target/unicode-cache && curl -fsSL \
//!   https://www.unicode.org/Public/17.0.0/ucd/auxiliary/LineBreakTest.txt \
//!   -o target/unicode-cache/LineBreakTest-17.0.0.txt
//! ```
//!
//! A warm cache needs no network. With a cold cache and no network the corpus
//! test reports how to populate the cache and ends without checking vectors.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;

use sha2::{Digest, Sha256};

use super::LineBreakOpportunity;
use crate::{default_unicode_profile, segment_utf8};

const CORPUS_URL: &str = "https://www.unicode.org/Public/17.0.0/ucd/auxiliary/LineBreakTest.txt";
const CORPUS_FILE: &str = "LineBreakTest-17.0.0.txt";
const CORPUS_SHA256: &str = "e69884e0dde6a8724873f885d68c52dc14518abf9ae4ca9e2283b8773db3b752";
const CORPUS_VECTORS: usize = 19_338;

#[test]
fn bounded_unicode_17_line_break_vectors_match_the_adapter() {
    assert_line_break_fixture(
        include_str!("../../tests/fixtures/LineBreakTest-17.0.0.bounded.txt"),
        14,
    );
}

#[test]
fn full_unicode_17_line_break_corpus_matches_the_adapter() {
    let cache = cache_dir();
    match load_corpus(&cache) {
        Ok(corpus) => assert_line_break_fixture(&corpus, CORPUS_VECTORS),
        Err(CorpusError::Unavailable(reason)) => report(&format!(
            "SKIPPED full line-break corpus: {reason}. Populate the cache with the command in \
             the module doc of crates/sytui-engine-text/src/line_layout/conformance.rs \
             (target file {})",
            cache.join(CORPUS_FILE).display()
        )),
        Err(CorpusError::Changed(reason)) => panic!("{reason}"),
    }
}

enum CorpusError {
    /// The corpus could not be obtained; nothing was checked against it.
    Unavailable(String),
    /// Bytes were obtained but are not the pinned corpus.
    Changed(String),
}

fn cache_dir() -> PathBuf {
    crate::config::unicode_cache_directory().map_or_else(
        || Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/unicode-cache"),
        PathBuf::from,
    )
}

fn sha256_hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        hex.push(char::from(DIGITS[usize::from(byte >> 4)]));
        hex.push(char::from(DIGITS[usize::from(byte & 15)]));
    }
    hex
}

fn load_corpus(cache: &Path) -> Result<String, CorpusError> {
    let path = cache.join(CORPUS_FILE);
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => download(cache, &path)?,
        Err(error) => {
            return Err(CorpusError::Unavailable(format!(
                "cannot read {}: {error}",
                path.display()
            )));
        }
    };
    let digest = sha256_hex(&bytes);
    if digest != CORPUS_SHA256 {
        return Err(CorpusError::Changed(format!(
            "{} has SHA-256 {digest}, expected {CORPUS_SHA256}; delete it and re-download",
            path.display()
        )));
    }
    String::from_utf8(bytes)
        .map_err(|error| CorpusError::Changed(format!("{} is not UTF-8: {error}", path.display())))
}

fn download(cache: &Path, path: &Path) -> Result<Vec<u8>, CorpusError> {
    let unavailable = |reason: String| CorpusError::Unavailable(reason);
    std::fs::create_dir_all(cache)
        .map_err(|error| unavailable(format!("cannot create {}: {error}", cache.display())))?;
    let output = Command::new("curl")
        .args(["--fail", "--silent", "--show-error", "--location", "--max-time", "120", CORPUS_URL])
        .output()
        .map_err(|error| unavailable(format!("cannot run curl: {error}")))?;
    if !output.status.success() {
        return Err(unavailable(format!(
            "download of {CORPUS_URL} failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    let digest = sha256_hex(&output.stdout);
    if digest != CORPUS_SHA256 {
        return Err(CorpusError::Changed(format!(
            "{CORPUS_URL} has SHA-256 {digest}, expected {CORPUS_SHA256}"
        )));
    }
    // Write through a temporary name so an interrupted run never leaves a short cache file.
    let partial = path.with_extension("part");
    std::fs::write(&partial, &output.stdout)
        .and_then(|()| std::fs::rename(&partial, path))
        .map_err(|error| unavailable(format!("cannot write {}: {error}", path.display())))?;
    Ok(output.stdout)
}

#[expect(
    clippy::disallowed_methods,
    reason = "A skipped conformance run must be visible in the test output."
)]
fn report(message: &str) {
    writeln!(std::io::stderr(), "{message}").expect("write skip notice");
}

fn assert_line_break_fixture(fixture: &str, expected_vectors: usize) {
    let mut vector_count = 0;
    for line in fixture.lines() {
        let body = line.split('#').next().unwrap_or_default().trim();
        if body.is_empty() {
            continue;
        }
        let tokens = body.split_whitespace().collect::<Vec<_>>();
        let markers = tokens
            .iter()
            .filter(|token| **token == "×" || **token == "÷")
            .copied()
            .collect::<Vec<_>>();
        let code_points = tokens
            .iter()
            .filter(|token| **token != "×" && **token != "÷")
            .map(|token| u32::from_str_radix(token, 16).expect("code point"))
            .collect::<Vec<_>>();
        assert_eq!(markers.len(), code_points.len() + 1, "vector {line}");

        let source = code_points
            .iter()
            .map(|code_point| char::from_u32(*code_point).expect("scalar"))
            .collect::<String>();
        let segmented = segment_utf8(source.as_bytes(), default_unicode_profile());
        let boundaries = super::classify_boundaries(segmented.clusters());
        let mut offset = 0;
        for (index, code_point) in code_points.iter().enumerate() {
            offset += char::from_u32(*code_point).expect("scalar").len_utf8();
            let marker = if offset == source.len() {
                "÷"
            } else if let Some(cluster_index) =
                segmented.clusters().iter().position(|cluster| cluster.source_end == offset)
            {
                match boundaries.get(cluster_index).copied() {
                    Some(LineBreakOpportunity::Allowed | LineBreakOpportunity::Mandatory) => "÷",
                    _ => "×",
                }
            } else {
                // Line-break data includes code-point boundaries inside a
                // grapheme, while the renderer intentionally exposes only
                // grapheme-safe opportunities.
                continue;
            };
            assert_eq!(marker, markers[index + 1], "vector {line}");
        }
        vector_count += 1;
    }
    assert_eq!(vector_count, expected_vectors);
}
