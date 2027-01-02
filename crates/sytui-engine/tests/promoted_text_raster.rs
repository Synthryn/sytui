#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Text a cell cannot draw exactly is drawn into the promoted RGBA surface:
//! under group opacity, inside a rounded clip, and with authored display
//! typography. When the surface cannot draw it, the cells keep it and the
//! context is not promoted. Copy text always comes from the source.

mod handle_fixture;
mod style_fixture;
use sytui_engine::{
    AnsiStyleTable, CellRole, CommittedFrame, Engine, FramePipelineOptions, GraphicsFrameResource,
    LayoutViewport, PixelDimensions,
};
use sytui_protocol::PropertyValue;

mod inline_runs;
mod promoted_text_common;
use promoted_text_common::*;

const BACKGROUND: [u8; 3] = [0x20, 0x40, 0x80];
/// White and the card colour at half opacity over the root's `101010`.
const FADED_WHITE: [u8; 4] = [136, 136, 136, 255];
const FADED_CARD: [u8; 4] = [24, 40, 72, 255];

fn white() -> (&'static str, PropertyValue) {
    ("foreground", text("truecolor:ffffff"))
}

/// The cell grid's own monospace: text the terminal draws.
fn mono() -> (&'static str, PropertyValue) {
    ("fontFamily", text("mono"))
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
            // A grapheme wider than a cell is one glyph: only its head holds the text.
            if matches!(cell.role(), CellRole::Continuation { .. }) {
                return "";
            }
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
    let mut engine = labelled_card("Hello", &[("opacity", PropertyValue::Integer(128)), white()]);
    let frame = frame(&mut engine);
    let surface = card_surface(&frame);

    // The page behind is our own cell paint, so the half-opacity group is blended here.
    assert!(
        ink_in_first_row(surface, FADED_WHITE),
        "white glyph pixels in the first line at the group's opacity"
    );
    // Below the text line the card is only its background at half opacity.
    assert_eq!(pixel(surface, 5 * CELL.0, 2 * CELL.1 + 8), FADED_CARD);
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
    let mut engine = labelled_card("Hello", &[("radius", PropertyValue::Integer(16)), white()]);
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
    let mut engine = labelled_card(
        "Hello",
        &[
            ("radius", PropertyValue::Integer(16)),
            ("height", PropertyValue::Integer(5)),
            ("padding", PropertyValue::Integer(1)),
            white(),
        ],
    );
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
    let mut engine = labelled_card("Hello", &[("opacity", PropertyValue::Integer(128)), white()]);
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
    let mut engine = labelled_card("Hello", &[("opacity", PropertyValue::Integer(128))]);
    let frame = frame(&mut engine);
    let surface = card_surface(&frame);

    assert!(!ink_in_first_row(surface, FADED_WHITE));
    assert_eq!(pixel(surface, 5 * CELL.0, 8), FADED_CARD);
    assert_eq!(shown(&frame), "Hello", "cells keep the text");
}

#[test]
fn text_without_a_colour_is_drawn_in_the_reported_default_foreground() {
    let mut engine = labelled_card("Hello", &[]);
    let before = frame(&mut engine);
    assert_eq!(shown(&before), "Hello", "an unknown default stays on cells");

    for color in [[255, 255, 255], [250, 200, 10]] {
        engine.set_default_colors(Some(color), Some([0, 0, 0]));
        let reported = frame(&mut engine);
        assert_eq!(shown(&reported), "", "the surface draws the text");
        assert_eq!(held(&reported), "Hello");
        let [red, green, blue] = color;
        assert!(ink_in_first_row(card_surface(&reported), [red, green, blue, 255]), "{color:?}");
    }

    engine.set_default_colors(None, None);
    assert_eq!(shown(&frame(&mut engine)), "Hello", "a withdrawn answer returns it to cells");
}

#[test]
fn text_that_requires_native_cells_is_never_promoted() {
    let mut engine = labelled_card(
        "Hello",
        &[("opacity", PropertyValue::Integer(128)), white(), ("textPolicy", text("required"))],
    );
    let frame = frame(&mut engine);

    let promotion = frame.graphics().promotion().expect("promotion analysis");
    assert!(promotion.promotions().is_empty(), "native-required text refuses promotion");
    assert_eq!(shown(&frame), "Hello", "cells keep the text");
    assert_eq!(promotion.fallbacks().len(), 1);
    assert_eq!(promotion.fallbacks()[0].reason().code(), "native_required");
}

