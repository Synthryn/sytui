#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Text a cell cannot draw exactly is drawn into the promoted RGBA surface:
//! under group opacity, inside a rounded clip, and with authored display
//! typography. When the surface cannot draw it, the cells keep it and the
//! context is not promoted. Copy text always comes from the source.

use sytui_engine::{
    AnsiStyleTable, CommittedFrame, Engine, FramePipelineOptions, GraphicsFrameResource,
    LayoutViewport, PixelDimensions, PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration,
    PixelGeometryWitness, RasterPromotionProfile,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 20;
const ROWS: u16 = 5;
const BACKGROUND: [u8; 3] = [0x20, 0x40, 0x80];

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text"))
}

fn style(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle {
        handle,
        name: BoundedText::try_from_str(name, MAX_TEXT_BYTES).expect("name"),
        value,
    }
}

/// A 12x3 blue card at the origin holding "Hello" in white, plus extra styles.
fn card(extra: &[(&str, PropertyValue)]) -> Engine {
    labelled_card("Hello", extra)
}

fn labelled_card(label: &str, extra: &[(&str, PropertyValue)]) -> Engine {
    let (root, card) = (handle(1), handle(2));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: card, parent: root },
        Mutation::SetProperty {
            handle: card,
            name: BoundedText::try_from_str("text", MAX_TEXT_BYTES).expect("name"),
            value: text(label),
        },
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
        // Cells can only fade text against an opaque backdrop.
        style(root, "background", text("truecolor:101010")),
        style(card, "width", PropertyValue::Integer(12)),
        style(card, "height", PropertyValue::Integer(3)),
        style(card, "background", text("truecolor:204080")),
        Mutation::Append { parent: root, child: card },
    ];
    mutations.extend(extra.iter().map(|(name, value)| style(card, name, value.clone())));
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine
}

fn white() -> (&'static str, PropertyValue) {
    ("foreground", text("truecolor:ffffff"))
}

fn frame(engine: &mut Engine) -> CommittedFrame {
    frame_at(engine, CELL)
}

