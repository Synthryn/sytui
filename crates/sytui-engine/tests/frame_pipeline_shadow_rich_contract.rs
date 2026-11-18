#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! Part of the `frame_pipeline_contract` contract, group `shadow_rich`; shared fixtures live in `frame_pipeline_common`.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod frame_pipeline_common;
use frame_pipeline_common::*;

use sytui_engine::{
    CommittedFrame, Engine, FramePipelineError, FramePipelineOptions, GraphicsBudget,
    LayoutViewport, MAX_GRAPHICS_HEIGHT, MAX_GRAPHICS_PIXELS, MAX_GRAPHICS_PLACEMENTS,
    MAX_GRAPHICS_RESOURCES, MAX_GRAPHICS_SURFACES, MAX_GRAPHICS_WIDTH, PaintNode, PixelDimensions,
    PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
    RasterPromotionProfile, StyleCacheContext, StyleCacheNodeIdentity, StyleLocalVariantContext,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};

#[test]
fn shadow_paints_past_a_parent_that_does_not_clip_overflow() {
    // The card fills its row exactly; the row has visible overflow, so the
    // card's offset shadow must extend below both, as in CSS.
    let root = handle(1);
    let row = handle(2);
    let card = handle(3);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: row, parent: root },
            Mutation::CreateView { handle: card, parent: row },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(4)),
            style(root, "direction", PropertyValue::Text(text("column"))),
            style(row, "width", PropertyValue::Integer(4)),
            style(row, "height", PropertyValue::Integer(1)),
            style(card, "width", PropertyValue::Integer(4)),
            style(card, "height", PropertyValue::Integer(1)),
            style(card, "background", PropertyValue::Text(text("blue"))),
            style(
                card,
                "shadow",
                typed_shadow(0, 8, 4, 0, sytui_protocol::StylePaintColor::Ansi16(0)),
            ),
            // Rounded nodes clip their content; the shadow must stay outside
            // that clip. The radius also exceeds half the 16-pixel height and
            // is clamped as in CSS.
            style(card, "radius", PropertyValue::Integer(12)),
            Mutation::Append { parent: root, child: row },
            Mutation::Append { parent: row, child: card },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("shadow batch");
    let frame = commit_kitty_frame(&batch, 4, 4);
    let resource = frame.graphics().resources().first().expect("shadow resource");
    let placement = frame.graphics().placements().first().expect("shadow placement");
    let origin = placement.destination();
    let width = usize::try_from(resource.width()).expect("width");
    let alpha = |x: i32, y: i32| {
        let column = usize::try_from(x - origin.x).expect("column inside resource");
        let row = usize::try_from(y - origin.y).expect("row inside resource");
        resource.rgba()[(row * width + column) * 4 + 3]
    };
    // The card covers pixel rows 0..16; its shadow is offset to 8..24 with a
    // 4-pixel blur, so it shows below the card and below the one-row parent.
    assert!(alpha(16, 20) > 100, "shadow below the card is visible");
    // The blur ends at pixel 28; the surface is padded to the cell grid so
    // Kitty displays it unscaled.
    assert_eq!(origin.y + i32::try_from(origin.height).expect("height"), 32, "cell-aligned extent");
    assert_eq!((origin.x % 8, origin.y % 16, origin.width % 8, origin.height % 16), (0, 0, 0, 0));
}

