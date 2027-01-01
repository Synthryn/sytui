#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

mod style_fixture;
use style_fixture::style;
mod handle_fixture;
use handle_fixture::handle;
use sytui_engine::{
    CornerRadii, Engine, FramePipelineOptions, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    StyleGradientStop, StyleGradientValue, StylePaintColor, StyleShadowValue, TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 4;
const ROWS: u16 = 2;

fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text"))
}

/// RGBA of one white 32x32-pixel box with the given radius keys, as the terminal shows it.
fn render(radii: &[(&str, i64)]) -> (u32, Vec<u8>) {
    let styles: Vec<_> =
        radii.iter().map(|&(key, radius)| (key, PropertyValue::Integer(radius))).collect();
    render_box(ROWS, &styles)
}

/// RGBA of one white box 32 pixels wide and `rows` cells tall with `styles`.
fn render_box(rows: u16, styles: &[(&str, PropertyValue)]) -> (u32, Vec<u8>) {
    pixels(box_on(COLUMNS, rows, styles), CELL, COLUMNS, rows)
}

/// One white box over a screen of `columns` by `rows`, with `styles`.
fn box_on(columns: u16, rows: u16, styles: &[(&str, PropertyValue)]) -> Engine {
    let root = handle(1);
    let panel = handle(2);
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: panel, parent: root },
        style(root, "width", PropertyValue::Integer(i64::from(columns))),
        style(root, "height", PropertyValue::Integer(i64::from(rows))),
        style(panel, "width", PropertyValue::Integer(i64::from(columns))),
        style(panel, "height", PropertyValue::Integer(i64::from(rows))),
        style(panel, "background", text("white")),
    ];
    for (key, value) in styles {
        mutations.push(style(panel, key, value.clone()));
    }
    mutations.push(Mutation::Append { parent: root, child: panel });
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");

    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine
}

/// What a terminal with cells of `cell` pixels shows, as RGBA.
fn pixels(mut engine: Engine, cell: (u32, u32), columns: u16, rows: u16) -> (u32, Vec<u8>) {
    let layout = engine
        .layout(LayoutViewport { columns: u32::from(columns), rows: u32::from(rows) })
        .expect("layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(cell.0, cell.1).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(u32::from(columns) * cell.0, u32::from(rows) * cell.1)
                .expect("window"),
            generation.clone(),
        ),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    let frame = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(columns), geometry)
        .expect("graphics frame");
    // Each surface replaces what the cells it covers show: the box's white, or nothing.
    let (width, height) = (u32::from(columns) * cell.0, u32::from(rows) * cell.1);
    let table = sytui_engine::AnsiStyleTable::new();
    let mut rgba: Vec<u8> = (0..height)
        .flat_map(|y| (0..width).map(move |x| (x, y)))
        .flat_map(|(x, y)| {
            let (row, column) = (y / cell.1, x / cell.0);
            let shown = frame
                .screen()
                .cell(usize::try_from(row).expect("row"), usize::try_from(column).expect("column"))
                .expect("cell");
            let filled = table.get(shown.style()).background != sytui_engine::AnsiColor::Default;
            [if filled { u8::MAX } else { 0 }; 4]
        })
        .collect();
    let graphics = frame.graphics();
    for placement in graphics.placements() {
        let resource = graphics
            .resources()
            .iter()
            .find(|resource| resource.resource() == placement.resource())
            .expect("placed resource");
        let destination = placement.destination();
        let (left, top) = (
            u32::try_from(destination.x).expect("left"),
            u32::try_from(destination.y).expect("top"),
        );
        for row in 0..resource.height() {
            let source = usize::try_from(row * resource.width() * 4).expect("source");
            let target = usize::try_from(((top + row) * width + left) * 4).expect("target");
            let length = usize::try_from(resource.width() * 4).expect("row bytes");
            rgba[target..target + length]
                .copy_from_slice(&resource.rgba()[source..source + length]);
        }
    }
    (width, rgba)
}

