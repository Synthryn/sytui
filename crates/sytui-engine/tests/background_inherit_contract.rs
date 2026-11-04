#![expect(clippy::expect_used, reason = "Contract fixtures fail immediately on invalid setup.")]

//! CSS `background-color: inherit` resolves to the parent's computed background.
//!
//! Every case is differential: an overlay card that inherits must render exactly
//! like the same card with the parent's color written out. The card overlaps a
//! red sibling, so a nonopaque fill (the underlay shows) and an opaque fill (the
//! underlay is covered) are distinguishable on cells 2 and 3.

use sytui_engine::{Engine, LayoutOverlay, LayoutRect, LayoutViewport, TextStyle};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

const INHERIT: &str = "css-inherit";
const COLUMNS: u32 = 8;
const OVERLAY: LayoutRect = LayoutRect { x: 2, y: 0, width: 4, height: 1 };

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("bounded text")
}

fn handle(value: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(value).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn set(target: HostHandle, name: &str, value: &str) -> Mutation {
    Mutation::SetStyle { handle: target, name: text(name), value: PropertyValue::Text(text(value)) }
}

fn size(target: HostHandle, width: i64, height: i64) -> Vec<Mutation> {
    [("width", width), ("height", height)]
        .into_iter()
        .map(|(name, value)| Mutation::SetStyle {
            handle: target,
            name: text(name),
            value: PropertyValue::Integer(value),
        })
        .collect()
}

fn commit(transaction: u64) -> Mutation {
    Mutation::Commit { transaction: TransactionId::new(transaction).expect("transaction") }
}

fn batch(mutations: Vec<Mutation>) -> MutationBatch {
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch")
}

/// Handles: 1 root, 2 red base sibling, 3 optional middle view, 4 overlay card.
struct Scene {
    root_background: Option<&'static str>,
    middle_background: Option<&'static str>,
    card_background: Option<&'static str>,
    card_text: Option<&'static str>,
}

impl Scene {
    fn mutations(&self) -> Vec<Mutation> {
        let (root, base, middle, card) = (handle(1), handle(2), handle(3), handle(4));
        let card_parent = if self.middle_background.is_some() { middle } else { root };
        let mut mutations = vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: base, parent: root },
            Mutation::CreateView { handle: middle, parent: root },
            Mutation::CreateView { handle: card, parent: card_parent },
        ];
        mutations.extend(size(root, i64::from(COLUMNS), 1));
        mutations.extend(size(base, 4, 1));
        mutations.extend(size(middle, 1, 1));
        mutations.extend(size(card, 4, 1));
        mutations.push(set(base, "background", "red"));
        for (target, background) in [
            (root, self.root_background),
            (middle, self.middle_background),
            (card, self.card_background),
        ] {
            if let Some(background) = background {
                mutations.push(set(target, "background", background));
            }
        }
        if let Some(content) = self.card_text {
            mutations.push(Mutation::SetProperty {
                handle: card,
                name: text("text"),
                value: PropertyValue::Text(text(content)),
            });
        }
        mutations.push(commit(1));
        mutations
    }

    fn engine(&self) -> Engine {
        let mut engine = Engine::new();
        engine.apply_batch(&batch(self.mutations())).expect("apply");
        engine
    }
}

type Cells = Vec<(Option<String>, TextStyle)>;

fn render(engine: &mut Engine) -> Cells {
    let card = handle(4);
    let overlay = LayoutOverlay::rectangle(100, card.node().get(), OVERLAY, 1, false);
    engine
        .layout_with_overlays(LayoutViewport { columns: COLUMNS, rows: 1 }, vec![overlay])
        .expect("layout");
    let frame = engine.commit_frame(u16::try_from(COLUMNS).expect("columns")).expect("frame");
    let screen = frame.screen();
    (0..COLUMNS as usize)
        .map(|column| {
            (
                screen.text_at(0, column).map(str::to_owned),
                screen.cell(0, column).expect("cell").style(),
            )
        })
        .collect()
}

fn cells(scene: &Scene) -> Cells {
    render(&mut scene.engine())
}

fn scene(
    root: Option<&'static str>,
    middle: Option<&'static str>,
    card: Option<&'static str>,
) -> Scene {
    Scene {
        root_background: root,
        middle_background: middle,
        card_background: card,
        card_text: None,
    }
}

