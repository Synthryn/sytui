//! Where the boxes shown above the page belong: beside their anchor, wherever that is now.

use std::collections::{BTreeMap, BTreeSet};

use sytui_engine::{
    LayoutNode, LayoutOverlay, LayoutOverlayAlign, LayoutOverlayInset, LayoutOverlayRule,
    LayoutOverlaySide, LayoutPosition, LayoutRequest,
};

use super::area::Area;
use super::expected::{BEFORE, clip_inside};
use super::seen::Seen;
use super::tree;

/// Where each menu goes, by the node it is.
pub(crate) type Rules = BTreeMap<u64, LayoutOverlayRule>;

struct Menus<'a> {
    places: &'a BTreeMap<u64, Seen>,
    rules: &'a Rules,
    /// The menu each node of one is in.
    within: BTreeMap<u64, u64>,
    screen: Area,
    unit: (i64, i64),
}

fn inset((start, end): (i64, i64), size: i64, inset: LayoutOverlayInset, unit: i64) -> i64 {
    match inset {
        LayoutOverlayInset::Leading(by) => start + i64::from(by) * unit,
        LayoutOverlayInset::Trailing(by) => end - size - i64::from(by) * unit,
    }
}

/// Keeps a box on the screen, at its start when it does not fit.
fn on_screen(at: i64, size: i64, screen: i64, free: i64) -> i64 {
    at.min(screen - free - size).max(free)
}

fn lined_up(align: LayoutOverlayAlign, (start, end): (i64, i64), size: i64) -> i64 {
    match align {
        LayoutOverlayAlign::Start => start,
        LayoutOverlayAlign::End => end - size,
        LayoutOverlayAlign::Center => start + (end - start - size).div_euclid(2),
    }
}

impl Menus<'_> {
    /// How far the menu `root` is moved from where its tree puts it.
    fn moved(&self, root: u64) -> (i64, i64) {
        let natural = Area::from(self.places[&root].rect);
        let at = self.origin(root, natural);
        (at.0 - natural.left, at.1 - natural.top)
    }

    /// Where the anchor `node` is, unless the boxes around it hide it.
    fn anchor(&self, node: u64) -> Option<Area> {
        let place = self.places[&node];
        match self.within.get(&node) {
            Some(menu) => Some(Area::from(place.rect).moved(self.moved(*menu))),
            None => place.visible.then(|| place.rect.into()),
        }
    }

    fn origin(&self, root: u64, own: Area) -> (i64, i64) {
        let (width, height) = (own.width(), own.height());
        let (across, down) = self.unit;
        let hidden = (self.screen.right, self.screen.bottom);
        match self.rules[&root] {
            LayoutOverlayRule::Within { owner, column, row } => {
                let around = match owner {
                    Some(owner) => self.anchor(owner),
                    None => Some(self.screen),
                };
                let Some(around) = around else { return hidden };
                let x = inset((around.left, around.right), width, column, across);
                let y = inset((around.top, around.bottom), height, row, down);
                (
                    on_screen(x, width, self.screen.right, 0),
                    on_screen(y, height, self.screen.bottom, 0),
                )
            }
            LayoutOverlayRule::Anchored {
                anchor,
                side,
                align,
                offset,
                cross_offset,
                flip,
                padding,
            } => {
                let Some(anchor) = self.anchor(anchor) else { return hidden };
                let free = (i64::from(padding) * across, i64::from(padding) * down);
                let (away, cross) = (i64::from(offset), i64::from(cross_offset));
                let rows = (anchor.top, anchor.bottom);
                let columns = (anchor.left, anchor.right);
                let (x, y) = match side {
                    LayoutOverlaySide::Top | LayoutOverlaySide::Bottom => {
                        let below = side == LayoutOverlaySide::Bottom;
                        let space = (self.screen.bottom, free.1);
                        let y = beside(rows, height, away * down, below, flip, space);
                        (lined_up(align, columns, width) + cross * across, y)
                    }
                    LayoutOverlaySide::Left | LayoutOverlaySide::Right => {
                        let right = side == LayoutOverlaySide::Right;
                        let space = (self.screen.right, free.0);
                        let x = beside(columns, width, away * across, right, flip, space);
                        (x, lined_up(align, rows, height) + cross * down)
                    }
                };
                (
                    on_screen(x, width, self.screen.right, free.0),
                    on_screen(y, height, self.screen.bottom, free.1),
                )
            }
            LayoutOverlayRule::Arrow { .. } => unreachable!("no page has an arrow"),
        }
    }
}