#[test]
fn shadow_stays_inside_an_ancestor_that_clips_overflow() {
    let root = handle(1);
    let row = handle(2);
    let card = handle(3);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: row, parent: root },
            Mutation::CreateView { handle: card, parent: row },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(4)),
            style(root, "direction", PropertyValue::Text(text("column"))),
            style(row, "width", PropertyValue::Integer(4)),
            style(row, "height", PropertyValue::Integer(2)),
            style(row, "overflow", PropertyValue::Text(text("clip"))),
            style(card, "width", PropertyValue::Integer(4)),
            style(card, "height", PropertyValue::Integer(2)),
            style(card, "background", PropertyValue::Text(text("blue"))),
            style(card, "radius", PropertyValue::Integer(4)),
            style(card, "opacity", PropertyValue::Integer(128)),
            style(
                card,
                "shadow",
                typed_shadow(0, 8, 4, 0, sytui_protocol::StylePaintColor::Ansi16(0)),
            ),
            Mutation::Append { parent: root, child: row },
            Mutation::Append { parent: row, child: card },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("clipped shadow batch");
    let frame = commit_kitty_frame(&batch, 4, 4);
    for placement in frame.graphics().placements() {
        let visible = placement.visible_destination().expect("visible placement");
        assert!(
            visible.y + i32::try_from(visible.height).expect("height") <= 32,
            "{visible:?} escapes the clipping row"
        );
    }
}

#[test]
fn inward_shadow_does_not_lift_the_ancestor_clip_from_its_body() {
    // The shadow is offset up into the clipping parent and fits it, but the
    // card body still overflows the parent's bottom edge and must be clipped.
    let root = handle(1);
    let parent = handle(2);
    let spacer = handle(3);
    let card = handle(4);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: parent, parent: root },
            Mutation::CreateView { handle: spacer, parent },
            Mutation::CreateView { handle: card, parent },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(4)),
            style(root, "direction", PropertyValue::Text(text("column"))),
            style(parent, "width", PropertyValue::Integer(4)),
            style(parent, "height", PropertyValue::Integer(2)),
            style(parent, "direction", PropertyValue::Text(text("column"))),
            style(parent, "overflow", PropertyValue::Text(text("clip"))),
            style(spacer, "height", PropertyValue::Integer(1)),
            style(card, "width", PropertyValue::Integer(4)),
            style(card, "height", PropertyValue::Integer(2)),
            style(card, "background", PropertyValue::Text(text("blue"))),
            style(card, "radius", PropertyValue::Integer(4)),
            style(
                card,
                "shadow",
                typed_shadow(0, -16, 0, 0, sytui_protocol::StylePaintColor::Ansi16(0)),
            ),
            Mutation::Append { parent: root, child: parent },
            Mutation::Append { parent, child: spacer },
            Mutation::Append { parent, child: card },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("inward shadow batch");
    let frame = commit_kitty_frame(&batch, 4, 4);
    assert_ne!(frame.graphics().placements(), []);
    for placement in frame.graphics().placements() {
        let visible = placement.visible_destination().expect("visible placement");
        assert!(
            visible.y + i32::try_from(visible.height).expect("height") <= 32,
            "{visible:?} paints below the clipping parent"
        );
    }
}

#[test]
fn rounded_border_is_one_ring_that_follows_the_corner() {
    // Straight border edges under a rounded clip used to leave the corners
    // empty. A uniform rounded border is a ring: covered on the arc, empty
    // inside, with the transparent background showing through.
    let root = handle(1);
    let card = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: card, parent: root },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(2)),
            style(card, "width", PropertyValue::Integer(4)),
            style(card, "height", PropertyValue::Integer(2)),
            style(card, "border", PropertyValue::Text(text("truecolor:0000ff"))),
            style(card, "borderWidth", PropertyValue::Integer(1)),
            style(card, "borderTopWidth", PropertyValue::Integer(1)),
            style(card, "borderRightWidth", PropertyValue::Integer(1)),
            style(card, "borderBottomWidth", PropertyValue::Integer(1)),
            style(card, "borderLeftWidth", PropertyValue::Integer(1)),
            style(card, "radius", PropertyValue::Integer(8)),
            Mutation::Append { parent: root, child: card },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("ring batch");
    let frame = commit_kitty_frame(&batch, 4, 2);
    let resource = frame.graphics().resources().first().expect("ring resource");
    let width = usize::try_from(resource.width()).expect("width");
    let alpha = |x: usize, y: usize| resource.rgba()[(y * width + x) * 4 + 3];
    // One logical pixel is one device pixel at a 16-pixel cell height; the
    // radius-8 arc passes near (2, 2).
    assert!(alpha(2, 2) > 0, "corner arc is covered");
    assert_eq!(alpha(0, 0), 0, "outside the arc stays clear");
    assert_eq!(alpha(16, 16), 0, "the ring interior is not filled");
    assert_eq!(alpha(16, 0), 255, "the straight top edge is opaque");
}

