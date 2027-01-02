#![expect(clippy::expect_used, reason = "Contract fixtures fail immediately on invalid setup.")]

mod handle_fixture;
use handle_fixture::handle;
use sytui_engine::{
    AnsiCapabilities, AnsiColor, AnsiColorDepth, AnsiEncodeOptions, AnsiStyleTable, CommittedFrame,
    Engine, FramePipelineOptions, GraphicsBudget, LayoutViewport, PaintColor, PaintRect, Path,
    PathCommand as C, PathFill, PathFillRule, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness, RasterPromotionProfile,
};
use sytui_protocol::{
    BoundedBytes, BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch,
    PropertyValue, TransactionId,
};

const VIEWPORT: LayoutViewport = LayoutViewport { columns: 8, rows: 4 };
/// Node ids: root, container, rich content, fallback container, fallback text.
const ROOT: u64 = 1;
const BOX: u64 = 2;
const RICH: u64 = 3;
const FALLBACK: u64 = 4;
const FALLBACK_TEXT: u64 = 5;

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}
fn property(id: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetProperty { handle: handle(id), name: text(name), value }
}
fn label(id: u64, name: &str, value: &str) -> Mutation {
    property(id, name, PropertyValue::Text(text(value)))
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

/// A red square covering the middle of a 32x32 px box (fixed point is 1/256 px).
fn canvas_payload() -> Vec<u8> {
    let mut square = Path::new(
        PaintRect::new(0, 0, 1, 1),
        vec![
            C::MoveTo(2048, 2048),
            C::LineTo(6144, 2048),
            C::LineTo(6144, 6144),
            C::LineTo(2048, 6144),
            C::Close,
        ],
    );
    square.fill = Some(PathFill { color: PaintColor::rgb(255, 0, 0), rule: PathFillRule::NonZero });
    sytui_engine::canvas_path::encode(&[square]).expect("encode")
}

#[derive(Clone, Copy, Debug)]
enum Rich {
    Image,
    Canvas,
    Icon,
}

impl Rich {
    const ALL: [Self; 3] = [Self::Image, Self::Canvas, Self::Icon];

    /// Properties of the rich node plus the text its cell route paints.
    fn properties(self, id: u64) -> (Vec<Mutation>, &'static str) {
        match self {
            Self::Image => (
                vec![
                    property(id, "image.source", bytes(&png())),
                    property(id, "image.fit", PropertyValue::Text(text("fill"))),
                    label(id, "image.alt", "ALT"),
                ],
                "ALT",
            ),
            Self::Canvas => (
                vec![
                    property(id, "canvas.paths", bytes(&canvas_payload())),
                    label(id, "canvas.alt", "SUMMARY"),
                ],
                "SUMMARY",
            ),
            Self::Icon => (
                vec![
                    label(id, "icon.name", "check"),
                    label(id, "icon.label", "LABEL"),
                    Mutation::SetStyle {
                        handle: handle(id),
                        name: text("foreground"),
                        value: PropertyValue::Text(text("truecolor:ff0000")),
                    },
                ],
                "√",
            ),
        }
    }
}

/// Where the rich properties live relative to the `cellFallback` container.
#[derive(Clone, Copy)]
enum Owner {
    /// The element that carries the fallback container is the rich element.
    Itself,
    /// The rich element is a sibling child of the fallback container's parent.
    Child,
}

fn apply(engine: &mut Engine, mut mutations: Vec<Mutation>) {
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("batch applies");
}

/// An 8x4 scene whose 4x2 box is 32x32 px with 8x16 px cells.
fn scene(
    rich: Rich,
    owner: Owner,
    fallback: bool,
    box_style: Vec<Mutation>,
) -> (Engine, &'static str) {
    let rich_id = match owner {
        Owner::Itself => BOX,
        Owner::Child => RICH,
    };
    let (properties, summary) = rich.properties(rich_id);
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(ROOT) },
        Mutation::CreateView { handle: handle(BOX), parent: handle(ROOT) },
    ];
    mutations.extend(size(ROOT, 8, 4));
    mutations.extend(size(BOX, 4, 2));
    mutations.extend(box_style);
    if matches!(owner, Owner::Child) {
        mutations.push(Mutation::CreateView { handle: handle(RICH), parent: handle(BOX) });
        mutations.extend(size(RICH, 4, 2));
    }
    mutations.extend(properties);
    if fallback {
        mutations.extend([
            Mutation::CreateView { handle: handle(FALLBACK), parent: handle(BOX) },
            Mutation::CreateText {
                handle: handle(FALLBACK_TEXT),
                parent: handle(FALLBACK),
                text: text("FB"),
            },
            property(FALLBACK, "cellFallback", PropertyValue::Bool(true)),
        ]);
    }
    let mut engine = Engine::new();
    apply(&mut engine, mutations);
    (engine, summary)
}

