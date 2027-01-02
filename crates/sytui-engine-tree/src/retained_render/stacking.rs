//! CSS stacking order of the retained placements.
//!
//! Paint nodes and cell surfaces are ordered by one flat `(level, source order)` key. The
//! nested order is resolved here, one list per stacking context, and flattened into levels
//! whose flat order reproduces it.
//!
//! A positioned element or flex/grid item with an integer `z-index`, a translucent element
//! and `isolation: isolate` each form a context: the subtree stacks as one unit in the
//! enclosing context, and inside it the element's own box paints first, then its negative
//! `z-index` children, in-flow content, positioned boxes at `z-index: auto` and positive
//! `z-index` (CSS 2.1 Appendix E).
//! A positioned box that is no context paints as if it were one, except that its positioned and
//! `z-index` descendants stack in the enclosing real context (Appendix E.2, step 8). It gets a
//! list of its own, a unit, that holds only itself and its static content.
//! shortcut: an overlay placement stacks flat by its layer; upgrade when it shows.
//! Clip and opacity wrappers of the paint IR are contexts of their own, so a `z-index` child
//! of a rounded or clipped non-context parent cannot rise above that parent's later siblings.

use sytui_engine_core::IdMap;
use sytui_protocol::{NodeId, PropertyValue};

use super::model::PlacementPaint;

/// Flat paint levels of one placement.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) struct StackLevels {
    /// Background, borders and shadows.
    pub(super) own: i32,
    /// Text and media: above the negative `z-index` children of the placement's own context.
    pub(super) content: i32,
}

/// Spread levels so a positioned zero/auto box sits between z 0 and positive z.
fn paint_level(z_index: i32, positioned: bool) -> i32 {
    match z_index {
        0 => i32::from(positioned),
        z => z.saturating_mul(2),
    }
}

pub(super) fn keyword<'a>(node: &'a crate::node::RetainedNode, key: &str) -> Option<&'a str> {
    match node.styles.get(key) {
        Some(PropertyValue::Text(word)) => Some(word.as_str()),
        _ => None,
    }
}

#[derive(Clone, Copy)]
enum Member {
    /// A context root's own box.
    Own(usize),
    /// A context root's own content.
    Content(usize),
    /// A placement that stacks whole.
    Whole(usize),
    Context(usize),
}

struct Item {
    /// Positive-layer overlays (`popover`, `modal`, `system`) paint strictly above every
    /// non-overlay stacking context regardless of its CSS `z-index`.
    overlay: bool,
    level: i32,
    order: u64,
    member: Member,
}

struct Context {
    /// Level of the outermost enclosing context in the root list.
    floor: i32,
    items: Vec<Item>,
}

/// Where a node's children stack.
#[derive(Clone, Copy)]
struct Scope {
    /// The list of static content: a context, or the unit of a positioned box.
    context: usize,
    /// The nearest real stacking context, where positioned and `z-index` descendants stack.
    real: usize,
    /// The node forms `context` itself.
    root: bool,
}

const ROOT: Scope = Scope { context: 0, real: 0, root: false };

struct Stacking<'a> {
    state: &'a crate::EngineState,
    contexts: Vec<Context>,
    scopes: IdMap<NodeId, Scope>,
    /// Whether any node can form a context or lift itself to a layer; when none can, every node
    /// stacks in the root context with no lift and no scope needs resolving.
    shaped: bool,
}