#[test]
fn nested_opacity_group_composites_overlapping_children_once() {
    // An opaque blue child fully covers an opaque red sibling inside a
    // half-opacity group. Group opacity applies after the children composite,
    // so the overlap is pure blue at half alpha, not blue blended over red.
    let root = handle(1);
    let group = handle(2);
    let under = handle(3);
    let over = handle(4);
    let rgb =
        |red, green, blue| PropertyValue::Text(text(&format!("#{red:02x}{green:02x}{blue:02x}")));
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: group, parent: root },
            Mutation::CreateView { handle: under, parent: group },
            Mutation::CreateView { handle: over, parent: group },
            style(root, "width", PropertyValue::Integer(2)),
            style(root, "height", PropertyValue::Integer(2)),
            style(group, "width", PropertyValue::Integer(2)),
            style(group, "height", PropertyValue::Integer(2)),
            style(group, "opacity", PropertyValue::Integer(128)),
            style(group, "position", PropertyValue::Text(text("relative"))),
            style(under, "position", PropertyValue::Text(text("absolute"))),
            style(under, "width", PropertyValue::Integer(2)),
            style(under, "height", PropertyValue::Integer(2)),
            style(under, "background", rgb(255, 0, 0)),
            style(over, "position", PropertyValue::Text(text("absolute"))),
            style(over, "width", PropertyValue::Integer(2)),
            style(over, "height", PropertyValue::Integer(2)),
            style(over, "background", rgb(0, 0, 255)),
            Mutation::Append { parent: root, child: group },
            Mutation::Append { parent: group, child: under },
            Mutation::Append { parent: group, child: over },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("overlap batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("overlap batch applies");
    let layout = engine.layout(LayoutViewport { columns: 2, rows: 2 }).expect("overlap layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(8, 8).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(16, 16).expect("window"),
            generation.clone(),
        ),
    )
    .expect("geometry witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("pixel geometry")
        .expect("observed geometry");
    let frame = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(2), geometry)
        .expect("overlap frame");
    let resource = frame.graphics().resources().first().expect("overlap resource");
    // The group is one uniform colour at the size it covers (a terminal would blur a smaller
    // image scaled up); the colour is the overlap composited once.
    assert_eq!((resource.width(), resource.height()), (16, 16));
    assert!(resource.rgba().as_chunks::<4>().0.iter().all(|pixel| pixel == &[0, 0, 255, 128]));
}

#[test]
fn graphics_budget_rejection_falls_back_to_unfaded_cells_for_opacity() {
    let root = handle(1);
    let text_node = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: text_node, parent: root, text: text("paint") },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(root, "background", PropertyValue::Text(text("blue"))),
            style(root, "opacity", PropertyValue::Integer(128)),
            Mutation::Append { parent: root, child: text_node },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "test", 1).expect("generation");
    let cell = PixelDimensions::try_new(8, 16).expect("cell");
    let window = PixelDimensions::try_new(32, 16).expect("window");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(cell, generation.clone()),
        PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("projection")
        .expect("observed geometry");
    let budget = GraphicsBudget::with_bounds(
        4,
        8,
        MAX_GRAPHICS_WIDTH,
        MAX_GRAPHICS_HEIGHT,
        MAX_GRAPHICS_PIXELS,
        MAX_GRAPHICS_RESOURCES,
        MAX_GRAPHICS_PLACEMENTS,
        MAX_GRAPHICS_SURFACES,
        1,
    )
    .expect("budget");

    let frame = engine
        .commit_frame_with_pixel_geometry_profile_and_budget(
            FramePipelineOptions::new(4),
            geometry,
            RasterPromotionProfile::conservative(),
            budget,
        )
        .expect("a raster budget rejection falls back to unfaded cells");
    assert_eq!(frame.graphics().resources(), []);
    assert_eq!(frame.screen().text_at(0, 0), Some("p"));
    let [warning] = frame.warnings() else { panic!("{:?}", frame.warnings()) };
    assert_eq!(warning.code(), "SYTUI_STYLE_UNSUPPORTED_PROPERTY");
}

