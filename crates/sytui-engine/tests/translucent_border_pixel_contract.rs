#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! A translucent border on the pixel route is one stroke inside the border box: nothing
//! shows outside the box, and the cells under the stroke draw no line glyphs of their own.

use sytui_engine::{
    Engine, FramePipelineOptions, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 6;
const ROWS: u16 = 6;
const BACKDROP: [u8; 3] = [0x20, 0x40, 0x60];
const BORDER: [u8; 3] = [0xff, 0x00, 0x00];

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn handle(id: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(id).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn style(id: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(id), name: text(name), value }
}

fn word(value: &str) -> PropertyValue {
    PropertyValue::Text(text(value))
}

fn size(id: u64, columns: i64, rows: i64) -> [Mutation; 2] {
    [
        style(id, "width", PropertyValue::Integer(columns)),
        style(id, "height", PropertyValue::Integer(rows)),
    ]
}

fn push_text(out: &mut Vec<u8>, value: &str) {
    out.extend(u32::try_from(value.len()).expect("length").to_le_bytes());
    out.extend(value.as_bytes());
}

/// An unconditional class record with the same declaration metadata as official utilities.
fn record(program_id: u32, candidate: &str, declarations: &[(&str, &str)]) -> Vec<u8> {
    let mut out = b"SYTP\0\0\x04\0".to_vec();
    out.extend(program_id.to_le_bytes());
    push_text(&mut out, "class");
    push_text(&mut out, candidate);
    out.extend(u32::try_from(declarations.len()).expect("count").to_le_bytes());
    for (rule_order, (property, value)) in (1_u32..).zip(declarations) {
        push_text(&mut out, property);
        push_text(&mut out, value);
        out.push(0);
        push_text(&mut out, "utilities");
        for part in [0_u32, 1, 0, rule_order] {
            out.extend(part.to_le_bytes());
        }
    }
    out.push(0); // `and` of no children: unconditional
    out.extend(0_u32.to_le_bytes());
    push_text(&mut out, "self");
    out.push(0); // empty filter
    out.extend(0_u32.to_le_bytes());
    out.extend(0_u32.to_le_bytes()); // no custom property defaults
    push_text(&mut out, "tailwindcss@4.3.5");
    push_text(&mut out, "");
    push_text(&mut out, "");
    out
}

fn engine_for(
    packets: Vec<Vec<u8>>,
    mut scene: Vec<Mutation>,
    attachments: &[(u64, &[u32])],
) -> Engine {
    let mut mutations = Vec::new();
    if !packets.is_empty() {
        mutations.push(Mutation::RegisterPrograms { packets });
    }
    mutations.append(&mut scene);
    for (node, programs) in attachments {
        mutations.push(Mutation::AttachPrograms {
            handle: handle(*node),
            program_ids: programs.to_vec(),
            theme_scope_id: 0,
        });
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("batch applies");
    engine
}

struct Scene {
    width: u32,
    rgba: Vec<u8>,
    glyph_cells: usize,
}

impl Scene {
    fn pixel(&self, x: u32, y: u32) -> [u8; 3] {
        let at = usize::try_from((y * self.width + x) * 4).expect("index");
        [self.rgba[at], self.rgba[at + 1], self.rgba[at + 2]]
    }
}

/// A padded card on a backdrop-coloured root, laid out in a `COLUMNS` x `ROWS` window.
fn card_scene() -> Vec<Mutation> {
    let mut scene = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::Append { parent: handle(1), child: handle(2) },
        style(1, "padding", PropertyValue::Integer(1)),
        style(1, "background", word("#204060")),
    ];
    scene.extend(size(1, i64::from(COLUMNS), i64::from(ROWS)));
    scene.extend(size(2, i64::from(COLUMNS) - 2, i64::from(ROWS) - 2));
    scene
}

/// The card with a direct `border-width` cell border in 50% red and an optional radius.
fn direct(border_width: i64, radius: i64) -> Scene {
    let mut scene = card_scene();
    scene.push(style(2, "borderWidth", PropertyValue::Integer(border_width)));
    scene.push(style(2, "border", word("#ff000080")));
    if radius != 0 {
        scene.push(style(2, "radius", PropertyValue::Integer(radius)));
    }
    compose(engine_for(vec![], scene, &[]))
}

/// The card carrying `border-2 border-primary/50 rounded-md` as class programs, the colour
/// as the `color-mix` declaration Tailwind's `@supports` branch selects.
fn programs() -> Scene {
    let packets = vec![
        record(101, "border-2", &[("border-style", "solid"), ("border-width", "2px")]),
        record(
            102,
            "border-primary/50",
            &[("border-color", "color-mix(in srgb, #ff0000 50%, transparent)")],
        ),
        record(103, "rounded-md", &[("border-radius", "0.375rem")]),
    ];
    compose(engine_for(packets, card_scene(), &[(2, &[101, 102, 103])]))
}

fn compose(mut engine: Engine) -> Scene {
    let layout = engine
        .layout(LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) })
        .expect("layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let (width, height) = (u32::from(COLUMNS) * CELL.0, u32::from(ROWS) * CELL.1);
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(CELL.0, CELL.1).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(width, height).expect("window"),
            generation.clone(),
        ),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    let frame = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(COLUMNS), geometry)
        .expect("graphics frame");

    let mut rgba = Vec::new();
    for _ in 0..width * height {
        rgba.extend([BACKDROP[0], BACKDROP[1], BACKDROP[2], 255]);
    }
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
            for column in 0..resource.width() {
                let source = usize::try_from((row * resource.width() + column) * 4).expect("src");
                let target =
                    usize::try_from(((top + row) * width + left + column) * 4).expect("dst");
                let alpha = u32::from(resource.rgba()[source + 3]);
                for channel in 0..3 {
                    let over = u32::from(resource.rgba()[source + channel]);
                    let under = u32::from(rgba[target + channel]);
                    // Straight-alpha source-over.
                    rgba[target + channel] =
                        u8::try_from((over * alpha + under * (255 - alpha) + 127) / 255)
                            .expect("channel");
                }
            }
        }
    }
    let screen = frame.screen();
    let glyph_cells = (0..usize::from(ROWS))
        .flat_map(|row| (0..usize::from(COLUMNS)).map(move |column| (row, column)))
        .filter(|(row, column)| screen.text_at(*row, *column).is_some_and(|t| t != " "))
        .count();
    Scene { width, rgba, glyph_cells }
}

