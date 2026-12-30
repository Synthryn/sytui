#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

mod style_fixture;
use style_fixture::style;
mod handle_fixture;
use handle_fixture::handle;
use std::collections::BTreeSet;

use sytui_engine::{
    CommittedFrame, Engine, FramePipelineOptions, LayoutViewport, PaintResourceRef,
    PixelDimensions, PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration,
    PixelGeometryWitness,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    PropertyValue, TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 10;
const ROWS: u16 = 6;
const CARD_ROWS: i64 = 2;
/// A rounded card is pixels only at its corners: one surface per corner.
const CORNERS: usize = 4;

fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text"))
}

fn property(handle: HostHandle, name: &str, value: i64) -> Mutation {
    Mutation::SetProperty {
        handle,
        name: BoundedText::try_from_str(name, MAX_TEXT_BYTES).expect("name"),
        value: PropertyValue::Integer(value),
    }
}

fn apply(engine: &mut Engine, transaction: u64, mut mutations: Vec<Mutation>) {
    mutations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
}

fn frame(engine: &mut Engine) -> CommittedFrame {
    let viewport = LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) };
    let layout = engine.layout(viewport).expect("layout");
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
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(COLUMNS), geometry)
        .expect("graphics frame")
}

const LIST: u64 = 2;

fn card(index: u64) -> HostHandle {
    handle(10 + index)
}

/// What keeps a card `CARD_ROWS` tall in a list with too little room.
#[derive(Clone, Copy)]
enum Card {
    /// A given height that does not shrink.
    Rigid,
    /// Its own rows of text, as in an app.
    Filled,
}

fn scene(count: u64, radius: impl Fn(u64) -> i64) -> Engine {
    scene_of(Card::Rigid, count, radius)
}

/// A scrolling list of `count` cards, each `CARD_ROWS` tall with its own
/// corner radius, so no two cards paint the same pixels unless told to.
fn scene_of(kind: Card, count: u64, radius: impl Fn(u64) -> i64) -> Engine {
    let root = handle(1);
    let list = handle(LIST);
    let mut operations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: list, parent: root },
        style(root, "direction", text("column")),
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(list, "direction", text("column")),
        style(list, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(list, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(list, "overflow", text("scroll")),
        Mutation::Append { parent: root, child: list },
    ];
    for index in 0..count {
        let node = card(index);
        operations.extend([
            Mutation::CreateView { handle: node, parent: list },
            style(node, "width", PropertyValue::Integer(i64::from(COLUMNS))),
            style(node, "radius", PropertyValue::Integer(radius(index))),
            style(node, "background", text("blue")),
            Mutation::Append { parent: list, child: node },
        ]);
        match kind {
            Card::Rigid => operations.extend([
                style(node, "height", PropertyValue::Integer(CARD_ROWS)),
                style(node, "flex-shrink", PropertyValue::Integer(0)),
            ]),
            Card::Filled => {
                operations.push(style(node, "direction", text("column")));
                for line in 0..u64::try_from(CARD_ROWS).expect("rows") {
                    let label = handle(100 + 10 * index + line);
                    operations.extend([
                        Mutation::CreateText {
                            handle: label,
                            parent: node,
                            text: BoundedText::try_from_str("row", MAX_TEXT_BYTES).expect("label"),
                        },
                        Mutation::Append { parent: node, child: label },
                    ]);
                }
            }
        }
    }
    let mut engine = Engine::new();
    apply(&mut engine, 1, operations);
    engine
}

fn resources(frame: &CommittedFrame) -> BTreeSet<PaintResourceRef> {
    frame.graphics().resources().iter().map(sytui_engine::GraphicsFrameResource::resource).collect()
}

/// Frame and report how many groups were rasterized to produce it.
fn rasters_for(engine: &mut Engine) -> (CommittedFrame, usize) {
    let before = engine.raster_cache_stats().rasters;
    let frame = frame(engine);
    (frame, engine.raster_cache_stats().rasters - before)
}

fn distinct_radius(index: u64) -> i64 {
    4 + 3 * i64::try_from(index).expect("index")
}