fn typed_rich_frame(engine: &mut Engine) -> Result<CommittedFrame, FramePipelineError> {
    let geometry = typed_rich_geometry(engine);
    engine.commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), geometry)
}

fn typed_rich_geometry(engine: &mut Engine) -> PixelGeometry {
    let layout = engine.layout(LayoutViewport { columns: 4, rows: 3 }).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "typed-rich", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(8, 16).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(32, 48).expect("window"),
            generation.clone(),
        ),
    )
    .expect("witness");
    PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("projection")
        .expect("geometry")
}

#[test]
fn typed_rich_values_preserve_palette_geometry_and_removal_damage() {
    use sytui_engine::{PaintColor, PaintPoint, PaintRect, PaletteColor};
    use sytui_protocol::StylePaintColor;
    let root = handle(1);
    let gradient = typed_gradient(&[
        (0, StylePaintColor::Ansi16(12)),
        (0, StylePaintColor::Rgba { red: 1, green: 2, blue: 3, alpha: 128 }),
        (10000, StylePaintColor::Ansi256(200)),
    ]);
    let operations = vec![
        Mutation::CreateRoot { handle: root },
        style(root, "width", PropertyValue::Integer(4)),
        style(root, "height", PropertyValue::Integer(3)),
        style(root, "padding", PropertyValue::Integer(1)),
        style(root, "background", PropertyValue::Text(text("black"))),
        style(root, "gradient", gradient.clone()),
        style(root, "shadow", typed_shadow(-1, 2, 3, 4, StylePaintColor::Ansi16(12))),
        Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
    ];
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch"))
        .expect("apply");
    assert_eq!(engine.node(root).expect("root").styles().get("gradient"), Some(&gradient));
    let first = typed_rich_frame(&mut engine).expect("rich frame");
    let paint = first.graphics().paint().expect("rich paint");
    let gradient_node = paint
        .iter()
        .find_map(|node| if let PaintNode::Gradient(value) = node { Some(value) } else { None })
        .expect("gradient node");
    assert_eq!(gradient_node.bounds, PaintRect::new(0, 0, 32, 48));
    assert_eq!(gradient_node.start, PaintPoint::new(0, 0));
    assert_eq!(gradient_node.end, PaintPoint::new(31, 47));
    assert_eq!(
        gradient_node.stops.iter().map(|stop| stop.position).collect::<Vec<_>>(),
        vec![0, 0, 10000]
    );
    assert_eq!(
        gradient_node.stops[0].color,
        PaintColor::rgb(59, 142, 234).with_palette(PaletteColor::Ansi16(12))
    );
    assert_eq!(gradient_node.stops[1].color, PaintColor::rgba(1, 2, 3, 128));
    assert_eq!(
        gradient_node.stops[2].color,
        PaintColor::rgb(255, 0, 215).with_palette(PaletteColor::Ansi256(200))
    );
    let shadow_node = paint
        .iter()
        .find_map(|node| if let PaintNode::Shadow(value) = node { Some(value) } else { None })
        .expect("shadow node");
    assert_eq!(shadow_node.offset, PaintPoint::new(-1, 2));
    assert_eq!((shadow_node.blur_radius, shadow_node.spread), (3, 4));
    assert_eq!(
        shadow_node.color,
        PaintColor::rgb(59, 142, 234).with_palette(PaletteColor::Ansi16(12))
    );
    for (transaction, update, has_gradient) in [
        (2, style(root, "gradient", PropertyValue::Gradient(None)), false),
        (3, style(root, "gradient", gradient), true),
        (4, Mutation::RemoveStyle { handle: root, name: text("gradient") }, false),
    ] {
        engine
            .apply_batch(
                &MutationBatch::new(
                    CURRENT_PROTOCOL_REVISION,
                    vec![
                        update,
                        Mutation::Commit {
                            transaction: TransactionId::new(transaction).expect("transaction"),
                        },
                    ],
                )
                .expect("update"),
            )
            .expect("apply update");
        let frame = typed_rich_frame(&mut engine).expect("updated frame");
        assert_eq!(
            frame
                .graphics()
                .paint()
                .expect("shadow paint retained")
                .iter()
                .any(|node| matches!(node, PaintNode::Gradient(_))),
            has_gradient
        );
        assert_ne!(frame.graphics().damage(), []);
    }
    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    style(root, "gradient", PropertyValue::Text(text("0:red;10000:blue"))),
                    Mutation::Commit { transaction: TransactionId::new(5).expect("transaction") },
                ],
            )
            .expect("legacy value batch"),
        )
        .expect_err("legacy rich text refuses before retained mutation");
    assert!(engine.node(root).expect("root").styles().get("gradient").is_none());
}

