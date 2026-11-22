//! Frame-time and byte benchmark for the retained engine.
//!
//! Run through `node scripts/bench/run.mjs`, or directly:
//! `cargo bench -p sytui-engine --features perf-spans --bench frame_bench -- [--frames N] [--only NAME] [--json PATH]`.
//! Every sample is one `apply -> layout -> commit` frame; stage times come from
//! `sytui_engine::perf_spans` and bytes are the ANSI bytes the frame emits.

#![expect(
    clippy::expect_used,
    clippy::disallowed_methods,
    unsafe_code,
    reason = "A benchmark binary fails immediately on bad setup, owns the clock, stdout and environment, and counts allocations through a forwarding global allocator."
)]

#[path = "support/config.rs"]
mod config;
#[path = "support/workloads.rs"]
mod workloads;

use std::{
    alloc::{GlobalAlloc, Layout, System},
    fmt::Write as _,
    io::Write as _,
    sync::atomic::{AtomicUsize, Ordering},
    time::Instant,
};
use sytui_engine::SaturatingFrom;

use sytui_engine::{
    Engine, FramePipelineOptions, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
    perf_spans::{self, STAGES},
};

use sytui_protocol::MutationBatch;
use workloads::{Dashboard, Document, Leaves, Transcript};
/// Forwards to the system allocator and counts requested bytes, so a frame's allocation is a measured number.
struct CountingAllocator;

static ALLOCATED_BYTES: AtomicUsize = AtomicUsize::new(0);

// SAFETY: every method forwards unchanged to `System`, which upholds the `GlobalAlloc` contract.
unsafe impl GlobalAlloc for CountingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        ALLOCATED_BYTES.fetch_add(layout.size(), Ordering::Relaxed);
        // SAFETY: the caller's layout contract is forwarded unchanged.
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        // SAFETY: `ptr` and `layout` come from a matching `alloc` call on `System`.
        unsafe { System.dealloc(ptr, layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        ALLOCATED_BYTES.fetch_add(new_size, Ordering::Relaxed);
        // SAFETY: `ptr` and `layout` come from a matching `alloc` call on `System`.
        unsafe { System.realloc(ptr, layout, new_size) }
    }
}

#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;

fn allocated() -> usize {
    ALLOCATED_BYTES.load(Ordering::Relaxed)
}

const STAGE_NAMES: [&str; STAGES] =
    ["layout", "paint", "graphics_plan", "cell_backend", "diff", "ansi"];
const WARMUP_FRAMES: usize = 20;
const DEFAULT_MESSAGES: usize = 150;
const DASHBOARD_CARD_ROWS: usize = 12;
const COLUMNS: u16 = 120;
const ROWS: u16 = 40;
const CELL: (u32, u32) = (8, 16);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Route {
    Cell,
    Kitty,
}

impl Route {
    const fn name(self) -> &'static str {
        match self {
            Self::Cell => "cell",
            Self::Kitty => "kitty",
        }
    }
}

#[derive(Clone, Debug, Default)]
struct Sample {
    apply_ns: u64,
    layout_ns: u64,
    commit_ns: u64,
    stages: [u64; STAGES],
    layout_alloc_bytes: usize,
    frame_alloc_bytes: usize,
    bytes: usize,
    resource_bytes: usize,
    resources: usize,
    damage: usize,
    solved_nodes: usize,
    intrinsic_misses: usize,
}

impl Sample {
    const fn total_ns(&self) -> u64 {
        self.apply_ns + self.layout_ns + self.commit_ns
    }
}

struct Session {
    engine: Engine,
    columns: u16,
    rows: u16,
    route: Route,
    last_ansi: Vec<u8>,
}

/// Transcript length override: `SYTUI_BENCH_MESSAGES`.
fn messages() -> usize {
    config::messages().unwrap_or(DEFAULT_MESSAGES)
}

fn nanos(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_nanos()).unwrap_or(u64::MAX)
}

fn geometry(layout: &sytui_engine::LayoutResult) -> PixelGeometry {
    let generation = PixelGeometryGeneration::new(1, "bench", 1).expect("generation");
    let cell = PixelDimensions::try_new(CELL.0, CELL.1).expect("cell");
    let window =
        PixelDimensions::try_new(layout.viewport.columns * CELL.0, layout.viewport.rows * CELL.1)
            .expect("window");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(cell, generation.clone()),
        PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .expect("witness");
    PixelGeometry::from_observed(layout, Some(&witness), &generation)
        .expect("projection")
        .expect("geometry")
}

