//! Boxes that `translate` moves where pictures are drawn: each is hit, and told to the host, where
//! its picture is.

use std::sync::Arc;

use sytui_engine::{
    CommittedFrame, Engine, GraphicsFramePlacement, LayoutOverlay, LayoutOverlayAlign,
    LayoutOverlayRule, LayoutOverlaySide, SHARED_BLOCK, StageVisits, StyleCacheNodeIdentity,
    StyleLocalVariantContext, StyleStates, take_visits,
};
use sytui_protocol::{Mutation, PropertyValue};

use super::patched_hits_tests::{Random, hover_program};
use super::pixel_box_tests::{CELL, COLUMNS, ROWS, node_at, terminal_with};
use super::scale_tests::{Unlimited, handle, pending, property, style, text};
use super::{PreviousReceipt, apply_pending_commit};
use crate::session::worker::shape_at;
use crate::session::{AuthoritySnapshot, CommitContext, NativeInputDispatcher, NativeTerminal};
use crate::types::KeptGeometry;

pub(super) const ROOT: u64 = 1;
pub(super) const WINDOW: u64 = 2;
const SPACER: u64 = 3;
pub(super) const PANEL: u64 = 4;
pub(super) const BUTTON: u64 = 5;
pub(super) const MENU: u64 = 6;
/// The first line of a long page.
const LINE: u64 = 10;

pub(super) fn int(value: i64) -> PropertyValue {
    PropertyValue::Integer(value)
}

pub(super) fn word(value: &str) -> PropertyValue {
    PropertyValue::Text(text(value))
}

pub(super) fn view(node: u64, parent: u64, width: i64, height: i64) -> Vec<Mutation> {
    vec![
        Mutation::CreateView { handle: handle(node), parent: handle(parent) },
        style(node, "width", int(width)),
        style(node, "height", int(height)),
        style(node, "flex-shrink", int(0)),
    ]
}

pub(super) fn translate(node: u64, by: &str) -> Mutation {
    style(node, "translate", word(by))
}

/// So many rows up or down: a row is 16 CSS pixels.
pub(super) fn rows(rows: i32) -> String {
    format!("0 0 0 {} 0 0", rows * 16)
}

/// A panel of eight columns and three rows that holds a button of four columns and one row,
/// `above` rows from the top of a window of six rows.
fn page(above: i64, window: &[(&str, &str)], by: &str) -> Vec<Mutation> {
    let mut made = vec![
        Mutation::CreateRoot { handle: handle(ROOT) },
        style(ROOT, "direction", word("column")),
    ];
    made.extend(view(WINDOW, ROOT, 20, 6));
    made.push(style(WINDOW, "direction", word("column")));
    made.extend(window.iter().map(|(name, value)| style(WINDOW, name, word(value))));
    made.extend(view(SPACER, WINDOW, 1, above));
    made.extend(view(PANEL, WINDOW, 8, 3));
    made.extend(view(BUTTON, PANEL, 4, 1));
    for node in [PANEL, BUTTON] {
        made.extend([
            style(node, "radius", int(4)),
            style(node, "background", word(if node == PANEL { "blue" } else { "red" })),
        ]);
    }
    made.push(translate(PANEL, by));
    made
}

struct Kept {
    authority: AuthoritySnapshot,
    dispatcher: Option<NativeInputDispatcher>,
    geometry: Arc<KeptGeometry>,
    frame: CommittedFrame,
}

pub(super) struct Session {
    terminal: NativeTerminal,
    context: CommitContext,
    engine: Engine,
    transaction: u64,
    kept: Option<Kept>,
}

impl Session {
    pub(super) fn open(
        pixel_layout: bool,
        overlays: Vec<LayoutOverlay>,
        scene: Vec<Mutation>,
    ) -> Self {
        Self::on(terminal_with(pixel_layout), overlays, scene)
    }

    /// A session on a terminal without pictures.
    pub(super) fn in_cells(scene: Vec<Mutation>) -> Self {
        let terminal = NativeTerminal::new_injected(COLUMNS, ROWS, 4 * 1024 * 1024);
        Self::on(terminal.expect("terminal"), Vec::new(), scene)
    }

