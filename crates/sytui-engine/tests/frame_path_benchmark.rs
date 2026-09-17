#![expect(
    clippy::disallowed_methods,
    clippy::expect_used,
    clippy::print_stdout,
    reason = "The opt-in native benchmark uses a monotonic clock, stdout NDJSON, and immediate-failure fixtures."
)]

use std::{hint::black_box, time::Instant};

use sytui_engine::{
    CellRole, CompositeFrame, DiffOperation, PaintSurface, RenderCache, RenderCacheKey,
    ScreenBuffer, TextFrame, TextLayoutOptions, TextRun, TextRunBuffer, TextStyle, VisualLayer,
    compose, default_unicode_profile, diff_frames,
};

const BENCHMARK_FORMAT: &str = "sytui.frame-path-benchmark";
const BENCHMARK_REVISION: &str = "0.1";
const WARMUP_SAMPLES: usize = 3;
const MEASURED_SAMPLES: usize = 11;

const STRUCTURAL_COUNTER_FIELD: &str = "structural_counter";
const STRUCTURAL_UNITS_FIELD: &str = "structural_units";
const STRUCTURAL_COUNTER_NAMES: [&str; 3] = ["cache_entries", "screen_cells", "diff_operations"];

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
struct OperationResult {
    hash: u64,
    structural_units: u64,
}

#[derive(Clone, Copy, Default)]
struct Sample {
    elapsed_ns: u64,
    result: OperationResult,
}

struct BenchmarkFixture {
    columns: usize,
    rows: usize,
    one_text: String,
    full_text: String,
    wide_text: String,
    one: CompositeFrame,
    one_changed: CompositeFrame,
    full: CompositeFrame,
    full_changed: CompositeFrame,
    wide: CompositeFrame,
    wide_changed: CompositeFrame,
    resized_before: ScreenBuffer,
    resized_after: ScreenBuffer,
}

impl BenchmarkFixture {
    fn new(columns: usize, rows: usize) -> Self {
        let one_text = repeated_text(columns, rows, b'a');
        let one_changed_text = replace_byte(&one_text, 0, b'b');
        let full_text = repeated_text(columns, rows, b'c');
        let full_changed_text = repeated_text(columns, rows, b'd');
        let wide_text = wide_fixture_text(columns, rows, "界");
        let wide_changed_text = wide_fixture_text(columns, rows, "語");

        let one = composite(&one_text, columns, rows);
        let one_changed = composite(&one_changed_text, columns, rows);
        let full = composite(&full_text, columns, rows);
        let full_changed = composite(&full_changed_text, columns, rows);
        let wide = composite(&wide_text, columns, rows);
        let wide_changed = composite(&wide_changed_text, columns, rows);
        let resized_before =
            composite_screen(&repeated_text(columns - 1, rows, b'e'), columns - 1, rows);
        let resized_after = composite_screen(&repeated_text(columns, rows, b'f'), columns, rows);

        Self {
            columns,
            rows,
            one_text,
            full_text,
            wide_text,
            one,
            one_changed,
            full,
            full_changed,
            wide,
            wide_changed,
            resized_before,
            resized_after,
        }
    }

    fn verify(&self, rebuilt: &Self) {
        assert_eq!(self.columns, rebuilt.columns);
        assert_eq!(self.rows, rebuilt.rows);
        assert_eq!(self.one_text, rebuilt.one_text);
        assert_eq!(self.full_text, rebuilt.full_text);
        assert_eq!(self.wide_text, rebuilt.wide_text);
        assert_eq!(hash_screen(self.one.screen()), hash_screen(rebuilt.one.screen()));
        assert_eq!(hash_screen(self.full.screen()), hash_screen(rebuilt.full.screen()));
        assert_eq!(hash_screen(self.wide.screen()), hash_screen(rebuilt.wide.screen()));
        assert_eq!(hash_screen(&self.resized_after), hash_screen(&rebuilt.resized_after));
    }
}

fn repeated_text(columns: usize, rows: usize, byte: u8) -> String {
    std::iter::repeat_n(byte as char, columns.saturating_mul(rows)).collect()
}

fn replace_byte(source: &str, index: usize, replacement: u8) -> String {
    let mut bytes = source.as_bytes().to_vec();
    bytes[index] = replacement;
    String::from_utf8(bytes).expect("ASCII fixture")
}

fn wide_fixture_text(columns: usize, rows: usize, glyph: &str) -> String {
    std::iter::repeat_n(glyph, columns.saturating_mul(rows) / 2).collect::<String>()
}

