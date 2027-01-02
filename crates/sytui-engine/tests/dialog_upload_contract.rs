#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
mod style_fixture;
use style_fixture::style;
mod handle_fixture;
use handle_fixture::handle;
use std::collections::BTreeSet;
use sytui_engine::SaturatingFrom;

use sytui_engine::{
    AnsiColor, AnsiStyleTable, CommittedFrame, Engine, FramePipelineOptions, LayoutOverlay,
    LayoutRect, LayoutViewport, PixelDimensions, PixelGeometry, PixelGeometryEvidence,
    PixelGeometryGeneration, PixelGeometryWitness, RasterPromotionProfile,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    PropertyValue, StyleGradientStop, StyleGradientValue, StylePaintColor, StyleShadowValue,
    TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 60;
const ROWS: u16 = 12;
const CARDS: u64 = 4;
/// Pixel width of one card surface: 13 cells.
const CARD_PX: u32 = 104;
const SCRIM: u64 = 10;
const DIALOG: u64 = 11;

fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text"))
}

fn label(handle: HostHandle, value: &str) -> Mutation {
    Mutation::SetProperty {
        handle,
        name: BoundedText::try_from_str("text", MAX_TEXT_BYTES).expect("name"),
        value: text(value),
    }
}

fn size(node: HostHandle, width: i64, height: i64) -> [Mutation; 2] {
    [
        style(node, "width", PropertyValue::Integer(width)),
        style(node, "height", PropertyValue::Integer(height)),
    ]
}

/// Four rounded, captioned cards in a row, a translucent scrim and a dialog
/// card. The scrim and dialog only paint once an overlay places them.
fn scene() -> Engine {
    let root = handle(1);
    let colors = ["blue", "green", "red", "magenta"];
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        style(root, "direction", text("row")),
        style(root, "gap", PropertyValue::Integer(2)),
    ];
    mutations.extend(size(root, i64::from(COLUMNS), i64::from(ROWS)));
    for index in 0..CARDS {
        let card = handle(index + 2);
        mutations.push(Mutation::CreateView { handle: card, parent: root });
        mutations.extend(size(card, 13, 4));
        mutations.push(style(card, "radius", PropertyValue::Integer(8)));
        mutations.push(style(card, "background", text(colors[usize::saturating_from(index)])));
        let shadow = StyleShadowValue::new(
            1,
            1,
            4,
            0,
            StylePaintColor::Rgba { red: 0, green: 0, blue: 0, alpha: 255 },
        )
        .expect("shadow");
        mutations.push(style(card, "shadow", PropertyValue::Shadow(Some(shadow))));
        mutations.push(label(card, &format!("card {index}")));
        mutations.push(Mutation::Append { parent: root, child: card });
    }
    let scrim = handle(SCRIM);
    let black = StylePaintColor::Rgba { red: 0, green: 0, blue: 0, alpha: 128 };
    let stops =
        [0, 10_000].map(|position| StyleGradientStop::new(position, black).expect("stop")).to_vec();
    mutations.push(Mutation::CreateView { handle: scrim, parent: root });
    mutations.extend(size(scrim, 1, 1));
    mutations.push(style(
        scrim,
        "gradient",
        PropertyValue::Gradient(Some(StyleGradientValue::new(stops).expect("gradient"))),
    ));
    let dialog = handle(DIALOG);
    mutations.push(Mutation::CreateView { handle: dialog, parent: root });
    mutations.extend(size(dialog, 1, 1));
    mutations.push(style(dialog, "radius", PropertyValue::Integer(8)));
    mutations.push(style(dialog, "background", text("white")));
    mutations.push(label(dialog, "dialog"));
    for child in [scrim, dialog] {
        mutations.push(Mutation::Append { parent: root, child });
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine
}

fn overlays() -> Vec<LayoutOverlay> {
    let full = LayoutRect { x: 0, y: 0, width: u32::from(COLUMNS), height: u32::from(ROWS) };
    vec![
        LayoutOverlay::rectangle(90, SCRIM, full, 1, false),
        LayoutOverlay::rectangle(
            91,
            DIALOG,
            LayoutRect { x: 15, y: 3, width: 30, height: 6 },
            2,
            false,
        ),
    ]
}