    fn on(terminal: NativeTerminal, overlays: Vec<LayoutOverlay>, scene: Vec<Mutation>) -> Self {
        let binding =
            |node| crate::TargetBinding { public_node: node, native_node: node, generation: 1 };
        let context = CommitContext {
            columns: COLUMNS,
            rows: ROWS,
            overlays,
            target_bindings: Arc::new([PANEL, BUTTON, MENU].into_iter().map(binding).collect()),
            ..CommitContext::default()
        };
        let mut session =
            Self { terminal, context, engine: Engine::new(), transaction: 0, kept: None };
        session.commit(scene);
        session
    }

    pub(super) fn commit(&mut self, operations: Vec<Mutation>) {
        let _visits = self.commit_under(self.context.clone(), operations);
    }

    /// The nodes visited to restyle the panel, as its hover class and a step of its motion do.
    fn hover(&mut self, hovered: bool) -> StageVisits {
        let state = StyleLocalVariantContext::new().with_hover(hovered);
        let states = StyleStates::from_evidence(&[(StyleCacheNodeIdentity::new(PANEL, 1), state)]);
        let style_states = Arc::new(states.expect("states"));
        self.commit_under(CommitContext { style_states, ..self.context.clone() }, Vec::new())
    }

    /// The nodes visited to commit `operations`.
    fn commit_under(&mut self, context: CommitContext, operations: Vec<Mutation>) -> StageVisits {
        let previous = PreviousReceipt {
            authority: self.kept.as_ref().map(|kept| &kept.authority),
            dispatcher: self.kept.as_ref().and_then(|kept| kept.dispatcher.as_ref()),
            geometry: self.kept.as_ref().map(|kept| (&self.context, &kept.geometry)),
        };
        self.transaction += 1;
        let mut commit = pending(self.transaction, context.clone(), operations);
        let mut engine = self.engine.fork_for_commit();
        let _earlier = take_visits();
        let applied = apply_pending_commit(
            &mut engine,
            &mut commit,
            &self.terminal,
            None,
            previous,
            &mut Unlimited,
            &mut None,
        );
        let visits = take_visits();
        let (_, frame, authority, dispatcher, _, _, _, geometry) = applied.expect("commit");
        self.engine = engine;
        self.context = context;
        self.kept = Some(Kept { authority, dispatcher, geometry, frame });
        visits
    }

    /// What is hit in the middle of each of these cells.
    pub(super) fn hits<const N: usize>(&self, cells: [(u32, u32); N]) -> [Option<u64>; N] {
        cells.map(|(column, row)| {
            let (x, y) = (column * CELL.0 + CELL.0 / 2, row * CELL.1 + CELL.1 / 2);
            self.hit(x, y)
        })
    }

    fn hit(&self, x: u32, y: u32) -> Option<u64> {
        node_at(&self.engine, x, y).map(|hit| hit.node().get())
    }

    /// The shape the pointer has in the middle of this cell.
    pub(super) fn shape(&self, (column, row): (u32, u32)) -> Option<&str> {
        shape_at(&self.engine, (column.into(), row.into(), (128, 128)))
    }

    /// The cells the host is told the node shows in: column, row, width and height.
    fn told(&self, node: u64) -> Option<(i32, i32, u32, u32)> {
        let shown = self.kept.as_ref().expect("a commit").geometry.shown_cells(node)?;
        Some((shown.column, shown.row, shown.width, shown.height))
    }

    /// The pixels the picture of this size shows on: left, top, right and bottom.
    fn picture(&self, size: (u32, u32)) -> Option<[i64; 4]> {
        self.pictures(|held| (held.destination().width, held.destination().height) == size)
    }

    fn pictures(&self, is: impl Fn(&GraphicsFramePlacement) -> bool) -> Option<[i64; 4]> {
        let plan = self.kept.as_ref().expect("a commit").frame.graphics();
        let held = plan.placements().iter().find(|held| is(held))?;
        let shown = held.visible_destination()?;
        let (x, y) = (i64::from(shown.x), i64::from(shown.y));
        Some([x, y, x + i64::from(shown.width), y + i64::from(shown.height)])
    }
}

