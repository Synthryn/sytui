#![expect(clippy::expect_used, reason = "Contract fixtures fail immediately on invalid setup.")]

mod handle_fixture;
use handle_fixture::handle;
use sytui_engine::{
    AnsiCapabilities, AnsiColor, AnsiColorDepth, AnsiEncodeOptions, AnsiStyleTable, CommittedFrame,
    Engine, FramePipelineOptions, LayoutViewport, PaintNode, PaintRect, PixelDimensions,
    PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
    RasterPromotionProfile,
};
use sytui_protocol::{
    BoundedBytes, BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch,
    PropertyValue, TransactionId,
};

const RED: [u8; 4] = [255, 0, 0, 255];
const BLUE: [u8; 4] = [0, 0, 255, 255];

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}
fn property(id: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetProperty { handle: handle(id), name: text(name), value }
}
fn bytes(value: &[u8]) -> PropertyValue {
    PropertyValue::Bytes(BoundedBytes::try_from_slice(value, MAX_TEXT_BYTES).expect("bytes"))
}
fn size(id: u64, width: i64, height: i64) -> [Mutation; 2] {
    [("width", width), ("height", height)].map(|(name, value)| Mutation::SetStyle {
        handle: handle(id),
        name: text(name),
        value: PropertyValue::Integer(value),
    })
}
fn apply(engine: &mut Engine, mut mutations: Vec<Mutation>, transaction: u64) {
    mutations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("batch applies");
}

/// A 2x1 PNG: opaque red on the left, opaque blue on the right.
fn png() -> Vec<u8> {
    let mut output = Vec::new();
    let mut encoder = png::Encoder::new(&mut output, 2, 1);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().expect("header");
    writer.write_image_data(&[255, 0, 0, 255, 0, 0, 255, 255]).expect("pixels");
    writer.finish().expect("png");
    output
}

/// An 8x4 cell scene whose 4x2 image box is 32x32 pixels with 8x16 cells.
fn scene(source: &[u8], fit: Option<&str>, alt: Option<&str>, fallback: Option<&str>) -> Engine {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        property(2, "image.source", bytes(source)),
    ];
    mutations.extend(size(1, 8, 4));
    mutations.extend(size(2, 4, 2));
    if let Some(alt) = alt {
        mutations.push(property(2, "image.alt", PropertyValue::Text(text(alt))));
    }
    if let Some(fit) = fit {
        mutations.push(property(2, "image.fit", PropertyValue::Text(text(fit))));
    }
    if let Some(fallback) = fallback {
        mutations.extend([
            Mutation::CreateView { handle: handle(3), parent: handle(2) },
            Mutation::CreateText { handle: handle(4), parent: handle(3), text: text(fallback) },
            property(3, "cellFallback", PropertyValue::Bool(true)),
        ]);
    }
    let mut engine = Engine::new();
    apply(&mut engine, mutations, 1);
    engine
}

fn kitty(engine: &mut Engine, profile: RasterPromotionProfile) -> CommittedFrame {
    let layout = engine.layout(LayoutViewport { columns: 8, rows: 4 }).expect("layout");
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
        observed(8, 16),
        observed(64, 64),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    engine
        .commit_frame_with_pixel_geometry_profile(FramePipelineOptions::new(8), geometry, profile)
        .expect("kitty frame")
}

