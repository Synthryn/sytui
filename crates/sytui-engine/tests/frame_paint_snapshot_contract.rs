#![expect(clippy::expect_used, reason = "Contract fixtures fail immediately on invalid setup.")]

use std::sync::Arc;

use sytui_engine::{
    CommittedFrame, Engine, FramePipelineOptions, GraphicsBudget, LayoutViewport, PaintNode,
    PixelDimensions, PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration,
    PixelGeometryWitness, RasterPromotionProfile, RichStyleBudget,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn handle(id: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(id).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn apply(engine: &mut Engine, transaction: u64, mut operations: Vec<Mutation>) {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch"))
        .expect("apply");
}

fn scene() -> Engine {
    let mut engine = Engine::new();
    apply(
        &mut engine,
        1,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateText { handle: handle(2), parent: handle(1), text: text("ready") },
            Mutation::Append { parent: handle(1), child: handle(2) },
        ],
    );
    engine
}

fn geometry(engine: &mut Engine) -> PixelGeometry {
    let layout = engine.layout(LayoutViewport { columns: 8, rows: 2 }).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "snapshot", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(8, 16).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(64, 32).expect("window"),
            generation.clone(),
        ),
    )
    .expect("witness");
    PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("projection")
        .expect("geometry")
}

fn source(frame: &CommittedFrame) -> &sytui_engine::NativeTextSource {
    frame.paint_snapshot().paint().native_text_sources().next().expect("native text").1
}

#[test]
fn repeated_cell_frames_share_text_channels_and_keep_admission_bounded() {
    let mut engine = scene();
    geometry(&mut engine);
    let first = engine.commit_frame(8).expect("first frame");
    let original = source(&first);
    assert_eq!(original.semantic(), "ready");
    assert!(Arc::ptr_eq(&original.display_text, &original.semantic_text));
    assert!(Arc::ptr_eq(&original.copy_text, &original.search_text));
    let bytes = first.paint_snapshot().paint().text_bytes();
    assert_eq!(bytes, 20);
    for transaction in 2..66 {
        apply(
            &mut engine,
            transaction,
            vec![Mutation::SetStyle {
                handle: handle(2),
                name: text("foreground"),
                value: PropertyValue::Text(text(if transaction % 2 == 0 { "red" } else { "blue" })),
            }],
        );
        geometry(&mut engine);
        let frame = engine.commit_frame(8).expect("repeated cell frame");
        assert!(Arc::ptr_eq(&original.display_text, &source(&frame).display_text));
        assert!(Arc::ptr_eq(&original.source_ranges, &source(&frame).source_ranges));
        assert_eq!(frame.paint_snapshot().paint().text_bytes(), bytes);
        assert_eq!(frame.screen().text_at(0, 0), Some("r"));
    }
    assert_eq!(original.copy(), "ready");
}

#[test]
fn source_edits_replace_shared_resources_without_changing_older_frames() {
    let mut engine = scene();
    geometry(&mut engine);
    let first = engine.commit_frame(8).expect("first");
    apply(
        &mut engine,
        2,
        vec![
            Mutation::SetText { handle: handle(2), text: text("xy") },
            Mutation::SetProperty {
                handle: handle(2),
                name: text("nativeSourceText"),
                value: PropertyValue::Text(text("界😀")),
            },
            Mutation::SetProperty {
                handle: handle(2),
                name: text("nativeSourceMap"),
                value: PropertyValue::Text(text("0,1,0,3;1,2,3,7")),
            },
        ],
    );
    let pixels = geometry(&mut engine);
    let mapped = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(8), pixels)
        .expect("mapped frame");
    assert_eq!(source(&mapped).display_text(), "xy");
    assert_eq!(source(&mapped).copy(), "界😀");
    assert_eq!(source(&mapped).source_utf16_range(1), Some((1, 3)));
    assert!(!Arc::ptr_eq(&source(&first).display_text, &source(&mapped).display_text));
    assert_eq!(source(&first).semantic(), "ready");
    apply(
        &mut engine,
        3,
        vec![
            Mutation::SetProperty {
                handle: handle(2),
                name: text("nativeSourceText"),
                value: PropertyValue::Text(text("ab")),
            },
            Mutation::SetProperty {
                handle: handle(2),
                name: text("nativeSourceMap"),
                value: PropertyValue::Text(text("0,1,0,1;1,2,1,2")),
            },
        ],
    );
    geometry(&mut engine);
    let updated = engine.commit_frame(8).expect("source-only edit");
    assert_eq!(source(&updated).copy(), "ab");
    assert_eq!(source(&mapped).copy(), "界😀");
}

