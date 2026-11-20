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
const CARD: Rgb = [0x20, 0x40, 0x80];
const ROOT: Rgb = [0x10, 0x10, 0x10];
const RUN: Rgb = [0, 0xff, 0];
const BAND: Rgb = [0x30, 0x30, 0x30];
const COVER: Rgb = [0xff, 0, 0];
/// "ef" on its own background, one cell inside the card.
const RUN_CELL: (usize, usize) = (1, 1);
/// The flat box fills the row below and starts with the text "xy".
const BAND_ROW: usize = 2;
const BAND_TEXT: usize = 1;
const BAND_BLANK: usize = 10;
/// The text of the flat box runs under the later sibling.
const BAND_LABEL: &str = "xyzwvuts";
/// The later sibling lies over the middle of the flat box, and starts with the text "Z".
const COVER_COLUMNS: std::ops::Range<usize> = 4..8;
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
/// a flat box with text below it, and a later sibling with text of its own over the middle of
/// that box and of its text.
fn frame(whole: Whole) -> CommittedFrame {
    let (root, card, run, band, label, cover, mark) = (1, 2, 3, 4, 5, 6, 7);
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(root) },
        Mutation::CreateView { handle: handle(card), parent: handle(root) },
        Mutation::CreateText { handle: handle(run), parent: handle(card), text: bounded("ef") },
        Mutation::CreateView { handle: handle(band), parent: handle(card) },
        Mutation::CreateText {
            handle: handle(label),
            parent: handle(band),
            text: bounded(BAND_LABEL),
        },
        Mutation::CreateView { handle: handle(cover), parent: handle(card) },
        Mutation::CreateText { handle: handle(mark), parent: handle(cover), text: bounded("Z") },
        style(mark, "foreground", text("truecolor:ffffff")),
        // Cell text, whose cell backgrounds and stacking these tests are about.
        style(run, "fontFamily", text("mono")),
        style(label, "fontFamily", text("mono")),
        style(mark, "fontFamily", text("mono")),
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
        Whole::Shadow | Whole::SquareShadow => style(card, "shadow", shadow()),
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
    for (parent, child) in
        [(band, label), (cover, mark), (card, run), (card, band), (card, cover), (root, card)]
    {
        mutations.push(Mutation::Append { parent: handle(parent), child: handle(child) });
    }
    commit(mutations)
}

fn shadow() -> PropertyValue {
    PropertyValue::Shadow(Some(StyleShadowValue::new(0, 4, 8, 0, rgba(0, 0, 0)).expect("shadow")))
}

/// The size in cells of the flat box `clipped_frame` cuts off above the card.
const CLIPPED: (u32, u32) = (9, 4);

/// A shadowed card low on the screen, and after it a clipping box above the card. Its flat
/// child shows in the last row of the clip and runs on below it, to where the card is.
fn clipped_frame() -> CommittedFrame {
    let (root, card, clipper, band) = (1, 2, 3, 4);
    let view = |node, parent| Mutation::CreateView { handle: handle(node), parent: handle(parent) };
    let place = |node, top, (width, height): (u32, u32)| {
        [
            style(node, "position", text("absolute")),
            style(node, "top", PropertyValue::Integer(top)),
            style(node, "left", PropertyValue::Integer(0)),
            style(node, "width", PropertyValue::Integer(i64::from(width))),
            style(node, "height", PropertyValue::Integer(i64::from(height))),
        ]
    };
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(root) },
        view(card, root),
        view(clipper, root),
        view(band, clipper),
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(root, "background", text("truecolor:101010")),
        style(card, "radius", PropertyValue::Integer(16)),
        style(card, "background", text("truecolor:204080")),
        style(card, "shadow", shadow()),
        style(clipper, "overflow", text("hidden")),
        style(band, "background", text("truecolor:303030")),
    ];
    mutations.extend(place(card, 4, (12, 3)));
    mutations.extend(place(clipper, 0, (12, 2)));
    mutations.extend(place(band, 1, CLIPPED));
    for (parent, child) in [(clipper, band), (root, card), (root, clipper)] {
        mutations.push(Mutation::Append { parent: handle(parent), child: handle(child) });
    }
    commit(mutations)
}