fn plain(frame: &CommittedFrame) -> String {
    let bytes = String::from_utf8_lossy(frame.ansi().bytes());
    let mut chars = bytes.chars();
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

fn image_geometry(frame: &CommittedFrame) -> (PaintRect, Option<PaintRect>) {
    frame
        .graphics()
        .paint()
        .expect("paint")
        .iter()
        .find_map(|node| match node {
            PaintNode::Image(image) => Some((image.bounds, image.source)),
            _ => None,
        })
        .expect("image paint node")
}

#[test]
fn fit_modes_map_a_2x1_source_into_the_32x32_content_box() {
    // contain: 32x16 centred vertically; cover: the centred 1x1 source crop fills it;
    // none/scale-down: the 2x1 source at native size, centred in 32x32.
    let cases = [
        (None, PaintRect::new(0, 8, 32, 16), PaintRect::new(0, 0, 2, 1)),
        (Some("contain"), PaintRect::new(0, 8, 32, 16), PaintRect::new(0, 0, 2, 1)),
        (Some("fill"), PaintRect::new(0, 0, 32, 32), PaintRect::new(0, 0, 2, 1)),
        (Some("cover"), PaintRect::new(0, 0, 32, 32), PaintRect::new(0, 0, 1, 1)),
        (Some("none"), PaintRect::new(15, 15, 2, 1), PaintRect::new(0, 0, 2, 1)),
        (Some("scale-down"), PaintRect::new(15, 15, 2, 1), PaintRect::new(0, 0, 2, 1)),
    ];
    for (fit, bounds, source) in cases {
        let mut engine = scene(&png(), fit, Some("two pixels"), None);
        let frame = kitty(&mut engine, RasterPromotionProfile::conservative());
        assert_eq!(image_geometry(&frame), (bounds, Some(source)), "fit {fit:?}");
    }
}

#[test]
fn pixelated_rendering_keeps_the_source_colours_where_smooth_scaling_blends_the_seam() {
    // The 2x1 source fills 32x32, so the red/blue seam sits at x = 16.
    let seam = |rendering: Option<&str>| {
        let mut engine = scene(&png(), Some("fill"), Some("two pixels"), None);
        if let Some(rendering) = rendering {
            apply(
                &mut engine,
                vec![property(2, "image.rendering", PropertyValue::Text(text(rendering)))],
                2,
            );
        }
        let frame = kitty(&mut engine, RasterPromotionProfile::conservative());
        let resource = frame.graphics().resources().first().expect("resource");
        (14..18).map(|x| resource.rgba()[(8 * 32 + x) * 4..][..4].to_vec()).collect::<Vec<_>>()
    };
    let hard = seam(Some("pixelated"));
    assert!(hard.iter().all(|pixel| *pixel == RED || *pixel == BLUE), "{hard:?}");
    assert_eq!((hard[1].as_slice(), hard[2].as_slice()), (&RED[..], &BLUE[..]));
    let smooth = seam(None);
    assert!(smooth.iter().any(|pixel| *pixel != RED && *pixel != BLUE), "{smooth:?}");
}

#[test]
fn author_crop_selects_source_pixels_before_fit() {
    let mut engine = scene(&png(), Some("fill"), Some("blue half"), None);
    apply(
        &mut engine,
        vec![property(2, "image.crop", bytes(&[1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]))],
        2,
    );
    let frame = kitty(&mut engine, RasterPromotionProfile::conservative());
    assert_eq!(
        image_geometry(&frame),
        (PaintRect::new(0, 0, 32, 32), Some(PaintRect::new(1, 0, 1, 1)))
    );
}

#[test]
fn kitty_uploads_one_content_addressed_resource_with_the_source_pixels() {
    let mut engine = scene(&png(), Some("fill"), Some("two pixels"), None);
    let first = kitty(&mut engine, RasterPromotionProfile::conservative());
    assert_eq!(first.graphics().resources().len(), 1);
    let resource = first.graphics().resources().first().expect("resource");
    assert_eq!((resource.width(), resource.height()), (32, 32));
    let pixel = |x: usize, y: usize| {
        let offset = (y * 32 + x) * 4;
        resource.rgba()[offset..offset + 4].to_vec()
    };
    // Centers of the first and last cells on the first cell row (8x16 pixels each).
    assert_eq!(pixel(4, 8), RED);
    assert_eq!(pixel(28, 8), BLUE);
    assert!(plain(&first).trim().is_empty(), "the raster owns the cells: {:?}", plain(&first));

    let identity = resource.resource();
    let address = resource.rgba().as_ptr();
    for transaction in 2_i64..5 {
        // Unrelated churn must neither re-rasterize nor change the content address.
        apply(
            &mut engine,
            vec![property(2, "unrelated", PropertyValue::Integer(transaction))],
            transaction.unsigned_abs(),
        );
        let next = kitty(&mut engine, RasterPromotionProfile::conservative());
        let next_resource = next.graphics().resources().first().expect("resource");
        assert_eq!(next.graphics().resources().len(), 1);
        assert_eq!(next_resource.resource(), identity);
        assert_eq!(next_resource.rgba().as_ptr(), address);
    }
}

#[test]
fn stacked_images_merge_into_one_placement() {
    let mut engine = scene(&png(), Some("fill"), Some("a"), None);
    apply(
        &mut engine,
        vec![
            Mutation::CreateView { handle: handle(5), parent: handle(1) },
            property(5, "image.source", bytes(&png())),
            property(5, "image.fit", PropertyValue::Text(text("fill"))),
        ]
        .into_iter()
        .chain(size(5, 4, 2))
        .collect(),
        2,
    );
    let frame = kitty(&mut engine, RasterPromotionProfile::conservative());
    let [placement] = frame.graphics().placements() else { panic!("one placement") };
    assert_eq!(placement.destination(), PaintRect::new(0, 0, 32, 64));
    assert_eq!(frame.graphics().resources().len(), 1);
}

/// The background of one composed cell.
fn background(frame: &CommittedFrame, column: usize) -> AnsiColor {
    let cell = frame.screen().cell(0, column).expect("cell");
    AnsiStyleTable::new().get(cell.style()).background
}

#[test]
fn cell_route_paints_blocks_or_the_author_fallback_and_alt_without_colors() {
    let red = AnsiColor::TrueColor { red: 255, green: 0, blue: 0 };
    let blue = AnsiColor::TrueColor { red: 0, green: 0, blue: 255 };
    // Without graphics the picture is drawn in block cells: its red half, then its blue half.
    let mut engine = scene(&png(), Some("fill"), Some("Pic"), None);
    let frame = kitty(&mut engine, RasterPromotionProfile::unsupported());
    assert_eq!(frame.graphics().placements(), []);
    assert!(!plain(&frame).contains("Pic"), "{:?}", plain(&frame));
    assert_eq!([background(&frame, 0), background(&frame, 3)], [red, blue]);
    // The author's fallback takes the box instead.
    let mut engine = scene(&png(), Some("fill"), Some("Pic"), Some("FB"));
    let text = plain(&kitty(&mut engine, RasterPromotionProfile::unsupported()));
    assert!(text.contains("FB") && !text.contains("Pic"), "{text:?}");
    // Blocks need colors: without them the replacement text says more.
    let mut engine = scene(&png(), None, Some("Pic"), None);
    engine.layout(LayoutViewport { columns: 8, rows: 4 }).expect("layout");
    let options = FramePipelineOptions::new(8).with_ansi(AnsiEncodeOptions {
        capabilities: AnsiCapabilities {
            color_depth: AnsiColorDepth::Monochrome,
            ..AnsiCapabilities::supported()
        },
        ..AnsiEncodeOptions::default()
    });
    let frame = engine.commit_frame_with_options(options).expect("cells");
    assert!(plain(&frame).contains("Pic"), "{:?}", plain(&frame));
}

#[test]
fn corrupt_sources_degrade_to_alt_or_fallback_without_panicking() {
    let mut truncated = png();
    truncated.truncate(20);
    for source in [vec![1, 2, 3], truncated, Vec::new()] {
        let mut engine = scene(&source, Some("fill"), Some("Bad"), None);
        let frame = kitty(&mut engine, RasterPromotionProfile::conservative());
        assert_eq!(frame.graphics().resources(), []);
        assert!(plain(&frame).contains("Bad"));

        let mut engine = scene(&source, Some("fill"), Some("Bad"), Some("FB"));
        let frame = kitty(&mut engine, RasterPromotionProfile::conservative());
        assert_eq!(frame.graphics().resources(), []);
        assert!(plain(&frame).contains("FB") && !plain(&frame).contains("Bad"));
    }
}

#[test]
fn diagnostics_flag_only_undecodable_image_sources() {
    let codes = |source: &[u8]| {
        let engine = scene(source, None, None, None);
        engine.rich_media_diagnostics().iter().map(|d| d.code).collect::<Vec<_>>()
    };
    let mut truncated = png();
    truncated.truncate(20);
    assert_eq!(codes(&png()).len(), 0);
    for source in [vec![1, 2, 3], truncated, Vec::new()] {
        assert_eq!(codes(&source), ["SYTUI_IMAGE_DECODE_FAILED"]);
    }
}