#[test]
fn explicit_absent_rich_values_do_not_create_opacity_output() {
    let root = handle(1);
    let mut engine = Engine::new();
    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::CreateRoot { handle: root },
                    style(root, "gradient", PropertyValue::Gradient(None)),
                    style(root, "shadow", PropertyValue::Shadow(None)),
                    style(root, "opacity", PropertyValue::Integer(128)),
                    Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
                ],
            )
            .expect("batch"),
        )
        .expect("apply");
    lay_out(&mut engine, 4, 1);
    let frame = engine.commit_frame(4).expect("empty opacity remains cell safe");
    assert!(frame.graphics().paint().is_none());
}

struct TightRichBudget {
    used: usize,
    limit: usize,
}

impl sytui_engine::RichStyleBudget for TightRichBudget {
    fn reserve(&mut self, additional: usize) -> sytui_engine::EngineResult<()> {
        if additional > self.limit - self.used {
            return Err(sytui_engine::EngineError::invalid_input("rich scratch limit"));
        }
        self.used += additional;
        Ok(())
    }
    fn release_after_drop(&mut self, bytes: usize) -> sytui_engine::EngineResult<()> {
        self.used = self.used.checked_sub(bytes).expect("charged owner");
        Ok(())
    }
}

#[test]
fn removing_rounded_rich_paint_reserves_previous_clip_validation_scratch() {
    for replacement in [
        Mutation::RemoveStyle { handle: handle(1), name: text("gradient") },
        style(handle(1), "gradient", PropertyValue::Gradient(None)),
    ] {
        let mut engine = Engine::new();
        let initial = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                style(handle(1), "width", PropertyValue::Integer(4)),
                style(handle(1), "height", PropertyValue::Integer(3)),
                style(handle(1), "radius", PropertyValue::Integer(1)),
                style(
                    handle(1),
                    "gradient",
                    typed_gradient(&[
                        (0, sytui_protocol::StylePaintColor::TerminalDefault),
                        (10_000, sytui_protocol::StylePaintColor::Ansi16(12)),
                    ]),
                ),
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("initial");
        engine.apply_batch(&initial).expect("initial");
        let first = typed_rich_frame(&mut engine).expect("rounded frame");
        assert!(
            first
                .graphics()
                .paint()
                .expect("paint")
                .nodes()
                .iter()
                .any(|node| matches!(node, PaintNode::ClipChain(_)))
        );
        drop(first);
        engine
            .apply_batch(
                &MutationBatch::new(
                    CURRENT_PROTOCOL_REVISION,
                    vec![
                        replacement,
                        Mutation::Commit {
                            transaction: TransactionId::new(2).expect("transaction"),
                        },
                    ],
                )
                .expect("replacement"),
            )
            .expect("replacement");
        let geometry = typed_rich_geometry(&mut engine);
        let baseline = engine.rich_style_resident_bytes().expect("resident");
        let scratch =
            core::mem::size_of::<Option<sytui_engine::PaintRect>>() + core::mem::size_of::<usize>();
        let mut budget = TightRichBudget { used: baseline, limit: baseline + scratch - 1 };
        let error = engine
            .commit_frame_with_rich_budget(
                FramePipelineOptions::new(4),
                Some(&geometry),
                &mut budget,
                &sytui_engine::NoGraphicsDeferral,
            )
            .expect_err("previous rounded paint requires scratch before damage validation");
        assert!(matches!(error, FramePipelineError::Engine(_)));
        assert_eq!(budget.used, baseline);
        assert_eq!(engine.rich_style_resident_bytes(), Ok(baseline));
        budget.limit += 1;
        let frame = engine
            .commit_frame_with_rich_budget(
                FramePipelineOptions::new(4),
                Some(&geometry),
                &mut budget,
                &sytui_engine::NoGraphicsDeferral,
            )
            .expect("exact scratch headroom");
        assert_eq!(frame.revision(), 2);
        assert_eq!(budget.used, engine.rich_style_resident_bytes().expect("resident"));
        // Frame paint is not retained by the engine, so nothing beyond the baseline stays charged.
        assert_eq!(budget.used, baseline, "replacement leaves no retained paint charge");
    }
}