/// Where a box of `size` starts on one side of an anchor: behind it, or before it. It takes the
/// other side when it may, does not fit on this one and has more room there.
fn beside(
    (start, end): (i64, i64),
    size: i64,
    away: i64,
    behind: bool,
    flip: bool,
    (screen, free): (i64, i64),
) -> i64 {
    let room_before = start - away - free;
    let room_behind = screen - free - end - away;
    let (room, other) =
        if behind { (room_behind, room_before) } else { (room_before, room_behind) };
    let turned = flip && size > room && other > room;
    if behind == turned { start - size - away } else { end + away }
}

/// The menu the entry `overlay` shows a part of.
fn root_of(overlay: &LayoutOverlay) -> u64 {
    overlay.retained_root_id().expect("every overlay of a page shows a part of a menu")
}

/// The box of a menu that cuts `node` first: the one it is placed in, as outside of a menu.
fn cutting(node: u64, boxes: &Boxes<'_>, places: &BTreeMap<u64, Seen>) -> Option<u64> {
    let parent = |node: u64| places[&node].owner.expect("a node of a menu is in it");
    let is_apart =
        |node: u64| boxes[&node].overlay || boxes[&node].position == LayoutPosition::Fixed;
    let mut around = parent(node);
    if BEFORE {
        return Some(around);
    }
    if is_apart(node) {
        return None;
    }
    if boxes[&node].position == LayoutPosition::Absolute {
        while boxes[&around].position == LayoutPosition::Static && !is_apart(around) {
            around = parent(around);
        }
    }
    Some(around)
}

type Boxes<'a> = BTreeMap<u64, &'a LayoutNode>;

/// What the boxes from `node` up to the menu `root` leave of the screen for it.
fn clip_in_menu(
    node: u64,
    root: u64,
    boxes: &Boxes<'_>,
    places: &BTreeMap<u64, Seen>,
    (screen, moved): (Area, (i64, i64)),
) -> Option<Area> {
    let mut clip = Some(screen);
    let mut inner = node;
    while inner != root {
        let Some(around) = cutting(inner, boxes, places) else { break };
        inner = around;
        let content = Area::from(places[&inner].content).moved(moved);
        clip = clip_inside(boxes[&inner], content, clip);
    }
    clip
}

/// The entries of the menus: every node of one, moved with it.
pub(super) fn copies(
    request: &LayoutRequest,
    rules: &Rules,
    places: &BTreeMap<u64, Seen>,
    screen: Area,
) -> Vec<Seen> {
    let mut boxes = BTreeMap::new();
    tree::each(&request.root, &mut |node| {
        boxes.insert(node.id, node);
    });
    let overlays = &request.overlays;
    let menus = Menus {
        places,
        rules,
        within: overlays.iter().map(|overlay| (overlay.owner_id, root_of(overlay))).collect(),
        screen,
        unit: (request.units.columns.into(), request.units.rows.into()),
    };
    let copy = |overlay: &LayoutOverlay| {
        let root = root_of(overlay);
        let moved = menus.moved(root);
        let place = places[&overlay.owner_id];
        let rect = Area::from(place.rect).moved(moved).rect();
        let content = Area::from(place.content).moved(moved).rect();
        let clip = clip_in_menu(overlay.owner_id, root, &boxes, places, (screen, moved));
        // Text past the side of its box shows only as far as the box does.
        let shown = clip.and_then(|clip| clip.meet(rect.into()));
        Seen {
            id: overlay.id,
            owner: Some(overlay.owner_id),
            rect,
            content,
            clip: clip.map(Area::rect),
            shown: shown.map(Area::rect),
            visible: shown.is_some(),
            is_overlay: true,
            z_index: overlay.z_index,
            ..place
        }
    };
    overlays.iter().map(copy).collect()
}

/// A node that shows in a menu shows nowhere else.
pub(crate) fn without_sources(request: &LayoutRequest, places: &mut [Seen]) {
    let sources: BTreeSet<u64> = request.overlays.iter().map(|overlay| overlay.owner_id).collect();
    for place in places {
        if !place.is_overlay && sources.contains(&place.id) {
            place.visible = false;
            place.shown = None;
        }
    }
}