#[test]
fn a_panel_slid_in_from_off_screen_is_hit_where_it_is_drawn() {
    for pixel_layout in [true, false] {
        let mut session = Session::open(pixel_layout, Vec::new(), page(20, &[], &rows(0)));
        let places = [(0, 0), (1, 1), (6, 1), (1, 3), (1, 4)];
        assert_eq!(session.hits(places), [None; 5], "at rest, {pixel_layout}");
        session.commit(vec![translate(PANEL, &rows(-19))]);
        let arrived = [None, Some(BUTTON), Some(PANEL), Some(PANEL), None];
        assert_eq!(session.hits(places), arrived, "{pixel_layout}");
        // On its way out to the left, half of the button is left.
        session.commit(vec![translate(PANEL, "0 0 -2 -304 0 0")]);
        let places = [(1, 1), (2, 1), (5, 1), (6, 1)];
        let leaving = [Some(BUTTON), Some(PANEL), Some(PANEL), None];
        assert_eq!(session.hits(places), leaving, "{pixel_layout}");
        session.commit(vec![translate(PANEL, "0 -100 0 -304 0 0")]);
        assert_eq!(session.hits(places), [None; 4], "gone, {pixel_layout}");
        session
            .commit(vec![Mutation::RemoveStyle { handle: handle(PANEL), name: text("translate") }]);
        assert_eq!(session.hits(places), [None; 4], "back at rest, {pixel_layout}");
    }
}

#[test]
fn a_panel_moved_away_is_not_hit_where_it_was_laid_out() {
    for pixel_layout in [true, false] {
        let mut session = Session::open(pixel_layout, Vec::new(), page(0, &[], &rows(0)));
        assert_eq!(session.hits([(1, 0), (1, 5)]), [Some(BUTTON), None], "{pixel_layout}");
        session.commit(vec![translate(PANEL, &rows(5))]);
        assert_eq!(session.hits([(1, 0), (1, 5)]), [None, Some(BUTTON)], "{pixel_layout}");
    }
}

#[test]
fn a_moved_panel_is_hit_inside_its_scroll_box_only_and_scrolls_along() {
    for pixel_layout in [true, false] {
        let scrolls = [("overflow-y", "scroll")];
        let mut session = Session::open(pixel_layout, Vec::new(), page(10, &scrolls, &rows(-6)));
        // From row 4, and the window ends after row 5.
        let places = [(1, 3), (1, 4), (1, 5), (1, 6)];
        let cut = [None, Some(BUTTON), Some(PANEL), None];
        assert_eq!(session.hits(places), cut, "{pixel_layout}");
        session.commit(vec![property(WINDOW, "offsetRow", int(2))]);
        let scrolled = [(1, 1), (1, 2), (1, 4), (1, 5)];
        let whole = [None, Some(BUTTON), Some(PANEL), None];
        assert_eq!(session.hits(scrolled), whole, "scrolled, {pixel_layout}");
        session.commit(vec![translate(PANEL, &rows(-5))]);
        let places = [(1, 2), (1, 3), (1, 5), (1, 6)];
        assert_eq!(session.hits(places), whole, "moved, {pixel_layout}");
    }
}

#[test]
fn what_is_hit_is_the_picture_to_the_pixel() {
    let mut random = Random::new(7);
    let mut at_an_edge = 0;
    let mut scene = page(3, &[("overflow", "hidden")], &rows(0));
    // Round corners would cut a button that is scaled past the panel.
    scene.push(style(PANEL, "radius", int(0)));
    let mut session = Session::open(true, Vec::new(), scene);
    for step in 0..150 {
        let mut number = |most: usize| {
            let steps = i32::try_from(random.below(2 * most + 1)).expect("small number");
            f64::from(steps - i32::try_from(most).expect("small number")) / 4.0
        };
        let by = format!(
            "{} {} {} {} {} {}",
            number(100),
            number(200),
            number(4),
            number(100),
            number(200),
            number(4),
        );
        let mut scale = || format!("{} {}", number(3).abs() + 0.5, number(3).abs() + 0.5);
        let scales = if step < 75 { ["1 1".into(), "1 1".into()] } else { [scale(), scale()] };
        session.commit(vec![
            translate(PANEL, &by),
            style(PANEL, "scale", word(&scales[0])),
            style(BUTTON, "scale", word(&scales[1])),
        ]);
        let by = format!("{by}, scaled {scales:?}");
        // The button is above the panel.
        let [panel, button] = [0, 1].map(|level| session.pictures(|held| held.z_index() == level));
        let holds = |shown: Option<[i64; 4]>, x: u32, y: u32| {
            shown.is_some_and(|at| {
                (at[0]..at[2]).contains(&x.into()) && (at[1]..at[3]).contains(&y.into())
            })
        };
        let edges = |shown: Option<[i64; 4]>| {
            let [left, top, right, bottom] = shown?;
            at_an_edge += 1;
            let beside = |x: i64, y: i64| Some((u32::try_from(x).ok()?, u32::try_from(y).ok()?));
            Some([
                beside(left - 1, top),
                beside(left, top - 1),
                beside(left, top),
                beside(right - 1, bottom - 1),
                beside(right, bottom - 1),
                beside(right - 1, bottom),
            ])
        };
        let across = (0..u32::from(COLUMNS) * CELL.0).step_by(37);
        let all =
            across.flat_map(|x| (0..u32::from(ROWS) * CELL.1).step_by(19).map(move |y| (x, y)));
        let corners = [panel, button].map(edges).into_iter().flatten().flatten().flatten();
        for (x, y) in corners.chain(all) {
            let drawn = if holds(button, x, y) {
                Some(BUTTON)
            } else {
                holds(panel, x, y).then_some(PANEL)
            };
            assert_eq!(session.hit(x, y), drawn, "pixel {x}, {y} at step {step}, moved by {by}");
        }
    }
    assert!(at_an_edge > 100, "only {at_an_edge} pictures were in view");
}