fn frame_at(engine: &mut Engine, cell: (u32, u32)) -> CommittedFrame {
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
        observed(cell.0, cell.1),
        observed(u32::from(COLUMNS) * cell.0, u32::from(ROWS) * cell.1),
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

/// The straight-alpha RGBA of the surface pixel at card-relative (`x`, `y`).
fn pixel(resource: &GraphicsFrameResource, x: u32, y: u32) -> [u8; 4] {
    let offset = ((y * resource.width() + x) * 4) as usize;
    resource.rgba()[offset..offset + 4].try_into().expect("pixel")
}

/// The text on `row` whose glyphs the terminal draws; concealed cells hold
/// text that a raster surface draws instead.
fn shown_on(frame: &CommittedFrame, row: usize) -> String {
    row_text(frame, row, false)
}

fn shown(frame: &CommittedFrame) -> String {
    shown_on(frame, 0)
}

/// The text cells retain on row 0 for selection and copy, concealed or not.
fn held(frame: &CommittedFrame) -> String {
    row_text(frame, 0, true)
}

fn row_text(frame: &CommittedFrame, row: usize, concealed: bool) -> String {
    let table = AnsiStyleTable::new();
    (0..usize::from(COLUMNS))
        .map(|column| {
            let cell = frame.screen().cell(row, column).expect("cell");
            let hidden = table.get(cell.style()).conceal;
            match frame.screen().text_at(row, column) {
                Some(text) if hidden == concealed || concealed => text,
                _ => " ",
            }
        })
        .collect::<String>()
        .trim()
        .to_owned()
}

/// The surface drawing the card; the card sits at the origin.
fn card_surface(frame: &CommittedFrame) -> &GraphicsFrameResource {
    let placement = frame.graphics().placements().first().expect("one surface placement");
    frame
        .graphics()
        .resources()
        .iter()
        .find(|resource| resource.resource() == placement.resource())
        .expect("surface resource")
}

/// Whether some pixel of the card's first text row is this color.
fn ink_in_first_row(resource: &GraphicsFrameResource, ink: [u8; 4]) -> bool {
    (0..resource.width().min(12 * CELL.0))
        .any(|x| (0..CELL.1).any(|y| pixel(resource, x, y) == ink))
}

#[test]
fn text_under_group_opacity_is_drawn_into_the_surface_at_that_opacity() {
    let mut engine = card(&[("opacity", PropertyValue::Integer(128)), white()]);
    let frame = frame(&mut engine);
    let surface = card_surface(&frame);

    // Opaque white ink composites with the card at half opacity.
    assert!(
        ink_in_first_row(surface, [255, 255, 255, 128]),
        "white glyph pixels in the first line at the group's opacity"
    );
    // Below the text line the card is only its background at half opacity.
    let below = pixel(surface, 5 * CELL.0, 2 * CELL.1 + 8);
    assert_eq!(below, [BACKGROUND[0], BACKGROUND[1], BACKGROUND[2], 128]);
    assert_eq!(shown(&frame), "", "cells do not draw text the surface owns");
    assert_eq!(held(&frame), "Hello", "cells keep it for selection and copy");
    let ansi = String::from_utf8_lossy(frame.ansi().bytes());
    assert!(ansi.contains(";8;"), "the terminal is told to conceal the held glyphs: {ansi:?}");
    assert!(!ansi.contains("Hello"), "glyphs the surface draws are not written a second time");
}

/// The one surface that carries glyph ink.
fn text_surface(frame: &CommittedFrame) -> &GraphicsFrameResource {
    let mut inked =
        frame.graphics().resources().iter().filter(|resource| ink_box(resource).is_some());
    let surface = inked.next().expect("a surface draws the label");
    assert!(inked.next().is_none(), "the label is drawn once");
    surface
}

#[test]
fn text_a_corner_arc_cuts_is_its_own_surface_and_the_card_stays_cells() {
    let mut engine = card(&[("radius", PropertyValue::Integer(16)), white()]);
    let frame = frame(&mut engine);
    let surface = text_surface(&frame);

    assert!(ink_in_first_row(surface, [255, 255, 255, 255]), "opaque white glyph pixels");
    // The surface is the text and nothing else: no card fill comes with it.
    let filled = (0..surface.height())
        .flat_map(|y| (0..surface.width()).map(move |x| (x, y)))
        .any(|(x, y)| pixel(surface, x, y) == [32, 64, 128, 255]);
    assert!(!filled, "the card fill is not drawn into the text surface");
    assert_eq!(shown(&frame), "");
    assert_eq!(held(&frame), "Hello");
    // The card itself is four corner images over a cell interior.
    let card_pixels = frame.graphics().resources().len() - 1;
    assert_eq!(card_pixels, 4, "{:?}", frame.graphics().placements());
}

#[test]
fn text_inside_a_rounded_clip_that_it_does_not_touch_stays_on_cells() {
    // One cell of padding keeps the text box clear of the corners, so cells
    // show it exactly and the surface carries only the card.
    let mut engine = card(&[
        ("radius", PropertyValue::Integer(16)),
        ("height", PropertyValue::Integer(5)),
        ("padding", PropertyValue::Integer(1)),
        white(),
    ]);
    let frame = frame(&mut engine);
    let surface = card_surface(&frame);

    // The text box (one cell in from every edge) is the plain card color.
    let bare = (CELL.0..surface.width() - CELL.0).all(|x| {
        (CELL.1..surface.height() - CELL.1).all(|y| pixel(surface, x, y) == [32, 64, 128, 255])
    });
    assert!(bare, "no glyph pixels on the surface");
    let row_one: String = (0..usize::from(COLUMNS))
        .map(|column| frame.screen().text_at(1, column).unwrap_or(" "))
        .collect();
    assert_eq!(row_one.trim(), "Hello", "cells draw the text inside the padding");
}

#[test]
fn promoted_text_still_copies_from_its_source() {
    let mut engine = card(&[("opacity", PropertyValue::Integer(128)), white()]);
    let frame = frame(&mut engine);
    let promotion = frame.graphics().promotion().expect("promotion analysis");
    let texts: Vec<_> = promotion
        .promotions()
        .iter()
        .flat_map(sytui_engine::RasterPromotionContext::texts)
        .collect();
    assert_eq!(texts.len(), 1);
    assert_eq!(texts[0].copy_text(), "Hello");
}

#[test]
fn text_with_a_terminal_default_color_has_no_pixels_to_draw_and_stays_on_cells() {
    // A default foreground has no color to composite, so the surface keeps
    // only the card and the cells draw the text.
    let mut engine = card(&[("opacity", PropertyValue::Integer(128))]);
    let frame = frame(&mut engine);
    let surface = card_surface(&frame);

    assert!(!ink_in_first_row(surface, [255, 255, 255, 128]));
    assert_eq!(pixel(surface, 5 * CELL.0, 8), [BACKGROUND[0], BACKGROUND[1], BACKGROUND[2], 128]);
    assert_eq!(shown(&frame), "Hello", "cells keep the text");
}

#[test]
fn text_that_requires_native_cells_is_never_promoted() {
    let mut engine = card(&[
        ("opacity", PropertyValue::Integer(128)),
        white(),
        ("textPolicy", text("required")),
    ]);
    let frame = frame(&mut engine);

    let promotion = frame.graphics().promotion().expect("promotion analysis");
    assert!(promotion.promotions().is_empty(), "native-required text refuses promotion");
    assert_eq!(shown(&frame), "Hello", "cells keep the text");
    assert_eq!(promotion.fallbacks().len(), 1);
    assert_eq!(promotion.fallbacks()[0].reason().code(), "native_required");
}

#[test]
fn authored_display_typography_is_drawn_as_pixels_and_plain_text_is_not() {
    let mut plain = card(&[white()]);
    let plain = frame(&mut plain);
    assert!(plain.graphics().placements().is_empty(), "regular text stays on cells");
    assert_eq!(shown(&plain), "Hello");

    let mut display =
        card(&[white(), ("fontWeight", PropertyValue::Integer(900)), ("fontFamily", text("mono"))]);
    let display = frame(&mut display);
    assert_eq!(display.graphics().placements().len(), 1, "display typography is promoted");
    assert!(ink_in_first_row(card_surface(&display), [255, 255, 255, 255]));
    assert_eq!(shown(&display), "");
}

#[test]
fn heavier_weights_put_more_ink_on_the_surface() {
    let ink = |weight: i64| -> usize {
        let mut engine = card(&[white(), ("fontWeight", PropertyValue::Integer(weight))]);
        let frame = frame(&mut engine);
        let surface = card_surface(&frame);
        (0..surface.width())
            .flat_map(|x| (0..surface.height()).map(move |y| (x, y)))
            .map(|(x, y)| usize::from(pixel(surface, x, y)[0].saturating_sub(BACKGROUND[0])))
            .sum()
    };
    assert!(ink(900) > ink(300), "weight 900 covers more pixels than weight 300");
}

/// A card `rows` cells tall whose rounded corners have `radius` pixels,
/// holding `label` on its first row.
fn button(label: &str, radius: i64, rows: i64) -> Engine {
    labelled_card(
        label,
        &[
            ("radius", PropertyValue::Integer(radius)),
            ("height", PropertyValue::Integer(rows)),
            white(),
        ],
    )
}

/// Bounding box `(left, top, right, bottom)` of the surface's light glyph
/// pixels (the card is dark), or `None` when it carries no glyph ink.
fn ink_box(resource: &GraphicsFrameResource) -> Option<(u32, u32, u32, u32)> {
    let ink = (0..resource.height())
        .flat_map(|y| (0..resource.width()).map(move |x| (x, y)))
        .filter(|&(x, y)| {
            let pixel = pixel(resource, x, y);
            pixel[3] > 64 && pixel[0] > 128
        })
        .collect::<Vec<_>>();
    let xs = ink.iter().map(|&(x, _)| x);
    let ys = ink.iter().map(|&(_, y)| y);
    Some((xs.clone().min()?, ys.clone().min()?, xs.max()? + 1, ys.max()? + 1))
}

#[test]
fn a_one_row_label_clear_of_a_small_corner_arc_stays_on_cells() {
    // The text box fills the whole button, so its box corners sit in the
    // arcs, but the glyph ink stays clear of a four-pixel corner.
    let mut engine = button("Hello", 4, 1);
    let frame = frame(&mut engine);

    assert_eq!(shown(&frame), "Hello", "cells draw the label");
    assert_eq!(ink_box(card_surface(&frame)), None, "the surface carries no second copy");
}

#[test]
fn a_label_the_corner_arc_cuts_is_one_concealed_copy_over_its_own_cells() {
    // A sixteen-pixel arc on a two-row card reaches well into the label.
    let mut engine = button("Hello", 16, 2);
    let frame = frame(&mut engine);
    let ink = ink_box(text_surface(&frame)).expect("the surface draws the label");

    assert_eq!(shown(&frame), "", "cells conceal the label the surface draws");
    assert_eq!(held(&frame), "Hello");
    // The one copy stays over the five cells that hold the label.
    let (left, top, right, bottom) = ink;
    assert!(right <= 5 * CELL.0 && bottom <= CELL.1, "raster glyph box {ink:?} leaves its cells");
    assert!(left < CELL.0 && top < CELL.1 / 2, "raster glyphs start at the first cell");
}

#[test]
fn promoted_text_never_draws_wider_than_the_cells_that_hold_it() {
    // Proportional capitals are wider than eight-pixel cells.
    let mut engine = button("WWWWWW", 16, 2);
    let frame = frame(&mut engine);
    let (_, _, right, _) = ink_box(text_surface(&frame)).expect("the surface draws the label");

    assert!(right <= 6 * CELL.0, "ink reaches x={right}, past the six label cells");
}

#[test]
fn default_raster_text_columns_align_with_cell_boundaries() {
    // Unstyled text is monospace sized to the probed cell width, so every
    // glyph repeats exactly one cell to the right: same pixels, no drift.
    let mut engine = labelled_card("HHHH", &[("opacity", PropertyValue::Integer(128)), white()]);
    let frame = frame(&mut engine);
    let surface = card_surface(&frame);
    let background = [BACKGROUND[0], BACKGROUND[1], BACKGROUND[2], 128];
    assert!(
        (0..CELL.0).any(|x| (0..CELL.1).any(|y| pixel(surface, x, y) != background)),
        "text is drawn into the surface"
    );
    for column in 0..3 {
        for y in 0..CELL.1 {
            for x in 0..CELL.0 {
                let here = pixel(surface, column * CELL.0 + x, y);
                let next = pixel(surface, (column + 1) * CELL.0 + x, y);
                assert_eq!(here, next, "column {column} pixel ({x}, {y}) repeats one cell right");
            }
        }
    }
}

#[test]
fn display_typography_makes_only_its_own_text_pixels() {
    let mut engine = card(&[white(), ("fontWeight", PropertyValue::Integer(900))]);
    let frame = frame(&mut engine);
    let placements = frame.graphics().placements();
    assert_eq!(placements.len(), 1, "{placements:?}");
    let destination = placements[0].destination();
    assert!(
        destination.width <= 12 * CELL.0 && destination.height <= 3 * CELL.1,
        "the surface is the text box, not the scene around it: {destination:?}"
    );
    let surface = card_surface(&frame);
    assert_eq!(
        pixel(surface, surface.width() - 1, surface.height() - 1)[3],
        0,
        "the surface holds glyphs only; cells keep painting the card behind them"
    );
    assert_ne!(
        frame.screen().cell(2, 11).expect("card cell").style().id(),
        frame.screen().cell(4, 19).expect("root cell").style().id(),
        "the card is still cells"
    );
}

/// A card sized by its own text, drawn at `size` cells per text cell on the pixel route.
fn heading(label: &str, size: i64, extra: &[(&str, PropertyValue)]) -> Engine {
    let mut engine = heading_on_cells(label, size, extra);
    engine.set_cell_pixel_metrics(Some(PixelDimensions::try_new(CELL.0, CELL.1).expect("cell")));
    engine
}

/// The same card laid out on the cell route.
fn heading_on_cells(label: &str, size: i64, extra: &[(&str, PropertyValue)]) -> Engine {
    let mut styles = vec![
        white(),
        ("width", text("auto")),
        ("height", text("auto")),
        ("align-self", text("start")),
        ("fontSize", PropertyValue::Integer(size)),
    ];
    styles.extend_from_slice(extra);
    labelled_card(label, &styles)
}

/// The card's box in cells: `(width, height)`.
fn card_cells(engine: &mut Engine) -> (u32, u32) {
    let layout = engine
        .layout(LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) })
        .expect("layout");
    let card = layout.placements.iter().find(|placement| placement.id == 2).expect("card");
    (card.rect.width, card.rect.height)
}