impl Session {
    fn new(route: Route, columns: u16, rows: u16, initial: &[MutationBatch]) -> Self {
        let mut session =
            Self { engine: Engine::new(), columns, rows, route, last_ansi: Vec::new() };
        for batch in initial {
            session.frame(Some(batch));
        }
        session
    }

    /// Apply an optional batch, solve layout and commit one frame.
    fn frame(&mut self, batch: Option<&MutationBatch>) -> Sample {
        let mut sample = Sample::default();
        #[expect(clippy::let_underscore_must_use, reason = "the call is made for its side effect")]
        let _ = perf_spans::take();
        let allocated_before = allocated();
        let started = Instant::now();
        if let Some(batch) = batch {
            self.engine.apply_batch(batch).expect("apply");
        }
        sample.apply_ns = nanos(started);
        let viewport =
            LayoutViewport { columns: u32::from(self.columns), rows: u32::from(self.rows) };
        let (solved, misses) = (
            self.engine.layout_work_stats().solved_nodes,
            self.engine.intrinsic_measurement_stats().misses,
        );
        let allocated_before_layout = allocated();
        let started = Instant::now();
        let layout = self.engine.layout(viewport).expect("layout");
        sample.layout_ns = nanos(started);
        sample.layout_alloc_bytes = allocated() - allocated_before_layout;
        sample.solved_nodes = self.engine.layout_work_stats().solved_nodes - solved;
        sample.intrinsic_misses = self.engine.intrinsic_measurement_stats().misses - misses;
        let mut options = FramePipelineOptions::new(self.columns);
        options.ansi.maximum_bytes = 8 * 1024 * 1024;
        let started = Instant::now();
        let frame = match self.route {
            Route::Cell => self.engine.commit_frame_with_options(options),
            Route::Kitty => {
                self.engine.commit_frame_with_pixel_geometry(options, geometry(&layout))
            }
        }
        .expect("commit");
        sample.commit_ns = nanos(started);
        sample.stages = perf_spans::take();
        sample.frame_alloc_bytes = allocated() - allocated_before;
        sample.bytes = frame.ansi().bytes().len();
        self.last_ansi.clear();
        self.last_ansi.extend_from_slice(frame.ansi().bytes());
        sample.resources = frame.graphics().resources().len();
        sample.resource_bytes = frame.graphics().resource_bytes();
        sample.damage = frame.graphics().damage().len();
        sample
    }

    /// Text of the last committed frame, for `--show` sanity checks.
    fn screen_text(&mut self) -> String {
        let frame = self.engine.commit_frame_with_options(FramePipelineOptions::new(self.columns));
        let Ok(frame) = frame else { return String::new() };
        let screen = frame.screen();
        let mut out = String::new();
        for row in 0..screen.rows() {
            for column in 0..screen.columns() {
                out.push_str(screen.text_at(row, column).unwrap_or(" "));
            }
            out.push('\n');
        }
        out
    }

    fn resize(&mut self, columns: u16, rows: u16) {
        self.columns = columns;
        self.rows = rows;
    }
}

struct Stats {
    median: f64,
    p95: f64,
    max: f64,
}

fn stats(mut values: Vec<f64>) -> Stats {
    values.sort_by(f64::total_cmp);
    let at = |fraction: f64| {
        let index = usize::saturating_from((f64::saturating_from(values.len()) * fraction).ceil())
            .saturating_sub(1);
        values.get(index).copied().unwrap_or(0.0)
    };
    Stats { median: at(0.5), p95: at(0.95), max: values.last().copied().unwrap_or(0.0) }
}

struct Report {
    name: String,
    samples: Vec<Sample>,
}

impl Report {
    fn column(&self, pick: impl Fn(&Sample) -> f64) -> Stats {
        stats(self.samples.iter().map(pick).collect())
    }