#[test]
fn graphics_and_budget_fallback_keep_the_frame_paint() {
    let mut engine = scene();
    apply(
        &mut engine,
        2,
        vec![Mutation::SetStyle {
            handle: handle(1),
            name: text("gradient"),
            value: PropertyValue::Gradient(Some(
                sytui_protocol::StyleGradientValue::new(vec![
                    sytui_protocol::StyleGradientStop::new(
                        0,
                        sytui_protocol::StylePaintColor::Ansi16(1),
                    )
                    .expect("first stop"),
                    sytui_protocol::StyleGradientStop::new(
                        10_000,
                        sytui_protocol::StylePaintColor::Ansi16(4),
                    )
                    .expect("last stop"),
                ])
                .expect("gradient"),
            )),
        }],
    );
    let pixels = geometry(&mut engine);
    let cell = engine.commit_frame(8).expect("cells");
    assert!(cell.paint_snapshot().geometry().is_none());
    let graphics = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(8), pixels.clone())
        .expect("graphics");
    assert!(std::ptr::eq(
        graphics.paint_snapshot().paint(),
        graphics.graphics().paint().expect("graphics paint")
    ));
    assert!(graphics.paint_snapshot().geometry().is_some());
    assert!(Arc::ptr_eq(&source(&cell).display_text, &source(&graphics).display_text));
    let budget = GraphicsBudget::with_bounds(1, 1, 64, 64, 4096, 8, 8, 8, 1).expect("budget");
    let fallback = engine
        .commit_frame_with_pixel_geometry_profile_and_budget(
            FramePipelineOptions::new(8),
            pixels,
            RasterPromotionProfile::conservative(),
            budget,
        )
        .expect("cell fallback");
    assert!(fallback.graphics().is_cell_only_fallback());
    assert_eq!(fallback.paint_snapshot().paint(), graphics.paint_snapshot().paint());
    assert_eq!(source(&fallback).copy(), "ready");
    assert_eq!(fallback.screen().text_at(0, 0), Some("r"));
}

struct Budget {
    used: usize,
    limit: usize,
}
impl RichStyleBudget for Budget {
    fn reserve(&mut self, additional: usize) -> sytui_engine::EngineResult<()> {
        if additional > self.limit.saturating_sub(self.used) {
            return Err(sytui_engine::EngineError::invalid_input("test rich budget"));
        }
        self.used += additional;
        Ok(())
    }
    fn release_after_drop(&mut self, bytes: usize) -> sytui_engine::EngineResult<()> {
        self.used = self.used.checked_sub(bytes).expect("reserved storage");
        Ok(())
    }
}

#[test]
fn cell_and_graphics_transitions_release_previous_rich_snapshots() {
    use sytui_protocol::{StyleGradientStop, StyleGradientValue, StylePaintColor};
    let mut engine = scene();
    apply(
        &mut engine,
        2,
        vec![Mutation::SetStyle {
            handle: handle(1),
            name: text("gradient"),
            value: PropertyValue::Gradient(Some(
                StyleGradientValue::new(vec![
                    StyleGradientStop::new(0, StylePaintColor::Ansi16(1)).expect("first stop"),
                    StyleGradientStop::new(10_000, StylePaintColor::Ansi16(4)).expect("last stop"),
                ])
                .expect("gradient"),
            )),
        }],
    );
    let pixels = geometry(&mut engine);
    let baseline = engine.rich_style_resident_bytes().expect("baseline");
    let mut budget = Budget { used: baseline, limit: baseline + 1_000_000 };
    let mut route_bytes = [None, None];
    for iteration in 0..64 {
        let route = iteration % 2;
        let frame = engine
            .commit_frame_with_rich_budget(
                FramePipelineOptions::new(8),
                (route == 1).then_some(&pixels),
                &mut budget,
                &sytui_engine::NoGraphicsDeferral,
            )
            .expect("budgeted frame");
        assert!(
            frame
                .paint_snapshot()
                .paint()
                .iter()
                .any(|node| matches!(node, PaintNode::Gradient(_)))
        );
        let resident = engine.rich_style_resident_bytes().expect("resident");
        let frame_bytes = budget.used.checked_sub(resident).expect("frame reservation");
        assert!(frame_bytes > 0);
        drop(frame);
        budget.release_after_drop(frame_bytes).expect("drop frame");
        if let Some(expected) = route_bytes[route] {
            assert_eq!(budget.used, expected);
        } else {
            route_bytes[route] = Some(budget.used);
        }
        assert_eq!(budget.used, resident);
    }
}

#[test]
fn empty_frames_still_carry_an_admitted_paint_snapshot() {
    let mut engine = Engine::new();
    geometry(&mut engine);
    let frame = engine.commit_frame(8).expect("empty frame");
    assert!(frame.paint_snapshot().paint().is_empty());
    frame.paint_snapshot().paint().validate().expect("admitted empty paint");
}