#[test]
fn a_display_size_reserves_its_rows_and_columns_and_is_drawn_that_tall() {
    let mut engine = heading("Hello", 2, &[]);
    // The sans face is proportional: the card is as wide as the shaped ink needs.
    assert_eq!(card_cells(&mut engine), (8, 2), "two rows tall, as wide as its shaped ink");

    let frame = frame(&mut engine);
    let ink = ink_box(text_surface(&frame)).expect("the surface draws the label");
    let (_, top, right, bottom) = ink;
    assert!(bottom - top > CELL.1, "glyphs are taller than one row: {ink:?}");
    assert!(right <= 10 * CELL.0 && bottom <= 2 * CELL.1, "ink leaves the reserved box: {ink:?}");
    assert_eq!(shown(&frame), "", "cells do not draw a second, one-row copy");
    assert_eq!(held(&frame), "Hello");
}

#[test]
fn a_display_size_wraps_at_its_own_cell_width() {
    // Twelve columns hold six two-cell glyphs: "aa bb" then "cc".
    let wrapped = [("width", PropertyValue::Integer(12)), ("white-space", text("normal"))];
    let mut engine = heading("aa bb cc", 2, &wrapped);
    assert_eq!(card_cells(&mut engine), (12, 4), "two lines, each two rows tall");

    let frame = frame(&mut engine);
    let ink = ink_box(text_surface(&frame)).expect("the surface draws the label");
    assert!(ink.3 > 2 * CELL.1, "the second line is drawn below the first: {ink:?}");
}