    fn json(&self) -> String {
        let micros = |pick: &dyn Fn(&Sample) -> u64| {
            let s = self.column(|sample| f64::saturating_from(pick(sample)) / 1_000.0);
            format!("{{\"median\":{:.1},\"p95\":{:.1},\"max\":{:.1}}}", s.median, s.p95, s.max)
        };
        let bytes = |pick: &dyn Fn(&Sample) -> usize| {
            let s = self.column(|sample| f64::saturating_from(pick(sample)));
            format!("{{\"median\":{:.0},\"p95\":{:.0},\"max\":{:.0}}}", s.median, s.p95, s.max)
        };
        let mut out = format!("{{\"name\":\"{}\",\"frames\":{},", self.name, self.samples.len());
        write!(out, "\"totalUs\":{},", micros(&Sample::total_ns))
            .expect("writing to a String cannot fail");
        write!(out, "\"applyUs\":{},", micros(&|s| s.apply_ns))
            .expect("writing to a String cannot fail");
        write!(out, "\"layoutUs\":{},", micros(&|s| s.layout_ns))
            .expect("writing to a String cannot fail");
        write!(out, "\"commitUs\":{},", micros(&|s| s.commit_ns))
            .expect("writing to a String cannot fail");
        out.push_str("\"stagesUs\":{");
        for (index, name) in STAGE_NAMES.iter().enumerate() {
            if index > 0 {
                out.push(',');
            }
            write!(out, "\"{name}\":{}", micros(&|s| s.stages[index]))
                .expect("writing to a String cannot fail");
        }
        write!(out, "}},\"bytes\":{},", bytes(&|s| s.bytes))
            .expect("writing to a String cannot fail");
        write!(out, "\"graphicsResourceBytes\":{},", bytes(&|s| s.resource_bytes))
            .expect("writing to a String cannot fail");
        write!(out, "\"graphicsResources\":{},", bytes(&|s| s.resources))
            .expect("writing to a String cannot fail");
        write!(out, "\"graphicsDamageRects\":{},", bytes(&|s| s.damage))
            .expect("writing to a String cannot fail");
        write!(out, "\"layoutAllocBytes\":{},", bytes(&|s| s.layout_alloc_bytes))
            .expect("writing to a String cannot fail");
        write!(out, "\"frameAllocBytes\":{}}}", bytes(&|s| s.frame_alloc_bytes))
            .expect("writing to a String cannot fail");
        out
    }

    fn row(&self) -> String {
        let total = self.column(|s| f64::saturating_from(s.total_ns()) / 1_000.0);
        let bytes = self.column(|s| f64::saturating_from(s.bytes));
        let layout_alloc = self.column(|s| f64::saturating_from(s.layout_alloc_bytes)).median;
        let frame_alloc = self.column(|s| f64::saturating_from(s.frame_alloc_bytes)).median;
        let stage =
            |index: usize| self.column(|s| f64::saturating_from(s.stages[index]) / 1_000.0).median;
        format!(
            "{:<26} {:>6} {:>9.0} {:>9.0} {:>9.0} | lay {:>6.0} pnt {:>6.0} gfx {:>6.0} cel {:>6.0} dif {:>5.0} ans {:>5.0} | {:>8.0} {:>8.0} | alloc layout {:>9.0} frame {:>9.0}",
            self.name,
            self.samples.len(),
            total.median,
            total.p95,
            total.max,
            stage(0),
            stage(1),
            stage(2),
            stage(3),
            stage(4),
            stage(5),
            bytes.median,
            bytes.p95,
            layout_alloc,
            frame_alloc,
        )
    }
}