fn alpha(surface: &(u32, Vec<u8>), x: u32, y: u32) -> u8 {
    let (width, rgba) = surface;
    rgba[usize::try_from((y * width + x) * 4 + 3).expect("index")]
}

/// Corner pixels clockwise from the top-left of the 32x32 box.
fn corner_alphas(surface: &(u32, Vec<u8>)) -> [u8; 4] {
    [alpha(surface, 0, 0), alpha(surface, 31, 0), alpha(surface, 31, 31), alpha(surface, 0, 31)]
}

#[test]
fn a_corner_override_squares_or_rounds_only_its_own_corner() {
    assert_eq!(corner_alphas(&render(&[("radius", 8)])), [0; 4], "shared radius");
    assert_eq!(
        corner_alphas(&render(&[("radius", 8), ("radiusTopLeft", 0)])),
        [255, 0, 0, 0],
        "rounded-lg rounded-tl-none"
    );
    assert_eq!(
        corner_alphas(&render(&[("radiusTopRight", 8), ("radiusBottomLeft", 8)])),
        [255, 0, 255, 0],
        "only the named corners round"
    );
    let center = render(&[("radius", 8), ("radiusBottomRight", 0)]);
    assert_eq!(alpha(&center, 16, 16), 255, "the body stays opaque");
}

#[test]
fn radii_that_overlap_on_a_side_shrink_proportionally_like_css() {
    // Top side: 30 + 10 > 20, so every radius scales by 20 / 40.
    let radii = CornerRadii::circles([30, 10, 6, 0]);
    assert_eq!(radii.fitted(20, 100), CornerRadii::circles([15, 5, 3, 0]));
    assert_eq!(CornerRadii::uniform(4).fitted(20, 100), CornerRadii::uniform(4), "fits as is");
}

fn pixel(surface: &(u32, Vec<u8>), x: u32, y: u32) -> [u8; 4] {
    let (width, rgba) = surface;
    let at = usize::try_from((y * width + x) * 4).expect("index");
    rgba[at..at + 4].try_into().expect("pixel")
}

#[test]
fn a_percentage_radius_is_elliptical_along_each_axis() {
    // 32x16 pixels at 50%: radii 16 across and 8 down, so the box is an ellipse.
    let ellipse = render_box(1, &[("radius", text("50%"))]);
    // ((16-4.5)/16)^2 + ((8-1.5)/8)^2 = 1.18: outside, where an 8 pixel circle would paint.
    assert_eq!(alpha(&ellipse, 4, 1), 0);
    // (7.5/16)^2 + (5.5/8)^2 = 0.69: inside.
    assert_eq!(alpha(&ellipse, 8, 2), 255);
}

#[test]
fn one_corner_may_be_larger_than_half_the_short_side() {
    // A 32 pixel quarter circle centred on the far corner; the other corners are square.
    let large = render(&[("radiusTopLeft", 32)]);
    // 24.5 pixels from the centre on both axes is 34.6 away: outside (a 16 pixel arc keeps it).
    assert_eq!(alpha(&large, 7, 7), 0);
    assert_eq!(alpha(&large, 12, 12), 255);
    assert_eq!(alpha(&large, 31, 0), 255);
}

#[test]
fn a_ring_with_a_transparent_side_keeps_both_edges_curved() {
    let red = [255, 0, 0, 255];
    let width = || text("sum(4,0,0,0,0,0)");
    let ring = render_box(
        ROWS,
        &[
            ("background", text("transparent")),
            ("radius", PropertyValue::Integer(16)),
            ("border", text("truecolor:ff0000")),
            ("border-top-color", text("transparent")),
            ("border-top-width", width()),
            ("border-right-width", width()),
            ("border-bottom-width", width()),
            ("border-left-width", width()),
        ],
    );
    assert_eq!(alpha(&ring, 16, 1), 0, "the top quarter is transparent");
    assert_eq!(pixel(&ring, 30, 16), red, "right");
    assert_eq!(pixel(&ring, 16, 30), red, "bottom");
    assert_eq!(pixel(&ring, 1, 16), red, "left");
    // The quarters meet on the diagonals.
    assert_eq!(alpha(&ring, 22, 3), 0, "top of the top-right diagonal");
    assert_eq!(pixel(&ring, 28, 9), red, "right of the top-right diagonal");
    // 12.7 pixels from the centre: in the 12 to 16 ring, inside a square inner edge's hole.
    assert_eq!(pixel(&ring, 7, 25), red, "the inner edge is curved");
    assert_eq!(alpha(&ring, 9, 22), 0, "inside the hole");
}