#[test]
fn a_colored_parent_background_covers_the_underlay_like_the_written_out_color() {
    let inherited = cells(&scene(Some("blue"), None, Some(INHERIT)));
    let written = cells(&scene(Some("blue"), None, Some("blue")));
    assert_eq!(inherited, written);
    // Cells 2 and 3 sit over the red sibling; an opaque inherited fill hides it.
    assert_ne!(inherited[2].1, inherited[0].1, "the red underlay must be covered");
    assert_eq!(inherited[2].1, inherited[4].1);
}

#[test]
fn an_absent_transparent_or_legacy_marker_parent_stays_nonopaque() {
    let nonopaque = cells(&scene(None, None, None));
    // Cells 2 and 3 still show the red underlay.
    assert_eq!(nonopaque[2].1, nonopaque[0].1);
    for parent in [None, Some("transparent"), Some("inherit")] {
        let expected = cells(&scene(parent, None, None));
        assert_eq!(cells(&scene(parent, None, Some(INHERIT))), expected, "{parent:?}");
    }
}

#[test]
fn a_default_parent_is_an_explicit_opaque_fill_that_is_inherited() {
    let inherited = cells(&scene(Some("default"), None, Some(INHERIT)));
    assert_eq!(inherited, cells(&scene(Some("default"), None, Some("default"))));
    let nonopaque = cells(&scene(Some("default"), None, None));
    assert_ne!(inherited[2].1, nonopaque[2].1, "an explicit default fill covers the underlay");
}

#[test]
fn inheritance_follows_the_parent_chain_to_the_first_non_inheriting_ancestor() {
    // root (blue) > middle (inherit) > card (inherit)
    let inherited = cells(&scene(Some("blue"), Some(INHERIT), Some(INHERIT)));
    assert_eq!(inherited, cells(&scene(Some("blue"), Some(INHERIT), Some("blue"))));
    // A middle ancestor with its own color wins over the root's.
    let own = cells(&scene(Some("blue"), Some("green"), Some(INHERIT)));
    assert_eq!(own, cells(&scene(Some("blue"), Some("green"), Some("green"))));
    assert_ne!(own, inherited);
    // An inheriting chain with no colored ancestor stays nonopaque.
    assert_eq!(
        cells(&scene(None, Some(INHERIT), Some(INHERIT))),
        cells(&scene(None, Some(INHERIT), None)),
    );
}

#[test]
fn the_root_has_no_parent_and_inherits_the_initial_transparent_background() {
    assert_eq!(cells(&scene(Some(INHERIT), None, None)), cells(&scene(None, None, None)));
}

#[test]
fn a_parent_style_change_recolors_the_inheriting_child_on_the_next_frame() {
    let mut engine = scene(Some("blue"), None, Some(INHERIT)).engine();
    let first = render(&mut engine);
    for (transaction, color) in [(2, "green"), (3, "blue")] {
        engine
            .apply_batch(&batch(vec![set(handle(1), "background", color), commit(transaction)]))
            .expect("recolor parent");
        assert_eq!(render(&mut engine), cells(&scene(Some(color), None, Some(color))));
    }
    assert_eq!(render(&mut engine), first);
}

#[test]
fn removing_the_parent_background_makes_the_child_nonopaque_again() {
    let mut engine = scene(Some("blue"), None, Some(INHERIT)).engine();
    let covered = render(&mut engine);
    engine
        .apply_batch(&batch(vec![
            Mutation::RemoveStyle { handle: handle(1), name: text("background") },
            commit(2),
        ]))
        .expect("remove parent background");
    let uncovered = render(&mut engine);
    assert_ne!(covered, uncovered);
    assert_eq!(uncovered, cells(&scene(None, None, None)));
}

#[test]
fn wide_glyphs_on_an_inheriting_card_render_like_the_written_out_color() {
    let with_text = |card: &'static str| Scene {
        root_background: Some("blue"),
        middle_background: None,
        card_background: Some(card),
        card_text: Some("世界"),
    };
    let inherited = cells(&with_text(INHERIT));
    assert_eq!(inherited, cells(&with_text("blue")));
    assert_eq!(inherited[2].0.as_deref(), Some("世"));
}