#[test]
fn a_display_size_is_drawn_in_the_sans_face_unless_monospace_is_authored() {
    // Narrow letters keep their own width in a proportional face only.
    let right = |extra: &[(&str, PropertyValue)]| -> u32 {
        let mut engine = heading("iiii", 2, extra);
        let frame = frame(&mut engine);
        ink_box(text_surface(&frame)).expect("the surface draws the label").2
    };
    let (sans, mono) = (right(&[]), right(&[("fontFamily", text("mono"))]));
    assert!(sans < 6 * CELL.0, "four proportional `i` end at x={sans}");
    assert!(mono > 6 * CELL.0, "four monospace `i` fill their two-cell columns, x={mono}");
}

#[test]
fn on_the_pixel_route_a_display_size_reserves_the_width_of_its_shaped_ink() {
    // The sans face is proportional: four `i` are far narrower than four
    // two-cell columns and four `W` far wider.
    for label in ["iiii", "WWWW"] {
        let mut engine = heading(label, 2, &[]);
        engine
            .set_cell_pixel_metrics(Some(PixelDimensions::try_new(CELL.0, CELL.1).expect("cell")));
        let (reserved, _) = card_cells(&mut engine);
        let frame = frame(&mut engine);
        let (_, _, right, _) = ink_box(text_surface(&frame)).expect("the surface draws the label");

        assert!(right <= reserved * CELL.0, "{label}: ink x={right} leaves {reserved} cells");
        assert!(
            reserved * CELL.0 - right <= CELL.0 + 2,
            "{label}: {reserved} cells reserve more than the ink x={right} needs"
        );
    }
}

