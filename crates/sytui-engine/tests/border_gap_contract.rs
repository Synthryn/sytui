#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Layout keeps a whole cell for a border that pixels draw as a thin line. A filled box that
//! reaches that cell is drawn up to the line, as CSS lays it out.

mod handle_fixture;
use handle_fixture::handle;
use sytui_engine::{
    AnsiColor, AnsiColorDepth, AnsiStyleTable, CommittedFrame, Engine, FramePipelineOptions,
    LayoutViewport, PixelDimensions, PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration,
    PixelGeometryWitness,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 12;
const ROWS: u16 = 8;
type Rgb = [u8; 3];
const PAGE: Rgb = [0x10, 0x10, 0x10];
const LINE: Rgb = [0xff, 0, 0];
const FILL: Rgb = [0, 0, 0xff];
const ROOT: u64 = 1;
/// A bordered box over the whole screen.
const FRAME: u64 = 2;
const CHILD: u64 = 3;
const RIGHT: u32 = 12 * CELL.0 - 1;
const BOTTOM: u32 = 8 * CELL.1 - 1;

fn bounded(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(bounded(value))
}

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: bounded(name), value }
}

fn cells(node: u64, name: &str, value: i64) -> Mutation {
    style(node, name, PropertyValue::Integer(value))
}

fn view(node: u64, parent: u64, (width, height): (i64, i64)) -> Vec<Mutation> {
    vec![
        Mutation::CreateView { handle: handle(node), parent: handle(parent) },
        cells(node, "width", width),
        cells(node, "height", height),
        Mutation::Append { parent: handle(parent), child: handle(node) },
    ]
}

/// A red border of one pixel, rounded by `radius`, around whatever `inside` adds to it.
fn framed(radius: i64, inside: impl IntoIterator<Item = Mutation>) -> CommittedFrame {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(ROOT) },
        cells(ROOT, "width", COLUMNS.into()),
        cells(ROOT, "height", ROWS.into()),
        style(ROOT, "background", text("truecolor:101010")),
    ];
    mutations.extend(view(FRAME, ROOT, (COLUMNS.into(), ROWS.into())));
    mutations.extend([
        style(FRAME, "direction", text("column")),
        style(FRAME, "border", text("truecolor:ff0000")),
        cells(FRAME, "borderWidth", 1),
        cells(FRAME, "radius", radius),
    ]);
    mutations.extend(inside);
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine
        .layout(LayoutViewport { columns: COLUMNS.into(), rows: ROWS.into() })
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
    let mut options = FramePipelineOptions::new(COLUMNS);
    options.ansi.capabilities.color_depth = AnsiColorDepth::TrueColor;
    engine.commit_frame_with_pixel_geometry(options, geometry).expect("graphics frame")
}

fn filled(node: u64, parent: u64, size: (i64, i64)) -> Vec<Mutation> {
    let mut mutations = view(node, parent, size);
    mutations.push(style(node, "background", text("truecolor:0000ff")));
    mutations
}

/// The colour the terminal shows at a device pixel: the cell with every image over it.
fn shown(frame: &CommittedFrame, x: u32, y: u32) -> Rgb {
    let cell = |at: u32, size: u32| usize::try_from(at / size).expect("cell");
    let style = frame.screen().cell(cell(y, CELL.1), cell(x, CELL.0)).expect("cell").style();
    let mut colour = match AnsiStyleTable::new().get(style).background {
        AnsiColor::TrueColor { red, green, blue } => [red, green, blue],
        _ => PAGE,
    };
    let mut placements = frame.graphics().placements().to_vec();
    placements.sort_by_key(|placement| placement.z_index());
    for placement in placements {
        let shows = placement.visible_destination().is_some_and(|rect| contains(rect, x, y));
        if !shows || !contains(placement.destination(), x, y) {
            continue;
        }
        let at = placement.destination();
        let resource = frame
            .graphics()
            .resources()
            .iter()
            .find(|resource| resource.resource() == placement.resource())
            .expect("resource");
        let offset =
            (y.wrapping_add_signed(-at.y) * resource.width() + x.wrapping_add_signed(-at.x)) * 4;
        let offset = usize::try_from(offset).expect("offset");
        let pixel = &resource.rgba()[offset..offset + 4];
        let alpha = u32::from(pixel[3]);
        for (channel, over) in colour.iter_mut().zip(pixel) {
            let mixed = (u32::from(*over) * alpha + u32::from(*channel) * (255 - alpha)) / 255;
            *channel = u8::try_from(mixed).expect("channel");
        }
    }
    colour
}

