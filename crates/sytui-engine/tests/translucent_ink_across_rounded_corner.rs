#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Translucent paint that crosses the antialiased corner of an opaque rounded box blends over
//! the box and is then cut by the arc with it: a corner pixel the arc covers by `c` shows
//! `(ink over box) * c + behind * (1 - c)`. Cutting the ink and the box separately would
//! leave too much of the box under the ink along the arc.

use sytui_engine::{
    AnsiColor, AnsiStyleTable, CommittedFrame, Engine, FramePipelineOptions, LayoutViewport,
    PixelDimensions, PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration,
    PixelGeometryWitness, RasterPromotionProfile,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 20;
const ROWS: u16 = 6;
type Rgb = [f64; 3];
const ROOT: Rgb = [16.0, 16.0, 16.0];
const CARD: Rgb = [224.0, 224.0, 224.0];
const INK: Rgb = [255.0, 0.0, 0.0];
/// The radius is one cell high, so the arc of the top left corner crosses these pixels.
const CORNER: (u32, u32) = (16, 16);

#[derive(Clone, Copy, Debug)]
enum Scene {
    /// The card alone.
    Bare,
    /// A translucent fill over the card's top left corner.
    Fill,
    /// That fill inside a translucent box of the same bounds.
    Nested,
    /// Translucent text on the given row of the card, from its left edge.
    Text { row: u32 },
}

const FILL_ALPHA: u8 = 153;
const NESTED_ALPHA: u8 = 128;

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn bounded(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(bounded(value))
}

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: bounded(name), value }
}

fn frame(scene: Scene) -> CommittedFrame {
    let (root, card, outer, inner, label) = (1, 2, 3, 4, 5);
    let view = |node, parent| Mutation::CreateView { handle: handle(node), parent: handle(parent) };
    let top = if let Scene::Text { row } = scene { row } else { 0 };
    let over_corner = |node| {
        [
            style(node, "position", text("absolute")),
            style(node, "top", PropertyValue::Integer(i64::from(top))),
            style(node, "left", PropertyValue::Integer(0)),
            style(node, "width", PropertyValue::Integer(6)),
            style(node, "height", PropertyValue::Integer(2)),
        ]
    };
    let opacity = |node, alpha: u8| style(node, "opacity", PropertyValue::Integer(alpha.into()));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(root) },
        view(card, root),
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(root, "background", text("truecolor:101010")),
        style(card, "position", text("relative")),
        style(card, "width", PropertyValue::Integer(14)),
        style(card, "height", PropertyValue::Integer(4)),
        style(card, "radius", PropertyValue::Integer(16)),
        style(card, "background", text("truecolor:e0e0e0")),
    ];
    let mut appends = Vec::new();
    if !matches!(scene, Scene::Bare) {
        mutations.push(view(outer, card));
        mutations.extend(over_corner(outer));
        appends.push((card, outer));
    }
    match scene {
        Scene::Bare => {}
        Scene::Fill => {
            mutations.push(opacity(outer, FILL_ALPHA));
            mutations.push(style(outer, "background", text("truecolor:ff0000")));
        }
        Scene::Nested => {
            mutations.push(opacity(outer, FILL_ALPHA));
            mutations.push(view(inner, outer));
            mutations.extend(over_corner(inner));
            mutations.push(opacity(inner, NESTED_ALPHA));
            mutations.push(style(inner, "background", text("truecolor:ff0000")));
            appends.push((outer, inner));
        }
        Scene::Text { .. } => {
            mutations.push(Mutation::CreateText {
                handle: handle(label),
                parent: handle(outer),
                text: bounded("MMMM"),
            });
            mutations.push(style(label, "foreground", text("truecolor:ff0000")));
            mutations.push(opacity(label, FILL_ALPHA));
            appends.push((outer, label));
        }
    }
    appends.push((root, card));
    for (parent, child) in appends {
        mutations.push(Mutation::Append { parent: handle(parent), child: handle(child) });
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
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
    engine
        .commit_frame_with_pixel_geometry_profile(
            FramePipelineOptions::new(COLUMNS),
            geometry,
            RasterPromotionProfile::conservative(),
        )
        .expect("graphics frame")
}

/// Every image pixel the terminal draws at screen pixel `(x, y)`, bottom image first.
fn image_pixels(frame: &CommittedFrame, x: u32, y: u32) -> Vec<[u8; 4]> {
    let mut placements = frame.graphics().placements().to_vec();
    placements.sort_by_key(|placement| placement.z_index());
    let mut pixels = Vec::new();
    for placement in placements {
        let destination = placement.destination();
        let (x, y) =
            (i64::from(x) - i64::from(destination.x), i64::from(y) - i64::from(destination.y));
        if x < 0 || y < 0 || x >= i64::from(destination.width) || y >= i64::from(destination.height)
        {
            continue;
        }
        let resource = frame
            .graphics()
            .resources()
            .iter()
            .find(|resource| resource.resource() == placement.resource())
            .expect("placement resource");
        // A uniform surface is retained as one pixel the terminal scales.
        let offset = if resource.rgba().len() == 4 {
            0
        } else {
            usize::try_from((y * i64::from(resource.width()) + x) * 4).expect("offset")
        };
        let pixel = &resource.rgba()[offset..offset + 4];
        pixels.push([pixel[0], pixel[1], pixel[2], pixel[3]]);
    }
    pixels
}

