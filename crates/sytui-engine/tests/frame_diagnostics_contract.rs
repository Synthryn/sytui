#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{Engine, FramePhase, FramePhaseTrace, FrameProducerInspection, LayoutViewport};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

const COLUMNS: u16 = 20;

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn batch(transaction: u64, mut operations: Vec<Mutation>) -> MutationBatch {
    operations
        .push(Mutation::Commit { transaction: TransactionId::new(transaction).expect("commit") });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch")
}

/// A root, a view, and a text child; the view is blue when `background` is set.
fn scene(background: Option<&str>) -> Engine {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateText { handle: handle(3), parent: handle(2), text: text("ready") },
        Mutation::Append { parent: handle(1), child: handle(2) },
        Mutation::Append { parent: handle(2), child: handle(3) },
    ];
    if let Some(color) = background {
        operations.push(Mutation::SetStyle {
            handle: handle(2),
            name: text("background"),
            value: PropertyValue::Text(text(color)),
        });
    }
    let mut engine = Engine::new();
    engine.apply_batch(&batch(1, operations)).expect("scene");
    engine
}

fn viewport() -> LayoutViewport {
    LayoutViewport { columns: u32::from(COLUMNS), rows: 2 }
}

fn observe(engine: &mut Engine) -> FrameProducerInspection {
    engine.layout(viewport()).expect("layout");
    engine.commit_frame(COLUMNS).expect("frame");
    engine.frame_inspection().expect("armed engine records the frame")
}

#[test]
fn disarmed_engines_record_nothing() {
    let mut engine = scene(Some("blue"));
    engine.layout(viewport()).expect("layout");
    engine.commit_frame(COLUMNS).expect("frame");
    assert!(engine.frame_inspection().is_none());
    assert!(engine.take_phase_trace().is_none(), "no trace is ever created implicitly");
}

#[test]
fn encoder_counts_are_the_committed_frames_own_counts() {
    let mut engine = scene(None);
    engine.set_frame_inspection(true);
    let layout = engine.layout(viewport()).expect("layout");
    let frame = engine.commit_frame(COLUMNS).expect("frame");
    let observed = engine.frame_inspection().expect("record");

    assert_eq!(observed.scene_revision, frame.revision());
    assert_eq!(observed.encoder.ansi_bytes, frame.ansi().bytes().len() as u64);
    assert_eq!(observed.encoder.ansi_spans, frame.ansi().spans().len() as u64);
    assert_eq!(observed.encoder.diff_operations, frame.diff().operation_count() as u64);
    assert!(!observed.encoder.noop);
    assert_eq!((observed.columns, observed.rows), (u32::from(COLUMNS), 2));
    assert_eq!(observed.layout.placements, layout.placements.len() as u64);
}

#[test]
fn an_unchanged_frame_is_observed_as_a_noop_with_only_a_noop_solve() {
    let mut engine = scene(None);
    engine.set_frame_inspection(true);
    let first = observe(&mut engine);
    assert!(first.layout.solves >= 1);

    let second = observe(&mut engine);
    assert!(second.encoder.noop);
    assert_eq!((second.encoder.diff_operations, second.encoder.ansi_bytes), (0, 0));
    assert_eq!(second.layout.solves, 1, "exactly the solve since the previous frame");
    assert_eq!(second.layout.no_op_solves, 1);
    assert_eq!(second.layout.solved_nodes, 0, "nothing was recomputed");
}

#[test]
fn arming_late_reports_layout_only_from_the_moment_of_arming() {
    let mut engine = scene(None);
    engine.layout(viewport()).expect("layout before arming");
    engine.set_frame_inspection(true);
    let observed = observe(&mut engine);
    assert_eq!(observed.layout.solves, 1, "the pre-arming solve is not attributed to this frame");
}

#[test]
fn compact_decisions_separate_default_background_and_foreground_cells() {
    let plain = observe(&mut {
        let mut engine = scene(None);
        engine.set_frame_inspection(true);
        engine
    });
    assert_eq!(plain.compact.cells, u64::from(COLUMNS) * 2);
    assert_eq!(plain.compact.compact_background_cells, 0);
    assert_eq!(plain.compact.table_cells, 0);
    assert_eq!(
        plain.compact.default_cells + plain.compact.compact_cells + plain.compact.table_cells,
        plain.compact.cells,
        "every cell is classified exactly once"
    );

    let filled = observe(&mut {
        let mut engine = scene(Some("blue"));
        engine.set_frame_inspection(true);
        engine
    });
    assert!(
        filled.compact.compact_background_cells >= 5,
        "the blue view covers at least its five text cells"
    );
    assert!(filled.compact.compact_background_cells <= filled.compact.cells);
    assert_eq!(
        filled.compact.default_cells + filled.compact.compact_cells + filled.compact.table_cells,
        filled.compact.cells
    );
}

#[test]
fn an_installed_trace_charges_each_frame_stage_and_leaves_others_untouched() {
    let mut engine = scene(Some("blue"));
    engine.set_phase_trace(Some(FramePhaseTrace::start(FramePhase::Apply)));
    engine.layout(viewport()).expect("layout");
    engine.commit_frame(COLUMNS).expect("frame");
    let nanos = engine.take_phase_trace().expect("trace comes back").finish();

    for phase in [
        FramePhase::Layout,
        FramePhase::Style,
        FramePhase::Composition,
        FramePhase::Damage,
        FramePhase::Output,
    ] {
        assert!(nanos.get(phase) > 0, "{} did real work in this frame", phase.code());
    }
    assert_eq!(nanos.get(FramePhase::Receipt), 0, "the engine never enters native-only phases");
    assert_eq!(nanos.get(FramePhase::Scheduling), 0);
    assert!(engine.take_phase_trace().is_none(), "taking the trace disarms the engine");
}