impl Stacking<'_> {
    /// `order` places a context whose root has no placement of its own.
    fn scope(&mut self, id: NodeId, order: u64) -> Scope {
        if !self.shaped {
            return ROOT;
        }
        if let Some(scope) = self.scopes.get(&id) {
            return *scope;
        }
        let state = self.state;
        let Some((node, may_shape)) = state.nodes.get_shaping(&id) else { return ROOT };
        let outer = node.parent.map_or(ROOT, |parent| self.scope(parent, order));
        if !may_shape {
            let scope = Scope { root: false, ..outer };
            // Nothing asks for the scope of a node without children again.
            if !node.children.is_empty() {
                self.scopes.insert(id, scope);
            }
            return scope;
        }
        let is_positioned = keyword(node, "position").is_some_and(|word| word != "static");
        // Whether the parent lays its children out as flex or grid items matters only to a node
        // that carries a `z-index`, so the parent is looked up only then.
        let z_index = match node.styles.get("z-index") {
            Some(PropertyValue::Integer(z))
                if is_positioned
                    || node.parent.and_then(|parent| state.nodes.get(&parent)).is_some_and(
                        |parent| {
                            matches!(
                                keyword(parent, "display"),
                                Some("flex" | "inline-flex" | "grid" | "inline-grid")
                            )
                        },
                    ) =>
            {
                Some(i32::try_from(*z).unwrap_or(if *z < 0 { i32::MIN } else { i32::MAX }))
            }
            _ => None,
        };
        let translucent = matches!(
            node.styles.get(super::validation::STYLE_OPACITY),
            Some(PropertyValue::Integer(value)) if *value != i64::from(u8::MAX)
        );
        let isolated = keyword(node, "isolation") == Some("isolate");
        let is_context = z_index.is_some() || translucent || isolated;
        let scope = if is_context || is_positioned {
            // A context root paints with the positioned boxes of its level, positioned or not.
            let level = paint_level(z_index.unwrap_or(0), true);
            let context = self.contexts.len();
            let floor = if outer.real == 0 { level } else { self.floor(outer.real) };
            self.push(outer.real, false, level, order, Member::Context(context));
            self.contexts.push(Context { floor, items: Vec::new() });
            Scope { context, real: if is_context { context } else { outer.real }, root: true }
        } else {
            Scope { root: false, ..outer }
        };
        self.scopes.insert(id, scope);
        scope
    }

    fn floor(&self, context: usize) -> i32 {
        self.contexts.get(context).map_or(0, |context| context.floor)
    }

    fn push(&mut self, context: usize, overlay: bool, level: i32, order: u64, member: Member) {
        if let Some(context) = self.contexts.get_mut(context) {
            context.items.push(Item { overlay, level, order, member });
        }
    }

    fn assign(
        &mut self,
        context: usize,
        store: &mut impl FnMut(Member, i32),
        last: &mut Option<(i32, u64)>,
    ) {
        let Some(entry) = self.contexts.get_mut(context) else { return };
        let context_floor = entry.floor;
        let mut items = core::mem::take(&mut entry.items);
        items.sort_by_key(|item| (item.overlay, item.level, item.order));
        let mut overlay_base = 0_i32;
        for item in items {
            if let Member::Context(inner) = item.member {
                self.assign(inner, store, last);
                if context == 0
                    && !item.overlay
                    && let Some((level, _)) = *last
                {
                    overlay_base = overlay_base.max(level);
                }
                continue;
            }
            let floor = if context == 0 {
                if item.overlay { overlay_base.saturating_add(item.level) } else { item.level }
            } else {
                context_floor
            };
            // Levels never fall along the paint order and rise wherever source order falls,
            // so the flat `(level, source order)` sort is this order.
            let level = last.map_or(floor, |(level, order)| {
                floor.max(if item.order < order { level.saturating_add(1) } else { level })
            });
            *last = Some((level, item.order));
            if context == 0 && !item.overlay {
                overlay_base = overlay_base.max(level);
            }
            store(item.member, level);
        }
    }
}

/// Stack `placements`, each with the index its levels are stored under.
fn stack<P: std::borrow::Borrow<crate::LayoutPlacement>>(
    state: &crate::EngineState,
    placements: impl Iterator<Item = (usize, NodeId, P)>,
) -> Stacking<'_> {
    let mut stacking = Stacking {
        state,
        contexts: vec![Context { floor: 0, items: Vec::new() }],
        scopes: IdMap::default(),
        shaped: state.nodes.shapes_stacking(),
    };
    for (index, node_id, placement) in placements {
        let placement = placement.borrow();
        let order = u64::try_from(placement.source_order).unwrap_or(u64::MAX);
        let scope = stacking.scope(node_id, order);
        if placement.is_overlay {
            // An overlay's layer level (modal above popover) outranks every CSS z-index below it.
            let (overlay, level) = match placement.z_index {
                0 => (false, stacking.floor(scope.context)),
                layer => (layer > 0, paint_level(layer, false)),
            };
            stacking.push(0, overlay, level, order, Member::Whole(index));
        } else if scope.root {
            stacking.push(scope.context, false, i32::MIN, order, Member::Own(index));
            stacking.push(scope.context, false, 0, order, Member::Content(index));
        } else {
            stacking.push(scope.context, false, 0, order, Member::Whole(index));
        }
    }
    stacking
}

/// Resolve every record's paint levels.
pub(super) fn assign_levels(state: &crate::EngineState, records: &mut [PlacementPaint]) {
    let mut stacking = stack(
        state,
        records
            .iter()
            .enumerate()
            .map(|(index, record)| (index, record.node_id, &record.placement)),
    );
    stacking.assign(
        0,
        &mut |member, level| {
            let (Member::Own(index) | Member::Content(index) | Member::Whole(index)) = member
            else {
                return;
            };
            let Some(record) = records.get_mut(index) else { return };
            match member {
                Member::Own(_) => record.levels.own = level,
                Member::Content(_) => record.levels.content = level,
                Member::Whole(_) | Member::Context(_) => {
                    record.levels = StackLevels { own: level, content: level };
                }
            }
        },
        &mut None,
    );
}

/// The level each placement's box paints at, by placement index: `(level, source order)` sorts
/// the boxes of `layout` bottom first.
pub(crate) fn box_levels(state: &crate::EngineState, layout: &crate::LayoutResult) -> Vec<i32> {
    let mut levels = vec![0; layout.placements.len()];
    let mut stacking = stack(
        state,
        (0..levels.len()).filter_map(|index| {
            let placement = layout.placements.at(index)?;
            Some((index, NodeId::new(placement.paint_source_id()?).ok()?, placement))
        }),
    );
    stacking.assign(
        0,
        &mut |member, level| {
            if let Member::Own(index) | Member::Whole(index) = member
                && let Some(slot) = levels.get_mut(index)
            {
                *slot = level;
            }
        },
        &mut None,
    );
    levels
}