fn frame(engine: &mut Engine, overlays: Vec<LayoutOverlay>) -> CommittedFrame {
    frame_with(engine, overlays, FramePipelineOptions::new(COLUMNS))
}

fn frame_with(
    engine: &mut Engine,
    overlays: Vec<LayoutOverlay>,
    options: FramePipelineOptions,
) -> CommittedFrame {
    let viewport = LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) };
    let layout = engine.layout_with_overlays(viewport, overlays).expect("layout");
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
            options,
            geometry,
            RasterPromotionProfile::conservative(),
        )
        .expect("graphics frame")
}

/// Resources `next` must upload because `previous` did not hold them: (count, bytes).
fn uploads(previous: &CommittedFrame, next: &CommittedFrame) -> (usize, usize) {
    let held: BTreeSet<_> = previous
        .graphics()
        .resources()
        .iter()
        .map(sytui_engine::GraphicsFrameResource::resource)
        .collect();
    let fresh: BTreeSet<_> = next
        .graphics()
        .resources()
        .iter()
        .filter(|resource| !held.contains(&resource.resource()))
        .map(|resource| (resource.resource(), resource.rgba().len()))
        .collect();
    (fresh.len(), fresh.iter().map(|(_, bytes)| bytes).sum())
}

fn surface_bytes(frame: &CommittedFrame, width: u32, height: u32) -> usize {
    frame
        .graphics()
        .resources()
        .iter()
        .filter(|resource| (resource.width(), resource.height()) == (width, height))
        .map(|resource| resource.rgba().len())
        .sum()
}

/// Card text is promoted into its card surface, so card, shadow and text keep their identity
/// under the dialog instead of the whole screen rasterizing as one surface.
#[test]
fn opening_a_dialog_uploads_only_the_dialog_and_scrim() {
    let mut engine = scene();
    let closed = frame(&mut engine, Vec::new());
    let open = frame(&mut engine, overlays());
    let (count, bytes) = uploads(&closed, &open);
    let scrim = surface_bytes(&open, 480, 192);
    let dialog = surface_bytes(&open, 240, 96);
    assert_eq!(surface_bytes(&open, 1, 1), 0, "no flat fill is shrunk to a 1x1 resource");
    assert_eq!(scrim, 480 * 192 * 4, "the scrim keeps the size it covers, so it is never scaled");
    assert_eq!(dialog, 240 * 96 * 4, "the dialog is one card surface");
    assert_eq!((count, bytes), (2, scrim + dialog));
    for resource in closed.graphics().resources() {
        assert!(
            open.graphics().resources().iter().any(|kept| kept.resource() == resource.resource()),
            "a card surface under the dialog stays uploaded"
        );
    }
}

/// A faded card, such as a disabled button, is an image of its own: the dialog above it does not
/// make one image of the whole window.
#[test]
fn a_dialog_over_a_faded_card_uploads_only_the_dialog_and_scrim() {
    let mut engine = scene();
    let faded = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            style(handle(2), "opacity", PropertyValue::Integer(128)),
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("batch");
    engine.apply_batch(&faded).expect("faded card");
    let closed = frame(&mut engine, Vec::new());
    let open = frame(&mut engine, overlays());
    let scrim = surface_bytes(&open, 480, 192);
    let dialog = surface_bytes(&open, 240, 96);
    assert_eq!(dialog, 240 * 96 * 4, "the dialog is one card surface");
    assert_eq!(uploads(&closed, &open), (2, scrim + dialog));
}

#[test]
fn a_dialog_that_stays_open_uploads_nothing() {
    let mut engine = scene();
    frame(&mut engine, Vec::new());
    let open = frame(&mut engine, overlays());
    let again = frame(&mut engine, overlays());
    assert_eq!(uploads(&open, &again), (0, 0));
}