fn half_red() -> [u8; 3] {
    [0, 1, 2].map(|c| {
        u8::try_from((u32::from(BORDER[c]) * 128 + u32::from(BACKDROP[c]) * 127 + 127) / 255)
            .expect("channel")
    })
}

fn near(actual: [u8; 3], expected: [u8; 3], context: &str) {
    for channel in 0..3 {
        assert!(
            actual[channel].abs_diff(expected[channel]) <= 2,
            "{context}: {actual:?} vs {expected:?}"
        );
    }
}

#[test]
fn a_one_pixel_translucent_border_paints_one_band_and_no_cell_glyphs() {
    let scene = direct(1, 0);
    // The card's border box is x 8..40, y 16..80.
    near(scene.pixel(7, 40), BACKDROP, "left of the box");
    near(scene.pixel(40, 40), BACKDROP, "right of the box");
    near(scene.pixel(20, 15), BACKDROP, "above the box");
    near(scene.pixel(20, 80), BACKDROP, "below the box");
    near(scene.pixel(8, 40), half_red(), "left band");
    near(scene.pixel(20, 16), half_red(), "top band");
    near(scene.pixel(20, 40), BACKDROP, "interior");
    assert_eq!(scene.glyph_cells, 0, "border line glyphs must not show through the stroke");
}

#[test]
fn a_two_pixel_rounded_translucent_border_stays_inside_the_box() {
    let scene = direct(2, 6);
    near(scene.pixel(7, 40), BACKDROP, "left of the box");
    near(scene.pixel(40, 40), BACKDROP, "right of the box");
    near(scene.pixel(20, 14), BACKDROP, "above the box");
    near(scene.pixel(20, 80), BACKDROP, "below the box");
    near(scene.pixel(8, 40), half_red(), "left band");
    near(scene.pixel(9, 40), half_red(), "left band, second pixel");
    near(scene.pixel(20, 40), BACKDROP, "interior");
    assert_eq!(scene.glyph_cells, 0, "border line glyphs must not show through the stroke");
}

#[test]
fn a_border_two_primary_half_rounded_md_program_stays_inside_the_box() {
    let scene = programs();
    near(scene.pixel(7, 40), BACKDROP, "left of the box");
    near(scene.pixel(40, 40), BACKDROP, "right of the box");
    near(scene.pixel(20, 15), BACKDROP, "above the box");
    near(scene.pixel(20, 80), BACKDROP, "below the box");
    near(scene.pixel(8, 40), half_red(), "left band");
    near(scene.pixel(9, 40), half_red(), "left band, second pixel");
    near(scene.pixel(20, 40), BACKDROP, "interior");
    assert_eq!(scene.glyph_cells, 0, "border line glyphs must not show through the stroke");
}

/// The card carrying `border-t border-primary/50` as class programs.
fn top_only() -> Scene {
    let packets = vec![
        record(101, "border-t", &[("border-style", "solid"), ("border-top-width", "1px")]),
        record(
            102,
            "border-primary/50",
            &[("border-color", "color-mix(in srgb, #ff0000 50%, transparent)")],
        ),
    ];
    compose(engine_for(packets, card_scene(), &[(2, &[101, 102])]))
}

#[test]
fn a_top_only_border_paints_only_the_top_edge() {
    let scene = top_only();
    near(scene.pixel(20, 16), half_red(), "top band");
    near(scene.pixel(8, 40), BACKDROP, "left edge");
    near(scene.pixel(39, 40), BACKDROP, "right edge");
    near(scene.pixel(20, 79), BACKDROP, "bottom edge");
    near(scene.pixel(20, 40), BACKDROP, "interior");
    assert_eq!(scene.glyph_cells, 0, "border line glyphs must not show through the stroke");
}
