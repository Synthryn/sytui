//! Where everything on a page belongs: each box is moved by every scroll box around it.

use std::collections::BTreeMap;

use sytui_engine::{
    LayoutAdapter, LayoutDisplay, LayoutInset, LayoutNode, LayoutOverflow, LayoutPosition,
    LayoutPositionInsets, LayoutRequest, LayoutScroll,
};

use super::area::{Area, with_overflowing_text};
use super::overlays::{self, Rules};
use super::seen::{self, Seen};

/// The page with nothing scrolled, no box that sticks and no overlay moved to its anchor.
fn at_rest(request: &LayoutRequest) -> LayoutRequest {
    fn rest(node: &LayoutNode) -> LayoutNode {
        let mut rested = node.clone();
        rested.set_children(node.children.iter().map(|child| rest(child)));
        rested.scroll = LayoutScroll::default();
        rested.follow_end = false;
        if rested.position == LayoutPosition::Sticky {
            rested.position = LayoutPosition::Relative;
            rested.inset = LayoutPositionInsets::default();
        }
        rested
    }
    LayoutRequest { root: rest(&request.root), overlays: Vec::new(), ..request.clone() }
}

/// How each axis treats what does not fit, columns first: as in CSS, beside an axis that scrolls
/// or hides the other one does too.
fn overflow(node: &LayoutNode) -> [LayoutOverflow; 2] {
    let axes = [node.overflow_x, node.overflow_y].map(|axis| axis.unwrap_or(node.overflow));
    if !axes.iter().any(|axis| axis.contains()) {
        return axes;
    }
    axes.map(|axis| match axis {
        LayoutOverflow::Visible => LayoutOverflow::Scroll,
        LayoutOverflow::Clip => LayoutOverflow::Hidden,
        LayoutOverflow::Hidden | LayoutOverflow::Scroll => axis,
    })
}

fn is_scroll_port(node: &LayoutNode) -> bool {
    overflow(node).iter().any(|axis| axis.contains())
}

/// The space a scrollbar takes: columns beside rows that scroll, and rows below columns that do.
fn scrollbar(node: &LayoutNode) -> [u32; 2] {
    let taken = |axis: Option<LayoutOverflow>| {
        let scrolls = axis.unwrap_or(node.overflow) == LayoutOverflow::Scroll;
        if scrolls { node.scrollbar_width } else { 0 }
    };
    [taken(node.overflow_y), taken(node.overflow_x)]
}

/// What `node`, its content box at `content`, leaves of `clip` for the boxes in it.
pub(super) fn clip_inside(node: &LayoutNode, content: Area, clip: Option<Area>) -> Option<Area> {
    let clip = clip?;
    let bar = scrollbar(node);
    let cuts = overflow(node).map(|axis| bar != [0, 0] || axis.clips());
    // Content scrolls through the padding, but not under a scrollbar.
    let reach = |bar: u32, padding: u32| if bar == 0 { i64::from(padding) } else { 0 };
    let (at_start, at_end) = if node.rtl { (bar[0], 0) } else { (0, bar[0]) };
    clip.meet(Area {
        left: if cuts[0] { content.left - reach(at_start, node.padding.left) } else { clip.left },
        right: if cuts[0] { content.right + reach(at_end, node.padding.right) } else { clip.right },
        top: if cuts[1] { content.top - i64::from(node.padding.top) } else { clip.top },
        bottom: if cuts[1] {
            content.bottom + reach(bar[1], node.padding.bottom)
        } else {
            clip.bottom
        },
    })
}

/// How far everything in a box has moved from where it rests, and what is left of the screen.
#[derive(Clone, Copy)]
struct Inside {
    moved: (i64, i64),
    /// How much of that is boxes that stick, and not scrolling.
    stuck: (i64, i64),
    clip: Option<Area>,
    /// The nearest scroll box that moves it.
    port: Option<Area>,
}

/// Whether the rules that were corrected count as they were before: a box in a menu was cut by
/// every box around it; a box stuck to the nearest scroll box, also to one that never moved it; a
/// fixed box without insets went against the scrolling that an absolute box around it did not do.
pub(crate) const BEFORE: bool = option_env!("SYTUI_SCROLL_BEFORE").is_some();