/// The frames before and after a modal with its panel at `panel` opens over the page of [`scene`],
/// whose labels are letters in cells over the square gradients of their cards. The modal puts its
/// shade and its panel in one layer.
fn modal(panel_styles: Vec<Mutation>, panel: LayoutRect) -> (CommittedFrame, CommittedFrame) {
    let mut engine = scene();
    let mut mutations = vec![
        style(handle(1), "background", text(PAGE_BACKGROUND)),
        style(handle(SCRIM), "gradient", PropertyValue::Gradient(None)),
        style(handle(SCRIM), "background", text("#000000cc")),
    ];
    for card in 2..2 + CARDS {
        mutations.push(style(handle(card), "fontFamily", text("mono")));
        mutations.push(style(handle(card), "foreground", text(PAGE_TEXT)));
        mutations.push(style(handle(card), "radius", PropertyValue::Integer(0)));
        mutations.push(style(handle(card), "gradient", gradient([40, 80, 120])));
    }
    mutations.extend(panel_styles);
    mutations.push(Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("modal styles");
    let closed = frame(&mut engine, Vec::new());
    let full = LayoutRect { x: 0, y: 0, width: u32::from(COLUMNS), height: u32::from(ROWS) };
    let overlays = vec![
        LayoutOverlay::rectangle(90, SCRIM, full, 2, false),
        LayoutOverlay::rectangle(91, DIALOG, panel, 2, false),
    ];
    let open = frame(&mut engine, overlays);
    (closed, open)
}

fn gradient([red, green, blue]: [u8; 3]) -> PropertyValue {
    let color = StylePaintColor::Rgba { red, green, blue, alpha: 255 };
    let stops = [0, 10_000].map(|position| StyleGradientStop::new(position, color).expect("stop"));
    PropertyValue::Gradient(Some(StyleGradientValue::new(stops.to_vec()).expect("gradient")))
}

/// The shade is one translucent colour and every picture of the page is the one it was.
fn assert_page_stays_under_shade((closed, open): &(CommittedFrame, CommittedFrame)) {
    let resources = open.graphics().resources();
    let shade = resources
        .iter()
        .find(|resource| (resource.width(), resource.height()) == (480, 192))
        .expect("the shade is a picture of the window");
    assert!(shade.rgba().chunks(4).all(|pixel| pixel == [0, 0, 0, 0xcc]), "one colour");
    assert_ne!(closed.graphics().resources(), []);
    for resource in closed.graphics().resources() {
        assert!(
            resources.iter().any(|kept| kept.resource() == resource.resource()),
            "a picture of the page under the modal stays uploaded"
        );
    }
}

#[test]
fn a_modal_over_letters_in_cells_does_not_make_one_picture_of_the_window() {
    let border = || vec![style(handle(DIALOG), "border", text("white"))];
    let below = LayoutRect { x: 15, y: 5, width: 30, height: 6 };
    let frames = modal(border(), below);
    assert_page_stays_under_shade(&frames);
    let foreground = |frame: &CommittedFrame| {
        assert_eq!(frame.screen().text_at(0, 0), Some("c"), "the label stays in the cells");
        match AnsiStyleTable::new().get(frame.screen().cell(0, 0).expect("cell").style()).foreground
        {
            AnsiColor::TrueColor { red, green, blue } => [red, green, blue],
            other => panic!("a direct colour, not {other:?}"),
        }
    };
    let (bright, faded) = (foreground(&frames.0), foreground(&frames.1));
    for (bright, faded) in bright.into_iter().zip(faded) {
        assert!(u32::from(faded) * 5 <= u32::from(bright) + 5, "{faded} is a fifth of {bright}");
    }

    // The panel covers the labels of two cards, which then show nowhere.
    let over = LayoutRect { x: 12, y: 0, width: 30, height: 6 };
    let frames = modal(border(), over);
    assert_page_stays_under_shade(&frames);
    assert_ne!(frames.1.screen().text_at(0, 15), Some("c"), "no letter shows through the panel");
}

/// A panel without rounded corners is in the same stacking context as the shade.
#[test]
fn the_shade_of_a_square_modal_is_a_picture_of_its_own() {
    let square = vec![
        style(handle(DIALOG), "radius", PropertyValue::Integer(0)),
        style(handle(DIALOG), "gradient", gradient([200, 60, 20])),
    ];
    let panel = LayoutRect { x: 15, y: 5, width: 30, height: 6 };
    assert_page_stays_under_shade(&modal(square, panel));
}

/// A spinner or progress bar behind an open dialog must not repaint the window scrim.
#[test]
fn a_change_under_the_scrim_uploads_only_what_changed() {
    let mut engine = scene();
    let batch = |mutation, transaction| {
        let commit =
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("transaction") };
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, vec![mutation, commit]).expect("batch")
    };
    let page = style(handle(1), "background", text(PAGE_BACKGROUND));
    engine.apply_batch(&batch(page, 2)).expect("page background");
    frame(&mut engine, Vec::new());
    let open = frame(&mut engine, overlays());
    let card = style(handle(2), "background", text("yellow"));
    engine.apply_batch(&batch(card, 3)).expect("card change");
    let changed = frame(&mut engine, overlays());
    // The changed card alone, 13 by 4 cells of 8 by 16 pixels: the scrim stays uploaded.
    assert_eq!(uploads(&open, &changed), (1, 104 * 64 * 4));
}

