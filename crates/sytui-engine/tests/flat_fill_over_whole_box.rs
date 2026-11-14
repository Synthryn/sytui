#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! A box that is pixels as a whole (it has a shadow, a gradient or its own opacity) still shows
//! the flat fills painted over it: the background of a text run, a flat box, and under a
//! shadow the box's own fill. The terminal draws an image above every cell background, so
//! those fills cannot stay cells under the box; they are part of its image.

use sytui_engine::{
    AnsiColor, AnsiStyleTable, CommittedFrame, Engine, FramePipelineOptions, LayoutViewport,
    PixelDimensions, PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration,
    PixelGeometryWitness, RasterPromotionProfile,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, StyleGradientStop, StyleGradientValue,
    StylePaintColor, StyleShadowValue, TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 20;
const ROWS: u16 = 8;
type Rgb = [u8; 3];
const ROOT: Rgb = [0x10, 0x10, 0x10];
const CARD: Rgb = [0x20, 0x40, 0x80];
const RUN: Rgb = [0, 0xff, 0];
const BAND: Rgb = [0x30, 0x30, 0x30];
const COVER: Rgb = [0xff, 0, 0];
/// "ef" on its own background, one cell inside the card.
const RUN_CELL: (usize, usize) = (1, 1);
/// The flat box fills the row below and starts with the text "xy".
const BAND_ROW: usize = 2;
const BAND_TEXT: usize = 1;
const BAND_BLANK: usize = 10;
/// The later sibling lies over the middle of the flat box.
const COVERED: usize = 5;
/// A cell of the card nothing else paints.
const CARD_CELL: (usize, usize) = (4, 5);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Whole {
    Shadow,
    /// A shadow on a card without rounding: its own fill is flat too.
    SquareShadow,
    Gradient,
    Opacity,
}

/// The card's own opacity in the `Opacity` scene.
const CARD_ALPHA: u8 = 128;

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

fn rgba(red: u8, green: u8, blue: u8) -> StylePaintColor {
    StylePaintColor::Rgba { red, green, blue, alpha: 255 }
}

/// A card that is pixels as a whole for `whole`, holding a text run with its own background,
/// a flat box with text below it, and a later sibling over the middle of that box.
fn frame(whole: Whole) -> CommittedFrame {
    let (root, card, run, band, label, cover) = (1, 2, 3, 4, 5, 6);
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(root) },
        Mutation::CreateView { handle: handle(card), parent: handle(root) },
        Mutation::CreateText { handle: handle(run), parent: handle(card), text: bounded("ef") },
        Mutation::CreateView { handle: handle(band), parent: handle(card) },
        Mutation::CreateText { handle: handle(label), parent: handle(band), text: bounded("xy") },
        Mutation::CreateView { handle: handle(cover), parent: handle(card) },
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(root, "background", text("truecolor:101010")),
        style(card, "position", text("relative")),
        style(card, "width", PropertyValue::Integer(14)),
        style(card, "height", PropertyValue::Integer(6)),
        style(card, "padding", PropertyValue::Integer(1)),
        style(
            card,
            "radius",
            PropertyValue::Integer(if whole == Whole::SquareShadow { 0 } else { 16 }),
        ),
        style(card, "background", text("truecolor:204080")),
        style(run, "foreground", text("truecolor:000000")),
        style(run, "background", text("truecolor:00ff00")),
        style(band, "width", PropertyValue::Integer(12)),
        style(band, "height", PropertyValue::Integer(1)),
        style(band, "background", text("truecolor:303030")),
        style(label, "foreground", text("truecolor:ffffff")),
        style(cover, "position", text("absolute")),
        style(cover, "top", PropertyValue::Integer(2)),
        style(cover, "left", PropertyValue::Integer(4)),
        style(cover, "width", PropertyValue::Integer(4)),
        style(cover, "height", PropertyValue::Integer(1)),
        style(cover, "background", text("truecolor:ff0000")),
    ];
    mutations.push(match whole {
        Whole::Shadow | Whole::SquareShadow => style(
            card,
            "shadow",
            PropertyValue::Shadow(Some(
                StyleShadowValue::new(0, 4, 8, 0, rgba(0, 0, 0)).expect("shadow"),
            )),
        ),
        Whole::Gradient => style(
            card,
            "gradient",
            PropertyValue::Gradient(Some(
                StyleGradientValue::new(vec![
                    StyleGradientStop::new(0, rgba(0x20, 0x40, 0x80)).expect("stop"),
                    StyleGradientStop::new(10_000, rgba(0x80, 0x40, 0x20)).expect("stop"),
                ])
                .expect("gradient"),
            )),
        ),
        Whole::Opacity => style(card, "opacity", PropertyValue::Integer(i64::from(CARD_ALPHA))),
    });
    for (parent, child) in [(band, label), (card, run), (card, band), (card, cover), (root, card)] {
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

/// Every image pixel the terminal draws at pixel `(x, y)` of the cell, bottom image first.
fn image_pixels(
    frame: &CommittedFrame,
    (row, column): (usize, usize),
    x: u32,
    y: u32,
) -> Vec<[u8; 4]> {
    let x = i64::try_from(column).expect("column") * i64::from(CELL.0) + i64::from(x);
    let y = i64::try_from(row).expect("row") * i64::from(CELL.1) + i64::from(y);
    let mut placements = frame.graphics().placements().to_vec();
    placements.sort_by_key(|placement| placement.z_index());
    let mut pixels = Vec::new();
    for placement in placements {
        let destination = placement.destination();
        let (x, y) = (x - i64::from(destination.x), y - i64::from(destination.y));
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

fn mix(over: Rgb, under: Rgb, alpha: u8) -> Rgb {
    let channel = |over: u8, under: u8| {
        let (over, under, alpha) = (u32::from(over), u32::from(under), u32::from(alpha));
        u8::try_from((over * alpha + under * (255 - alpha) + 127) / 255).expect("channel")
    };
    [channel(over[0], under[0]), channel(over[1], under[1]), channel(over[2], under[2])]
}

/// The colour the terminal shows at pixel `(x, y)` of a cell: its background with every image
/// over it.
fn shown_at(frame: &CommittedFrame, cell: (usize, usize), x: u32, y: u32) -> Rgb {
    let style = frame.screen().cell(cell.0, cell.1).expect("cell").style();
    let colour = AnsiStyleTable::new().get(style).background;
    assert!(
        matches!(colour, AnsiColor::TrueColor { .. }),
        "cell {cell:?} has no colour of its own: {colour:?}"
    );
    let background = if let AnsiColor::TrueColor { red, green, blue } = colour {
        [red, green, blue]
    } else {
        [0, 0, 0]
    };
    image_pixels(frame, cell, x, y)
        .into_iter()
        .fold(background, |under, [red, green, blue, alpha]| mix([red, green, blue], under, alpha))
}

/// The colour the terminal shows in the last pixel of a cell, clear of any glyph.
fn shown(frame: &CommittedFrame, cell: (usize, usize)) -> Rgb {
    shown_at(frame, cell, CELL.0 - 1, CELL.1 - 1)
}

/// Whether a glyph is drawn in the cell: by the cell itself, or as ink in an image over it.
fn draws_glyph(frame: &CommittedFrame, cell: (usize, usize)) -> bool {
    if !frame.screen().cell(cell.0, cell.1).expect("cell").is_empty() {
        return true;
    }
    let corner = shown(frame, cell);
    (0..CELL.1).any(|y| (0..CELL.0).any(|x| shown_at(frame, cell, x, y) != corner))
}

fn close(left: Rgb, right: Rgb) -> bool {
    left.iter().zip(right).all(|(left, right)| left.abs_diff(right) <= 2)
}

/// Whether `shown` is `fill` as it shows through the card. A translucent card fades it over
/// the root; the cells under the faded image still paint an opaque fill, which then shows at
/// full strength.
fn shows(whole: Whole, shown: Rgb, fill: Rgb) -> bool {
    close(shown, fill) || (whole == Whole::Opacity && close(shown, mix(fill, ROOT, CARD_ALPHA)))
}

const SCENES: [Whole; 4] = [Whole::Shadow, Whole::SquareShadow, Whole::Gradient, Whole::Opacity];

/// The scenes in which `cell` does not show `fill`, with what it shows instead.
fn wrong(cell: (usize, usize), fill: Rgb) -> Vec<(Whole, Rgb)> {
    SCENES
        .into_iter()
        .map(|whole| (whole, shown(&frame(whole), cell)))
        .filter(|(whole, shown)| !shows(*whole, *shown, fill))
        .collect()
}

#[test]
fn a_text_run_shows_its_background_inside_a_whole_box() {
    assert_eq!(wrong(RUN_CELL, RUN), []);
    for whole in SCENES {
        assert!(draws_glyph(&frame(whole), RUN_CELL), "{whole:?}: the run's text is drawn");
    }
}

#[test]
fn a_flat_box_shows_its_fill_inside_a_whole_box() {
    assert_eq!(wrong((BAND_ROW, BAND_TEXT), BAND), []);
    assert_eq!(wrong((BAND_ROW, BAND_BLANK), BAND), []);
    for whole in SCENES {
        let text = (BAND_ROW, BAND_TEXT);
        assert!(draws_glyph(&frame(whole), text), "{whole:?}: the box's text is drawn");
    }
}

#[test]
fn a_later_sibling_covers_the_flat_box() {
    assert_eq!(wrong((BAND_ROW, COVERED), COVER), []);
}

#[test]
fn a_shadowed_card_shows_its_own_fill() {
    for whole in [Whole::Shadow, Whole::SquareShadow] {
        assert_eq!(shown(&frame(whole), CARD_CELL), CARD, "{whole:?}");
    }
}

#[test]
fn the_fills_are_part_of_the_surfaces_the_box_already_has() {
    let sizes = |whole| {
        let frame = frame(whole);
        let mut sizes: Vec<_> = frame
            .graphics()
            .placements()
            .iter()
            .map(|placement| (placement.destination().width, placement.destination().height))
            .collect();
        sizes.sort_unstable();
        sizes
    };
    // The shadow reaches a cell past the card on every side; the rounded card is a surface
    // above it.
    assert_eq!(sizes(Whole::Shadow), [(112, 96), (128, 128)]);
    assert_eq!(sizes(Whole::SquareShadow), [(128, 128)]);
    assert_eq!(sizes(Whole::Gradient), [(112, 96)]);
    assert_eq!(sizes(Whole::Opacity), [(112, 96)]);
}