#[test]
fn a_menu_opens_and_is_hit_at_its_button_where_that_is_drawn() {
    for pixel_layout in [true, false] {
        let mut scene = page(20, &[], &rows(-19));
        scene.extend(view(MENU, ROOT, 4, 2));
        scene.push(property(MENU, "overlay", PropertyValue::Bool(true)));
        let below_the_button = LayoutOverlayRule::Anchored {
            anchor: BUTTON,
            side: LayoutOverlaySide::Bottom,
            align: LayoutOverlayAlign::Start,
            offset: 0,
            cross_offset: 0,
            flip: true,
            padding: 0,
        };
        let overlays = vec![LayoutOverlay::placed(90, MENU, MENU, below_the_button, 1)];
        let mut session = Session::open(pixel_layout, overlays, scene);
        let places = [(1, 1), (1, 2), (1, 3), (1, 4)];
        let open = [Some(BUTTON), Some(MENU), Some(MENU), None];
        assert_eq!(session.hits(places), open, "{pixel_layout}");
        // The menu goes with its button, and then moves by itself.
        session.commit(vec![translate(PANEL, &rows(-18))]);
        let places = [(1, 2), (1, 3), (1, 4), (1, 5)];
        assert_eq!(session.hits(places), open, "moved, {pixel_layout}");
        session.commit(vec![translate(MENU, "0 0 10 0 0 0")]);
        let places = [(1, 3), (9, 3), (11, 3), (14, 3)];
        let beside = [Some(PANEL), None, Some(MENU), None];
        assert_eq!(session.hits(places), beside, "menu moved, {pixel_layout}");
    }
}

#[test]
fn a_step_of_a_moving_panel_visits_the_same_nodes_at_any_page_length() {
    for pixel_layout in [true, false] {
        let visits = [200_u64, 5_000, 20_000].map(|lines| {
            let above = i64::try_from(lines).expect("lines");
            let mut scene = page(above, &[], &rows(0));
            // Its own style would win over the class.
            scene.pop();
            let far = format!("0 {}px", (1 - above) * 16);
            scene.extend([
                Mutation::RegisterPrograms { packets: vec![hover_program(1, ("translate", &far))] },
                Mutation::AttachPrograms {
                    handle: handle(PANEL),
                    program_ids: vec![1],
                    theme_scope_id: 0,
                },
            ]);
            let mut session = Session::open(pixel_layout, Vec::new(), scene);
            for first in (0..lines).step_by(1_000) {
                let some = first..lines.min(first + 1_000);
                session.commit(some.flat_map(|line| view(LINE + line, SPACER, 4, 1)).collect());
            }
            session.hover(true);
            session.hover(false);
            assert_eq!(session.hits([(6, 1)]), [None], "{lines} lines, {pixel_layout}");
            let visits = session.hover(true);
            assert_eq!(session.hits([(6, 1)]), [Some(PANEL)], "{lines} lines, {pixel_layout}");
            visits
        });
        for at in &visits {
            let few = (at.hit_regions, at.names, at.invariants, at.evidence);
            let same = (visits[0].hit_regions, 0, visits[0].invariants, visits[0].evidence);
            assert_eq!(few, same, "{visits:?}, {pixel_layout}");
            // What is in view is looked for in the blocks of boxes it is in.
            assert!(at.paint <= visits[0].paint + 4 * SHARED_BLOCK, "{visits:?}, {pixel_layout}");
        }
    }
}