#[test]
fn a_clipped_background_stops_at_the_inner_edge_of_the_border() {
    let width = || text("sum(4,0,0,0,0,0)");
    let inside = render_box(
        ROWS,
        &[
            ("border", text("transparent")),
            ("border-top-width", width()),
            ("border-right-width", width()),
            ("border-bottom-width", width()),
            ("border-left-width", width()),
            ("background-clip", text("padding-box")),
        ],
    );
    assert_eq!([alpha(&inside, 3, 16), alpha(&inside, 4, 16)], [0, 255]);
    assert_eq!([alpha(&inside, 16, 3), alpha(&inside, 16, 4)], [0, 255]);
    assert_eq!([alpha(&inside, 27, 16), alpha(&inside, 28, 16)], [255, 0]);
}

#[test]
fn an_explicit_radial_size_ends_the_stops_at_that_radius() {
    let color = |red, blue| StylePaintColor::Rgba { red, green: 0, blue, alpha: 255 };
    let stops = [(0, color(255, 0)), (10_000, color(255, 0)), (10_000, color(0, 255))];
    let stops = stops
        .map(|(position, color)| StyleGradientStop::new(position, color).expect("stop"))
        .to_vec();
    let disc = render_box(
        ROWS,
        &[
            (
                "gradient",
                PropertyValue::Gradient(Some(StyleGradientValue::new(stops).expect("gradient"))),
            ),
            ("gradientShape", text("radial")),
            ("gradientRadius", text("8px 8px")),
        ],
    );
    // A circle of 8 pixels about (16, 16) is red; past it the box takes the last colour.
    assert_eq!(pixel(&disc, 16, 16), [255, 0, 0, 255]);
    assert_eq!(pixel(&disc, 22, 16), [255, 0, 0, 255]);
    assert_eq!(pixel(&disc, 26, 16), [0, 0, 255, 255]);
    assert_eq!(pixel(&disc, 16, 5), [0, 0, 255, 255]);
}

#[test]
fn a_radial_extent_ends_the_stops_at_the_sides_or_corners() {
    let color = |red, blue| StylePaintColor::Rgba { red, green: 0, blue, alpha: 255 };
    let stops = [(0, color(255, 0)), (10_000, color(255, 0)), (10_000, color(0, 255))];
    let stops = stops
        .map(|(position, color)| StyleGradientStop::new(position, color).expect("stop"))
        .to_vec();
    let gradient = PropertyValue::Gradient(Some(StyleGradientValue::new(stops).expect("gradient")));
    // The box is 32 by 16 pixels about (16, 8); red ends at the shape's edge.
    let (red, blue) = ([255, 0, 0, 255], [0, 0, 255, 255]);
    for (size, beside, corner) in [
        ("circle closest-side", blue, blue),
        ("circle farthest-side", red, blue),
        ("circle farthest-corner", red, red),
        ("ellipse closest-side", red, blue),
    ] {
        let surface = render_box(
            1,
            &[
                ("gradient", gradient.clone()),
                ("gradientShape", text("radial")),
                ("gradientRadius", text(size)),
            ],
        );
        assert_eq!(pixel(&surface, 16, 8), red, "{size}");
        assert_eq!(pixel(&surface, 26, 8), beside, "{size}");
        assert_eq!(pixel(&surface, 31, 15), corner, "{size}");
    }
}