fn text_frame(text: &str, columns: usize) -> TextFrame {
    let run = TextRun::new(text, TextStyle::new(7)).expect("bounded benchmark run");
    TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("benchmark text buffer")
        .layout(columns, TextLayoutOptions::default())
        .expect("benchmark text frame")
}

fn composite(text: &str, columns: usize, rows: usize) -> CompositeFrame {
    let frame = text_frame(text, columns);
    assert_eq!((frame.columns(), frame.rows()), (columns, rows));
    compose(columns, rows, &[PaintSurface::new(frame, VisualLayer::Content, 0)])
        .expect("benchmark composition")
}

fn composite_screen(text: &str, columns: usize, rows: usize) -> ScreenBuffer {
    composite(text, columns, rows).screen().clone()
}

fn hash_bytes(mut hash: u64, bytes: &[u8]) -> u64 {
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

fn hash_u64(hash: u64, value: u64) -> u64 {
    hash_bytes(hash, &value.to_le_bytes())
}

fn hash_screen(screen: &ScreenBuffer) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    hash = hash_u64(hash, screen.columns() as u64);
    hash = hash_u64(hash, screen.rows() as u64);
    for cell in screen.cells() {
        hash = hash_u64(
            hash,
            match cell.role() {
                CellRole::Empty => 0,
                CellRole::Head => 1,
                CellRole::Continuation { .. } => 2,
            },
        );
        if let CellRole::Continuation { head_column } = cell.role() {
            hash = hash_u64(hash, head_column as u64);
        }
        hash = hash_u64(hash, cell.style().id());
        for flag in [cell.selected(), cell.selectable(), cell.cursor()] {
            hash = hash_u64(hash, u64::from(flag));
        }
        if let Some(glyph_id) = cell.glyph_id() {
            hash = hash_u64(hash, glyph_id.value());
            if let Some(glyph) = screen.glyph(glyph_id) {
                hash = hash_u64(hash, glyph.width() as u64);
                hash = hash_bytes(hash, glyph.text().as_bytes());
            }
        }
    }
    hash
}

fn hash_diff(diff: &sytui_engine::FrameDiff) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    let (columns, rows) = diff.dimensions();
    hash = hash_u64(hash, columns as u64);
    hash = hash_u64(hash, rows as u64);
    for operation in diff.operations() {
        match operation {
            DiffOperation::Resize { columns, rows } => {
                hash = hash_u64(hash, 0);
                hash = hash_u64(hash, *columns as u64);
                hash = hash_u64(hash, *rows as u64);
            }
            DiffOperation::ReplaceSpan(replacement) => {
                hash = hash_u64(hash, 1);
                hash = hash_u64(hash, replacement.row as u64);
                hash = hash_u64(hash, replacement.column as u64);
                hash = hash_u64(hash, replacement.old_width as u64);
                if let Some(patch) = &replacement.new {
                    hash = hash_u64(hash, 1);
                    hash = hash_u64(hash, patch.glyph_id.value());
                    hash = hash_bytes(hash, patch.text.as_bytes());
                    hash = hash_u64(hash, patch.width as u64);
                    hash = hash_u64(hash, patch.style.id());
                    hash = hash_u64(hash, u64::from(patch.selected));
                    hash = hash_u64(hash, u64::from(patch.cursor));
                } else {
                    hash = hash_u64(hash, 0);
                }
            }
            DiffOperation::ReplaceStyle(replacement) => {
                hash = hash_u64(hash, 2);
                hash = hash_u64(hash, replacement.row as u64);
                hash = hash_u64(hash, replacement.column as u64);
                hash = hash_u64(hash, replacement.width as u64);
                hash = hash_u64(hash, replacement.style.id());
            }
        }
    }
    hash
}

fn measure(mut operation: impl FnMut() -> OperationResult) -> Sample {
    let started = Instant::now();
    let result = black_box(operation());
    let elapsed_ns =
        u64::try_from(started.elapsed().as_nanos()).expect("benchmark duration fits u64");
    Sample { elapsed_ns, result }
}

fn percentile(samples: &[Sample; MEASURED_SAMPLES], percentile: usize) -> Sample {
    let mut sorted = *samples;
    sorted.sort_unstable_by_key(|sample| sample.elapsed_ns);
    sorted[(MEASURED_SAMPLES * percentile).div_ceil(100).saturating_sub(1)]
}