#[test]
fn evidence_for_a_node_removed_since_the_last_frame_is_dropped_not_fatal() {
    // The host builds hover, press and focus evidence from the last frame it
    // saw. A press that removes the pressed node sends that node's evidence
    // with the batch that deletes it, or with the commit after.
    let (root, kept, gone) = (handle(1), handle(2), handle(3));
    let mut engine =
        Engine::new().with_style_cache_context(StyleCacheContext::new().with_local_mouse(true));
    let batch =
        |operations| MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
    let commit =
        |id| Mutation::Commit { transaction: TransactionId::new(id).expect("transaction") };
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: kept, parent: root, text: text("kept") },
            Mutation::SetStyleClasses { handle: kept, source: text("hover:opacity-40") },
            Mutation::Append { parent: root, child: kept },
            Mutation::CreateText { handle: gone, parent: root, text: text("gone") },
            Mutation::SetStyleClasses { handle: gone, source: text("hover:opacity-40") },
            Mutation::Append { parent: root, child: gone },
            commit(1),
        ]))
        .expect("two hoverable texts");
    let hovered = |node| {
        (
            StyleCacheNodeIdentity::new(node, 1),
            StyleLocalVariantContext::new().with_hover(true).with_mouse(true),
        )
    };

    engine
        .apply_batch(&batch(vec![
            Mutation::Remove { parent: root, child: gone },
            Mutation::Delete { handle: gone },
            commit(2),
        ]))
        .expect("the hovered text is removed");
    engine.set_style_state_evidence(&[hovered(2), hovered(3)]).expect("stale evidence is accepted");
    engine.apply_batch(&batch(vec![commit(3)])).expect("the next commit survives it");

    // The node that is still there keeps its state.
    lay_out(&mut engine, 20, 1);
    let frame = engine.commit_frame(20).expect("frame");
    assert_eq!(frame.screen().text_at(0, 0), Some("k"));
    // `hover:opacity-40` is resolved on it: 40% of 255.
    let styles = engine.node(kept).expect("kept node").styles().clone();
    assert_eq!(styles.get("opacity"), Some(&PropertyValue::Integer(102)), "{styles:?}");
    assert!(engine.node(gone).is_err(), "the removed node stays removed");
}