#[test]
fn card_surfaces_stack_below_the_scrim_and_the_scrim_below_the_dialog() {
    let mut engine = scene();
    let open = frame(&mut engine, overlays());
    let placements = open.graphics().placements();
    let overlay = placements
        .iter()
        .find(|placement| placement.destination().width == 240)
        .expect("dialog surface");
    let scrim = placements
        .iter()
        .find(|placement| placement.destination().width == 480)
        .expect("scrim surface");
    let cards: Vec<_> =
        placements.iter().filter(|placement| placement.destination().width == CARD_PX).collect();
    assert_eq!(cards.len(), usize::try_from(CARDS).expect("cards"));
    for card in cards {
        assert!(card.z_index() < scrim.z_index(), "{card:?} below {scrim:?}");
    }
    assert!(scrim.z_index() < overlay.z_index(), "{scrim:?} below {overlay:?}");
}

/// Behind tmux the topmost image is all a cell shows, so a scrim over the cards would hide them.
#[test]
fn with_one_image_per_cell_the_cards_stand_above_the_scrim_and_are_dimmed_by_it() {
    let options =
        || FramePipelineOptions { one_image_per_cell: true, ..FramePipelineOptions::new(COLUMNS) };
    let mut engine = scene();
    let closed = frame_with(&mut engine, Vec::new(), options());
    let open = frame_with(&mut engine, overlays(), options());
    let placements = open.graphics().placements();
    let scrim = placements
        .iter()
        .find(|placement| placement.destination().width == 480)
        .expect("scrim surface");
    // The middle pixel of the first card, over its opaque fill.
    let middle = |frame: &CommittedFrame| {
        let card = *frame
            .graphics()
            .placements()
            .iter()
            .filter(|placement| placement.destination().width == CARD_PX)
            .min_by_key(|placement| placement.destination().x)
            .expect("card surface");
        let resource = frame
            .graphics()
            .resources()
            .iter()
            .find(|resource| resource.resource() == card.resource())
            .expect("card pixels");
        let width = resource.width() as usize;
        let at = (resource.height() as usize * 3 / 4 * width + width / 2) * 4;
        (card.z_index(), resource.rgba()[at..at + 4].to_vec())
    };
    let ((_, bright), (z_index, dimmed)) = (middle(&closed), middle(&open));
    assert!(z_index > scrim.z_index(), "the card is not under the scrim");
    assert_eq!((bright[3], dimmed[3]), (255, 255));
    for (bright, dimmed) in bright.iter().zip(&dimmed).take(3) {
        let half = (u32::from(*bright) * 127 + 127) / 255;
        assert_eq!(u32::from(*dimmed), half, "{bright} under half black");
    }
    // A change on the page still uploads the changed card alone.
    let card = style(handle(2), "background", text("yellow"));
    let commit = Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") };
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, vec![card, commit]).expect("batch");
    engine.apply_batch(&batch).expect("card change");
    let changed = frame_with(&mut engine, overlays(), options());
    assert_eq!(uploads(&open, &changed), (1, 104 * 64 * 4));
}