#[test]
fn a_gradient_stop_at_a_length_falls_on_that_pixel() {
    let red = StylePaintColor::Rgba { red: 255, green: 0, blue: 0, alpha: 255 };
    let stops = [0, 10_000].map(|at| StyleGradientStop::new(at, red).expect("stop")).to_vec();
    let gradient = PropertyValue::Gradient(Some(StyleGradientValue::new(stops).expect("gradient")));
    let surface = render_box(
        ROWS,
        &[
            ("gradient", gradient),
            ("gradientLengths", text("once srgb shorter ff0000ff:0:10 0000ffff:0:10")),
            ("gradientDirection", text("90deg")),
        ],
    );
    assert_eq!(pixel(&surface, 8, 16), [255, 0, 0, 255]);
    assert_eq!(pixel(&surface, 11, 16), [0, 0, 255, 255]);
}

/// Which cells are blue at their middle where pixels draw the box, and where cells do, on a
/// terminal whose cells are 10 by 20 pixels. `halves`: a cell with a blue half block is one too.
fn blue_cells(styles: &[(&str, PropertyValue)], halves: bool) -> [Vec<(u16, u16)>; 2] {
    let (columns, rows, cell) = (12, 6, (10, 20));
    let surface = pixels(box_on(columns, rows, styles), cell, columns, rows);
    let mut engine = box_on(columns, rows, styles);
    engine.set_cell_pixel_metrics(Some(PixelDimensions::try_new(cell.0, cell.1).expect("cell")));
    engine
        .layout(LayoutViewport { columns: u32::from(columns), rows: u32::from(rows) })
        .expect("layout");
    let frame =
        engine.commit_frame_with_options(FramePipelineOptions::new(columns)).expect("cell frame");
    let table = sytui_engine::AnsiStyleTable::new();
    let blue = sytui_engine::AnsiColor::TrueColor { red: 0, green: 0, blue: 255 };
    let all = || (0..rows).flat_map(|row| (0..columns).map(move |column| (row, column)));
    let drawn = all().filter(|&(row, column)| {
        let (x, y) = (u32::from(column) * cell.0 + 5, u32::from(row) * cell.1 + 10);
        pixel(&surface, x, y) == [0, 0, 255, 255]
    });
    let shown = all().filter(|&(row, column)| {
        let shown = frame.screen().cell(usize::from(row), usize::from(column)).expect("cell");
        let style = table.get(shown.style());
        style.background == blue || halves && style.foreground == blue
    });
    [drawn.collect(), shown.collect()]
}

#[test]
fn a_radial_size_covers_the_same_cells_as_its_pixels() {
    let color = |red, blue| StylePaintColor::Rgba { red, green: 0, blue, alpha: 255 };
    let stops = [(0, color(255, 0)), (10_000, color(255, 0)), (10_000, color(0, 255))]
        .map(|(position, color)| StyleGradientStop::new(position, color).expect("stop"))
        .to_vec();
    let gradient = PropertyValue::Gradient(Some(StyleGradientValue::new(stops).expect("gradient")));
    let [drawn, shown] = blue_cells(
        &[
            ("gradient", gradient),
            ("gradientShape", text("radial")),
            ("gradientRadius", text("32px 32px")),
        ],
        false,
    );
    assert!(drawn.contains(&(3, 1)) && !drawn.contains(&(3, 2)), "{drawn:?}");
    assert_eq!(shown, drawn);
}

#[test]
fn a_shadow_covers_the_same_cells_as_its_pixels() {
    // Cells draw the rim of a shadow as half blocks.
    let blue = StylePaintColor::Rgba { red: 0, green: 0, blue: 255, alpha: 255 };
    let shadow = StyleShadowValue::new(30, 32, 0, 0, blue).expect("shadow");
    let [drawn, shown] = blue_cells(
        &[
            ("position", text("absolute")),
            ("top", PropertyValue::Integer(1)),
            ("left", PropertyValue::Integer(1)),
            ("width", PropertyValue::Integer(4)),
            ("height", PropertyValue::Integer(2)),
            ("shadow", PropertyValue::Shadow(Some(shadow))),
        ],
        true,
    );
    assert_eq!(drawn.first(), Some(&(3, 5)), "{drawn:?}");
    assert_eq!(shown, drawn);
}