#[test]
fn on_the_cell_route_a_display_size_still_reserves_a_column_per_character() {
    // The cell route cannot draw larger glyphs, so no size changes the layout.
    let mut engine = heading_on_cells("iiii", 2, &[]);
    assert_eq!(card_cells(&mut engine), (4, 1));
}

/// The Tailwind sizes as `(class, fontSize cells, fontPx)`; `fontPx` is retained only for
/// one-row sizes other than base.
/// A realistic terminal cell: the strictly-larger-glyph check needs headroom a toy 8x16 cell lacks.
const REAL: (u32, u32) = (10, 22);

const SIZES: [(&str, i64, Option<i64>); 6] = [
    ("text-xs", 1, Some(12)),
    ("text-sm", 1, Some(14)),
    ("text-base", 1, None),
    ("text-lg", 1, Some(18)),
    ("text-xl", 1, Some(20)),
    ("text-2xl", 2, None),
];

fn sized(label: &str, cells: i64, px: Option<i64>, pixel_route: bool) -> Engine {
    let extra: Vec<_> = px.map(|px| ("fontPx", PropertyValue::Integer(px))).into_iter().collect();
    if pixel_route { heading(label, cells, &extra) } else { heading_on_cells(label, cells, &extra) }
}

#[test]
fn a_text_shadow_is_a_pixel_copy_under_the_glyphs_offset_down() {
    let red = sytui_protocol::StylePaintColor::Rgba { red: 255, green: 0, blue: 0, alpha: 255 };
    let shadow = sytui_protocol::StyleShadowValue::new(0, 4, 0, 0, red).expect("shadow");
    let shadowed = [white(), ("textShadow", PropertyValue::Shadow(Some(shadow)))];

    let mut plain = card(&[white()]);
    assert!(frame(&mut plain).graphics().placements().is_empty(), "no shadow: cell text");

    let mut engine = card(&shadowed);
    let frame = frame(&mut engine);
    let surface = text_surface(&frame);
    let lowest = |wanted: fn([u8; 4]) -> bool| {
        (0..surface.height())
            .flat_map(|y| (0..surface.width()).map(move |x| (x, y)))
            .filter(|&(x, y)| wanted(pixel(surface, x, y)))
            .map(|(_, y)| y)
            .max()
    };
    let glyph = lowest(|p| p[3] > 200 && p[1] > 200 && p[2] > 200).expect("white glyph pixels");
    let copy = lowest(|p| p[3] > 200 && p[0] > 200 && p[1] < 60 && p[2] < 60);
    assert!(copy.expect("red shadow pixels") > glyph, "the shadow sits below the glyphs");
}