fn contains(rect: sytui_engine::PaintRect, x: u32, y: u32) -> bool {
    let (x, y) = (i64::from(x) - i64::from(rect.x), i64::from(y) - i64::from(rect.y));
    x >= 0 && y >= 0 && x < i64::from(rect.width) && y < i64::from(rect.height)
}

/// The pixels just inside the border line in the middle of its top, right, bottom and left.
const INSIDE: [(u32, u32); 4] = [(48, 1), (RIGHT - 1, 64), (48, BOTTOM - 1), (1, 64)];

#[test]
fn a_filled_child_meets_the_border_on_every_side() {
    for radius in [0, 8] {
        let frame = framed(radius, filled(CHILD, FRAME, (10, 6)));
        for (x, y) in [(48, 0), (RIGHT, 64), (48, BOTTOM), (0, 64)] {
            assert_eq!(shown(&frame, x, y), LINE, "radius {radius}: the line at {x},{y}");
        }
        for (x, y) in INSIDE.into_iter().chain([(48, 15), (7, 64), (48, 64)]) {
            assert_eq!(shown(&frame, x, y), FILL, "radius {radius}: the fill at {x},{y}");
        }
    }
}

#[test]
fn a_filled_child_follows_the_inner_curve_of_the_border() {
    // At 16 pixels the curve ends in the border's cell, at 24 it reaches into the child's own.
    for radius in [8, 16, 24] {
        let frame = framed(radius, filled(CHILD, FRAME, (10, 6)));
        for (x, y) in [(0, 0), (1, 1), (RIGHT - 1, 1), (1, BOTTOM - 1), (RIGHT - 1, BOTTOM - 1)] {
            assert_eq!(shown(&frame, x, y), PAGE, "radius {radius}: nothing at {x},{y}");
        }
        // The line at 45 degrees keeps its colour: the fill does not lie over it.
        let arc = f64::from(i32::try_from(radius).expect("radius")) * (1.0 - 0.5_f64.sqrt());
        #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "a few pixels")]
        let at = arc as u32;
        let [red, _, blue] = shown(&frame, at, at);
        assert!(red > blue, "radius {radius}: the line at {at},{at} is {red},{blue}");
        assert_eq!(shown(&frame, at + 3, at + 3), FILL, "radius {radius}: the fill in the corner");
    }
}

#[test]
fn the_first_and_the_last_child_share_the_gap() {
    let mut inside = filled(CHILD, FRAME, (10, 1));
    inside.extend(view(4, FRAME, (10, 4)));
    inside.extend(filled(5, FRAME, (10, 1)));
    let frame = framed(8, inside);
    let [top, right, bottom, left] = INSIDE;
    assert_eq!(shown(&frame, top.0, top.1), FILL);
    assert_eq!(shown(&frame, bottom.0, bottom.1), FILL);
    // The child between them has no fill.
    assert_eq!(shown(&frame, right.0, right.1), PAGE);
    assert_eq!(shown(&frame, left.0, left.1), PAGE);
    assert_eq!(shown(&frame, 1, 20), FILL, "the first child reaches the line at its side");
    assert_eq!(shown(&frame, 1, 40), PAGE, "and keeps its own lower edge");
}

#[test]
fn a_box_inside_a_box_that_meets_the_border_meets_it_too() {
    let mut inside = view(CHILD, FRAME, (10, 6));
    inside.extend(filled(4, CHILD, (10, 6)));
    let frame = framed(8, inside);
    for (x, y) in INSIDE {
        assert_eq!(shown(&frame, x, y), FILL, "{x},{y}");
    }
    assert_eq!(shown(&frame, 1, 1), PAGE);
}

