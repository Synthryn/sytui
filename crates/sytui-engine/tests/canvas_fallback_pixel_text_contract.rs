#![expect(clippy::expect_used, reason = "Contract fixtures fail immediately on invalid setup.")]

//! A raster-owned canvas hides its cell fallback on every layer, also when its subtree is
//! projected as retained overlays (a modal), whose placements carry synthetic ids.

mod handle_fixture;
mod style_fixture;
use sytui_engine::{
    CellRole, Engine, PaintColor, PaintNode, PaintRect, Path, PathCommand as C, PixelDimensions,
};
use sytui_protocol::{
    BoundedBytes, BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch,
    PropertyValue, TransactionId,
};

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod promoted_text_common;
use promoted_text_common::*;

const GLYPH: &str = "\u{2315}";

fn paths() -> PropertyValue {
    let mut shape = Path::new(PaintRect::new(0, 0, 1, 1), vec![C::MoveTo(0, 0), C::LineTo(256, 0)]);
    shape.stroke = Some(sytui_engine::PathStroke {
        color: PaintColor::rgb(0, 255, 0),
        width: 48,
        cap: sytui_engine::PathCap::Round,
        join: sytui_engine::PathJoin::Round,
        miter_limit: 1024,
    });
    let mut ring = Path::new(
        PaintRect::new(0, 0, 1, 1),
        vec![C::MoveTo(0, 0), C::CubicTo(100, 0, 200, 100, 200, 200), C::Close],
    );
    ring.stroke = shape.stroke;
    let bytes = sytui_engine::canvas_path::encode(&[ring, shape]).expect("encode");
    PropertyValue::Bytes(BoundedBytes::try_from_slice(&bytes, MAX_TEXT_BYTES).expect("bytes"))
}

fn int(value: i64) -> PropertyValue {
    PropertyValue::Integer(value)
}

/// A ringed, padded flex row holding a canvas whose cell fallback is a sans glyph, beside text.
fn scene(glyph_text: &str, opacity: i64) -> Engine {
    let name = |n: &str| BoundedText::try_from_str(n, MAX_TEXT_BYTES).expect("name");
    let label = |t: &str| BoundedText::try_from_str(t, MAX_TEXT_BYTES).expect("text");
    let (root, group, canvas, fallback, glyph, input, span) =
        (handle(1), handle(2), handle(3), handle(4), handle(5), handle(6), handle(7));
    let mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: group, parent: root },
        Mutation::CreateView { handle: canvas, parent: group },
        Mutation::SetProperty { handle: canvas, name: name("canvas.paths"), value: paths() },
        Mutation::CreateView { handle: fallback, parent: canvas },
        Mutation::SetProperty {
            handle: fallback,
            name: name("cellFallback"),
            value: PropertyValue::Bool(true),
        },
        Mutation::CreateView { handle: span, parent: fallback },
        Mutation::CreateText { handle: glyph, parent: span, text: label(glyph_text) },
        Mutation::CreateText { handle: input, parent: group, text: label("query") },
        style(root, "width", int(20)),
        style(root, "height", int(5)),
        style(root, "background", text("truecolor:101010")),
        Mutation::SetProperty {
            handle: group,
            name: name("overlay"),
            value: PropertyValue::Bool(true),
        },
        style(group, "position", text("absolute")),
        style(group, "z-index", int(5)),
        style(group, "left", int(1)),
        style(group, "top", int(1)),
        style(group, "direction", text("row")),
        style(group, "alignItems", text("center")),
        style(group, "gap", int(1)),
        style(group, "opacity", int(opacity)),
        style(group, "padding", int(0)),
        style(
            group,
            "shadow",
            PropertyValue::Shadow(Some(
                sytui_protocol::StyleShadowValue::new(
                    0,
                    0,
                    0,
                    1,
                    sytui_protocol::StylePaintColor::Rgba {
                        red: 90,
                        green: 90,
                        blue: 90,
                        alpha: 255,
                    },
                )
                .expect("ring"),
            )),
        ),
        style(group, "radius", int(40)),
        style(group, "background", text("truecolor:204080")),
        style(fallback, "direction", text("column")),
        style(fallback, "alignItems", text("center")),
        style(fallback, "justifyContent", text("center")),
        style(glyph, "foreground", text("truecolor:ffffff")),
        style(glyph, "fontFamily", text("sans")),
        style(input, "foreground", text("truecolor:ffffff")),
        style(input, "fontFamily", text("sans")),
        style(canvas, "width", int(2)),
        style(canvas, "height", int(1)),
        Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
    ];
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("scene");
    engine.set_cell_pixel_metrics(Some(PixelDimensions::try_new(CELL.0, CELL.1).expect("cell")));
    engine
}