/// A panel without round corners, which would cut what it holds, and in it a round box of two
/// columns and one row out of its flow.
fn badge(position: &str, left: i64, top: i64) -> Vec<Mutation> {
    let mut made = vec![style(PANEL, "radius", int(0))];
    made.extend(view(MENU, PANEL, 2, 1));
    made.extend([
        style(MENU, "position", word(position)),
        style(MENU, "left", int(left)),
        style(MENU, "top", int(top)),
        style(MENU, "radius", int(4)),
        style(MENU, "background", word("red")),
    ]);
    made
}

#[test]
fn a_fixed_box_in_an_absolute_one_goes_with_its_translate_and_not_with_the_scroll() {
    for pixel_layout in [true, false] {
        let mut scene = page(10, &[("overflow-y", "scroll")], &rows(0));
        scene.extend([
            style(PANEL, "position", word("absolute")),
            style(PANEL, "left", int(0)),
            style(PANEL, "top", int(1)),
        ]);
        // Outside the scroll box, which ends after column 20 and row 6.
        scene.extend(badge("fixed", 30, 7));
        let mut session = Session::open(pixel_layout, Vec::new(), scene);
        for (offset, by, row) in [(0, 0, 7), (2, 0, 7), (2, 2, 9), (0, -1, 6), (1, -7, 0)] {
            session.commit(vec![
                property(WINDOW, "offsetRow", int(offset)),
                translate(PANEL, &rows(by)),
            ]);
            let told = format!("scrolled {offset}, moved {by}, {pixel_layout}");
            assert_eq!(session.told(MENU), Some((30, row, 2, 1)), "{told}");
            if by != 0 {
                let top = i64::from(row) * i64::from(CELL.1);
                let drawn = Some([300, top, 320, top + i64::from(CELL.1)]);
                assert_eq!(session.picture((20, 22)), drawn, "{told}");
            }
        }
    }
}

#[test]
fn a_menu_that_is_not_open_moves_with_its_parent_and_no_box_around_cuts_it() {
    for pixel_layout in [true, false] {
        for window in [&[][..], &[("overflow-y", "scroll")], &[("overflow", "hidden")]] {
            let mut scene = page(1, window, &rows(0));
            scene.extend(badge("absolute", 6, 1));
            scene.push(property(MENU, "overlay", PropertyValue::Bool(true)));
            let mut session = Session::open(pixel_layout, Vec::new(), scene);
            // The window ends after row 6, and the page after row 10.
            for by in [0, 2, 4, 6, 8, 9, -1, -2, 0] {
                session.commit(vec![translate(PANEL, &rows(by))]);
                let drawn = (0..10).contains(&(1 + by)).then_some((6, 1 + by, 2, 1));
                let told = format!("moved {by} in {window:?}, {pixel_layout}");
                assert_eq!(session.told(MENU), drawn, "{told}");
            }
        }
    }
}

#[test]
fn a_box_is_hit_in_the_size_a_scale_draws_it_in() {
    for pixel_layout in [true, false] {
        // Columns 8 to 16 and rows 2 to 5 at rest.
        let mut scene = page(2, &[], "0 0 8 0 0 0");
        scene.push(style(BUTTON, "translate", word("0 0 2 0 0 0")));
        let mut session = Session::open(pixel_layout, Vec::new(), scene);
        let places = [(5, 3), (8, 2), (10, 2), (10, 3), (12, 3), (15, 4), (18, 3)];
        let rest = [None, Some(PANEL), Some(BUTTON), Some(PANEL), Some(PANEL), Some(PANEL), None];
        assert_eq!(session.hits(places), rest, "{pixel_layout}");
        let scale = |by: &str| vec![style(PANEL, "scale", word(by))];
        session.commit(scale("2 1"));
        // From column 4 to 20, and the button from 8 to 16.
        let wide = [PANEL, BUTTON, BUTTON, PANEL, PANEL, PANEL, PANEL].map(Some);
        assert_eq!(session.hits(places), wide, "twice as wide, {pixel_layout}");
        session.commit(scale("0 0"));
        assert_eq!(session.hits(places), [None; 7], "gone, {pixel_layout}");
        session.commit(scale("1 1"));
        assert_eq!(session.hits(places), rest, "back, {pixel_layout}");
    }
}
