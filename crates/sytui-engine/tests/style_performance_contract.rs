#![expect(
    clippy::disallowed_methods,
    clippy::expect_used,
    clippy::print_stderr,
    reason = "Opt-in benchmark diagnostics use the process monotonic clock and environment gate; fixtures use immediate-failure setup."
)]

use std::{
    fs,
    hint::black_box,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::Instant,
};

use sytui_engine::{
    MAX_ARBITRARY_NESTING, MAX_CLASS_NAME_LENGTH, MAX_CLASS_NAME_TOKENS, MAX_UTILITY_LENGTH,
    SourceCandidateKind, SourceDiagnosticKind, SourceScanner, SourceScannerOptions, StyleCache,
    StyleCacheContext, StyleUtilityInterner, UtilityParseErrorKind, canonical_style_catalog,
    tokenize_utility_list,
};

const DIAGNOSTIC_SAMPLES: usize = 9;
static NEXT_FIXTURE_ID: AtomicU64 = AtomicU64::new(1);

fn report_timing(label: &str, samples: &mut [u128]) {
    if std::env::var_os("SYTUI_STYLE_PERF_DIAGNOSTICS").is_none() || samples.is_empty() {
        return;
    }
    samples.sort_unstable();
    let median = samples[samples.len() / 2];
    let p95 = samples[(samples.len() * 95).div_ceil(100).saturating_sub(1)];
    eprintln!("style-perf diagnostic {label}: median={median}ns p95={p95}ns");
}

fn measure<T>(label: &str, mut operation: impl FnMut() -> T) {
    let mut samples = [0_u128; DIAGNOSTIC_SAMPLES];
    for sample in &mut samples {
        let started = Instant::now();
        black_box(operation());
        *sample = started.elapsed().as_nanos();
    }
    report_timing(label, &mut samples);
}

fn near_limit_utility_source() -> String {
    let token = format!("bg-[{}]", "x".repeat(MAX_UTILITY_LENGTH - 6));
    let source = (0..128).map(|_| token.as_str()).collect::<Vec<_>>().join(" ");
    assert!(source.len() < MAX_CLASS_NAME_LENGTH);
    source
}

fn nested_utility_source(depth: usize) -> String {
    format!("bg-{}x{}", "[".repeat(depth), "]".repeat(depth))
}

#[test]
fn utility_parser_workloads_have_structural_bounds_and_fail_closed_admission() {
    let small = "p-4 text-red-500 hover:bg-blue-500";
    let nested = nested_utility_source(MAX_ARBITRARY_NESTING);
    let near_limit = near_limit_utility_source();

    let parsed_small = tokenize_utility_list(small).expect("small utility source");
    let parsed_nested = tokenize_utility_list(&nested).expect("nested utility source");
    let parsed_near_limit = tokenize_utility_list(&near_limit).expect("near-limit utility source");
    assert!(parsed_small.len() <= MAX_CLASS_NAME_TOKENS);
    assert!(parsed_nested.len() <= MAX_CLASS_NAME_TOKENS);
    assert!(parsed_near_limit.len() <= MAX_CLASS_NAME_TOKENS);
    assert!(small.len() <= MAX_CLASS_NAME_LENGTH);
    assert!(nested.len() <= MAX_CLASS_NAME_LENGTH);
    assert!(near_limit.len() <= MAX_CLASS_NAME_LENGTH);

    let too_long = "x".repeat(MAX_CLASS_NAME_LENGTH + 1);
    assert_eq!(
        tokenize_utility_list(&too_long).expect_err("source bound").kind(),
        UtilityParseErrorKind::SourceTooLong
    );
    let too_many = (0..=MAX_CLASS_NAME_TOKENS).map(|_| "p-1").collect::<Vec<_>>().join(" ");
    assert_eq!(
        tokenize_utility_list(&too_many).expect_err("token bound").kind(),
        UtilityParseErrorKind::TooManyTokens
    );
    let oversized = format!("bg-[{}]", "x".repeat(MAX_UTILITY_LENGTH));
    assert_eq!(
        tokenize_utility_list(&oversized).expect_err("utility bound").kind(),
        UtilityParseErrorKind::TokenTooLong
    );
    let too_deep = nested_utility_source(MAX_ARBITRARY_NESTING + 1);
    assert_eq!(
        tokenize_utility_list(&too_deep).expect_err("nesting bound").kind(),
        UtilityParseErrorKind::NestingTooDeep
    );

    measure("utility-small", || tokenize_utility_list(black_box(small)));
    measure("utility-nested", || tokenize_utility_list(black_box(&nested)));
    measure("utility-near-limit", || tokenize_utility_list(black_box(&near_limit)));
}

