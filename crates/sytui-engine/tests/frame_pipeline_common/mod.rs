use sytui_engine::{
    Engine, FramePipelineOptions, LayoutResult, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
};
use sytui_protocol::{
    BoundedText, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch, NodeGeneration, NodeId,
    PropertyValue, SessionId,
};

pub(crate) fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

pub(crate) fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

pub(crate) fn style(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle, name: text(name), value }
}

pub(crate) fn property(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetProperty { handle, name: text(name), value }
}

/// Lay the retained tree out for a viewport; every committed frame needs a current layout.
pub(crate) fn lay_out(engine: &mut Engine, columns: u16, rows: u32) {
    engine.layout(LayoutViewport { columns: u32::from(columns), rows }).expect("layout");
}

/// Kitty geometry observed for `layout` on a terminal with `cell`-pixel cells.
pub(crate) fn observed_geometry(layout: &LayoutResult, cell: (u32, u32)) -> PixelGeometry {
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
        observed(layout.viewport.columns * cell.0, layout.viewport.rows * cell.1),
    )
    .expect("geometry witness");
    PixelGeometry::from_observed(layout, Some(&witness), &generation)
        .expect("pixel geometry")
        .expect("observed geometry")
}

/// Commit `batch` on an observed 8x16-pixel-cell Kitty geometry.
pub(crate) fn commit_kitty_frame(
    batch: &MutationBatch,
    columns: u16,
    rows: u16,
) -> sytui_engine::CommittedFrame {
    let mut graphics = Engine::new();
    graphics.apply_batch(batch).expect("batch applies");
    let layout = graphics
        .layout(LayoutViewport { columns: u32::from(columns), rows: u32::from(rows) })
        .expect("graphics layout");
    graphics
        .commit_frame_with_pixel_geometry(
            FramePipelineOptions::new(columns),
            observed_geometry(&layout, (8, 16)),
        )
        .expect("graphics frame")
}

pub(crate) fn typed_gradient(stops: &[(u16, sytui_protocol::StylePaintColor)]) -> PropertyValue {
    let stops = stops
        .iter()
        .map(|(position, color)| {
            sytui_protocol::StyleGradientStop::new(*position, *color).expect("stop")
        })
        .collect();
    PropertyValue::Gradient(Some(sytui_protocol::StyleGradientValue::new(stops).expect("gradient")))
}

pub(crate) fn typed_shadow(
    x: i32,
    y: i32,
    blur: u32,
    spread: u32,
    color: sytui_protocol::StylePaintColor,
) -> PropertyValue {
    PropertyValue::Shadow(Some(
        sytui_protocol::StyleShadowValue::new(x, y, blur, spread, color).expect("shadow"),
    ))
}