fn kitty_with(
    engine: &mut Engine,
    profile: RasterPromotionProfile,
    budget: GraphicsBudget,
) -> CommittedFrame {
    let layout = engine.layout(VIEWPORT).expect("layout");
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
        .commit_frame_with_pixel_geometry_profile_and_budget(
            FramePipelineOptions::new(8),
            geometry,
            profile,
            budget,
        )
        .expect("kitty frame")
}
fn kitty(engine: &mut Engine) -> CommittedFrame {
    kitty_with(engine, RasterPromotionProfile::conservative(), GraphicsBudget::default())
}
fn cells(engine: &mut Engine) -> CommittedFrame {
    engine.layout(VIEWPORT).expect("layout");
    engine.commit_frame_with_options(FramePipelineOptions::new(8)).expect("cells")
}

/// The background of one composed cell.
fn background(frame: &CommittedFrame, row: usize, column: usize) -> AnsiColor {
    let cell = frame.screen().cell(row, column).expect("cell");
    AnsiStyleTable::new().get(cell.style()).background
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

/// RGBA of the frame's graphics at a device pixel, or `None` where no resource
/// covers it. Resources are placed 1:1 with their destination in these scenes.
fn sample(frame: &CommittedFrame, x: i32, y: i32) -> Option<[u8; 4]> {
    let graphics = frame.graphics();
    graphics.placements().iter().rev().find_map(|placement| {
        let at = placement.destination();
        let resource =
            graphics.resources().iter().find(|r| r.resource() == placement.resource())?;
        let (dx, dy) = (x - at.x, y - at.y);
        let inside = dx >= 0 && dy >= 0 && dx < i32::try_from(resource.width()).ok()?;
        let inside = inside && dy < i32::try_from(resource.height()).ok()?;
        let offset = (usize::try_from(dy).ok()? * usize::try_from(resource.width()).ok()?
            + usize::try_from(dx).ok()?)
            * 4;
        inside.then(|| resource.rgba()[offset..offset + 4].try_into().ok()).flatten()
    })
}

#[test]
fn child_rich_content_owns_the_raster_and_hides_the_fallback() {
    for rich in Rich::ALL {
        let (mut engine, summary) = scene(rich, Owner::Child, true, vec![]);
        let frame = kitty(&mut engine);
        assert!(!frame.graphics().placements().is_empty(), "{rich:?} is promoted");
        let output = plain(&frame);
        assert!(!output.contains("FB"), "{rich:?} fallback shown under raster: {output:?}");
        assert!(!output.contains(summary), "{rich:?} summary shown under raster: {output:?}");
    }
}

#[test]
fn refused_graphics_show_the_fallback_and_never_the_rich_content() {
    let refused = |engine: &mut Engine, route: &str| match route {
        "cell-only" => cells(engine),
        "unsupported" => {
            kitty_with(engine, RasterPromotionProfile::unsupported(), GraphicsBudget::default())
        }
        _ => kitty_with(
            engine,
            RasterPromotionProfile::conservative(),
            GraphicsBudget { max_pixels: 16, ..GraphicsBudget::default() },
        ),
    };
    for rich in Rich::ALL {
        for owner in [Owner::Itself, Owner::Child] {
            for route in ["cell-only", "unsupported", "budget"] {
                let (mut engine, summary) = scene(rich, owner, true, vec![]);
                let frame = refused(&mut engine, route);
                assert!(frame.graphics().placements().is_empty(), "{rich:?} {route}");
                let output = plain(&frame);
                assert!(output.contains("FB"), "{rich:?} {route}: {output:?}");
                assert!(!output.contains(summary), "{rich:?} {route}: {output:?}");
            }
        }
    }
}

#[test]
fn image_in_group_opacity_composites_once_on_the_kitty_route() {
    let opacity = vec![Mutation::SetStyle {
        handle: handle(BOX),
        name: text("opacity"),
        value: PropertyValue::Integer(128),
    }];
    let (mut engine, _) = scene(Rich::Image, Owner::Child, false, opacity.clone());
    let frame = kitty(&mut engine);
    // Opaque red at group opacity 128: straight-alpha RGBA is (255, 0, 0, 128).
    // Compositing the group twice would halve the alpha again (about 64).
    assert_eq!(sample(&frame, 4, 8), Some([255, 0, 0, 128]));
    assert_eq!(sample(&frame, 28, 8), Some([0, 0, 255, 128]));
    assert!(!plain(&frame).contains("ALT"), "{:?}", plain(&frame));

    // Without graphics the same scene is block cells faded once toward the backdrop; ANSI
    // cells need an opaque backdrop to represent the group at all.
    let mut backdrop = opacity;
    backdrop.push(Mutation::SetStyle {
        handle: handle(ROOT),
        name: text("background"),
        value: PropertyValue::Text(text("truecolor:000000")),
    });
    let (mut engine, _) = scene(Rich::Image, Owner::Child, false, backdrop);
    let frame = cells(&mut engine);
    assert!(!plain(&frame).contains("ALT"), "{:?}", plain(&frame));
    assert_eq!(background(&frame, 0, 0), AnsiColor::TrueColor { red: 128, green: 0, blue: 0 });
    assert_eq!(background(&frame, 0, 3), AnsiColor::TrueColor { red: 0, green: 0, blue: 128 });
}

#[test]
fn icon_and_canvas_pixels_stay_inside_their_shape_and_cells_stand_in_without_graphics() {
    // Inside the red square and outside it, in the 32x32 canvas box.
    let (mut engine, _) = scene(Rich::Canvas, Owner::Itself, false, vec![]);
    let frame = kitty(&mut engine);
    assert_eq!(sample(&frame, 16, 16), Some([255, 0, 0, 255]));
    assert!(sample(&frame, 2, 2).is_none_or(|pixel| pixel[3] == 0));
    assert!(!plain(&frame).contains("SUMMARY"));

    // The check icon's first stroke runs from grid (4, 12) to (9, 17); the box
    // is 32 px for a 24-unit grid, so its midpoint (6.5, 14.5) lands near (9, 19).
    let (mut engine, _) = scene(Rich::Icon, Owner::Itself, false, vec![]);
    let frame = kitty(&mut engine);
    assert!(sample(&frame, 9, 19).is_some_and(|pixel| pixel[3] == 255));
    assert!(sample(&frame, 29, 29).is_none_or(|pixel| pixel[3] == 0));
    assert!(!plain(&frame).contains('√'));

    // Without graphics the canvas is block cells, inked inside the square only, and the icon
    // its character.
    let (mut engine, _) = scene(Rich::Canvas, Owner::Itself, false, vec![]);
    let frame = cells(&mut engine);
    assert!(!plain(&frame).contains("SUMMARY"), "{:?}", plain(&frame));
    let glyph = |row, column| frame.screen().text_at(row, column).unwrap_or(" ");
    // The square is the middle 16x16 of 32x32 px: the lower half of the upper cells it
    // reaches, the upper half of the lower ones.
    assert_eq!([glyph(0, 1), glyph(0, 2), glyph(1, 1), glyph(1, 2)], ["▄", "▄", "▀", "▀"]);
    assert_eq!([glyph(0, 0), glyph(0, 3), glyph(1, 0), glyph(1, 3)], [" "; 4]);
    let (mut engine, _) = scene(Rich::Icon, Owner::Itself, false, vec![]);
    assert!(plain(&cells(&mut engine)).contains('√'));
    // Blocks need colors: without them the canvas shows its summary.
    let (mut engine, _) = scene(Rich::Canvas, Owner::Itself, false, vec![]);
    engine.layout(VIEWPORT).expect("layout");
    let options = FramePipelineOptions::new(8).with_ansi(AnsiEncodeOptions {
        capabilities: AnsiCapabilities {
            color_depth: AnsiColorDepth::Monochrome,
            ..AnsiCapabilities::supported()
        },
        ..AnsiEncodeOptions::default()
    });
    let frame = engine.commit_frame_with_options(options).expect("cells");
    assert!(plain(&frame).contains("SUMMARY"), "{:?}", plain(&frame));
}

#[test]
fn layout_is_identical_between_the_cell_route_and_the_kitty_route() {
    let geometry = |engine: &mut Engine| {
        engine
            .layout(VIEWPORT)
            .expect("layout")
            .placements
            .all()
            .iter()
            .map(|p| (p.id, p.rect, p.content_rect, p.clipped_rect, p.scroll_extent))
            .collect::<Vec<_>>()
    };
    for rich in Rich::ALL {
        for owner in [Owner::Itself, Owner::Child] {
            let (mut cell_engine, _) = scene(rich, owner, true, vec![]);
            let _ = cells(&mut cell_engine);
            let (mut kitty_engine, _) = scene(rich, owner, true, vec![]);
            assert_ne!(kitty(&mut kitty_engine).graphics().placements(), []);
            let expected = geometry(&mut cell_engine);
            assert!(expected.iter().any(|entry| entry.0 == BOX));
            assert_eq!(geometry(&mut kitty_engine), expected, "{rich:?}");
        }
    }
}

#[test]
fn cell_route_paints_only_the_fallback_under_an_owning_parent_at_any_depth() {
    // ROOT -> A [AA, group[DEEP], fallback[FB], ZZ] and B [BB]: A owns a fallback, B does not.
    let (a, group, deep, fallback, fallback_text, b) = (10, 11, 12, 13, 14, 15);
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(ROOT) },
        Mutation::CreateView { handle: handle(a), parent: handle(ROOT) },
        Mutation::CreateText { handle: handle(20), parent: handle(a), text: text("AA") },
        Mutation::CreateView { handle: handle(group), parent: handle(a) },
        Mutation::CreateText { handle: handle(deep), parent: handle(group), text: text("DEEP") },
        Mutation::CreateView { handle: handle(fallback), parent: handle(a) },
        Mutation::CreateText {
            handle: handle(fallback_text),
            parent: handle(fallback),
            text: text("FB"),
        },
        property(fallback, "cellFallback", PropertyValue::Bool(true)),
        Mutation::CreateText { handle: handle(21), parent: handle(a), text: text("ZZ") },
        Mutation::CreateView { handle: handle(b), parent: handle(ROOT) },
        Mutation::CreateText { handle: handle(22), parent: handle(b), text: text("BB") },
    ];
    mutations.extend(size(ROOT, 12, 8));
    let mut engine = Engine::new();
    apply(&mut engine, mutations);
    engine.layout(LayoutViewport { columns: 12, rows: 8 }).expect("layout");
    let frame = engine.commit_frame_with_options(FramePipelineOptions::new(12)).expect("cells");
    let output = plain(&frame);
    assert!(output.contains("FB"), "the fallback paints: {output:?}");
    assert!(output.contains("BB"), "a parent without a fallback paints normally: {output:?}");
    for replaced in ["AA", "DEEP", "ZZ"] {
        assert!(!output.contains(replaced), "{replaced} is replaced by the fallback: {output:?}");
    }
}
