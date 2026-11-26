#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! A web-like page of many rounded cards stays on the pixel route. Identical surfaces share one
//! image, and a frame whose surfaces together exceed the graphics budget sheds only the largest
//! of them to cells instead of the whole screen.

use sytui_engine::{
    CommittedFrame, Engine, FramePipelineOptions, GraphicsBudget, LayoutViewport, PixelDimensions,
    PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
    RasterPromotionProfile,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

/// A retina-class cell and an 80 column page.
const CELL: (u32, u32) = (18, 38);
const COLUMNS: u16 = 80;

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn style(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle, name: text(name), value }
}

/// A page of rounded, bordered cards. Card `index` is `rows[index]` cells tall, and its
/// background is `shades[index % shades.len()]`, so equal heights and shades give equal pixels.
struct Page {
    rows: Vec<u16>,
    shades: Vec<&'static str>,
}

impl Page {
    fn total_rows(&self) -> u16 {
        self.rows.iter().sum::<u16>() + 1
    }

    fn engine(&self) -> Engine {
        let root = handle(1);
        let mut mutations = vec![
            Mutation::CreateRoot { handle: root },
            style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
            style(root, "height", PropertyValue::Integer(i64::from(self.total_rows()))),
        ];
        for (index, rows) in self.rows.iter().enumerate() {
            let index = u64::try_from(index).expect("index");
            let (card, label) = (handle(10 + index * 2), handle(11 + index * 2));
            let shade = self.shades[usize::try_from(index).expect("index") % self.shades.len()];
            mutations.extend([
                Mutation::CreateView { handle: card, parent: root },
                style(card, "width", PropertyValue::Integer(i64::from(COLUMNS) - 2)),
                style(card, "height", PropertyValue::Integer(i64::from(*rows))),
                style(card, "background", PropertyValue::Text(text(shade))),
                style(card, "border", PropertyValue::Text(text("#405060"))),
                style(card, "borderWidth", PropertyValue::Integer(1)),
                style(card, "radius", PropertyValue::Integer(8)),
                Mutation::Append { parent: root, child: card },
                Mutation::CreateText { handle: label, parent: card, text: text("Card title") },
                Mutation::Append { parent: card, child: label },
            ]);
        }
        mutations
            .push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
        let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
        let mut engine = Engine::new();
        engine.apply_batch(&batch).expect("batch applies");
        engine
    }

    fn commit(&self, budget: GraphicsBudget) -> CommittedFrame {
        let mut engine = self.engine();
        let rows = self.total_rows();
        let layout = engine
            .layout(LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(rows) })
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
            observed(u32::from(COLUMNS) * CELL.0, u32::from(rows) * CELL.1),
        )
        .expect("witness");
        let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
            .expect("geometry")
            .expect("observed geometry");
        engine
            .commit_frame_with_pixel_geometry_profile_and_budget(
                FramePipelineOptions::new(COLUMNS),
                geometry,
                RasterPromotionProfile::conservative(),
                budget,
            )
            .expect("frame")
    }
}

fn byte_lens(frame: &CommittedFrame) -> Vec<usize> {
    let mut lens: Vec<usize> =
        frame.graphics().resources().iter().map(|resource| resource.rgba().len()).collect();
    lens.sort_unstable();
    lens
}

#[test]
fn a_dozen_rounded_cards_of_different_sizes_stay_on_the_pixel_route() {
    let page = Page { rows: (2..14).collect(), shades: vec!["#202830", "#283038", "#303840"] };
    let frame = page.commit(GraphicsBudget::default());
    assert!(
        !frame.graphics().is_cell_only_fallback(),
        "fallback: {:?}",
        frame.graphics().fallback_error()
    );
    assert_eq!(frame.graphics().placements().len(), 12, "every card is an image");
    assert_eq!(frame.graphics().resources().len(), 12, "different sizes are different images");
}

#[test]
fn cards_of_equal_size_and_colour_share_one_image() {
    let page = Page { rows: vec![5; 24], shades: vec!["#202830"] };
    let frame = page.commit(GraphicsBudget::default());
    assert!(!frame.graphics().is_cell_only_fallback());
    assert_eq!(frame.graphics().placements().len(), 24);
    assert_eq!(frame.graphics().resources().len(), 1, "one upload serves every card");
}

#[test]
fn a_page_over_the_decoded_byte_budget_sheds_only_its_largest_cards() {
    let page = Page { rows: (2..14).collect(), shades: vec!["#202830", "#283038", "#303840"] };
    let full = page.commit(GraphicsBudget::default());
    let total: usize = byte_lens(&full).iter().sum();
    let budget = GraphicsBudget { max_decoded_bytes: total / 2, ..GraphicsBudget::default() };
    let frame = page.commit(budget);
    assert!(
        !frame.graphics().is_cell_only_fallback(),
        "the page stays on the pixel route: {:?}",
        frame.graphics().fallback_error()
    );
    let kept = byte_lens(&frame);
    assert!(!kept.is_empty(), "the cards that fit keep their images");
    assert!(kept.len() < 12, "some card was shed: {kept:?}");
    let largest_kept = kept.last().copied().expect("a kept image");
    let mut shed = byte_lens(&full);
    for len in &kept {
        let position = shed.iter().position(|candidate| candidate == len).expect("kept is in full");
        shed.remove(position);
    }
    let smallest_shed = shed.first().copied().expect("a shed image");
    assert!(
        largest_kept <= smallest_shed,
        "the largest surfaces are the ones shed: kept {kept:?}, shed {shed:?}"
    );
}
