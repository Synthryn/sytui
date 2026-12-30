use sytui_engine::{
    CommittedFrame, Engine, EngineResult, FramePipelineOptions, GraphicsDeferral, LayoutResult,
    LayoutViewport, NoGraphicsDeferral, PixelDimensions, PixelGeometry, PixelGeometryEvidence,
    PixelGeometryGeneration, PixelGeometryWitness, RichStyleBudget,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

pub(crate) const CELL: (u32, u32) = (8, 16);

pub(crate) const COLUMNS: u16 = 30;

pub(crate) const ROWS: u16 = 6;

/// The spacer is ten cells wide, the card eight: it spans pixels 80..144.
pub(crate) const CARD_LEFT: i32 = 80;

pub(crate) const CARD_WIDTH: u32 = 64;

pub(crate) use crate::handle_fixture::handle;

pub(crate) fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text"))
}

pub(crate) use crate::style_fixture::style;

/// A rounded card (so it paints as its own surface) after a ten-cell spacer, with the given
/// extra styles on the card.
pub(crate) fn scene(card_styles: &[(&str, &str)]) -> Engine {
    scene_with_child(card_styles, false)
}

/// `scene` with a square-cornered card: at rest it is cells only.
pub(crate) fn flat_scene(card_styles: &[(&str, &str)]) -> Engine {
    card_scene(card_styles, false, 0)
}

pub(crate) fn scene_with_child(card_styles: &[(&str, &str)], child: bool) -> Engine {
    card_scene(card_styles, child, 8)
}

/// The card scene, optionally with a two-cell rounded child at the card's top-left.
pub(crate) fn card_scene(card_styles: &[(&str, &str)], child: bool, radius: i64) -> Engine {
    let (root, spacer, card, inner) = (handle(1), handle(2), handle(3), handle(4));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: spacer, parent: root },
        Mutation::CreateView { handle: card, parent: root },
        style(root, "direction", text("row")),
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(spacer, "width", PropertyValue::Integer(10)),
        style(spacer, "height", PropertyValue::Integer(4)),
        style(card, "width", PropertyValue::Integer(8)),
        style(card, "height", PropertyValue::Integer(4)),
        style(card, "radius", PropertyValue::Integer(radius)),
        style(card, "background", text("blue")),
    ];
    mutations.extend(card_styles.iter().map(|(name, value)| style(card, name, text(value))));
    if child {
        mutations.extend([
            Mutation::CreateView { handle: inner, parent: card },
            style(inner, "width", PropertyValue::Integer(2)),
            style(inner, "height", PropertyValue::Integer(2)),
            style(inner, "radius", PropertyValue::Integer(8)),
            style(inner, "background", text("red")),
            Mutation::Append { parent: card, child: inner },
        ]);
    }
    mutations.push(Mutation::Append { parent: root, child: spacer });
    mutations.push(Mutation::Append { parent: root, child: card });
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine
}

/// Apply `mutations` to a built scene as its next transaction.
pub(crate) fn amend(engine: &mut Engine, mut mutations: Vec<Mutation>) {
    mutations.push(Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
}

pub(crate) struct Unlimited;

impl RichStyleBudget for Unlimited {
    fn reserve(&mut self, _additional: usize) -> EngineResult<()> {
        Ok(())
    }

    fn release_after_drop(&mut self, _bytes: usize) -> EngineResult<()> {
        Ok(())
    }
}

pub(crate) fn kitty_frame(engine: &mut Engine) -> CommittedFrame {
    kitty_frame_deferring(engine, &NoGraphicsDeferral)
}

/// The Kitty frame of a terminal that does not show the surfaces `deferral` names this frame.
pub(crate) fn kitty_frame_deferring(
    engine: &mut Engine,
    deferral: &dyn GraphicsDeferral,
) -> CommittedFrame {
    kitty_frame_on(engine, CELL, deferral)
}

/// The Kitty frame of a terminal whose cells are `cell` pixels.
pub(crate) fn kitty_frame_on(
    engine: &mut Engine,
    cell: (u32, u32),
    deferral: &dyn GraphicsDeferral,
) -> CommittedFrame {
    let viewport = LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) };
    let layout = engine.layout(viewport).expect("layout");
    kitty_frame_of(engine, &layout, cell, deferral)
}

/// The Kitty frame of an already solved `layout`.
pub(crate) fn kitty_frame_of(
    engine: &mut Engine,
    layout: &LayoutResult,
    cell: (u32, u32),
    deferral: &dyn GraphicsDeferral,
) -> CommittedFrame {
    kitty_frame_with(engine, layout, cell, FramePipelineOptions::new(COLUMNS), deferral)
}

/// [`kitty_frame_of`] with `options`.
pub(crate) fn kitty_frame_with(
    engine: &mut Engine,
    layout: &LayoutResult,
    cell: (u32, u32),
    options: FramePipelineOptions,
    deferral: &dyn GraphicsDeferral,
) -> CommittedFrame {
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
        observed(u32::from(COLUMNS) * cell.0, u32::from(ROWS) * cell.1),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    engine
        .commit_frame_with_rich_budget(options, Some(&geometry), &mut Unlimited, deferral)
        .expect("graphics frame")
}

/// Surfaces smaller than the viewport, as `(x, y, width, height)`.
pub(crate) fn surfaces(frame: &CommittedFrame) -> Vec<(i32, i32, u32, u32)> {
    frame
        .graphics()
        .placements()
        .iter()
        .map(|placement| placement.destination())
        .filter(|destination| destination.width < u32::from(COLUMNS) * CELL.0)
        .map(|destination| (destination.x, destination.y, destination.width, destination.height))
        .collect()
}