#[derive(Clone, Copy)]
struct Around<'a> {
    parent: &'a LayoutNode,
    content: Area,
    /// What of the parent can be scrolled through, where it scrolls.
    scrolled: Option<Area>,
    flow: Inside,
    /// The nearest positioned box around the node.
    block: Inside,
    /// How far the scroll boxes around the node are scrolled, up to a box that is fixed. This is
    /// undone for a fixed box, also where a box between them did not scroll along.
    scrolled_by: (i64, i64),
    /// The nearest scroll box around the node, whether that moves it or not.
    nearest: Option<Area>,
    is_hidden: bool,
}

/// Whether a box that is fixed, and that no inset places on an axis, is in an absolute or sticky one.
pub(crate) fn holds_loose_fixed_box(root: &LayoutNode) -> bool {
    fn holds(node: &LayoutNode, is_held: bool) -> bool {
        let is_loose =
            node.position == LayoutPosition::Fixed && taken_along(node, (1, 1)) != (0, 0);
        let is_held =
            is_held || matches!(node.position, LayoutPosition::Absolute | LayoutPosition::Sticky);
        (is_loose && is_held) || node.children.iter().any(|child| holds(child, is_held))
    }
    holds(root, false)
}

/// How far `node` is taken along on each axis where no inset places it: it starts where it would
/// be in the flow then, which has moved `by`.
fn taken_along(node: &LayoutNode, by: (i64, i64)) -> (i64, i64) {
    let inset = node.inset;
    let is_free = |one, other| {
        [one, other].iter().all(|inset| matches!(inset, LayoutInset::Unset | LayoutInset::Auto))
    };
    (
        if is_free(inset.left, inset.right) { by.0 } else { 0 },
        if is_free(inset.top, inset.bottom) { by.1 } else { 0 },
    )
}

struct Walk {
    rest: BTreeMap<u64, Seen>,
    offsets: BTreeMap<u64, LayoutScroll>,
    screen: Area,
    places: BTreeMap<u64, Seen>,
    order: Vec<u64>,
}

/// The distance a sticky box keeps from an edge of its scroll port.
fn kept(inset: LayoutInset, along: i64) -> Option<i64> {
    match inset {
        LayoutInset::Unset | LayoutInset::Auto => None,
        LayoutInset::Fixed(units) => Some(units.into()),
        LayoutInset::Signed(units) => Some(units.into()),
        LayoutInset::Percent(points) => Some(along * i64::from(points) / 10_000),
    }
}

/// How far a box from `start` to `end` is pushed to stay in its port, without leaving `block`.
fn pushed(
    (start, end): (i64, i64),
    port: (i64, i64),
    block: (i64, i64),
    (lead, trail): (LayoutInset, LayoutInset),
) -> i64 {
    let size = end - start;
    let along = port.1 - port.0;
    let mut at = start;
    if let Some(lead) = kept(lead, along) {
        at = at.max((port.0 + lead).min(block.1 - size));
    }
    if let Some(trail) = kept(trail, along) {
        at = at.min((port.1 - trail - size).max(block.0));
    }
    at - start
}

const fn plus(one: (i64, i64), other: (i64, i64)) -> (i64, i64) {
    (one.0 + other.0, one.1 + other.1)
}

impl Walk {
    fn stuck(&self, node: &LayoutNode, moved: (i64, i64), around: &Around<'_>) -> (i64, i64) {
        let port = if BEFORE { around.nearest } else { around.flow.port };
        let Some(port) = port else { return moved };
        let here = Area::from(self.rest[&node.id].rect).moved(moved);
        let block = around.scrolled.unwrap_or(around.content);
        let inset = node.inset;
        let right = pushed(
            (here.left, here.right),
            (port.left, port.right),
            (block.left, block.right),
            (inset.left, inset.right),
        );
        let down = pushed(
            (here.top, here.bottom),
            (port.top, port.bottom),
            (block.top, block.bottom),
            (inset.top, inset.bottom),
        );
        plus(moved, (right, down))
    }