#[test]
fn on_the_cell_route_no_text_size_changes_the_layout() {
    for (class, cells, px) in SIZES {
        let mut engine = sized("Hello", cells, px, false);
        assert_eq!(card_cells(&mut engine), (5, 1), "{class}");
    }
}

#[test]
fn on_the_cell_route_every_text_size_paints_the_same_cells_and_no_pixels() {
    let paint = |class: &str, cells, px| {
        let mut engine = sized("Hello", cells, px, false);
        let layout = engine
            .layout(LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) })
            .expect("layout");
        assert!(layout.placements.iter().any(|placement| placement.id == 2), "{class}");
        let frame = engine
            .commit_frame_with_options(FramePipelineOptions::new(COLUMNS))
            .expect("cell frame");
        assert!(frame.graphics().placements().is_empty(), "{class}: the cell route has no pixels");
        frame.ansi().bytes().to_vec()
    };
    let [(first, cells, px), rest @ ..] = SIZES;
    let base = paint(first, cells, px);
    for (class, cells, px) in rest {
        assert_eq!(paint(class, cells, px), base, "{class} differs from {first} on cells");
    }
}

#[test]
fn on_the_pixel_route_text_sizes_keep_the_row_up_to_xl_and_draw_strictly_larger_glyphs() {
    let mut inks = Vec::new();
    for (class, cells, px) in SIZES {
        let mut engine = sized("Hello", cells, px, true);
        engine
            .set_cell_pixel_metrics(Some(PixelDimensions::try_new(REAL.0, REAL.1).expect("cell")));
        let (width, height) = card_cells(&mut engine);
        if cells == 1 {
            assert_eq!((width, height), (5, 1), "{class}: row and column grid are unchanged");
        }
        let Some(_) = px.or((cells > 1).then_some(0)) else { continue };
        let frame = frame_at(&mut engine, REAL);
        let (left, top, right, bottom) =
            ink_box(text_surface(&frame)).expect("the surface draws the label");
        assert!(bottom <= height * REAL.1 && right <= width * REAL.0, "{class}: ink clips");
        inks.push((class, (bottom - top, right - left)));
    }
    // text-base is plain cell text and has no surface; the other five are pixels.
    for pair in inks.windows(2) {
        let [(smaller, a), (larger, b)] = pair else { unreachable!() };
        // Glyphs sit on the fixed column grid, so the ink width may tie; the height may not.
        assert!(b.0 > a.0 && b.1 >= a.1, "{larger} {b:?} is not larger than {smaller} {a:?}");
    }
    assert_eq!(inks.len(), 5);
}