/// Run `frames` measured steps after the warm-up; a step returns `None` to skip recording.
fn measure(
    name: &str,
    session: &mut Session,
    frames: usize,
    mut step: impl FnMut(usize, &mut Session) -> Option<Sample>,
) -> Report {
    let mut samples = Vec::with_capacity(frames);
    // The runtime commit edits a fork of the committed engine, which it keeps until the commit
    // lands; `SYTUI_BENCH_HOLD_CLONE` reproduces that fork per frame.
    let hold_clone = config::hold_clone();
    for index in 0..frames + WARMUP_FRAMES {
        let held = hold_clone.then(|| {
            let mut fork = session.engine.fork_for_commit();
            std::mem::swap(&mut session.engine, &mut fork);
            fork
        });
        let sample = step(index, session);
        drop(std::hint::black_box(held));
        if index >= WARMUP_FRAMES {
            samples.extend(sample);
        }
    }
    if std::env::args().any(|arg| arg == "--stats") {
        let started = Instant::now();
        let copies = config::clones().unwrap_or(20);
        for _ in 0..copies {
            drop(std::hint::black_box(session.engine.clone()));
        }
        writeln!(std::io::stdout(), "  engine clone+drop: {}us", nanos(started) / 1_000 / copies)
            .expect("stdout is writable");
        let mut slowest: Vec<(usize, &Sample)> = samples.iter().enumerate().collect();
        slowest.sort_by_key(|(_, sample)| std::cmp::Reverse(sample.total_ns()));
        for (index, sample) in slowest.iter().take(4) {
            writeln!(
                std::io::stdout(),
                "  slow frame {index}: {}us apply {} layout {} commit {} stages {:?} bytes {} solved {} intrinsic-misses {}",
                sample.total_ns() / 1_000,
                sample.apply_ns / 1_000,
                sample.layout_ns / 1_000,
                sample.commit_ns / 1_000,
                sample.stages.map(|nanos| nanos / 1_000),
                sample.bytes,
                sample.solved_nodes,
                sample.intrinsic_misses
            ).expect("stdout is writable");
        }
        let head: String = session
            .last_ansi
            .iter()
            .take(700)
            .flat_map(|b| std::ascii::escape_default(*b))
            .map(char::from)
            .collect();
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the test asserts the resulting state, not the call result"
        )]
        let _ =
            writeln!(std::io::stdout(), "  last ansi ({} bytes): {head}", session.last_ansi.len());
        writeln!(
            std::io::stdout(),
            "{name}/{}: layout {:?} intrinsic {:?} render-cache {:?}",
            session.route.name(),
            session.engine.layout_work_stats(),
            session.engine.intrinsic_measurement_stats(),
            session.engine.render_cache_stats()
        )
        .expect("stdout is writable");
    }
    if std::env::args().any(|arg| arg == "--show") && session.route == Route::Cell {
        writeln!(std::io::stdout(), "{}", session.screen_text()).expect("stdout is writable");
    }
    Report { name: format!("{name}/{}", session.route.name()), samples }
}

fn transcript_session(route: Route) -> (Session, Transcript) {
    let (transcript, initial) = Transcript::build(COLUMNS, ROWS, messages());
    (Session::new(route, COLUMNS, ROWS, &initial), transcript)
}

fn streaming(route: Route, frames: usize) -> Report {
    let (mut session, mut transcript) = transcript_session(route);
    measure("stream", &mut session, frames, |_, session| {
        let ops = transcript.stream_tick();
        Some(session.frame(Some(&transcript.commit(ops))))
    })
}

/// Keystrokes land in the same batch as a streaming tick every third frame.
fn typing(route: Route, frames: usize) -> Report {
    let (mut session, mut transcript) = transcript_session(route);
    measure("typing-while-streaming", &mut session, frames, |index, session| {
        let mut ops = transcript.stream_tick();
        let typed = index % 3 == 0;
        if typed {
            ops.extend(transcript.keystroke());
        }
        let sample = session.frame(Some(&transcript.commit(ops)));
        typed.then_some(sample)
    })
}

fn dashboard_session(route: Route) -> (Session, Dashboard) {
    let (dashboard, initial) = Dashboard::build(COLUMNS, ROWS, DASHBOARD_CARD_ROWS);
    (Session::new(route, COLUMNS, ROWS, &initial), dashboard)
}

fn dashboard_idle(route: Route, frames: usize) -> Report {
    let (mut session, _) = dashboard_session(route);
    measure("dashboard-idle", &mut session, frames, |_, session| Some(session.frame(None)))
}

fn dashboard_hover(route: Route, frames: usize) -> Report {
    let (mut session, mut dashboard) = dashboard_session(route);
    measure("dashboard-hover", &mut session, frames, |index, session| {
        let batch = dashboard.hover((index / 2) % 8, index % 2 == 0);
        Some(session.frame(Some(&batch)))
    })
}

fn dashboard_metrics(route: Route, frames: usize) -> Report {
    let (mut session, mut dashboard) = dashboard_session(route);
    measure("dashboard-metrics", &mut session, frames, |index, session| {
        let batch = dashboard.metrics(index);
        Some(session.frame(Some(&batch)))
    })
}

fn dashboard_scroll(route: Route, frames: usize) -> Report {
    let (mut session, mut dashboard) = dashboard_session(route);
    measure("dashboard-scroll", &mut session, frames, |index, session| {
        let row = i64::try_from((index % 60) * 2).expect("row");
        let batch = dashboard.scroll_to(row);
        Some(session.frame(Some(&batch)))
    })
}