#[test]
fn padding_and_small_boxes_keep_their_distance() {
    let mut padded = vec![cells(FRAME, "padding", 1)];
    padded.extend(filled(CHILD, FRAME, (8, 4)));
    // A badge in the corner spans neither side of the frame: it keeps its size.
    let badge = filled(CHILD, FRAME, (3, 1));
    // The highlight of a menu's first item is a shape of its own.
    let mut highlight = filled(CHILD, FRAME, (10, 1));
    highlight.push(cells(CHILD, "radius", 4));
    for (what, inside) in [("padding", padded), ("badge", badge), ("highlight", highlight)] {
        let frame = framed(8, inside);
        for (x, y) in INSIDE.into_iter().chain([(12, 8), (4, 24)]) {
            assert_eq!(shown(&frame, x, y), PAGE, "{what}: {x},{y}");
        }
    }
}

#[test]
fn a_scrolled_box_is_cut_at_the_border_line() {
    let mut inside = vec![style(FRAME, "overflow", text("hidden"))];
    inside.extend(filled(CHILD, FRAME, (10, 20)));
    inside.push(cells(CHILD, "flex-shrink", 0));
    let frame = framed(8, inside);
    for (x, y) in INSIDE {
        assert_eq!(shown(&frame, x, y), FILL, "{x},{y}");
    }
    assert_eq!(shown(&frame, 48, BOTTOM), LINE);
    assert_eq!(shown(&frame, 1, BOTTOM - 1), PAGE);
}

/// A checkbox in a table's header cell fills the box around it, which stands away from the sides.
#[test]
fn a_rounded_box_filling_a_wrapper_between_two_lines_keeps_its_size() {
    let mut inside = vec![style(FRAME, "direction", text("row"))];
    inside.extend(view(CHILD, FRAME, (3, 6)));
    inside.extend(view(4, FRAME, (2, 6)));
    inside.extend(filled(5, 4, (2, 6)));
    inside.push(cells(5, "radius", 4));
    let frame = framed(8, inside);
    // Column 4 to 5 are the box's: its fill in the middle, the page between it and the line.
    assert_eq!(shown(&frame, 40, 64), FILL);
    assert_eq!(shown(&frame, 40, 2), PAGE);
    assert_eq!(shown(&frame, 40, BOTTOM - 2), PAGE);
}

/// The box of a checkbox without a label fills the control around it, and the control the frame.
#[test]
fn a_rounded_box_in_a_wrapper_that_fills_the_frame_keeps_its_size() {
    let rounded = |parent| {
        let mut inside = filled(4, parent, (10, 6));
        inside.push(cells(4, "radius", 4));
        inside
    };
    let mut wrapped = view(CHILD, FRAME, (10, 6));
    wrapped.extend(rounded(CHILD));
    let (wrapped, direct) = (framed(8, wrapped), framed(8, rounded(FRAME)));
    assert_eq!([&wrapped, &direct].map(|frame| shown(frame, 48, 64)), [FILL; 2]);
    for (x, y) in INSIDE {
        assert_eq!(shown(&wrapped, x, y), PAGE, "in a wrapper: {x},{y}");
        assert_eq!(shown(&direct, x, y), FILL, "in the frame itself: {x},{y}");
    }
}

/// The cells keep the fill: only the strips between them and the line are pictures.
#[test]
fn the_gap_costs_only_its_own_pixels() {
    let around = framed(8, view(CHILD, FRAME, (10, 6)));
    let frame = framed(8, filled(CHILD, FRAME, (10, 6)));
    let pixels = |frame: &CommittedFrame| -> u32 {
        frame.graphics().resources().iter().map(|r| r.width() * r.height()).sum()
    };
    let whole = u32::from(COLUMNS) * CELL.0 * u32::from(ROWS) * CELL.1;
    assert!(pixels(&frame) - pixels(&around) < whole / 2, "{}", pixels(&frame));
}
