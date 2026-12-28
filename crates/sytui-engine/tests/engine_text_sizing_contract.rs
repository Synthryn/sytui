#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod frame_pipeline_common;
mod handle_fixture;
use frame_pipeline_common::*;

use sytui_engine::{AnsiCapabilities, AnsiEncodeOptions, Engine, FramePipelineOptions};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};

const COLUMNS: u16 = 12;

fn engine(label: &str, scale: bool, transaction: u64) -> Engine {
    let (root, view, text_node, after) = (handle(1), handle(2), handle(3), handle(4));
    let mut operations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: view, parent: root },
        Mutation::CreateText { handle: text_node, parent: view, text: text(label) },
        Mutation::Append { parent: view, child: text_node },
        Mutation::CreateText { handle: after, parent: root, text: text("tail") },
        Mutation::Append { parent: root, child: after },
    ];
    if scale {
        operations.push(property(view, "textScale", PropertyValue::Integer(2)));
    }
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine
}

fn frame_ansi(engine: &mut Engine) -> String {
    frame_ansi_at(engine, COLUMNS)
}

fn frame_ansi_at(engine: &mut Engine, columns: u16) -> String {
    lay_out(engine, columns, 8);
    let options = FramePipelineOptions::new(columns).with_ansi(AnsiEncodeOptions {
        capabilities: AnsiCapabilities::supported(),
        ..AnsiEncodeOptions::default()
    });
    engine.commit_frame_with_options(options).expect("frame").ansi().as_str().to_owned()
}

#[test]
fn scaled_text_is_one_osc_66_run_and_pushes_later_text_down_two_rows() {
    let mut engine = engine("Hi", true, 1);
    engine.set_text_sizing(true);
    let output = frame_ansi(&mut engine);
    assert!(output.contains("\x1b]66;s=2:w=1;H\x1b\\\x1b]66;s=2:w=1;i\x1b\\"), "{output:?}");
    assert!(output.contains("\x1b[3;1Htail"), "{output:?}");
}

#[test]
fn text_sizing_off_lays_scaled_text_out_at_one_cell() {
    let mut engine = engine("Hi", true, 1);
    let output = frame_ansi(&mut engine);
    assert!(!output.contains("\x1b]66"), "{output:?}");
    assert!(output.contains("\x1b[2;1Htail"), "{output:?}");
}

#[test]
fn scaled_text_too_wide_for_its_box_falls_back_to_one_cell() {
    let mut engine = engine("seven chars", true, 1);
    engine.set_text_sizing(true);
    let output = frame_ansi(&mut engine);
    assert!(!output.contains("\x1b]66"), "{output:?}");
    assert!(output.contains("seven chars"), "{output:?}");
    assert!(output.contains("tail"), "{output:?}");
}

#[test]
fn a_diff_frame_redraws_only_the_changed_block_and_never_the_rows_under_it() {
    let mut engine = engine("Hi", true, 1);
    engine.set_text_sizing(true);
    frame_ansi(&mut engine);
    let update = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText { handle: handle(3), text: text("Ho") },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("update");
    engine.apply_batch(&update).expect("update applies");
    let output = frame_ansi(&mut engine);
    assert!(output.contains("\x1b]66;s=2:w=1;o\x1b\\"), "{output:?}");
    assert!(!output.contains("\x1b[2;"), "{output:?}");
    assert!(!output.contains("tail"), "{output:?}");
}

#[test]
fn a_full_repaint_after_a_resize_never_writes_under_a_scaled_block() {
    let mut engine = engine("Hi", true, 1);
    engine.set_text_sizing(true);
    frame_ansi(&mut engine);
    let output = frame_ansi_at(&mut engine, COLUMNS + 4);
    assert!(output.contains("\x1b[2J"), "{output:?}");
    assert!(output.contains("\x1b]66;s=2:w=1;H\x1b\\"), "{output:?}");
    assert!(!output.contains("\x1b[2;"), "{output:?}");
    assert!(output.contains("\x1b[3;1Htail"), "{output:?}");
}

#[test]
fn a_joined_emoji_heading_states_its_width() {
    let mut engine = engine("\u{1f468}\u{200d}\u{1f469}", true, 1);
    engine.set_text_sizing(true);
    let output = frame_ansi(&mut engine);
    assert!(output.contains("\x1b]66;s=2:w=2;\u{1f468}\u{200d}\u{1f469}\x1b\\"), "{output:?}");
    assert!(!output.contains("]66;s=2;"), "{output:?}");
}