/// Unlike the cards above, page text has no raster surface of its own.
fn text_under_dialog(gradient: bool, alpha: u8, opacity: u8) -> Engine {
    let (root, page, dialog) = (handle(1), handle(2), handle(DIALOG));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: page, parent: root },
        Mutation::CreateView { handle: dialog, parent: root },
        label(page, &"X".repeat(usize::from(COLUMNS) * usize::from(ROWS))),
        style(dialog, "radius", PropertyValue::Integer(8)),
        style(dialog, "background", text("transparent")),
        style(dialog, "opacity", PropertyValue::Integer(i64::from(opacity))),
        Mutation::Append { parent: root, child: page },
        Mutation::Append { parent: root, child: dialog },
    ];
    mutations.extend(size(root, i64::from(COLUMNS), i64::from(ROWS)));
    mutations.extend(size(page, i64::from(COLUMNS), i64::from(ROWS)));
    mutations.extend(size(dialog, 1, 1));
    if gradient {
        let stops = [0, 10_000]
            .map(|position| {
                StyleGradientStop::new(
                    position,
                    StylePaintColor::Rgba { red: 30, green: 60, blue: 90, alpha },
                )
                .expect("stop")
            })
            .to_vec();
        mutations.push(style(
            dialog,
            "gradient",
            PropertyValue::Gradient(Some(StyleGradientValue::new(stops).expect("gradient"))),
        ));
    } else {
        mutations.push(style(dialog, "background", text(&format!("#1e3c5a{alpha:02x}"))));
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("scene");
    engine
}

fn dialog_overlay() -> Vec<LayoutOverlay> {
    vec![LayoutOverlay::rectangle(
        91,
        DIALOG,
        LayoutRect { x: 15, y: 3, width: 30, height: 6 },
        2,
        false,
    )]
}

#[test]
fn opaque_raster_dialogs_clear_page_glyphs_but_translucent_scrims_do_not() {
    for gradient in [false, true] {
        for (alpha, opacity) in [(128, 128), (128, 255), (255, 128), (255, 255)] {
            let mut engine = text_under_dialog(gradient, alpha, opacity);
            let closed = frame(&mut engine, Vec::new());
            assert_eq!(closed.screen().text_at(4, 20), Some("X"), "underlay exists");
            let open = frame(&mut engine, dialog_overlay());
            assert!(!open.graphics().placements().is_empty(), "the fill is raster owned");
            assert_eq!(open.screen().text_at(4, 10), Some("X"), "outside remains visible");
            assert_eq!(
                open.screen().text_at(4, 20),
                if alpha == 255 && opacity == 255 { None } else { Some("X") },
                "gradient={gradient}, alpha={alpha}, opacity={opacity}"
            );
            if alpha == 255 && opacity == 255 {
                // Cells fill an opaque box and leave only its corners to the
                // raster; a gradient is pixels throughout.
                let cleared = open.screen().cell(4, 20).expect("cleared cell").style().id();
                assert_eq!(
                    cleared == 1 << 63,
                    gradient,
                    "the raster owns a gradient's background, cells a plain fill's"
                );
            }
            let stats = engine.render_cache_stats();
            let again = engine
                .commit_frame_with_pixel_geometry(
                    FramePipelineOptions::new(COLUMNS),
                    open.graphics().pixel_geometry().expect("geometry").clone(),
                )
                .expect("unchanged frame");
            assert!(again.diff().is_noop());
            assert_eq!(again.ansi().bytes(), []);
            assert_eq!(again.graphics().damage(), []);
            assert_eq!(engine.render_cache_stats().misses, stats.misses);
            assert!(engine.render_cache_stats().hits > stats.hits, "cached composition reused");
        }
    }
}

#[test]
fn opaque_dialogs_also_clear_underlay_on_the_cell_only_route() {
    for gradient in [false, true] {
        let mut engine = text_under_dialog(gradient, 255, 255);
        engine
            .layout_with_overlays(
                LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) },
                dialog_overlay(),
            )
            .expect("layout");
        let open = engine.commit_frame(COLUMNS).expect("cell frame");
        assert_eq!(open.screen().text_at(4, 20), None);
        assert_eq!(open.screen().text_at(4, 10), Some("X"));
        assert_ne!(
            open.screen().cell(4, 20).expect("dialog background").style().id(),
            1 << 63,
            "cell-only fills retain the authored background color"
        );
        assert_eq!(open.graphics().placements(), []);
    }
}

const PAGE_TEXT: &str = "truecolor:c8643c";
const PAGE_BACKGROUND: &str = "truecolor:204060";

