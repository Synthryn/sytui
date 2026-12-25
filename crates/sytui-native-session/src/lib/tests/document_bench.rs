//! Streaming-append benchmark through the real native session worker
//! (`cargo test --release -p sytui-native-session --lib document_bench -- --ignored --nocapture`).
//!
//! Replays the shared long-document workload with the target bindings and completion receipts a
//! host supplies, so the report holds the worker's own phase times: apply, layout with interaction
//! geometry, composition, damage, output and receipt.

#![expect(
    clippy::disallowed_methods,
    reason = "The benchmark owns its wall clock and writes its report to stderr."
)]

use std::{fmt::Write as _, io::Write as _, time::Instant};

use sytui_engine::SaturatingFrom;

use super::{prelude::*, support::*};

use crate::bench_workloads as workloads;

const COLUMNS: u16 = 150;
const ROWS: u16 = 45;
/// Operations per commit while mounting: a protocol batch holds at most 64 KiB of text.
const PIECE_OPERATIONS: usize = 400;
const WARMUP: usize = 20;

fn frames() -> usize {
    std::env::var("SYTUI_BENCH_FRAMES").ok().and_then(|value| value.parse().ok()).unwrap_or(200)
}

fn lines() -> usize {
    std::env::var("SYTUI_BENCH_LINES").ok().and_then(|value| value.parse().ok()).unwrap_or(5_000)
}

/// Whether each measured frame is also written as a line (`SYTUI_BENCH_DUMP=1`), to find which
/// frames hold the tail of the distribution.
fn dump_frames() -> bool {
    std::env::var("SYTUI_BENCH_DUMP").is_ok()
}

/// Whether the replay runs on the trusted Kitty graphics route (`SYTUI_BENCH_ROUTE=kitty`), the
/// route a Kitty terminal takes, instead of the plain cell route.
fn kitty() -> bool {
    std::env::var("SYTUI_BENCH_ROUTE").is_ok_and(|route| route == "kitty")
}

fn context(
    transaction: u64,
    bindings: Vec<crate::NativeTargetBinding>,
) -> crate::NativeCommitContext {
    crate::NativeCommitContext {
        session_generation: String::from(if kitty() { "8" } else { "1" }),
        scene_revision: transaction.to_string(),
        root_epoch: String::from("0"),
        columns: u32::from(COLUMNS),
        rows: u32::from(ROWS),
        frame: None,
        unicode_profile: None,
        style_states: None,
        target_bindings: Some(bindings),
        overlays: None,
        color_depth: None,
        no_color: None,
        profile: (!kitty()).then(|| crate::NativeOutputProfile {
            kind: String::from("ansi"),
            name: None,
            color_depth: None,
            no_color: None,
            osc8: None,
            text_sizing: None,
        }),
        capability_snapshot: None,
        reduced_motion: None,
        contrast: None,
        modes: Some(crate::NativeTerminalModes {
            alternate_screen: false,
            bracketed_paste: false,
            cursor: true,
            mouse: false,
        }),
        full_frame: None,
        recovery_of_transaction: None,
        reveal_focus: None,
        scroll: None,
        dark: None,
        hover_capable: None,
        selection: None,
        delta: Some(crate::NativeCommitContextDelta {
            serial: transaction.to_string(),
            base_serial: transaction
                .checked_sub(1)
                .filter(|base| *base > 0)
                .map(|base| base.to_string()),
            removed_target_bindings: None,
            removed_style_states: None,
        }),
    }
}

/// Bindings for the nodes `batch` creates: the host binds every public node it mounts.
fn created_bindings(batch: &MutationBatch) -> Vec<crate::NativeTargetBinding> {
    batch
        .operations()
        .iter()
        .filter_map(|operation| match operation {
            Mutation::CreateRoot { handle }
            | Mutation::CreateView { handle, .. }
            | Mutation::CreateText { handle, .. } => Some(crate::NativeTargetBinding {
                public_node: handle.node().get().to_string(),
                native_node: handle.node().get().to_string(),
                generation: handle.generation().get().to_string(),
            }),
            _ => None,
        })
        .collect()
}

struct Replay {
    session: NativeSession,
    transaction: u64,
}