/// Terminal resize storm over a long transcript: every frame has a new size.
fn resize_storm(route: Route, frames: usize) -> Report {
    let (mut session, mut transcript) = transcript_session(route);
    measure("resize-storm", &mut session, frames, |index, session| {
        let columns = 60 + u16::try_from((index * 7) % 141).expect("columns");
        let rows = 20 + u16::try_from((index * 5) % 41).expect("rows");
        session.resize(columns, rows);
        let ops = transcript.resize(columns, rows);
        Some(session.frame(Some(&transcript.commit(ops))))
    })
}

const LEAVES: usize = 2_000;

fn leaves_session(route: Route) -> (Session, Leaves) {
    let (leaves, initial) = Leaves::build(COLUMNS, ROWS, LEAVES);
    (Session::new(route, COLUMNS, ROWS, &initial), leaves)
}

/// The counter text keeps its width: the node's box does not move.
fn leaf_same_width(route: Route, frames: usize) -> Report {
    let (mut session, mut leaves) = leaves_session(route);
    measure("leaf-same-width", &mut session, frames, |index, session| {
        Some(session.frame(Some(&leaves.set_counter(&format!("keys: {}", index % 10)))))
    })
}

/// The counter text alternates between one and two digits: its width changes every frame.
fn leaf_width_change(route: Route, frames: usize) -> Report {
    let (mut session, mut leaves) = leaves_session(route);
    measure("leaf-width-change", &mut session, frames, |index, session| {
        let value = if index % 2 == 0 { "keys: 9" } else { "keys: 10" };
        Some(session.frame(Some(&leaves.set_counter(value))))
    })
}

const DOCUMENT_LINES: usize = 5_000;

/// Streaming append into the last block of a fully mounted 5,000-line document.
fn append_document(route: Route, frames: usize) -> Report {
    let (mut document, initial) = Document::build(COLUMNS, ROWS, DOCUMENT_LINES);
    let mut session = Session::new(route, COLUMNS, ROWS, &initial);
    measure("append-5000", &mut session, frames, |_, session| {
        Some(session.frame(Some(&Document::commit(document.stream_tick()))))
    })
}

type Scenario = fn(Route, usize) -> Report;

const SCENARIOS: [(&str, Scenario); 10] = [
    ("leaf-same-width", leaf_same_width),
    ("leaf-width-change", leaf_width_change),
    ("stream", streaming),
    ("append-5000", append_document),
    ("typing-while-streaming", typing),
    ("dashboard-idle", dashboard_idle),
    ("dashboard-hover", dashboard_hover),
    ("dashboard-metrics", dashboard_metrics),
    ("dashboard-scroll", dashboard_scroll),
    ("resize-storm", resize_storm),
];

fn main() {
    let mut frames = 300;
    let mut only: Option<String> = None;
    let mut json: Option<String> = None;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--frames" => frames = args.next().and_then(|v| v.parse().ok()).unwrap_or(frames),
            "--only" => only = args.next(),
            "--json" => json = args.next(),
            _ => {}
        }
    }
    let mut stdout = std::io::stdout().lock();
    writeln!(
        stdout,
        "{:<26} {:>6} {:>9} {:>9} {:>9} | stage medians (us) | ANSI bytes median / p95",
        "scenario/route", "frames", "med us", "p95 us", "max us"
    )
    .expect("stdout is writable");
    let mut reports = Vec::new();
    for (name, run) in SCENARIOS {
        if only.as_deref().is_some_and(|filter| !name.contains(filter)) {
            continue;
        }
        for route in [Route::Cell, Route::Kitty] {
            let report = run(route, frames);
            writeln!(stdout, "{}", report.row()).expect("stdout is writable");
            reports.push(report);
        }
    }
    if let Some(path) = json {
        let body = reports.iter().map(Report::json).collect::<Vec<_>>().join(",");
        let machine = format!(
            "{{\"frames\":{frames},\"warmup\":{WARMUP_FRAMES},\"columns\":{COLUMNS},\"rows\":{ROWS},\"profile\":\"{}\",\"scenarios\":[{body}]}}",
            if cfg!(debug_assertions) { "debug" } else { "release" }
        );
        std::fs::write(path, machine).expect("write json");
    }
}
