use sytui_engine::{
    CommittedFrame, Engine, FramePipelineOptions, GraphicsFrameResource, LayoutViewport,
    PixelDimensions, PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration,
    PixelGeometryWitness, RasterPromotionProfile,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

pub(crate) const CELL: (u32, u32) = (8, 16);
pub(crate) const COLUMNS: u16 = 20;
pub(crate) const ROWS: u16 = 5;

pub(crate) fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

pub(crate) fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text"))
}

pub(crate) fn style(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle {
        handle,
        name: BoundedText::try_from_str(name, MAX_TEXT_BYTES).expect("name"),
        value,
    }
}

/// A 12x3 blue card at the origin holding "Hello" in white, plus extra styles.
pub(crate) fn card(extra: &[(&str, PropertyValue)]) -> Engine {
    labelled_card("Hello", extra)
}

pub(crate) fn labelled_card(label: &str, extra: &[(&str, PropertyValue)]) -> Engine {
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

pub(crate) fn frame(engine: &mut Engine) -> CommittedFrame {
    frame_at(engine, CELL)
}

pub(crate) fn frame_at(engine: &mut Engine, cell: (u32, u32)) -> CommittedFrame {
    frame_sized(engine, cell, (COLUMNS, ROWS))
}

/// A frame of a `(columns, rows)` screen whose cells are `cell` pixels.
pub(crate) fn frame_sized(
    engine: &mut Engine,
    cell: (u32, u32),
    (columns, rows): (u16, u16),
) -> CommittedFrame {
    let layout = engine
        .layout(LayoutViewport { columns: u32::from(columns), rows: u32::from(rows) })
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
        observed(u32::from(columns) * cell.0, u32::from(rows) * cell.1),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    engine
        .commit_frame_with_pixel_geometry_profile(
            FramePipelineOptions::new(columns),
            geometry,
            RasterPromotionProfile::conservative(),
        )
        .expect("graphics frame")
}

/// The straight-alpha RGBA of the surface pixel at card-relative (`x`, `y`).
pub(crate) fn pixel(resource: &GraphicsFrameResource, x: u32, y: u32) -> [u8; 4] {
    let offset = ((y * resource.width() + x) * 4) as usize;
    resource.rgba()[offset..offset + 4].try_into().expect("pixel")
}
