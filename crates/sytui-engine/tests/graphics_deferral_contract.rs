#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! A surface whose image the terminal defers is painted by cells until it lands.
//!
//! Under Kitty graphics the cell layer leaves rounded surfaces to the image, so
//! a deferred upload would leave a blank region. The terminal's verdict reaches
//! the engine before the cell layer is composed.

use std::collections::BTreeSet;

use sytui_engine::{
    AnsiColorDepth, CommittedFrame, Engine, EngineError, EngineResult, FramePipelineOptions,
    GraphicsDeferral, GraphicsFramePlan, LayoutViewport, NoGraphicsDeferral, PixelDimensions,
    PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
    RichStyleBudget,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 6;
const ROWS: u16 = 3;

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn style(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle {
        handle,
        name: BoundedText::try_from_str(name, MAX_TEXT_BYTES).expect("name"),
        value,
    }
}

struct Unlimited;

impl RichStyleBudget for Unlimited {
    fn reserve(&mut self, _additional: usize) -> EngineResult<()> {
        Ok(())
    }

    fn release_after_drop(&mut self, _bytes: usize) -> EngineResult<()> {
        Ok(())
    }
}

/// Defers every placement the plan carries, as a terminal out of upload budget.
struct DefersAll;

impl GraphicsDeferral for DefersAll {
    fn deferred_source_orders(&self, plan: &GraphicsFramePlan) -> BTreeSet<usize> {
        plan.placements().iter().map(|placement| placement.source_order()).collect()
    }
}

/// Defers a placement that does not exist in the plan.
struct DefersOther;

impl GraphicsDeferral for DefersOther {
    fn deferred_source_orders(&self, _plan: &GraphicsFramePlan) -> BTreeSet<usize> {
        BTreeSet::from([usize::MAX])
    }
}

/// Commit one white rounded panel under Kitty graphics and return its frame.
fn commit(deferral: &dyn GraphicsDeferral) -> Result<CommittedFrame, EngineError> {
    let root = handle(1);
    let panel = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: panel, parent: root },
            style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
            style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
            style(panel, "width", PropertyValue::Integer(i64::from(COLUMNS))),
            style(panel, "height", PropertyValue::Integer(i64::from(ROWS))),
            style(
                panel,
                "background",
                PropertyValue::Text(
                    BoundedText::try_from_str("white", MAX_TEXT_BYTES).expect("text"),
                ),
            ),
            style(panel, "radius", PropertyValue::Integer(8)),
            Mutation::Append { parent: root, child: panel },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine
        .layout(LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) })
        .expect("layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let observed = |width, height| {
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(width, height).expect("dimensions"),
            generation.clone(),
        )
    };
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        observed(CELL.0, CELL.1),
        observed(u32::from(COLUMNS) * CELL.0, u32::from(ROWS) * CELL.1),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    let mut options = FramePipelineOptions::new(COLUMNS);
    options.ansi.capabilities.color_depth = AnsiColorDepth::TrueColor;
    engine
        .commit_frame_with_rich_budget(options, Some(&geometry), &mut Unlimited, deferral)
        .map_err(|error| EngineError::invalid_input(error.to_string()))
}

fn style_at(frame: &CommittedFrame, row: usize, column: usize) -> u64 {
    frame.screen().cell(row, column).expect("cell").style().id()
}

fn ansi(frame: &CommittedFrame) -> String {
    String::from_utf8_lossy(frame.ansi().bytes()).into_owned()
}

#[test]
fn cells_leave_a_shown_surface_to_its_image() {
    let frame = commit(&NoGraphicsDeferral).expect("frame");
    assert!(!frame.graphics().placements().is_empty(), "the panel's corners are graphics");
    assert_ne!(
        style_at(&frame, 0, 0),
        style_at(&frame, 1, 3),
        "a corner cell must not paint the panel under its image"
    );
}

#[test]
fn a_deferred_surface_is_painted_by_cells_until_its_image_lands() {
    let frame = commit(&DefersAll).expect("frame");
    assert!(
        !frame.graphics().placements().is_empty(),
        "the placement stays planned so the terminal swaps it in when the upload lands"
    );
    assert_eq!(
        style_at(&frame, 0, 0),
        style_at(&frame, 1, 3),
        "a deferred corner must not leave a blank cell"
    );
}

#[test]
fn deferring_an_unrelated_placement_changes_no_cell() {
    let shown = commit(&NoGraphicsDeferral).expect("frame");
    let other = commit(&DefersOther).expect("frame");
    assert_eq!(ansi(&shown), ansi(&other));
}