impl Replay {
    /// Commit `batch` in protocol-sized pieces under this replay's own transaction numbers; returns
    /// the last piece's wall microseconds to the ready event and its worker receipt.
    fn commit(&mut self, batch: &MutationBatch) -> (f64, crate::NativeWorkerCompletionReceipt) {
        let operations = batch
            .operations()
            .iter()
            .filter(|operation| !matches!(operation, Mutation::Commit { .. }))
            .cloned()
            .collect::<Vec<_>>();
        let mut last = None;
        for piece in operations.chunks(PIECE_OPERATIONS) {
            self.transaction += 1;
            let transaction = self.transaction;
            let mut piece = piece.to_vec();
            piece.push(Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            });
            let piece = MutationBatch::new(CURRENT_PROTOCOL_REVISION, piece).assert_value("batch");
            let started = Instant::now();
            self.session
                .commit_with_context_handle(
                    &piece.encode().assert_value("encode"),
                    context(transaction, created_bindings(&piece)),
                )
                .assert_value("admit");
            let events = drain_ready_events(&self.session, 1);
            let micros = started.elapsed().as_secs_f64() * 1_000_000.0;
            assert_eq!(events[0].transaction, transaction.to_string());
            self.session.drain_output_handle(u32::MAX).assert_value("output");
            let receipt = self
                .session
                .completion_receipt_handle(&transaction.to_string())
                .assert_value("receipt")
                .assert_value("a receipt for the commit");
            last = Some((micros, receipt));
        }
        last.assert_value("a batch holds operations")
    }
}

fn percentile(values: &mut [f64], fraction: f64) -> f64 {
    values.sort_by(f64::total_cmp);
    let index = usize::saturating_from((f64::saturating_from(values.len()) * fraction).ceil())
        .saturating_sub(1);
    values.get(index).copied().unwrap_or(0.0)
}

#[test]
#[ignore = "benchmark: run explicitly in release mode"]
fn document_bench() {
    let (mut document, initial) = workloads::Document::build(COLUMNS, ROWS, lines());
    let session = if kitty() {
        NativeSession::with_event_limit_and_trusted_graphics(4)
    } else {
        NativeSession::with_event_limit(4)
    };
    if kitty() {
        session.resize_handle(u32::from(COLUMNS), u32::from(ROWS)).assert_value("resize");
        wait_for_ready_input_count(&session, 1);
        let _ = session.drain_input_events_with_provenance_handle(u32::MAX).assert_value("drain");
    }
    let mut replay = Replay { session, transaction: 0 };
    replay.session.enable_completion_receipts_handle().assert_value("receipts");
    for batch in &initial {
        replay.commit(batch);
    }
    let mut wall = Vec::new();
    let mut phases = vec![Vec::new(); 8];
    for index in 0..frames() + WARMUP {
        let batch = workloads::Document::commit(document.stream_tick());
        let (micros, receipt) = replay.commit(&batch);
        if index >= WARMUP {
            if dump_frames() {
                writeln!(
                    std::io::stderr(),
                    "F {index} wall={micros:.0} apply={} style={} layout={} comp={} dmg={} out={} rcpt={} sched={}",
                    receipt.apply_micros,
                    receipt.style_micros,
                    receipt.layout_micros,
                    receipt.composition_micros,
                    receipt.damage_micros,
                    receipt.output_micros,
                    receipt.receipt_micros,
                    receipt.scheduling_micros
                )
                .expect("frame line");
            }
            wall.push(micros);
            for (column, value) in phases.iter_mut().zip([
                receipt.apply_micros,
                receipt.style_micros,
                receipt.layout_micros,
                receipt.composition_micros,
                receipt.damage_micros,
                receipt.output_micros,
                receipt.receipt_micros,
                receipt.scheduling_micros,
            ]) {
                column.push(f64::saturating_from(value));
            }
        }
    }
    let names =
        ["apply", "style", "layout", "composition", "damage", "output", "receipt", "scheduling"];
    let mut report = format!(
        "{{\"name\":\"document-{}\",\"route\":\"native-session\",\"frames\":{},\"wallUs\":{{\"median\":{:.0},\"p95\":{:.0}}},\"phaseMedianUs\":{{",
        lines(),
        wall.len(),
        percentile(&mut wall.clone(), 0.5),
        percentile(&mut wall, 0.95),
    );
    for (index, (name, column)) in names.iter().zip(phases.iter_mut()).enumerate() {
        if index > 0 {
            report.push(',');
        }
        write!(report, "\"{name}\":{:.0}", percentile(column, 0.5)).expect("write to a String");
    }
    report.push_str("},\"phaseP95Us\":{");
    for (index, (name, column)) in names.iter().zip(phases.iter_mut()).enumerate() {
        if index > 0 {
            report.push(',');
        }
        write!(report, "\"{name}\":{:.0}", percentile(column, 0.95)).expect("write to a String");
    }
    report.push_str("}}");
    writeln!(std::io::stderr(), "{report}").expect("report");
    dispose_with_retry(&replay.session);
}
