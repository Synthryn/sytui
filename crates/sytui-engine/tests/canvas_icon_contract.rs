#![expect(clippy::expect_used, reason = "Contract fixtures fail immediately on invalid setup.")]
mod handle_fixture;
use handle_fixture::handle;
use sytui_engine::{
    Engine, FramePipelineOptions, LayoutViewport, PaintColor, PaintNode, PaintRect, Path,
    PathCommand as C, PathFill, PathFillRule, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness, RasterPromotionProfile,
};
use sytui_protocol::{
    BoundedBytes, BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch,
    PropertyValue, TransactionId,
};
fn text(s: &str) -> BoundedText {
    BoundedText::try_from_str(s, MAX_TEXT_BYTES).expect("text")
}
fn property(name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetProperty { handle: handle(2), name: text(name), value }
}
fn scene(properties: Vec<Mutation>, fallback: bool) -> Engine {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
    ];
    for (id, width, height) in [(1, 20, 8), (2, 8, 2)] {
        for (name, value) in [("width", width), ("height", height)] {
            mutations.push(Mutation::SetStyle {
                handle: handle(id),
                name: text(name),
                value: PropertyValue::Integer(value),
            });
        }
    }
    mutations.extend(properties);
    if fallback {
        mutations.extend([
            Mutation::CreateView { handle: handle(3), parent: handle(2) },
            Mutation::SetProperty {
                handle: handle(3),
                name: text("cellFallback"),
                value: PropertyValue::Bool(true),
            },
            Mutation::CreateText { handle: handle(4), parent: handle(3), text: text("AUTHOR") },
        ]);
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("scene");
    engine
}
fn canvas(bytes: &[u8]) -> Vec<Mutation> {
    vec![
        property(
            "canvas.paths",
            PropertyValue::Bytes(
                BoundedBytes::try_from_slice(bytes, MAX_TEXT_BYTES).expect("bytes"),
            ),
        ),
        property("canvas.alt", PropertyValue::Text(text("SUMMARY"))),
    ]
}
fn icon(name: &str, glyph: &str) -> Vec<Mutation> {
    vec![
        property("icon.name", PropertyValue::Text(text(name))),
        property("icon.glyph", PropertyValue::Text(text(glyph))),
        property("icon.label", PropertyValue::Text(text("LABEL"))),
    ]
}
fn plain(frame: &sytui_engine::CommittedFrame) -> String {
    let output = String::from_utf8_lossy(frame.ansi().bytes());
    let mut chars = output.chars();
    let mut result = String::new();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' && chars.next() == Some('[') {
            for next in chars.by_ref() {
                if ('@'..='~').contains(&next) {
                    break;
                }
            }
        } else {
            result.push(ch);
        }
    }
    result
}
fn cells(engine: &mut Engine) -> String {
    engine.layout(LayoutViewport { columns: 20, rows: 8 }).expect("layout");
    plain(&engine.commit_frame_with_options(FramePipelineOptions::new(20)).expect("frame"))
}
fn pixel_geometry(engine: &mut Engine) -> PixelGeometry {
    pixel_geometry_at(engine, 16, 32)
}
fn pixel_geometry_at(engine: &mut Engine, cell_width: u32, cell_height: u32) -> PixelGeometry {
    let layout = engine.layout(LayoutViewport { columns: 20, rows: 8 }).expect("layout");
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
        observed(cell_width, cell_height),
        observed(20 * cell_width, 8 * cell_height),
    )
    .expect("witness");
    PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("proved")
}
fn pixels(engine: &mut Engine) -> sytui_engine::CommittedFrame {
    pixels_at(engine, 16, 32)
}
fn pixels_at(
    engine: &mut Engine,
    cell_width: u32,
    cell_height: u32,
) -> sytui_engine::CommittedFrame {
    let geometry = pixel_geometry_at(engine, cell_width, cell_height);
    engine
        .commit_frame_with_pixel_geometry_profile(
            FramePipelineOptions::new(20),
            geometry,
            RasterPromotionProfile::conservative(),
        )
        .expect("pixels")
}
struct Budget {
    used: usize,
}
impl sytui_engine::RichStyleBudget for Budget {
    fn reserve(&mut self, additional: usize) -> sytui_engine::EngineResult<()> {
        self.used += additional;
        Ok(())
    }
    fn release_after_drop(&mut self, bytes: usize) -> sytui_engine::EngineResult<()> {
        self.used = self.used.checked_sub(bytes).expect("reserved storage");
        Ok(())
    }
}
/// The session commits every frame under the shared rich budget; path storage
/// that a frame retains must be charged to it on both routes.
#[test]
fn canvas_and_icon_frames_commit_under_the_rich_budget_on_both_routes() {
    let mut shape = Path::new(PaintRect::new(0, 0, 1, 1), vec![C::MoveTo(0, 0), C::LineTo(256, 0)]);
    shape.fill = Some(PathFill { color: PaintColor::rgb(0, 255, 0), rule: PathFillRule::NonZero });
    let bytes = sytui_engine::canvas_path::encode(&[shape]).expect("encode");
    for properties in [canvas(&bytes), icon("check", "")] {
        let mut engine = scene(properties, false);
        let geometry = pixel_geometry(&mut engine);
        for pixel in [false, true] {
            let mut budget = Budget { used: 0 };
            let frame = engine
                .commit_frame_with_rich_budget(
                    FramePipelineOptions::new(20),
                    pixel.then_some(&geometry),
                    &mut budget,
                    &sytui_engine::NoGraphicsDeferral,
                )
                .expect("budgeted frame");
            assert!(frame.paint_snapshot().paint().iter().any(|n| matches!(n, PaintNode::Path(_))));
        }
    }
}
#[test]
fn invalid_canvas_is_summary_only_with_diagnostic_and_author_fallback_wins() {
    let mut engine = scene(canvas(&[255]), false);
    assert!(cells(&mut engine).contains("SUMMARY"));
    assert_eq!(engine.rich_media_diagnostics()[0].code, "SYTUI_CANVAS_PATHS_INVALID");
    let mut engine = scene(canvas(&[255]), true);
    let output = cells(&mut engine);
    assert!(output.contains("AUTHOR"));
    assert!(!output.contains("SUMMARY"));
}
#[test]
fn icon_glyph_label_unknown_and_author_precedence_preserve_layout() {
    for (name, glyph, fallback, expected) in [
        ("check", "*", false, "*"),
        ("check", "", false, "√"),
        ("check", "TOO LONG GLYPH", false, "√"),
        ("unknown", "", false, "LABEL"),
        ("check", "*", true, "AUTHOR"),
    ] {
        let mut engine = scene(icon(name, glyph), fallback);
        let output = cells(&mut engine);
        assert!(output.contains(expected), "{output:?} missing {expected}");
        if fallback {
            assert!(!output.contains("LABEL"));
            assert!(!output.contains('*'));
        }
        let rect = engine
            .layout(LayoutViewport { columns: 20, rows: 8 })
            .expect("layout")
            .placements
            .all()
            .iter()
            .find(|p| p.id == 2)
            .expect("icon")
            .rect;
        assert_eq!((rect.width, rect.height), (8, 2));
        assert_eq!(engine.rich_media_diagnostics().is_empty(), name != "unknown");
    }
}
#[test]
fn canvas_scales_fixed_point_coordinates_and_stroke_without_scaling_miter_ratio() {
    let mut shape = Path::new(
        PaintRect::new(0, 0, 1, 1),
        vec![
            C::MoveTo(0, 0),
            C::LineTo(6144, 0),
            C::LineTo(6144, 6144),
            C::LineTo(0, 6144),
            C::Close,
        ],
    );
    shape.fill = Some(PathFill { color: PaintColor::rgb(255, 0, 0), rule: PathFillRule::NonZero });
    shape.stroke = Some(sytui_engine::PathStroke {
        color: PaintColor::rgb(255, 0, 0),
        width: 256,
        cap: sytui_engine::PathCap::Butt,
        join: sytui_engine::PathJoin::Miter,
        miter_limit: 1024,
    });
    let bytes = sytui_engine::canvas_path::encode(&[shape]).expect("encode");
    let mut engine = scene(canvas(&bytes), false);
    let frame = pixels(&mut engine);
    let path = frame
        .graphics()
        .paint()
        .expect("paint")
        .iter()
        .find_map(|n| if let PaintNode::Path(p) = n { Some(p) } else { None })
        .expect("path");
    assert_eq!(path.bounds, PaintRect::new(0, 0, 128, 64));
    assert_eq!(path.commands[2], C::LineTo(12288, 12288)); // 24 logical px become 48 device px.
    assert_eq!(path.stroke.expect("stroke").width, 512);
    assert_eq!(path.stroke.expect("stroke").miter_limit, 1024);
    assert!(!plain(&frame).contains("SUMMARY"));
}
#[test]
fn icon_fits_a_centered_square_and_scales_stroke_with_it() {
    let mut engine = scene(icon("check", ""), false);
    let frame = pixels(&mut engine);
    let path = frame
        .graphics()
        .paint()
        .expect("paint")
        .iter()
        .find_map(|n| if let PaintNode::Path(p) = n { Some(p) } else { None })
        .expect("icon path");
    // An 8x2-cell box at 16x32 px per cell is 128x64 px; the 24-unit grid fits its 64 px square.
    assert_eq!(path.bounds, PaintRect::new(32, 0, 64, 64));
    // Grid units scale by 64/24 with round-half-up: 5120 -> 13653, 1536 -> 4096, 512 -> 1365.
    assert_eq!(path.commands[0], C::MoveTo(13653, 4096));
    assert_eq!(path.stroke.expect("stroke").width, 1365);
}
#[test]
fn canvas_spans_its_cell_box_on_cells_that_are_not_one_by_two() {
    // The whole 8x2-cell canvas: 64x32 logical pixels, 8 per cell across and 16 per cell down.
    let authored = vec![
        C::MoveTo(0, 0),
        C::LineTo(64 * 256, 0),
        C::LineTo(64 * 256, 32 * 256),
        C::LineTo(0, 32 * 256),
        C::Close,
    ];
    let mut shape = Path::new(PaintRect::new(0, 0, 1, 1), authored.clone());
    shape.fill = Some(PathFill { color: PaintColor::rgb(255, 0, 0), rule: PathFillRule::NonZero });
    let bytes = sytui_engine::canvas_path::encode(&[shape]).expect("encode");
    let drawn = |cell_width, cell_height| {
        let mut engine = scene(canvas(&bytes), false);
        let frame = pixels_at(&mut engine, cell_width, cell_height);
        frame
            .graphics()
            .paint()
            .expect("paint")
            .iter()
            .find_map(|n| if let PaintNode::Path(p) = n { Some(p.clone()) } else { None })
            .expect("path")
    };
    let path = drawn(10, 22);
    assert_eq!(path.bounds, PaintRect::new(0, 0, 80, 44));
    // The right edge of the drawing is the right edge of the box, not 88 px (64 * 22 / 16).
    assert_eq!(path.commands[2], C::LineTo(80 * 256, 44 * 256));
    // A cell of 8x16 px is one device pixel per logical pixel.
    assert_eq!(drawn(8, 16).commands, authored);
}
#[test]
fn a_contained_canvas_scales_both_axes_alike_and_centres_the_drawing() {
    let mut shape = Path::new(
        PaintRect::new(0, 0, 1, 1),
        vec![C::MoveTo(0, 0), C::LineTo(64 * 256, 32 * 256), C::LineTo(0, 32 * 256), C::Close],
    );
    shape.fill = Some(PathFill { color: PaintColor::rgb(255, 0, 0), rule: PathFillRule::NonZero });
    let bytes = sytui_engine::canvas_path::encode(&[shape]).expect("encode");
    let mut properties = canvas(&bytes);
    properties.push(property("canvas.fit", PropertyValue::Text(text("contain"))));
    let frame = pixels_at(&mut scene(properties, false), 10, 22);
    let path = frame
        .graphics()
        .paint()
        .expect("paint")
        .iter()
        .find_map(|n| if let PaintNode::Path(p) = n { Some(p) } else { None })
        .expect("path");
    // The box is 80x44 px for 64x32 units: 1.25 fits across, leaving 4 px above and below.
    assert_eq!(path.commands[0], C::MoveTo(0, 2 * 256));
    assert_eq!(path.commands[1], C::LineTo(80 * 256, 42 * 256));
}
#[test]
fn pinned_cross_language_canvas_bytes_are_encoded_and_decoded() {
    // M(-1,.5), unstyled: the identical literal lives in canvas-codec.test.ts.
    let hex = "0101000001000000ffffff80000000";
    let bytes: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("hex"))
        .collect();
    let shape = Path::new(PaintRect::new(0, 0, 8, 8), vec![C::MoveTo(-256, 128)]);
    assert_eq!(
        sytui_engine::canvas_path::encode(std::slice::from_ref(&shape)).expect("encode"),
        bytes
    );
    assert_eq!(
        sytui_engine::canvas_path::decode(&bytes, shape.bounds).expect("decode"),
        vec![shape]
    );
}
fn foreground(color: &str) -> Mutation {
    Mutation::SetStyle {
        handle: handle(2),
        name: text("foreground"),
        value: PropertyValue::Text(text(color)),
    }
}
fn inked(frame: &sytui_engine::CommittedFrame) -> bool {
    frame
        .graphics()
        .resources()
        .iter()
        .any(|r| r.rgba().as_chunks::<4>().0.iter().any(|p| p[3] != 0))
}
#[test]
fn an_icon_is_raster_owned_with_or_without_a_declared_foreground() {
    for glyph in ["", "\u{f00c}"] {
        let mut engine = scene(icon("check", glyph), false);
        let frame = pixels(&mut engine);
        assert_ne!(frame.graphics().placements(), []);
        assert!(inked(&frame));
        let output = plain(&frame);
        assert!(!output.contains('√') && !output.contains('\u{f00c}'), "{output:?}");
    }
    // An author fallback belongs to the cell route; the artwork replaces it on this one.
    let mut engine = scene(icon("check", ""), true);
    let frame = pixels(&mut engine);
    assert_ne!(frame.graphics().placements(), []);
    assert!(inked(&frame));
    let output = plain(&frame);
    assert!(!output.contains("AUTHOR") && !output.contains("LABEL"), "{output:?}");

    let mut properties = icon("check", "");
    properties.push(foreground("truecolor:ff0000"));
    let mut engine = scene(properties, false);
    let frame = pixels(&mut engine);
    assert_ne!(frame.graphics().placements(), []);
    assert!(inked(&frame));
    assert!(!plain(&frame).contains('√'));
}
#[test]
fn icons_draw_distinct_cell_glyphs_and_ascii_ones_on_request() {
    let names = ["search", "copy", "chevron-down", "check", "close"];
    for ascii in [false, true] {
        let drawn: std::collections::BTreeSet<String> = names
            .iter()
            .map(|name| {
                let mut properties = icon(name, "");
                properties.push(Mutation::SetStyle {
                    handle: handle(2),
                    name: text("glyphProfile"),
                    value: PropertyValue::Text(text(if ascii { "ascii" } else { "unicode" })),
                });
                let output = cells(&mut scene(properties, false));
                assert_eq!(output.is_ascii(), ascii, "{name}: {output:?}");
                output
            })
            .collect();
        assert_eq!(drawn.len(), names.len(), "{drawn:?}");
    }
}
#[test]
fn canvas_of_undrawable_shapes_keeps_its_summary_and_a_mixed_canvas_is_promoted() {
    let shape = |color: PaintColor| {
        let mut shape = Path::new(
            PaintRect::new(0, 0, 1, 1),
            vec![C::MoveTo(256, 256), C::LineTo(4096, 256), C::LineTo(4096, 4096), C::Close],
        );
        shape.fill = Some(PathFill { color, rule: PathFillRule::NonZero });
        shape
    };
    let clear = shape(PaintColor::rgba(0, 0, 0, 0));
    let red = shape(PaintColor::rgb(255, 0, 0));
    let bytes = sytui_engine::canvas_path::encode(&[clear.clone(), clear.clone()]).expect("encode");
    let mut engine = scene(canvas(&bytes), false);
    let frame = pixels(&mut engine);
    assert_eq!(frame.graphics().placements(), []);
    assert!(plain(&frame).contains("SUMMARY"));

    let bytes = sytui_engine::canvas_path::encode(&[clear, red]).expect("encode");
    let mut engine = scene(canvas(&bytes), false);
    let frame = pixels(&mut engine);
    assert_ne!(frame.graphics().placements(), []);
    assert!(inked(&frame));
    assert!(!plain(&frame).contains("SUMMARY"));
}