#[test]
fn moving_content_is_placed_again_without_painting_or_new_resources() {
    let mut engine = scene(3, distinct_radius);
    let (first, painted) = rasters_for(&mut engine);
    assert_eq!(painted, 3 * CORNERS, "three distinct cards paint once each");
    assert_eq!(first.graphics().resources().len(), 3 * CORNERS);

    apply(&mut engine, 2, vec![style(handle(LIST), "padding-left", PropertyValue::Integer(0))]);
    let (unchanged, painted) = rasters_for(&mut engine);
    assert_eq!(painted, 0);
    assert_eq!(resources(&unchanged), resources(&first));

    // Shift the whole list sideways: every destination changes, no pixel does.
    apply(&mut engine, 3, vec![style(handle(LIST), "padding-left", PropertyValue::Integer(3))]);
    let (moved, painted) = rasters_for(&mut engine);
    assert_eq!(painted, 0, "a pure move paints nothing");
    // The shift pushes the right corners of each card past the list edge, so they are not placed.
    assert!(resources(&moved).is_subset(&resources(&first)), "and uploads no new resource");
    let before: Vec<_> = first.graphics().placements().iter().map(|p| p.destination()).collect();
    let after: Vec<_> = moved.graphics().placements().iter().map(|p| p.destination()).collect();
    assert_ne!(before, after, "the placements did move");
    assert!(!moved.graphics().damage().is_empty(), "moved placements are damaged");
}

#[test]
fn a_commit_candidate_cloned_from_the_presented_engine_paints_only_what_changed() {
    let mut presented = scene(3, distinct_radius);
    let (first, painted) = rasters_for(&mut presented);
    assert_eq!(painted, 3 * CORNERS);

    // The session applies every commit to a clone and presents the clone.
    let mut candidate = presented.clone();
    apply(&mut candidate, 2, vec![style(card(1), "background", text("green"))]);
    let (changed, painted) = rasters_for(&mut candidate);
    assert_eq!(painted, CORNERS, "the clone reuses the surfaces its source already painted");
    assert_eq!(resources(&changed).intersection(&resources(&first)).count(), 2 * CORNERS);

    // An abandoned candidate leaves the presented engine able to repaint from the same cache.
    apply(&mut presented, 2, vec![style(handle(LIST), "padding-left", PropertyValue::Integer(0))]);
    let (again, painted) = rasters_for(&mut presented);
    assert_eq!(painted, 0);
    assert_eq!(resources(&again), resources(&first));
}

#[test]
fn scrolling_paints_only_the_card_that_enters_the_viewport() {
    paints_only_the_card_that_enters(Card::Rigid);
    paints_only_the_card_that_enters(Card::Filled);
}

fn paints_only_the_card_that_enters(kind: Card) {
    // Three cards fit; scrolling one card height drops card 0 and reveals card 3.
    let mut engine = scene_of(kind, 5, distinct_radius);
    let (first, _) = rasters_for(&mut engine);
    apply(&mut engine, 2, vec![property(handle(LIST), "offsetRow", CARD_ROWS)]);
    let (scrolled, painted) = rasters_for(&mut engine);
    assert_eq!(painted, CORNERS, "only the entering card is new content");
    let new = resources(&scrolled).difference(&resources(&first)).count();
    assert_eq!(new, CORNERS, "and it is the only resource to upload");
    assert_eq!(scrolled.graphics().resources().len(), 3 * CORNERS);

    // Scrolling back shows content the cache still holds.
    apply(&mut engine, 3, vec![property(handle(LIST), "offsetRow", 0)]);
    let (back, painted) = rasters_for(&mut engine);
    assert_eq!(painted, 0, "returning content is served from the cache");
    assert_eq!(resources(&back), resources(&first));
}

#[test]
fn scrolling_under_a_rounded_viewport_paints_only_the_card_that_enters() {
    paints_only_the_card_that_enters_under_arcs(Card::Rigid);
    paints_only_the_card_that_enters_under_arcs(Card::Filled);
}