    /// How far `node` stands from where it rests, the clip on it, and whether it is placed by the
    /// screen rather than by a box.
    fn inside_of(&self, node: &LayoutNode, around: Option<&Around<'_>>) -> (Inside, bool) {
        let by_screen =
            Inside { moved: (0, 0), stuck: (0, 0), clip: Some(self.screen), port: None };
        let Some(around) = around else { return (by_screen, true) };
        if node.overlay {
            return (by_screen, true);
        }
        if node.position == LayoutPosition::Fixed {
            let flow = &around.flow;
            let by = if BEFORE { plus(flow.moved, around.scrolled_by) } else { flow.stuck };
            let taken = taken_along(node, by);
            return (Inside { moved: taken, stuck: taken, ..by_screen }, true);
        }
        let inside = match node.position {
            LayoutPosition::Absolute => {
                let (block, stuck) = (around.block, around.flow.stuck);
                let by = (stuck.0 - block.stuck.0, stuck.1 - block.stuck.1);
                let taken = taken_along(node, by);
                Inside { moved: plus(block.moved, taken), stuck: plus(block.stuck, taken), ..block }
            }
            LayoutPosition::Sticky => {
                let moved = self.stuck(node, around.flow.moved, around);
                let pushed = (moved.0 - around.flow.moved.0, moved.1 - around.flow.moved.1);
                Inside { moved, stuck: plus(around.flow.stuck, pushed), ..around.flow }
            }
            _ => around.flow,
        };
        (inside, false)
    }

    fn place(&mut self, node: &LayoutNode, around: Option<&Around<'_>>) {
        let resting = self.rest[&node.id];
        let (own, by_screen) = self.inside_of(node, around);
        let rect = Area::from(resting.rect).moved(own.moved);
        let content = Area::from(resting.content).moved(own.moved);
        let shown =
            own.clip.and_then(|clip| clip.meet(with_overflowing_text(rect.rect(), content.rect())));
        let offset = self.offsets.get(&node.id).copied().unwrap_or_default();
        self.order.push(node.id);
        self.places.insert(
            node.id,
            Seen {
                owner: around.map(|around| around.parent.id),
                rect: rect.rect(),
                content: content.rect(),
                clip: own.clip.map(Area::rect),
                shown: shown.map(Area::rect),
                visible: shown.is_some(),
                offset,
                ..resting
            },
        );

        let is_hidden = node.display == LayoutDisplay::None
            || (!by_screen && around.is_some_and(|around| around.is_hidden));
        let by_offset = (
            i64::from(resting.offset.columns) - i64::from(offset.columns),
            i64::from(resting.offset.rows) - i64::from(offset.rows),
        );
        let is_port = is_scroll_port(node);
        let flow = Inside {
            moved: plus(own.moved, by_offset),
            stuck: own.stuck,
            clip: clip_inside(node, content, own.clip.filter(|_| !is_hidden)),
            port: if is_port { Some(content) } else { own.port },
        };
        let holds = by_screen || is_hidden || node.position != LayoutPosition::Static;
        let block = around.filter(|_| !holds).map_or(flow, |around| around.block);
        let scrolled = is_port.then(|| {
            let (left, top) =
                (content.left - i64::from(offset.columns), content.top - i64::from(offset.rows));
            let (width, height) =
                (i64::from(resting.extent.width), i64::from(resting.extent.height));
            Area { left, top, right: left + width, bottom: top + height }
        });
        let nearest = flow.port.filter(|_| is_port).or_else(|| around.and_then(|at| at.nearest));
        let before = around.filter(|_| !by_screen).map_or((0, 0), |around| around.scrolled_by);
        let scrolled_by = (before.0 - by_offset.0, before.1 - by_offset.1);
        let inside = Around {
            parent: node,
            content,
            scrolled,
            flow,
            block,
            scrolled_by,
            nearest,
            is_hidden,
        };
        for child in &node.children {
            self.place(child, Some(&inside));
        }
    }
}

/// Where every box of `request` is, in units, when its scroll boxes stand at the offsets `seen`
/// tells. The entries of its menus come last.
pub(crate) fn all(request: &LayoutRequest, rules: &Rules, seen: &[Seen]) -> Vec<Seen> {
    let rest = LayoutAdapter::new().solve(&at_rest(request)).expect("the page at rest");
    let rest = seen::in_units(&rest.placements);
    let screen = request.units.viewport(request.viewport);
    let offsets = seen.iter().filter(|seen| !seen.is_overlay);
    let mut walk = Walk {
        rest: rest.into_iter().map(|seen| (seen.id, seen)).collect(),
        offsets: offsets.map(|seen| (seen.id, seen.offset)).collect(),
        screen: Area { left: 0, top: 0, right: screen.columns.into(), bottom: screen.rows.into() },
        places: BTreeMap::new(),
        order: Vec::new(),
    };
    walk.place(&request.root, None);
    let Walk { screen, places, order, .. } = walk;
    let copies = overlays::copies(request, rules, &places, screen);
    order.iter().map(|id| places[id]).chain(copies).collect()
}
