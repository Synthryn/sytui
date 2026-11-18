//! Kitty-route wire-byte and commit-time benchmark (`cargo test --release -p sytui-native-session --lib kitty_bench -- --ignored --nocapture`).
//!
//! Dashboard scrolling is not replayed: every scroll uploads new images and the
//! injected terminal never answers Kitty queries, so the bridge's reply budget ends the run.
//!
//! Replays the shared engine workloads through the real native graphics bridge
//! so the reported bytes are what would be written to the terminal.

#![expect(
    clippy::disallowed_methods,
    reason = "The benchmark owns its wall clock and writes its report to stderr."
)]

use std::{io::Write as _, sync::atomic::AtomicBool, time::Instant};
use sytui_engine::SaturatingFrom;

use sytui_engine::{
    Engine, FramePipelineOptions, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
};
use sytui_protocol::MutationBatch;

use super::super::NativeTerminal;

#[path = "../../../../sytui-engine/benches/support/workloads.rs"]
#[expect(dead_code, reason = "The Kitty replay uses only the transcript and dashboard workloads.")]
mod workloads;

const COLUMNS: u16 = 120;
const ROWS: u16 = 40;
const CELL: (u32, u32) = (8, 16);
const FRAMES: usize = 200;
const WARMUP: usize = 20;

struct Replay {
    engine: Engine,
    terminal: NativeTerminal,
}

impl Replay {
    fn new(initial: &[MutationBatch]) -> Self {
        let mut terminal =
            NativeTerminal::new_injected(COLUMNS, ROWS, 64 * 1024 * 1024).expect("terminal");
        terminal
            .install_trusted_graphics_for_test(
                1,
                "kitty",
                COLUMNS,
                ROWS,
                CELL.0,
                CELL.1,
                u32::from(COLUMNS) * CELL.0,
                u32::from(ROWS) * CELL.1,
            )
            .expect("graphics evidence");
        let mut replay = Self { engine: Engine::new(), terminal };
        for batch in initial {
            replay.frame(Some(batch));
        }
        replay
    }

    /// Returns `(microseconds, wire bytes)` for one apply, layout, commit and write.
    fn frame(&mut self, batch: Option<&MutationBatch>) -> (f64, usize) {
        let started = Instant::now();
        if let Some(batch) = batch {
            self.engine.apply_batch(batch).expect("apply");
        }
        let layout = self
            .engine
            .layout(LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) })
            .expect("layout");
        let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
        let cell = PixelDimensions::try_new(CELL.0, CELL.1).expect("cell");
        let window =
            PixelDimensions::try_new(u32::from(COLUMNS) * CELL.0, u32::from(ROWS) * CELL.1)
                .expect("window");
        let witness = PixelGeometryWitness::try_new(
            layout.viewport,
            generation.clone(),
            PixelGeometryEvidence::observed(cell, generation.clone()),
            PixelGeometryEvidence::observed(window, generation.clone()),
        )
        .expect("witness");
        let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
            .expect("projection")
            .expect("geometry");
        let mut options = FramePipelineOptions::new(COLUMNS);
        options.ansi.maximum_bytes = 8 * 1024 * 1024;
        let frame = self.engine.commit_frame_with_pixel_geometry(options, geometry).expect("frame");
        self.terminal
            .write_committed_graphics_frame(
                frame.ansi().bytes(),
                Some(frame.graphics()),
                64,
                &AtomicBool::new(false),
            )
            .expect("write");
        let elapsed = started.elapsed().as_secs_f64() * 1_000_000.0;
        (elapsed, self.terminal.take_output(usize::MAX).expect("output").len())
    }
}

fn percentile(values: &mut [f64], fraction: f64) -> f64 {
    values.sort_by(f64::total_cmp);
    let index = usize::saturating_from((f64::saturating_from(values.len()) * fraction).ceil())
        .saturating_sub(1);
    values.get(index).copied().unwrap_or(0.0)
}

fn report(name: &str, mut microseconds: Vec<f64>, bytes: &[usize]) {
    let mut sizes: Vec<f64> = bytes.iter().map(|&b| f64::saturating_from(b)).collect();
    let line = format!(
        "{{\"name\":\"{name}\",\"route\":\"kitty-wire\",\"frames\":{},\"totalUs\":{{\"median\":{:.1},\"p95\":{:.1}}},\"wireBytes\":{{\"median\":{:.0},\"p95\":{:.0},\"sum\":{}}}}}",
        microseconds.len(),
        percentile(&mut microseconds, 0.5),
        percentile(&mut microseconds, 0.95),
        percentile(&mut sizes, 0.5),
        percentile(&mut sizes, 0.95),
        bytes.iter().sum::<usize>(),
    );
    writeln!(std::io::stderr(), "{line}").expect("report");
}

fn run(name: &str, replay: &mut Replay, mut next: impl FnMut(usize) -> Option<MutationBatch>) {
    let (mut times, mut sizes) = (Vec::new(), Vec::new());
    for index in 0..FRAMES + WARMUP {
        let batch = next(index);
        let (micros, bytes) = replay.frame(batch.as_ref());
        if index >= WARMUP {
            times.push(micros);
            sizes.push(bytes);
        }
    }
    report(name, times, &sizes);
}

#[test]
#[ignore = "benchmark: run explicitly in release mode"]
fn kitty_bench() {
    let (mut transcript, initial) = workloads::Transcript::build(COLUMNS, ROWS, 150);
    let mut replay = Replay::new(&initial);
    run("stream", &mut replay, |_| {
        let ops = transcript.stream_tick();
        Some(transcript.commit(ops))
    });

    let (mut dashboard, initial) = workloads::Dashboard::build(COLUMNS, ROWS, 12);
    let mut replay = Replay::new(&initial);
    run("dashboard-idle", &mut replay, |_| None);
    run("dashboard-hover", &mut replay, |index| {
        Some(dashboard.hover((index / 2) % 8, index % 2 == 0))
    });
}