fn report(
    columns: usize,
    rows: usize,
    operation: &str,
    structural_counter: &str,
    expected_hash: u64,
    expected_structural_units: u64,
    mut operation_fn: impl FnMut() -> OperationResult,
) {
    assert_structural_counter_schema();
    assert!(STRUCTURAL_COUNTER_NAMES.contains(&structural_counter));
    for _ in 0..WARMUP_SAMPLES {
        assert_eq!(
            black_box(operation_fn()),
            OperationResult { hash: expected_hash, structural_units: expected_structural_units }
        );
    }
    let mut samples = [Sample::default(); MEASURED_SAMPLES];
    for sample in &mut samples {
        *sample = measure(&mut operation_fn);
        assert_eq!(
            sample.result,
            OperationResult { hash: expected_hash, structural_units: expected_structural_units }
        );
    }
    let median = percentile(&samples, 50);
    let p95 = percentile(&samples, 95);
    println!(
        "{{\"format\":\"{BENCHMARK_FORMAT}\",\"revision\":\"{BENCHMARK_REVISION}\",\"columns\":{columns},\"rows\":{rows},\"operation\":\"{operation}\",\"samples\":{MEASURED_SAMPLES},\"warmup\":{WARMUP_SAMPLES},\"median_ns\":{},\"p95_ns\":{},\"{STRUCTURAL_COUNTER_FIELD}\":\"{structural_counter}\",\"{STRUCTURAL_UNITS_FIELD}\":{expected_structural_units},\"result_hash\":{expected_hash}}}",
        median.elapsed_ns, p95.elapsed_ns,
    );
}

fn units(value: usize) -> u64 {
    u64::try_from(value).expect("structural count fits u64")
}

fn assert_structural_counter_schema() {
    assert_eq!(STRUCTURAL_COUNTER_FIELD, "structural_counter");
    assert_eq!(STRUCTURAL_UNITS_FIELD, "structural_units");
    for name in STRUCTURAL_COUNTER_NAMES {
        assert!(!name.contains("alloc"));
    }
}

