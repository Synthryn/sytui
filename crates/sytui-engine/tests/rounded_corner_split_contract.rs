#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

mod handle_fixture;
use handle_fixture::handle;
use sytui_engine::{
    AnsiColorDepth, CommittedFrame, Engine, FramePipelineOptions, LayoutViewport, PaintRect,
    PixelDimensions, PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration,
    PixelGeometryWitness,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    StylePaintColor, StyleShadowValue, TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 20;
const ROWS: u16 = 8;
const ROOT: u64 = 1;
const CARD: u64 = 2;
const PILL: u64 = 3;
const LABEL: u64 = 4;

fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text"))
}

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle {
        handle: handle(node),
        name: BoundedText::try_from_str(name, MAX_TEXT_BYTES).expect("name"),
        value,
    }
}

fn apply(engine: &mut Engine, transaction: u64, mut mutations: Vec<Mutation>) {
    mutations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
}

fn frame(engine: &mut Engine) -> CommittedFrame {
    frame_with(engine, FramePipelineOptions::new(COLUMNS))
}

fn frame_with(engine: &mut Engine, mut options: FramePipelineOptions) -> CommittedFrame {
    // Pixel graphics come with direct colour, which the blend under a translucent box reads.
    options.ansi.capabilities.color_depth = AnsiColorDepth::TrueColor;
    let viewport = LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) };
    let layout = engine.layout(viewport).expect("layout");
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
    engine.commit_frame_with_pixel_geometry(options, geometry).expect("graphics frame")
}