fn over(ink: Rgb, under: Rgb, alpha: f64) -> Rgb {
    [0, 1, 2].map(|channel| ink[channel] * alpha + under[channel] * (1.0 - alpha))
}

/// The colour the terminal shows at screen pixel `(x, y)`: the cell background with every
/// image over it.
fn shown(frame: &CommittedFrame, x: u32, y: u32) -> Rgb {
    let cell = frame.screen().cell((y / CELL.1) as usize, (x / CELL.0) as usize).expect("cell");
    let colour = AnsiStyleTable::new().get(cell.style()).background;
    assert!(
        matches!(colour, AnsiColor::TrueColor { .. }),
        "cell at ({x}, {y}) has no colour of its own: {colour:?}"
    );
    let background = if let AnsiColor::TrueColor { red, green, blue } = colour {
        [red, green, blue].map(f64::from)
    } else {
        ROOT
    };
    image_pixels(frame, x, y).into_iter().fold(background, |under, [red, green, blue, alpha]| {
        over([red, green, blue].map(f64::from), under, f64::from(alpha) / 255.0)
    })
}

/// How much of each corner pixel the card's arc covers, from the card alone.
fn coverage(bare: &CommittedFrame, x: u32, y: u32) -> f64 {
    (shown(bare, x, y)[0] - ROOT[0]) / (CARD[0] - ROOT[0])
}

/// The corner pixels where `frame` does not show `ink` over the card, cut by the arc with it:
/// `(x, y, coverage, shown, expected)`. `ink` gives the colour and alpha of the paint at a
/// pixel before the arc cuts it.
///
/// The surfaces are premultiplied bytes that the rasterizer blends and masks with truncating
/// division, which costs up to a unit and a half of a channel along the arc; cutting the ink
/// and the card separately is off by tens of units.
fn seams(
    frame: &CommittedFrame,
    ink: impl Fn(u32, u32) -> (Rgb, f64),
) -> Vec<(u32, u32, f64, Rgb, Rgb)> {
    let bare = self::frame(Scene::Bare);
    let mut inked = 0;
    let mut seams = Vec::new();
    for y in 0..CORNER.1 {
        for x in 0..CORNER.0 {
            let coverage = coverage(&bare, x, y);
            let (colour, alpha) = ink(x, y);
            inked += usize::from(coverage > 0.2 && coverage < 0.8 && alpha > 0.2);
            let expected = over(over(colour, CARD, alpha), ROOT, coverage);
            let shown = shown(frame, x, y);
            if (0..3).any(|channel| (shown[channel] - expected[channel]).abs() > 2.0) {
                seams.push((x, y, coverage, shown, expected));
            }
        }
    }
    assert!(inked >= 2, "ink lies on pixels the arc partly covers: {inked}");
    seams
}

fn alpha(value: u8) -> f64 {
    f64::from(value) / 255.0
}

#[test]
fn a_translucent_fill_across_the_corner_blends_over_the_box_before_the_arc_cuts_it() {
    assert_eq!(seams(&frame(Scene::Fill), |_, _| (INK, alpha(FILL_ALPHA))), []);
}

#[test]
fn nested_translucent_fills_across_the_corner_blend_as_one_layer() {
    let nested = alpha(FILL_ALPHA) * alpha(NESTED_ALPHA);
    assert_eq!(seams(&frame(Scene::Nested), |_, _| (INK, nested)), []);
}

#[test]
fn translucent_text_across_the_corner_blends_over_the_box_before_the_arc_cuts_it() {
    // The same text a row lower, clear of every arc, gives the ink of each pixel.
    let below = frame(Scene::Text { row: 1 });
    let ink = |x, y| {
        let images = image_pixels(&below, x, y + CELL.1);
        assert!(images.len() <= 1, "one image draws the text below the corner: {images:?}");
        images.first().map_or((INK, 0.0), |[red, green, blue, ink]| {
            ([*red, *green, *blue].map(f64::from), alpha(*ink))
        })
    };
    assert_eq!(seams(&frame(Scene::Text { row: 0 }), ink), []);
}

#[test]
fn the_card_under_translucent_ink_stays_cells_with_corner_pixels() {
    let sizes = |scene| {
        let frame = frame(scene);
        let mut sizes: Vec<_> = frame
            .graphics()
            .placements()
            .iter()
            .map(|placement| (placement.destination().width, placement.destination().height))
            .collect();
        sizes.sort_unstable();
        sizes
    };
    let corners = [(16, 16); 4];
    assert_eq!(sizes(Scene::Bare), corners);
    // The fill is one more surface; its ink in the corner block is in the corner's pixels.
    assert_eq!(sizes(Scene::Fill), [corners.as_slice(), &[(48, 32)]].concat());
    let frame = frame(Scene::Fill);
    for (x, y) in [(15, 15), (15, 0), (0, 15)] {
        let images = image_pixels(&frame, x, y);
        let drawn = images.iter().filter(|pixel| pixel[3] != 0).count();
        assert!(drawn <= 1, "one image draws corner pixel ({x}, {y}): {images:?}");
    }
}