fn report_fixture(fixture: &BenchmarkFixture) {
    let dimensions = (fixture.columns, fixture.rows);
    let one_hash = hash_screen(fixture.one.screen());
    let one_changed_hash = hash_screen(fixture.one_changed.screen());
    let full_hash = hash_screen(fixture.full.screen());
    let full_changed_hash = hash_screen(fixture.full_changed.screen());
    let wide_hash = hash_screen(fixture.wide.screen());
    let wide_changed_hash = hash_screen(fixture.wide_changed.screen());
    let one_diff =
        diff_frames(Some(fixture.one.screen()), fixture.one_changed.screen()).expect("one diff");
    let full_diff =
        diff_frames(Some(fixture.full.screen()), fixture.full_changed.screen()).expect("full diff");
    let wide_diff =
        diff_frames(Some(fixture.wide.screen()), fixture.wide_changed.screen()).expect("wide diff");
    let resize_diff =
        diff_frames(Some(&fixture.resized_before), &fixture.resized_after).expect("resize diff");
    let one_diff_hash = hash_diff(&one_diff);
    let full_diff_hash = hash_diff(&full_diff);
    let wide_diff_hash = hash_diff(&wide_diff);
    let resize_diff_hash = hash_diff(&resize_diff);

    report(dimensions.0, dimensions.1, "cache_hit", "cache_entries", full_hash, 1, {
        let key = RenderCacheKey::new(
            1,
            u16::try_from(dimensions.0).expect("benchmark columns fit u16"),
            default_unicode_profile(),
        );
        let mut cache = RenderCache::new(2, usize::MAX).expect("cache");
        assert!(cache.insert(key, fixture.full.clone()));
        move || {
            let frame = cache.get(key).expect("cache hit");
            OperationResult {
                hash: hash_screen(frame.screen()),
                structural_units: units(cache.stats().entries),
            }
        }
    });
    report(dimensions.0, dimensions.1, "cache_miss", "cache_entries", full_hash, 1, {
        let key = RenderCacheKey::new(
            1,
            u16::try_from(dimensions.0).expect("benchmark columns fit u16"),
            default_unicode_profile(),
        );
        let mut cache = RenderCache::new(2, usize::MAX).expect("cache");
        move || {
            cache.clear();
            let composite = cache.get(key).unwrap_or_else(|| {
                let composed = composite(&fixture.full_text, fixture.columns, fixture.rows);
                assert!(cache.insert(key, composed.clone()));
                composed
            });
            let hash = hash_screen(composite.screen());
            let result = OperationResult { hash, structural_units: units(cache.stats().entries) };
            cache.clear();
            result
        }
    });
    report(
        dimensions.0,
        dimensions.1,
        "compose_one",
        "screen_cells",
        one_hash,
        units(fixture.one.screen().cell_count()),
        || {
            let frame = composite(&fixture.one_text, fixture.columns, fixture.rows);
            OperationResult {
                hash: hash_screen(frame.screen()),
                structural_units: units(frame.screen().cell_count()),
            }
        },
    );
    report(
        dimensions.0,
        dimensions.1,
        "compose_full",
        "screen_cells",
        full_hash,
        units(fixture.full.screen().cell_count()),
        || {
            let frame = composite(&fixture.full_text, fixture.columns, fixture.rows);
            OperationResult {
                hash: hash_screen(frame.screen()),
                structural_units: units(frame.screen().cell_count()),
            }
        },
    );
    report(
        dimensions.0,
        dimensions.1,
        "compose_wide",
        "screen_cells",
        wide_hash,
        units(fixture.wide.screen().cell_count()),
        || {
            let frame = composite(&fixture.wide_text, fixture.columns, fixture.rows);
            OperationResult {
                hash: hash_screen(frame.screen()),
                structural_units: units(frame.screen().cell_count()),
            }
        },
    );
    report(
        dimensions.0,
        dimensions.1,
        "diff_one",
        "diff_operations",
        one_diff_hash,
        units(one_diff.operation_count()),
        || {
            let diff = diff_frames(Some(fixture.one.screen()), fixture.one_changed.screen())
                .expect("one diff");
            OperationResult {
                hash: hash_diff(&diff),
                structural_units: units(diff.operation_count()),
            }
        },
    );
    report(
        dimensions.0,
        dimensions.1,
        "diff_full",
        "diff_operations",
        full_diff_hash,
        units(full_diff.operation_count()),
        || {
            let diff = diff_frames(Some(fixture.full.screen()), fixture.full_changed.screen())
                .expect("full diff");
            OperationResult {
                hash: hash_diff(&diff),
                structural_units: units(diff.operation_count()),
            }
        },
    );
    report(
        dimensions.0,
        dimensions.1,
        "diff_wide",
        "diff_operations",
        wide_diff_hash,
        units(wide_diff.operation_count()),
        || {
            let diff = diff_frames(Some(fixture.wide.screen()), fixture.wide_changed.screen())
                .expect("wide diff");
            OperationResult {
                hash: hash_diff(&diff),
                structural_units: units(diff.operation_count()),
            }
        },
    );
    report(
        dimensions.0,
        dimensions.1,
        "diff_resize",
        "diff_operations",
        resize_diff_hash,
        units(resize_diff.operation_count()),
        || {
            let diff = diff_frames(Some(&fixture.resized_before), &fixture.resized_after)
                .expect("resize diff");
            OperationResult {
                hash: hash_diff(&diff),
                structural_units: units(diff.operation_count()),
            }
        },
    );
    assert_ne!(one_changed_hash, one_hash);
    assert_ne!(full_changed_hash, full_hash);
    assert_ne!(wide_changed_hash, wide_hash);
}

#[test]
fn frame_path_fixtures_are_bounded_and_deterministic() {
    assert_structural_counter_schema();
    let first_small = BenchmarkFixture::new(80, 24);
    let second_small = BenchmarkFixture::new(80, 24);
    first_small.verify(&second_small);
    let first_large = BenchmarkFixture::new(240, 80);
    let second_large = BenchmarkFixture::new(240, 80);
    first_large.verify(&second_large);

    let one_diff = diff_frames(Some(first_small.one.screen()), first_small.one_changed.screen())
        .expect("one diff");
    assert_eq!(one_diff.operation_count(), 1);
    let full_diff = diff_frames(Some(first_small.full.screen()), first_small.full_changed.screen())
        .expect("full diff");
    assert!(full_diff.operation_count() > one_diff.operation_count());
    let wide_diff = diff_frames(Some(first_small.wide.screen()), first_small.wide_changed.screen())
        .expect("wide diff");
    assert!(wide_diff.operation_count() > 0);
    let resize_diff = diff_frames(Some(&first_small.resized_before), &first_small.resized_after)
        .expect("resize diff");
    assert!(matches!(resize_diff.operations().first(), Some(DiffOperation::Resize { .. })));

    if std::env::var_os("SYTUI_FRAME_PATH_BENCHMARK").is_some() {
        report_fixture(&first_small);
        report_fixture(&first_large);
    }
}

#[test]
fn frame_path_schema_rejects_allocation_claims() {
    assert_structural_counter_schema();
    assert!(!STRUCTURAL_COUNTER_FIELD.contains("alloc"));
    assert!(!STRUCTURAL_UNITS_FIELD.contains("alloc"));
}