fn card_scene() -> Vec<Mutation> {
    vec![
        Mutation::CreateRoot { handle: handle(ROOT) },
        Mutation::CreateView { handle: handle(CARD), parent: handle(ROOT) },
        style(ROOT, "direction", text("column")),
        style(ROOT, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(ROOT, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(ROOT, "background", text("#7f1d1d")),
        style(CARD, "direction", text("column")),
        style(CARD, "width", PropertyValue::Integer(12)),
        style(CARD, "height", PropertyValue::Integer(6)),
        style(CARD, "padding-left", PropertyValue::Integer(3)),
        style(CARD, "padding-top", PropertyValue::Integer(2)),
        style(CARD, "radius", PropertyValue::Integer(8)),
        style(CARD, "background", text("#1e3a8a")),
        Mutation::Append { parent: handle(ROOT), child: handle(CARD) },
    ]
}

/// Sits at column 3, row 2: the card's padding.
fn pill() -> Vec<Mutation> {
    vec![
        Mutation::CreateView { handle: handle(PILL), parent: handle(CARD) },
        style(PILL, "width", PropertyValue::Integer(4)),
        style(PILL, "height", PropertyValue::Integer(2)),
        style(PILL, "radius", PropertyValue::Integer(8)),
        style(PILL, "background", text("#15803d")),
        Mutation::Append { parent: handle(CARD), child: handle(PILL) },
    ]
}

fn engine(mutations: Vec<Mutation>) -> Engine {
    let mut engine = Engine::new();
    apply(&mut engine, 1, mutations);
    engine
}

fn background(frame: &CommittedFrame, row: usize, column: usize) -> u64 {
    frame.screen().cell(row, column).expect("cell").style().id()
}

fn destinations(frame: &CommittedFrame) -> Vec<PaintRect> {
    let mut destinations: Vec<_> =
        frame.graphics().placements().iter().map(|placement| placement.destination()).collect();
    destinations.sort_by_key(|rect| (rect.y, rect.x));
    destinations
}

fn cell_rect(row: i32, column: i32) -> PaintRect {
    PaintRect::new(column * 8, row * 16, CELL.0, CELL.1)
}

#[test]
fn a_rounded_box_is_pixels_only_in_its_corner_cells() {
    let frame = frame(&mut engine(card_scene()));
    assert_eq!(
        destinations(&frame),
        vec![cell_rect(0, 0), cell_rect(0, 11), cell_rect(5, 0), cell_rect(5, 11)],
        "one surface per corner cell of the 12x6 card"
    );
    let pixels: u32 = frame
        .graphics()
        .resources()
        .iter()
        .map(|resource| resource.width() * resource.height())
        .sum();
    assert_eq!(pixels, 4 * CELL.0 * CELL.1, "four cells of pixels, not the card's 72");
}

#[test]
fn cells_fill_the_box_and_corner_cells_keep_the_color_behind_it() {
    let frame = frame(&mut engine(card_scene()));
    let root = background(&frame, 7, 19);
    let card = background(&frame, 3, 6);
    assert_ne!(card, root, "the card's own cells are painted");
    assert_eq!(background(&frame, 0, 1), card, "an edge cell beside a corner is the card's");
    for (row, column) in [(0, 0), (0, 11), (5, 0), (5, 11)] {
        assert_eq!(
            background(&frame, row, column),
            root,
            "corner cell ({row}, {column}) shows the root behind the arc"
        );
    }
}

/// A frame for a terminal that continues the first and last column into its window margin.
fn frame_with_filled_margin(mutations: Vec<Mutation>) -> CommittedFrame {
    let options =
        FramePipelineOptions { edge_cells_fill_margin: true, ..FramePipelineOptions::new(COLUMNS) };
    frame_with(&mut engine(mutations), options)
}

#[test]
fn a_rounded_box_at_the_window_edge_leaves_its_outermost_column_the_color_behind_it() {
    let left = frame_with_filled_margin(card_scene());
    let mut at_right = card_scene();
    at_right.push(style(ROOT, "align-items", text("end")));
    let right = frame_with_filled_margin(at_right);
    for (frame, column, inner, far) in [(&left, 0_u8, 1, 11), (&right, 19, 18, 8)] {
        let edge = usize::from(column);
        let (root, card) = (background(frame, 7, edge), background(frame, 3, inner));
        assert_ne!(card, root);
        assert!((0..6).all(|row| background(frame, row, edge) == root), "column {edge}");
        assert_eq!(background(frame, 3, far), card, "the side inside the window stays cells");
        let column = PaintRect::new(i32::from(column) * 8, 0, CELL.0, 6 * CELL.1);
        let shown = destinations(frame);
        assert_eq!(shown.len(), 3, "{shown:?}");
        assert!(shown.contains(&column), "{shown:?}");
    }
}

#[test]
fn a_fill_across_the_outermost_column_of_a_rounded_box_shows_over_its_picture() {
    let mut scene = card_scene();
    scene.extend(pill());
    scene.push(style(CARD, "padding-left", PropertyValue::Integer(0)));
    scene.push(style(PILL, "radius", PropertyValue::Integer(0)));
    let frame = frame_with_filled_margin(scene);
    let graphics = frame.graphics();
    let top = graphics
        .placements()
        .iter()
        .rfind(|placement| {
            let rect = placement.destination();
            rect.x == 0 && rect.y <= 32 && i64::from(rect.y) + i64::from(rect.height) > 32
        })
        .expect("a picture covers the fill's first cell");
    let resource = graphics
        .resources()
        .iter()
        .find(|resource| resource.resource() == top.resource())
        .expect("its pixels");
    let row = usize::try_from(32 - top.destination().y).expect("row");
    let at = (row * resource.width() as usize) * 4;
    assert_eq!(resource.rgba()[at..at + 4], [0x15, 0x80, 0x3d, 0xff]);
}

#[test]
fn a_nested_rounded_box_keeps_its_parents_color_in_its_corner_cells() {
    let mut scene = card_scene();
    scene.extend(pill());
    let frame = frame(&mut engine(scene));
    let card = background(&frame, 5, 6);
    let pill = background(&frame, 2, 4);
    assert_ne!(pill, card, "the pill's own cells are painted");
    for (row, column) in [(2, 3), (2, 6), (3, 3), (3, 6)] {
        assert_eq!(background(&frame, row, column), card, "pill corner ({row}, {column})");
    }
    assert_eq!(frame.graphics().placements().len(), 8, "four corners each for card and pill");
}

#[test]
fn changing_a_child_paints_nothing_for_its_rounded_parent() {
    let mut scene = card_scene();
    scene.extend(pill());
    let mut engine = engine(scene);
    frame(&mut engine);
    let before = engine.raster_cache_stats().rasters;
    apply(&mut engine, 2, vec![style(PILL, "background", text("#a16207"))]);
    frame(&mut engine);
    assert_eq!(
        engine.raster_cache_stats().rasters - before,
        8,
        "only the pill's four corners are new pixels: each drawn, then blended over the card"
    );
}

#[test]
fn a_translucent_box_is_blended_over_the_cell_background_beneath_it() {
    let mut scene = card_scene();
    scene.push(style(CARD, "background", text("#1e3a8a80")));
    let frame = frame(&mut engine(scene));
    let graphics = frame.graphics();
    let [placement] = graphics.placements() else { panic!("the whole card is one surface") };
    let surface = graphics
        .resources()
        .iter()
        .find(|resource| resource.resource() == placement.resource())
        .expect("surface");
    let middle =
        usize::try_from((surface.height() / 2 * surface.width() + surface.width() / 2) * 4)
            .expect("offset");
    let pixel = &surface.rgba()[middle..middle + 4];
    // #1e3a8a at 128/255 over the root's #7f1d1d, blended in sRGB as a browser does.
    for (got, expected) in pixel.iter().zip([78u8, 44, 84, 255]) {
        assert!(got.abs_diff(expected) <= 1, "{pixel:?}");
    }
}

#[test]
fn text_clear_of_the_arcs_stays_cell_text() {
    let mut scene = card_scene();
    scene.extend([
        Mutation::CreateText {
            handle: handle(LABEL),
            parent: handle(CARD),
            text: BoundedText::try_from_str("Save", MAX_TEXT_BYTES).expect("label"),
        },
        Mutation::Append { parent: handle(CARD), child: handle(LABEL) },
    ]);
    let frame = frame(&mut engine(scene));
    assert_eq!(frame.screen().text_at(2, 3), Some("S"), "the label is in the cells");
    assert_eq!(
        frame.graphics().placements().len(),
        4,
        "the card is still four corner surfaces: its text did not become pixels"
    );
    assert_eq!(background(&frame, 2, 3), background(&frame, 4, 6), "the label sits on card cells");
}

#[test]
fn a_box_with_an_image_beneath_it_stays_whole_pixels() {
    // The shadow is an image under the card. Images sit above cell
    // backgrounds, so cells filling the card would be hidden beneath it.
    let black = StylePaintColor::Rgba { red: 0, green: 0, blue: 0, alpha: 255 };
    let shadow =
        PropertyValue::Shadow(Some(StyleShadowValue::new(1, 1, 0, 0, black).expect("shadow")));
    let mut scene = card_scene();
    scene.push(style(CARD, "shadow", shadow));
    let frame = frame(&mut engine(scene));
    let card = PaintRect::new(0, 0, 12 * CELL.0, 6 * CELL.1);
    assert!(
        destinations(&frame).contains(&card),
        "the card is one surface: {:?}",
        destinations(&frame)
    );
    let root = background(&frame, 7, 19);
    assert_eq!(background(&frame, 3, 6), root, "its cells keep the color behind it");
    assert_eq!(background(&frame, 0, 0), root, "so the root shows outside its arcs");
}

#[test]
fn a_box_with_an_inset_shadow_keeps_its_fill_in_the_same_picture() {
    let shadow = StyleShadowValue::new(
        0,
        0,
        4,
        0,
        StylePaintColor::Rgba { red: 0, green: 0, blue: 0, alpha: 13 },
    )
    .expect("shadow");
    let mut scene = card_scene();
    scene.push(style(CARD, "radius", PropertyValue::Integer(0)));
    scene.push(style(CARD, "shadow", PropertyValue::Shadow(Some(shadow))));
    scene.push(style(CARD, "shadowInset", PropertyValue::Bool(true)));
    let frame = frame(&mut engine(scene));
    let graphics = frame.graphics();
    let [placement] = graphics.placements() else { panic!("the whole card is one surface") };
    let surface = graphics
        .resources()
        .iter()
        .find(|resource| resource.resource() == placement.resource())
        .expect("surface");
    let middle =
        usize::try_from((surface.height() / 2 * surface.width() + surface.width() / 2) * 4)
            .expect("index");
    assert_eq!(surface.rgba()[middle..middle + 4], [0x1e, 0x3a, 0x8a, 0xff]);
}