#[test]
fn one_row_text_sizes_keep_ascenders_and_descenders_inside_the_row_at_every_cell_size() {
    // Real terminals: 10x22 .. 17x37, including a Retina 16x33 cell.
    for cell in [(8, 16), (10, 22), (14, 30), (16, 33), (17, 37)] {
        for (class, cells, px) in SIZES.into_iter().filter(|&(_, cells, _)| cells == 1) {
            let Some(px) = px else { continue };
            let mut engine = sized("Heading gyp", cells, Some(px), true);
            engine.set_cell_pixel_metrics(Some(
                PixelDimensions::try_new(cell.0, cell.1).expect("cell"),
            ));
            let (width, height) = card_cells(&mut engine);
            assert_eq!(height, 1, "{class}: one row");
            let frame = frame_at(&mut engine, cell);
            let (_, top, right, bottom) =
                ink_box(text_surface(&frame)).expect("the surface draws the label");
            assert!(
                bottom < height * cell.1 && right <= width * cell.0,
                "{class} at {cell:?}: ink {top}..{bottom} clips the {}px row",
                height * cell.1
            );
        }
    }
}

/// The card with a Tailwind elevation-scale shadow: `(offset y, blur)` logical pixels.
fn shadowed_card(y: i32, blur: u32) -> Engine {
    let shadow = sytui_protocol::StyleShadowValue::new(
        0,
        y,
        blur,
        0,
        sytui_protocol::StylePaintColor::Rgba { red: 0, green: 0, blue: 0, alpha: 0x80 },
    )
    .expect("shadow");
    let mut engine = card(&[("shadow", PropertyValue::Shadow(Some(shadow)))]);
    engine.set_cell_pixel_metrics(Some(PixelDimensions::try_new(CELL.0, CELL.1).expect("cell")));
    engine
}

#[test]
fn shadow_presets_are_blurred_offset_layers_on_the_pixel_route_that_grow_with_the_preset() {
    // The 12x3 card covers (0, 0) to (96, 48) device pixels.
    let (card_right, card_bottom) =
        (12 * i32::try_from(CELL.0).expect("cell"), 3 * i32::try_from(CELL.1).expect("cell"));
    let mut areas = Vec::new();
    for (preset, y, blur) in [("sm", 1, 3), ("md", 4, 8), ("lg", 8, 16), ("xl", 12, 24)] {
        let mut engine = shadowed_card(y, blur);
        let frame = frame(&mut engine);
        let [placement] = frame.graphics().placements() else {
            panic!("{preset}: one shadow layer: {:?}", frame.graphics().placements());
        };
        let layer = placement.destination();
        assert!(
            layer.x < 0 && layer.x + i32::try_from(layer.width).expect("width") > card_right,
            "{preset}: the blur reaches past the card's sides: {layer:?}"
        );
        assert!(
            layer.y + i32::try_from(layer.height).expect("height") > card_bottom,
            "{preset}: the offset moves it below the card: {layer:?}"
        );
        // Just under the card's bottom edge the layer is translucent: a blur, not a solid fill.
        let resource = frame.graphics().resources().first().expect("shadow layer");
        let alpha = pixel(
            resource,
            u32::try_from(card_right / 2 - layer.x).expect("x"),
            u32::try_from(card_bottom + 2 - layer.y).expect("y"),
        )[3];
        assert!(alpha > 0 && alpha < 0x80, "{preset}: blurred alpha {alpha}");
        areas.push(layer.width * layer.height);
    }
    assert!(areas.windows(2).all(|pair| pair[0] <= pair[1]) && areas[0] < areas[3], "{areas:?}");
    // No shadow, no layer.
    let mut plain = card(&[]);
    plain.set_cell_pixel_metrics(Some(PixelDimensions::try_new(CELL.0, CELL.1).expect("cell")));
    assert_eq!(frame(&mut plain).graphics().placements(), []);
}