#[test]
fn sans_text_is_drawn_as_pixels_and_font_mono_text_stays_on_cells() {
    let mut plain = labelled_card("Hello", &[white(), mono()]);
    let plain = frame(&mut plain);
    assert!(plain.graphics().placements().is_empty(), "monospace text stays on cells");
    assert_eq!(shown(&plain), "Hello");

    // No family authored: the sans face, like `font-sans` on a page.
    for extra in [vec![white()], vec![white(), ("fontFamily", text("sans"))]] {
        let mut sans = labelled_card("Hello", &extra);
        let sans = frame(&mut sans);
        assert_eq!(sans.graphics().placements().len(), 1, "sans text is promoted: {extra:?}");
        assert!(ink_in_first_row(card_surface(&sans), [255, 255, 255, 255]));
        assert_eq!(shown(&sans), "");
        assert_eq!(held(&sans), "Hello", "cells keep it for selection and copy");
    }

    let mut display =
        labelled_card("Hello", &[white(), ("fontWeight", PropertyValue::Integer(900)), mono()]);
    let display = frame(&mut display);
    assert_eq!(display.graphics().placements().len(), 1, "a weight cells lack is promoted");
}

#[test]
fn heavier_weights_put_more_ink_on_the_surface() {
    let ink = |weight: i64| -> usize {
        let mut engine =
            labelled_card("Hello", &[white(), ("fontWeight", PropertyValue::Integer(weight))]);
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
    styled_button(label, radius, rows, &[])
}

fn styled_button(label: &str, radius: i64, rows: i64, extra: &[(&str, PropertyValue)]) -> Engine {
    let mut styles = vec![
        ("radius", PropertyValue::Integer(radius)),
        ("height", PropertyValue::Integer(rows)),
        white(),
    ];
    styles.extend_from_slice(extra);
    labelled_card(label, &styles)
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
    let mut engine = styled_button("Hello", 4, 1, &[mono()]);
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
fn promoted_monospace_text_never_draws_wider_than_the_cells_that_hold_it() {
    // Proportional capitals are wider than eight-pixel cells.
    let mut engine = styled_button("WWWWWW", 16, 2, &[mono()]);
    let frame = frame(&mut engine);
    let (_, _, right, _) = ink_box(text_surface(&frame)).expect("the surface draws the label");

    assert!(right <= 6 * CELL.0, "ink reaches x={right}, past the six label cells");
}

#[test]
fn sans_text_reserves_the_cells_its_capitals_need_and_never_draws_past_them() {
    let mut engine = button("WWWWWW", 16, 2);
    engine.set_cell_pixel_metrics(Some(PixelDimensions::try_new(CELL.0, CELL.1).expect("cell")));
    let (reserved, _) = card_cells(&mut engine);
    let frame = frame(&mut engine);
    let (_, _, right, _) = ink_box(text_surface(&frame)).expect("the surface draws the label");

    assert!(reserved > 6, "six capital W take more than six cells: {reserved}");
    assert!(right <= reserved * CELL.0, "ink reaches x={right}, past the {reserved} label cells");
}

#[test]
fn default_raster_text_columns_align_with_cell_boundaries() {
    // Monospace text is sized to the probed cell width, so every
    // glyph repeats exactly one cell to the right: same pixels, no drift.
    let mut engine =
        labelled_card("HHHH", &[("opacity", PropertyValue::Integer(128)), white(), mono()]);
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
    let mut engine =
        labelled_card("Hello", &[white(), ("fontWeight", PropertyValue::Integer(900))]);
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
    let card = layout.placements.all().iter().find(|placement| placement.id == 2).expect("card");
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

/// The Tailwind sizes as `(class, fontSize cells, fontPx)`.
const SIZES: [(&str, i64, Option<i64>); 6] = [
    ("text-xs", 1, Some(12)),
    ("text-sm", 1, Some(14)),
    ("text-base", 1, None),
    ("text-lg", 2, Some(18)),
    ("text-xl", 2, Some(20)),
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

    let mut plain = labelled_card("Hello", &[white(), mono()]);
    assert!(frame(&mut plain).graphics().placements().is_empty(), "no shadow: cell text");

    let mut engine = labelled_card("Hello", &[shadowed[0].clone(), shadowed[1].clone(), mono()]);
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
        assert!(layout.placements.all().iter().any(|placement| placement.id == 2), "{class}");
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

/// Terminal cell heights in pixels, with the width a typical 10x22 face implies.
const CELL_HEIGHTS: [u32; 7] = [14, 16, 18, 20, 22, 26, 33];

fn cell_of(height: u32) -> (u32, u32) {
    ((height * 10 / 22).max(6), height)
}

#[test]
fn every_text_size_draws_a_distinct_glyph_height_with_its_ink_inside_its_box_at_every_cell_height()
{
    for height in CELL_HEIGHTS {
        let cell = cell_of(height);
        let mut inks = Vec::new();
        for (class, cells, px) in SIZES {
            let mut engine = sized("Egyp Hj(){}[]|/@", cells, px, true);
            engine.set_cell_pixel_metrics(Some(
                PixelDimensions::try_new(cell.0, cell.1).expect("cell"),
            ));
            let (width, rows) = card_cells(&mut engine);
            assert_eq!(rows, u32::try_from(cells).expect("cells"), "{class} at {cell:?}: rows");
            let frame = frame_at(&mut engine, cell);
            let (left, top, right, bottom) =
                ink_box(text_surface(&frame)).expect("the surface draws the label");
            assert!(
                // Rounding the baseline to a pixel can take a descender one row past the box.
                bottom <= rows * cell.1 + 1 && right <= width * cell.0,
                "{class} at {cell:?}: ink {left},{top}..{right},{bottom} clips the {width}x{rows} box"
            );
            inks.push((class, bottom - top));
        }
        for pair in inks.windows(2) {
            let [(smaller, a), (larger, b)] = pair else { unreachable!() };
            assert!(b > a, "{larger} ({b}px) is not taller than {smaller} ({a}px) at {cell:?}");
        }
        assert_eq!(inks.len(), 6, "every size is pixels");
    }
}

#[test]
fn text_xs_to_text_base_keep_one_row_and_reserve_their_shaped_width() {
    let mut widths = Vec::new();
    for (class, cells, px) in SIZES.into_iter().filter(|&(_, cells, _)| cells == 1) {
        let mut engine = sized("Hello", cells, px, true);
        let (width, rows) = card_cells(&mut engine);
        assert_eq!(rows, 1, "{class}");
        widths.push((class, width));
    }
    // Smaller glyphs are narrower, and sans "Hello" never needs more than a column a letter.
    assert!(widths.windows(2).all(|pair| pair[0].1 <= pair[1].1), "{widths:?}");
    assert!(widths[0].1 < widths[2].1 && widths[2].1 <= 5, "{widths:?}");
}

#[test]
fn a_sans_label_is_narrower_than_its_character_count_and_font_mono_keeps_a_column_each() {
    let label = "illicit mill";
    let mut sans = heading(label, 1, &[]);
    let (sans_width, _) = card_cells(&mut sans);
    assert!(sans_width < 12, "twelve narrow sans characters need fewer than twelve cells");

    let mut mono_label = heading(label, 1, &[mono()]);
    assert_eq!(card_cells(&mut mono_label), (12, 1), "font-mono is a column per character");
    assert!(frame(&mut mono_label).graphics().placements().is_empty(), "and stays on cells");
}

#[test]
fn sans_lines_wrap_at_their_shaped_widths() {
    let wrapped = [("width", PropertyValue::Integer(12)), ("white-space", text("normal"))];
    let rows = |label: &str, extra: &[(&str, PropertyValue)]| {
        let styles: Vec<_> = wrapped.iter().cloned().chain(extra.iter().cloned()).collect();
        card_cells(&mut heading(label, 1, &styles)).1
    };
    // Nine characters fit twelve columns, but sans capitals are wider than a column.
    assert_eq!(rows("WWWW WWWW", &[mono()]), 1);
    assert_eq!(rows("WWWW WWWW", &[]), 2);
    // Narrow letters pack more than twelve characters into the same line.
    let narrow = "illicit mill lit lilli";
    assert_eq!(rows(narrow, &[mono()]), 2);
    assert_eq!(rows(narrow, &[]), 1);
}

#[test]
fn a_selection_over_sans_text_copies_its_source_from_the_cells_under_the_glyphs() {
    let mut engine = heading("WWWW iiii", 1, &[]);
    let frame = frame(&mut engine);
    let (width, _) = card_cells(&mut engine);
    assert_eq!(held(&frame), "WWWW iiii", "copy reads the source, not the pixels");
    // The cells a press lands on are the cells the shaped glyphs cover, not one per character.
    let head = |column: usize| frame.screen().text_at(0, column).map(str::to_owned);
    assert_eq!(head(0).as_deref(), Some("W"));
    assert_eq!(head(2).as_deref(), Some("W"), "a capital owns the cells it covers");
    let last = usize::try_from(width).expect("width") - 1;
    assert_ne!(head(last), None, "the end of the row holds the last glyph");
}

#[test]
fn sans_text_is_pixels_only_while_the_route_shows_pixel_text() {
    let label = "illicit mill";
    let concealed_cells = |frame: &CommittedFrame| {
        let table = AnsiStyleTable::new();
        (0..usize::from(COLUMNS))
            .filter(|&column| {
                table.get(frame.screen().cell(0, column).expect("cell").style()).conceal
            })
            .count()
    };

    // The proven graphics route promotes sans text: narrower than its characters, concealed.
    let mut proven = heading(label, 1, &[]);
    assert!(card_cells(&mut proven).0 < 12);
    let proven_frame = frame(&mut proven);
    assert!(concealed_cells(&proven_frame) > 0, "the surface draws the label");
    assert_eq!(shown(&proven_frame), "");

    // The same device metrics on a route with no placement proof: layout, text and the frame
    // are the cell route's, a column per character and nothing concealed.
    let mut unproven = heading(label, 1, &[]);
    unproven.set_pixel_text(false);
    assert_eq!(card_cells(&mut unproven), (12, 1));
    let cells = unproven.commit_frame(COLUMNS).expect("cell frame");
    assert_eq!(concealed_cells(&cells), 0);
    assert_eq!(shown(&cells), label);

    // Losing the proof mid-session drops promotion on the next layout, and regaining it restores it.
    proven.set_pixel_text(false);
    assert_eq!(card_cells(&mut proven), (12, 1));
    proven.set_pixel_text(true);
    assert!(card_cells(&mut proven).0 < 12);
}

#[test]
fn centred_and_end_aligned_sans_text_sit_at_their_exact_share_of_the_box() {
    // A single narrow `i` is far less than a cell wide: whole-cell seating would leave its ink up to
    // half a cell off the centre (or the end) of the twelve-cell card.
    let card_width = 12 * CELL.0;
    for (align, want) in [("center", card_width / 2), ("end", card_width)] {
        let mut engine = labelled_card("i", &[("textAlign", text(align)), white()]);
        let frame = frame(&mut engine);
        let ink = ink_box(card_surface(&frame)).expect("the surface draws the label");
        let edge = if align == "center" { u32::midpoint(ink.0, ink.2) } else { ink.2 };
        assert!(edge.abs_diff(want) <= 2, "{align}: ink {ink:?} against {want}");
    }
}

#[test]
fn inherited_tabular_figures_are_drawn_at_one_width() {
    // The bar after ten digits ends where their advances put it.
    let right_edge = |label: &str, extra: &[(&str, PropertyValue)]| {
        let mut styles = vec![white(), ("fontFamily", text("sans"))];
        styles.extend_from_slice(extra);
        let mut engine = labelled_card(label, &styles);
        let frame = frame(&mut engine);
        ink_box(text_surface(&frame)).expect("ink").2
    };
    let tabular: &[(&str, PropertyValue)] = &[("fontVariantNumeric", text("tabular-nums"))];
    assert_ne!(right_edge("1111111111|", &[]), right_edge("0000000000|", &[]));
    assert_eq!(right_edge("1111111111|", tabular), right_edge("0000000000|", tabular));
}

#[test]
fn a_line_scrolled_past_its_box_is_drawn_to_its_end() {
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch,
        TransactionId,
    };

    let name = |value: &str| BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("name");
    let mut engine = labelled_card("Hello", &[("overflow-x", text("scroll")), white()]);
    let mutations = vec![
        Mutation::SetProperty { handle: handle(2), name: name("text"), value: text("") },
        Mutation::SetProperty {
            handle: handle(2),
            name: name("offsetColumn"),
            value: PropertyValue::Integer(12),
        },
        Mutation::CreateText {
            handle: handle(3),
            parent: handle(2),
            text: name("MMMMMMMMMMMMMMMMMMMMMMMM"),
        },
        Mutation::Append { parent: handle(2), child: handle(3) },
        style(handle(3), "width", PropertyValue::Integer(12)),
        style(handle(3), "white-space", text("nowrap")),
        style(handle(3), "fontFamily", text("mono")),
        style(handle(3), "opacity", PropertyValue::Integer(128)),
        Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
    ];
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
    let frame = frame(&mut engine);
    assert_eq!(held(&frame), "MMMMMMMMMMMM");
    let surface = text_surface(&frame);
    let inked = |cell: u32| {
        (cell * CELL.0..(cell + 1) * CELL.0)
            .any(|x| (0..CELL.1).any(|y| pixel(surface, x, y)[3] > 0))
    };
    assert_eq!(surface.width(), 12 * CELL.0);
    assert!((0..12).all(inked), "every letter in view has ink");
}