#[test]
fn a_raster_owned_canvas_leaves_its_fallback_glyph_undrawn_on_every_layer() {
    let mut engine = scene(GLYPH, 200);
    let frame = frame(&mut engine);
    let mut blank = scene("", 200);
    let blank = self::frame(&mut blank);
    let ink = |f: &sytui_engine::CommittedFrame| {
        f.graphics().resources().iter().map(|r| r.rgba().to_vec()).collect::<Vec<_>>()
    };
    assert_eq!(ink(&frame), ink(&blank), "no surface carries the fallback glyph");
    assert!(
        frame.graphics().paint().expect("paint").iter().any(|n| matches!(n, PaintNode::Path(_))),
        "the canvas is raster-owned"
    );
    let layout = engine.layout(sytui_engine::LayoutViewport { columns: 20, rows: 5 }).expect("l");
    let fallback_order =
        layout.placements.iter().find(|p| p.id == 5).expect("glyph").source_order as u64;
    assert!(
        !frame
            .graphics()
            .paint()
            .expect("paint")
            .iter()
            .any(|node| node.stacking().order == fallback_order),
        "no pixel-text anchor for the fallback glyph"
    );
    let held = (0..5)
        .flat_map(|row| (0..20).map(move |column| (row, column)))
        .filter(|&(row, column)| {
            !matches!(
                frame.screen().cell(row, column).expect("cell").role(),
                CellRole::Continuation { .. }
            ) && frame.screen().text_at(row, column).is_some_and(|text| text.contains(GLYPH))
        })
        .count();
    assert_eq!(held, 0, "no cell holds the fallback glyph, concealed or not");
    let ansi = String::from_utf8_lossy(frame.ansi().bytes());
    assert!(!ansi.contains(GLYPH));
}

struct DefersAll;

impl sytui_engine::GraphicsDeferral for DefersAll {
    fn deferred_source_orders(
        &self,
        plan: &sytui_engine::GraphicsFramePlan,
    ) -> std::collections::BTreeSet<usize> {
        plan.placements().iter().map(|placement| placement.source_order()).collect()
    }
}

struct Unlimited;

impl sytui_engine::RichStyleBudget for Unlimited {
    fn reserve(&mut self, _: usize) -> sytui_engine::EngineResult<()> {
        Ok(())
    }
    fn release_after_drop(&mut self, _: usize) -> sytui_engine::EngineResult<()> {
        Ok(())
    }
}

fn shown_frame(
    engine: &mut Engine,
    deferral: &dyn sytui_engine::GraphicsDeferral,
) -> sytui_engine::CommittedFrame {
    use sytui_engine::{
        FramePipelineOptions, LayoutViewport, PixelGeometry, PixelGeometryEvidence,
        PixelGeometryGeneration, PixelGeometryWitness,
    };
    let overlays = (2..=7).map(|id| sytui_engine::LayoutOverlay::retained(90 + id, id, 2, 1, 1, 0));
    let layout = engine
        .layout_with_overlays(LayoutViewport { columns: 20, rows: 5 }, overlays.collect())
        .expect("layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let observed = |w, h| {
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(w, h).expect("dimensions"),
            generation.clone(),
        )
    };
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        observed(8, 16),
        observed(160, 80),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed");
    engine
        .commit_frame_with_rich_budget(
            FramePipelineOptions::new(20),
            Some(&geometry),
            &mut Unlimited,
            deferral,
        )
        .expect("frame")
}

fn shown_glyphs(engine: &mut Engine, deferral: &dyn sytui_engine::GraphicsDeferral) -> usize {
    let frame = shown_frame(engine, deferral);
    (0..5)
        .flat_map(|row| (0..20).map(move |column| (row, column)))
        .filter(|&(row, column)| {
            frame.screen().text_at(row, column).is_some_and(|text| text.contains(GLYPH))
        })
        .count()
}

#[test]
fn the_fallback_glyph_leaves_the_cells_when_the_canvas_image_lands() {
    let mut engine = scene(GLYPH, 255);
    assert_eq!(shown_glyphs(&mut engine, &DefersAll), 1, "deferred: cells draw the fallback");
    assert_eq!(shown_glyphs(&mut engine, &sytui_engine::NoGraphicsDeferral), 0);
}

#[test]
fn a_canvas_that_lands_after_a_deferral_leaves_no_fallback_ink() {
    let ink = |f: &sytui_engine::CommittedFrame| {
        f.graphics().resources().iter().map(|r| r.rgba().to_vec()).collect::<Vec<_>>()
    };
    let mut engine = scene(GLYPH, 255);
    let _ = shown_frame(&mut engine, &DefersAll);
    let landed = shown_frame(&mut engine, &sytui_engine::NoGraphicsDeferral);
    let mut blank = scene("", 255);
    let blank = shown_frame(&mut blank, &sytui_engine::NoGraphicsDeferral);
    assert_eq!(ink(&landed), ink(&blank));
}

#[test]
fn an_overlay_projected_canvas_leaves_no_fallback_ink() {
    let ink = |f: &sytui_engine::CommittedFrame| {
        f.graphics().resources().iter().map(|r| r.rgba().to_vec()).collect::<Vec<_>>()
    };
    let mut engine = scene(GLYPH, 255);
    let frame = shown_frame(&mut engine, &sytui_engine::NoGraphicsDeferral);
    let mut blank = scene("", 255);
    let blank = shown_frame(&mut blank, &sytui_engine::NoGraphicsDeferral);
    assert_eq!(ink(&frame), ink(&blank), "no surface carries the fallback glyph");
    assert_eq!(shown_glyphs(&mut engine, &sytui_engine::NoGraphicsDeferral), 0);
}