fn paints_only_the_card_that_enters_under_arcs(kind: Card) {
    // The list rounds its own corners and clips to them; padding keeps every card clear of the arcs.
    let mut engine = scene_of(kind, 5, distinct_radius);
    let mut rounded = vec![
        style(handle(LIST), "radius", PropertyValue::Integer(6)),
        style(handle(LIST), "padding-left", PropertyValue::Integer(2)),
    ];
    rounded.extend((0..5).map(|index| style(card(index), "width", PropertyValue::Integer(6))));
    apply(&mut engine, 2, rounded);
    let (first, _) = rasters_for(&mut engine);
    assert_eq!(first.graphics().resources().len(), 3 * CORNERS);

    apply(&mut engine, 3, vec![property(handle(LIST), "offsetRow", CARD_ROWS)]);
    let (scrolled, painted) = rasters_for(&mut engine);
    assert_eq!(painted, CORNERS, "the viewport's arcs do not shape the cards they miss");
    let new = resources(&scrolled).difference(&resources(&first)).count();
    assert_eq!(new, CORNERS, "so the cards that only moved are not uploaded again");
}

#[test]
fn one_changed_card_paints_once_and_leaves_the_others_alone() {
    let mut engine = scene(3, distinct_radius);
    let (first, _) = rasters_for(&mut engine);
    apply(&mut engine, 2, vec![style(card(1), "background", text("green"))]);
    let (changed, painted) = rasters_for(&mut engine);
    assert_eq!(painted, CORNERS);
    assert_eq!(resources(&changed).difference(&resources(&first)).count(), CORNERS);
    assert_eq!(resources(&changed).intersection(&resources(&first)).count(), 2 * CORNERS);

    apply(&mut engine, 3, vec![style(card(1), "background", text("blue"))]);
    let (restored, painted) = rasters_for(&mut engine);
    assert_eq!(painted, 0, "restoring earlier content is a cache hit");
    assert_eq!(resources(&restored), resources(&first));
}

#[test]
fn identity_follows_content_not_traversal_order() {
    let mut engine = scene(3, |index| if index == 1 { 6 } else { 14 });
    let (first, painted) = rasters_for(&mut engine);
    assert_eq!(painted, 2 * CORNERS, "cards 0 and 2 are identical and share one paint");
    assert_eq!(first.graphics().resources().len(), 2 * CORNERS);
    assert_eq!(first.graphics().placements().len(), 3 * CORNERS);

    // Move the first card to the end: every card changes traversal position.
    apply(&mut engine, 2, vec![Mutation::Append { parent: handle(LIST), child: card(0) }]);
    let (reordered, painted) = rasters_for(&mut engine);
    assert_eq!(painted, 0, "reordering paints nothing");
    assert_eq!(resources(&reordered), resources(&first));
}

#[test]
fn text_the_surface_does_not_draw_never_changes_its_identity() {
    // A rounded, shadowed card whose label is drawn by cells, as in an app.
    let mut engine = scene(2, distinct_radius);
    let label = handle(100);
    apply(
        &mut engine,
        2,
        vec![
            Mutation::CreateText {
                handle: label,
                parent: card(0),
                text: BoundedText::try_from_str("first", MAX_TEXT_BYTES).expect("label"),
            },
            style(card(0), "shadow", {
                PropertyValue::Shadow(Some(
                    sytui_protocol::StyleShadowValue::new(
                        1,
                        1,
                        2,
                        0,
                        sytui_protocol::StylePaintColor::Ansi16(0),
                    )
                    .expect("shadow"),
                ))
            }),
            Mutation::Append { parent: card(0), child: label },
        ],
    );
    let (first, _) = rasters_for(&mut engine);
    apply(
        &mut engine,
        3,
        vec![Mutation::SetText {
            handle: label,
            text: BoundedText::try_from_str("second", MAX_TEXT_BYTES).expect("label"),
        }],
    );
    let (second, painted) = rasters_for(&mut engine);
    assert_eq!(painted, 0, "a label change repaints no surface");
    assert_eq!(resources(&second), resources(&first), "and uploads nothing");
}