/// A page of text on a flat background under a modal scrim: a view with no radius, the shape
/// a modal's translucent backdrop lowers to.
fn page_under_scrim(background: bool) -> Engine {
    let (root, page, scrim) = (handle(1), handle(2), handle(SCRIM));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: page, parent: root },
        Mutation::CreateView { handle: scrim, parent: root },
        label(page, &"X".repeat(usize::from(COLUMNS) * usize::from(ROWS))),
        style(page, "foreground", text(PAGE_TEXT)),
        // Cell text: the page text stays in the cells under the scrim.
        style(page, "fontFamily", text("mono")),
        style(scrim, "background", text("#00000080")),
        Mutation::Append { parent: root, child: page },
        Mutation::Append { parent: root, child: scrim },
    ];
    if background {
        mutations.push(style(root, "background", text(PAGE_BACKGROUND)));
    }
    mutations.extend(size(root, i64::from(COLUMNS), i64::from(ROWS)));
    mutations.extend(size(page, i64::from(COLUMNS), i64::from(ROWS)));
    mutations.extend(size(scrim, 1, 1));
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("scene");
    engine
}

fn scrim_overlay() -> Vec<LayoutOverlay> {
    let full = LayoutRect { x: 0, y: 0, width: u32::from(COLUMNS), height: u32::from(ROWS) };
    vec![LayoutOverlay::rectangle(91, SCRIM, full, 2, false)]
}

/// Glyphs sit above every image, so the scrim image dims the cell backgrounds and the cells
/// fade only the glyph colour.
#[test]
fn a_scrim_dims_page_text_and_leaves_the_cell_backgrounds_to_its_image() {
    let mut engine = page_under_scrim(true);
    let closed = frame(&mut engine, Vec::new());
    let open = frame(&mut engine, scrim_overlay());
    assert_eq!(open.graphics().placements().len(), 1, "the scrim is one image");
    let cell = |frame: &CommittedFrame| {
        assert_eq!(frame.screen().text_at(4, 20), Some("X"), "the page text stays in the cells");
        AnsiStyleTable::new().get(frame.screen().cell(4, 20).expect("cell").style())
    };
    let (before, after) = (cell(&closed), cell(&open));
    assert_eq!(after.background, before.background, "the image dims the background, not the cell");
    assert_eq!(
        before.foreground,
        AnsiColor::TrueColor { red: 0xc8, green: 0x64, blue: 0x3c },
        "the closed page paints its own text colour"
    );
    assert_eq!(
        after.foreground,
        AnsiColor::TrueColor { red: 100, green: 50, blue: 30 },
        "the glyph is dimmed by the scrim's alpha"
    );
}

/// With no image for the scrim, the cells blend both glyph and background toward its colour.
#[test]
fn a_scrim_on_the_cell_route_dims_page_glyphs_and_backgrounds() {
    let mut engine = page_under_scrim(true);
    engine
        .layout_with_overlays(
            LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) },
            scrim_overlay(),
        )
        .expect("layout");
    let open = engine.commit_frame(COLUMNS).expect("cell frame");
    assert_eq!(open.graphics().placements(), []);
    assert_eq!(open.screen().text_at(4, 20), Some("X"), "the page text stays in the cells");
    let style = AnsiStyleTable::new().get(open.screen().cell(4, 20).expect("cell").style());
    assert_eq!(style.foreground, AnsiColor::TrueColor { red: 100, green: 50, blue: 30 });
    assert_eq!(style.background, AnsiColor::TrueColor { red: 16, green: 32, blue: 48 });
}

/// The translucent fill shows its colour over the terminal default, and the glyphs stay, faded.
#[test]
fn a_scrim_over_no_background_on_the_cell_route_colours_the_cells_and_keeps_the_glyphs() {
    let mut engine = page_under_scrim(false);
    engine
        .layout_with_overlays(
            LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) },
            scrim_overlay(),
        )
        .expect("layout");
    let open = engine.commit_frame(COLUMNS).expect("cell frame");
    assert_eq!(open.screen().text_at(4, 20), Some("X"), "the page text stays in the cells");
    let style = AnsiStyleTable::new().get(open.screen().cell(4, 20).expect("cell").style());
    assert_eq!(style.foreground, AnsiColor::TrueColor { red: 100, green: 50, blue: 30 });
    assert_eq!(style.background, AnsiColor::TrueColor { red: 0, green: 0, blue: 0 });
}