#[test]
fn interner_and_style_cache_counts_distinguish_hits_from_distinct_sources() {
    let repeated_source = "hover:bg-blue-500 p-4";
    let mut repeated = StyleUtilityInterner::with_max_entries(128);
    for _ in 0..32 {
        repeated.intern(repeated_source).expect("repeated utility source");
    }
    assert_eq!(repeated.len(), 1);
    assert_eq!(repeated.parse_count(), 1);

    let mut distinct = StyleUtilityInterner::with_max_entries(128);
    for index in 0..32 {
        distinct.intern(&format!("w-[{}c]", index + 1)).expect("distinct utility source");
    }
    assert_eq!(distinct.len(), 32);
    assert_eq!(distinct.parse_count(), 32);
    measure("interner-repeated", || repeated.intern(black_box(repeated_source)));
    let mut distinct_sample = 33;
    measure("interner-distinct", || {
        let source = format!("w-[{}c]", black_box(distinct_sample));
        distinct_sample += 1;
        distinct.intern(&source)
    });

    let catalog = canonical_style_catalog().expect("canonical style catalog");
    let theme = sytui_engine::StyleTheme::new();
    let mut cache = StyleCache::with_limits(catalog, 64, 256 * 1024).expect("cache limits");
    for _ in 0..32 {
        cache
            .program(repeated_source, &theme, StyleCacheContext::new())
            .expect("repeated style program");
    }
    let repeated_stats = cache.stats();
    assert_eq!(repeated_stats.parses, 1);
    assert_eq!(repeated_stats.misses, 1);
    assert_eq!(repeated_stats.hits, 31);
    assert!(repeated_stats.entries <= cache.max_entries());
    assert!(repeated_stats.weight <= cache.max_weight());

    let mut distinct_cache =
        StyleCache::with_limits(catalog, 64, 256 * 1024).expect("cache limits");
    for index in 0..32 {
        distinct_cache
            .program(&format!("w-[{}c]", index + 1), &theme, StyleCacheContext::new())
            .expect("distinct style program");
    }
    let distinct_stats = distinct_cache.stats();
    assert_eq!(distinct_stats.parses, 32);
    assert_eq!(distinct_stats.misses, 32);
    assert_eq!(distinct_stats.hits, 0);
    assert!(distinct_stats.entries <= distinct_cache.max_entries());
    assert!(distinct_stats.weight <= distinct_cache.max_weight());
    measure("style-cache-repeated", || {
        cache.program(black_box(repeated_source), &theme, StyleCacheContext::new())
    });
    let mut distinct_cache_sample = 33;
    measure("style-cache-distinct", || {
        let source = format!("w-[{}c]", black_box(distinct_cache_sample));
        distinct_cache_sample += 1;
        distinct_cache.program(&source, &theme, StyleCacheContext::new())
    });
}

struct ScannerFixture {
    root: PathBuf,
}

impl ScannerFixture {
    fn new(name: &str, files: usize) -> Self {
        let root = exclusive_temp_dir(name).expect("exclusive scanner fixture directory");
        let fixture = Self { root };
        fs::create_dir_all(fixture.root.join("src")).expect("scanner fixture directory");
        for index in 0..files {
            let path = fixture.root.join(format!("src/{index:03}.ts"));
            fs::write(path, br#"export const classes = "p-1 text-red-500";"#)
                .expect("scanner fixture source");
        }
        fixture
    }

    fn path(&self) -> &Path {
        &self.root
    }
}

impl Drop for ScannerFixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn exclusive_temp_dir(name: &str) -> std::io::Result<PathBuf> {
    loop {
        let id = NEXT_FIXTURE_ID.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir()
            .join(format!("sytui-style-perf-{name}-{}-{id}", std::process::id()));
        match fs::create_dir(&root) {
            Ok(()) => return Ok(root),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
}

fn scanner_fixture(name: &str, files: usize) -> ScannerFixture {
    ScannerFixture::new(name, files)
}

fn scan_fixture(root: &Path, max_files: usize) -> sytui_engine::SourceScanResult {
    let options = SourceScannerOptions {
        source_globs: vec!["**/*.ts".to_owned()],
        max_files,
        max_candidates: max_files,
        ..SourceScannerOptions::default()
    };
    SourceScanner::new(options).scan(root).expect("scanner fixture scan")
}

#[test]
fn source_scanner_scales_with_file_and_candidate_bounds() {
    let small_root = scanner_fixture("sytui-style-perf-scan-small", 4);
    let large_root = scanner_fixture("sytui-style-perf-scan-large", 16);
    let small = scan_fixture(small_root.path(), 32);
    let large = scan_fixture(large_root.path(), 32);

    assert_eq!(small.files().len(), 4);
    assert_eq!(small.candidates().len(), 4);
    assert_eq!(large.files().len(), 16);
    assert_eq!(large.candidates().len(), 16);
    assert!(small.files().len() <= 32);
    assert!(small.candidates().len() <= 32);
    assert!(large.files().len() <= 32);
    assert!(large.candidates().len() <= 32);
    assert!(small.diagnostics().is_empty());
    assert!(large.diagnostics().is_empty());
    assert!(small.candidates().iter().all(|candidate| {
        candidate.kind() == SourceCandidateKind::String && candidate.source() == "p-1 text-red-500"
    }));

    let capped = scan_fixture(large_root.path(), 8);
    assert_eq!(capped.files().len(), 8);
    assert_eq!(capped.candidates().len(), 8);
    assert!(
        capped
            .diagnostics()
            .iter()
            .any(|diagnostic| { diagnostic.kind() == SourceDiagnosticKind::ScanLimitExceeded })
    );

    measure("scanner-small", || scan_fixture(small_root.path(), 32));
    measure("scanner-large", || scan_fixture(large_root.path(), 32));
}

#[test]
fn scanner_fixtures_are_exclusive_for_parallel_invocations() {
    let workers = (0..8)
        .map(|_| {
            std::thread::spawn(|| {
                let fixture = scanner_fixture("sytui-style-perf-scan-parallel", 2);
                let result = scan_fixture(fixture.path(), 2);
                (fixture, result.files().len(), result.candidates().len())
            })
        })
        .collect::<Vec<_>>();
    for worker in workers {
        let (_fixture, files, candidates) = worker.join().expect("parallel scanner worker");
        assert_eq!(files, 2);
        assert_eq!(candidates, 2);
    }
}