fn commit(mut mutations: Vec<Mutation>) -> CommittedFrame {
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
        let offset = usize::try_from((y * i64::from(resource.width()) + x) * 4).expect("offset");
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

/// Whether the last pixel of `cell` is `fill` as it shows through the card: as it is, or for
/// the translucent card faded with the card over the root behind it.
fn shows(whole: Whole, frame: &CommittedFrame, cell: (usize, usize), fill: Rgb) -> bool {
    let required = if whole == Whole::Opacity { mix(fill, ROOT, CARD_ALPHA) } else { fill };
    close(shown(frame, cell), required)
}

const SCENES: [Whole; 4] = [Whole::Shadow, Whole::SquareShadow, Whole::Gradient, Whole::Opacity];

/// The scenes in which `cell` does not show `fill`, with what it shows instead.
fn wrong(cell: (usize, usize), fill: Rgb) -> Vec<(Whole, Rgb)> {
    SCENES
        .into_iter()
        .map(|whole| (whole, frame(whole)))
        .filter(|(whole, frame)| !shows(*whole, frame, cell, fill))
        .map(|(whole, frame)| (whole, shown(&frame, cell)))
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

/// The text a row of cells draws, a space for a cell without a glyph.
fn row_text(frame: &CommittedFrame, row: usize) -> String {
    (0..usize::from(COLUMNS))
        .map(|column| {
            frame
                .screen()
                .cell(row, column)
                .and_then(sytui_engine::ScreenCell::glyph_id)
                .and_then(|glyph| frame.screen().glyph(glyph))
                .map_or(" ", |glyph| glyph.text())
                .to_owned()
        })
        .collect()
}

/// The flat box, its text and the later sibling are one surface with cell text between them
/// in painter order, and cells draw glyphs above every image. The text does not show over
/// the sibling because the sibling is still painted into the cells too, which drops the
/// glyphs it covers.
#[test]
fn a_later_sibling_hides_the_text_it_covers_and_shows_its_own() {
    for whole in SCENES {
        let frame = frame(whole);
        assert_eq!(row_text(&frame, BAND_ROW).trim_end(), " xyzZ   s", "{whole:?}");
        for column in COVER_COLUMNS {
            let cell = (BAND_ROW, column);
            assert!(shows(whole, &frame, cell, COVER), "{whole:?} {column}");
            let ink = draws_glyph(&frame, cell);
            assert_eq!(ink, column == COVER_COLUMNS.start, "{whole:?} {column}: glyph");
        }
    }
}

#[test]
fn a_shadowed_card_shows_its_own_fill() {
    for whole in [Whole::Shadow, Whole::SquareShadow] {
        assert_eq!(shown(&frame(whole), CARD_CELL), CARD, "{whole:?}");
    }
}

#[test]
fn a_translucent_card_fades_its_own_fill_over_what_is_behind_it() {
    assert!(close(shown(&frame(Whole::Opacity), CARD_CELL), mix(CARD, ROOT, CARD_ALPHA)));
}

/// The text of a translucent card is ink in the card's image, so it fades with the card and
/// stays readable: its strongest pixel is far from the fill and no stronger than the text
/// colour faded over the root. The cells keep the text concealed, over what is behind the
/// card and not over a fill the image shows too.
#[test]
fn a_translucent_card_fades_its_text() {
    let frame = frame(Whole::Opacity);
    let [red, green, blue] = ROOT;
    // The strongest ink of a cell: the pixel that differs most in green from its fill.
    let ink = |cell: (usize, usize), fill: Rgb| {
        (0..CELL.1)
            .flat_map(|y| (0..CELL.0).map(move |x| (x, y)))
            .map(|(x, y)| shown_at(&frame, cell, x, y))
            .max_by_key(|pixel| pixel[1].abs_diff(mix(fill, ROOT, CARD_ALPHA)[1]))
            .expect("pixels")
    };
    for (cell, fill, colour) in
        [(RUN_CELL, RUN, [0, 0, 0]), ((BAND_ROW, BAND_TEXT), BAND, [0xff, 0xff, 0xff])]
    {
        let style =
            AnsiStyleTable::new().get(frame.screen().cell(cell.0, cell.1).expect("cell").style());
        assert!(style.conceal, "{cell:?}: the image draws the glyph");
        assert_eq!(style.background, AnsiColor::TrueColor { red, green, blue }, "{cell:?}");
        let (shown, fill, whole) =
            (ink(cell, fill)[1], mix(fill, ROOT, CARD_ALPHA)[1], mix(colour, ROOT, CARD_ALPHA)[1]);
        assert!(shown.abs_diff(fill) > 64, "{cell:?}: ink {shown} reads on {fill}");
        assert!(
            shown.abs_diff(fill) <= whole.abs_diff(fill) + 2,
            "{cell:?}: ink {shown}, not {whole}"
        );
    }
}

/// A flat fill is drawn into an image only where it shows over one. Its bounds reach the
/// card here, but its clip hides that part, so no surface is spent on it.
#[test]
fn a_flat_box_clipped_away_from_a_whole_box_stays_cells() {
    let frame = clipped_frame();
    let sizes: Vec<_> = frame
        .graphics()
        .placements()
        .iter()
        .map(|placement| (placement.destination().width, placement.destination().height))
        .collect();
    assert!(sizes.contains(&(112, 80)), "the card and its shadow are an image: {sizes:?}");
    let clipped = (CLIPPED.0 * CELL.0, CLIPPED.1 * CELL.1);
    assert!(!sizes.contains(&clipped), "the hidden flat box is no image: {sizes:?}");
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
