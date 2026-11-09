#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Linear gradient direction, rendered through the retained graphics path.
//!
//! Expected channels follow the CSS gradient line: it runs through the box
//! center, and its length makes the 0% and 100% lines touch the far corners.
//! A pixel's value is its center's projection onto that line, so a black to
//! white gradient has channel `255 * t`. Endpoints snap to device pixels.

use sytui_engine::{
    Engine, FramePipelineOptions, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, StyleGradientStop, StyleGradientValue,
    StylePaintColor, TransactionId,
};

const CELL: (u32, u32) = (8, 16);

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn style(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle {
        handle,
        name: BoundedText::try_from_str(name, MAX_TEXT_BYTES).expect("name"),
        value,
    }
}

fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text"))
}

fn grey(level: u8) -> StylePaintColor {
    StylePaintColor::Rgba { red: level, green: level, blue: level, alpha: 255 }
}

/// RGBA of one surface of `columns` x 1 cells painted black to white along
/// `direction`.
fn render(columns: u16, direction: Option<&str>) -> (u32, Vec<u8>) {
    try_render(columns, direction.map(|value| ("gradientDirection", value)))
        .expect("graphics frame")
}

fn try_render(
    columns: u16,
    geometry: Option<(&str, &str)>,
) -> Result<(u32, Vec<u8>), sytui_engine::FramePipelineError> {
    let root = handle(1);
    let panel = handle(2);
    let gradient = StyleGradientValue::new(vec![
        StyleGradientStop::new(0, grey(0)).expect("stop"),
        StyleGradientStop::new(10_000, grey(255)).expect("stop"),
    ])
    .expect("gradient");
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: panel, parent: root },
        style(root, "width", PropertyValue::Integer(i64::from(columns))),
        style(root, "height", PropertyValue::Integer(1)),
        style(panel, "width", PropertyValue::Integer(i64::from(columns))),
        style(panel, "height", PropertyValue::Integer(1)),
        style(panel, "gradient", PropertyValue::Gradient(Some(gradient))),
    ];
    if let Some((key, value)) = geometry {
        mutations.push(style(panel, key, text(value)));
    }
    mutations.push(Mutation::Append { parent: root, child: panel });
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");

    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout =
        engine.layout(LayoutViewport { columns: u32::from(columns), rows: 1 }).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(CELL.0, CELL.1).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(u32::from(columns) * CELL.0, CELL.1).expect("window"),
            generation.clone(),
        ),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    let frame =
        engine.commit_frame_with_pixel_geometry(FramePipelineOptions::new(columns), geometry)?;
    let resource = frame.graphics().resources().first().expect("gradient resource");
    Ok((resource.width(), resource.rgba().to_vec()))
}

fn channel(surface: &(u32, Vec<u8>), x: u32, y: u32) -> u8 {
    let (width, rgba) = surface;
    let index = usize::try_from((y * width + x) * 4).expect("index");
    assert_eq!(rgba[index + 3], 255, "opaque at ({x}, {y})");
    assert_eq!(rgba[index], rgba[index + 1], "grey at ({x}, {y})");
    rgba[index]
}

fn assert_near(actual: u8, expected: u8, label: &str) {
    assert!(actual.abs_diff(expected) <= 1, "{label}: {actual} != {expected}±1");
}

#[test]
fn sides_and_corners_follow_the_css_gradient_line_on_a_square() {
    // 16x16 box; pixel (3, 7) has center (3.5, 7.5).
    for (direction, expected) in [
        ("to right", 56),        // t = 3.5 / 16
        ("90deg", 56),           // the same line as `to right`
        ("to left", 199),        // t = 12.5 / 16
        ("to bottom", 120),      // t = 7.5 / 16
        ("to top", 135),         // t = 8.5 / 16
        ("to bottom right", 88), // t = (3.5 + 7.5) / 32
        ("to top left", 167),    // t = (12.5 + 8.5) / 32
        ("to top right", 96),    // t = (3.5 + 8.5) / 32
        ("to bottom left", 159), // t = (12.5 + 7.5) / 32
        ("-90deg", 199),         // normalized to 270deg, `to left`
    ] {
        let surface = render(2, Some(direction));
        assert_near(channel(&surface, 3, 7), expected, direction);
    }
}

#[test]
fn a_side_direction_is_constant_across_the_other_axis() {
    let right = render(2, Some("to right"));
    let bottom = render(2, Some("to bottom"));
    for other in [0, 5, 15] {
        assert_eq!(channel(&right, 9, other), channel(&right, 9, 0));
        assert_eq!(channel(&bottom, other, 9), channel(&bottom, 0, 9));
    }
}

#[test]
fn a_corner_direction_differs_from_its_angle_on_a_wide_box() {
    // 32x16 box, pixel (24, 8). `45deg` runs from (4, 20) to (28, -4):
    // t = 768 / 1152. `to top right` is perpendicular to the top-left to
    // bottom-right diagonal: its line snaps to (10, 21) to (22, -5), giving
    // t = 499 / 820 (CSS without snapping gives 0.616).
    let angle = render(4, Some("45deg"));
    let corner = render(4, Some("to top right"));
    assert_near(channel(&angle, 24, 8), 170, "45deg");
    assert_near(channel(&corner, 24, 8), 155, "to top right");
}

#[test]
fn an_invalid_direction_is_rejected() {
    for direction in ["to middle", "to top bottom", "sideways", "12.5deg"] {
        let error = try_render(2, Some(("gradientDirection", direction))).expect_err(direction);
        assert!(error.to_string().contains("gradientDirection"), "{direction}: {error}");
    }
}

fn radial(columns: u16) -> (u32, Vec<u8>) {
    try_render(columns, Some(("gradientShape", "radial"))).expect("radial frame")
}

#[test]
fn a_radial_gradient_is_a_centered_farthest_corner_ellipse() {
    // t = |(p - c) / r| with radii (width, height) / sqrt 2: on a 16x16 box
    // r = 11.31 on both axes.
    let square = radial(2);
    for (x, y) in [(7, 7), (8, 7), (7, 8), (8, 8)] {
        assert_near(channel(&square, x, y), 16, "center"); // t = 0.0625
    }
    assert_near(channel(&square, 3, 3), 143, "(3, 3)"); // t = 0.5625
    assert_near(channel(&square, 0, 0), 239, "corner"); // t = 0.9375
    assert_eq!(channel(&square, 3, 3), channel(&square, 12, 12), "point symmetry");
    assert_eq!(channel(&square, 3, 12), channel(&square, 12, 3), "mirror symmetry");
    // On 32x16 the ellipse is twice as wide; a circle would give 0.665 at
    // (15, 0) too, so check a point off both axes: (4, 8) has
    // t = 11.5 / 22.63 = 0.508 on the ellipse and 1.0 on a circle.
    let wide = radial(4);
    assert_near(channel(&wide, 15, 0), 169, "(15, 0)"); // t = 0.6633
    assert_near(channel(&wide, 4, 8), 130, "(4, 8)");
}

#[test]
fn an_unknown_gradient_shape_is_rejected() {
    let error = try_render(2, Some(("gradientShape", "spiral"))).expect_err("spiral");
    assert!(error.to_string().contains("gradientShape"), "{error}");
}
