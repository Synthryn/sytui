//! Makes a page that shows a fault smaller while it still shows one of the same kind.

use std::collections::BTreeMap;
use std::rc::Rc;

use super::{Fault, LayoutNode, LayoutUnits, Solves, Step, bare, differs, first_fault, nodes_of};

/// The nodes of a page as they were when last in it.
#[derive(Default)]
struct Known(BTreeMap<u64, Rc<LayoutNode>>);

impl Known {
    /// `node` as an engine hands it on: a part that did not change is the very allocation it was,
    /// and any other counts one more revision.
    fn hand_on(&mut self, mut node: LayoutNode) -> Rc<LayoutNode> {
        node.children = std::mem::take(&mut node.children)
            .into_iter()
            .map(|child| self.hand_on(Rc::unwrap_or_clone(child)))
            .collect();
        if let Some(old) = self.0.get(&node.id) {
            node.content_revision = old.content_revision;
            if **old == node {
                return Rc::clone(old);
            }
            node.content_revision += u64::from(differs(old, &node));
        }
        let node = Rc::new(node);
        self.0.insert(node.id, Rc::clone(&node));
        node
    }
}

/// `steps` with what each has in common with the one before in the same allocations.
pub(super) fn handed_on(mut steps: Vec<Step>) -> Vec<Step> {
    let mut known = Known::default();
    for step in &mut steps {
        step.root = LayoutNode::clone(&known.hand_on(step.root.clone()));
    }
    steps
}

/// `node` with what is in it changed by `edit`, which may drop a child or put others in its place.
fn rebuilt(
    node: &LayoutNode,
    edit: &impl Fn(LayoutNode) -> Vec<Rc<LayoutNode>>,
) -> Vec<Rc<LayoutNode>> {
    let children = node.children.iter().flat_map(|child| rebuilt(child, edit)).collect();
    edit(LayoutNode { children, ..bare(node) })
}

/// Every step with `edit` made to each of its nodes.
fn edited(steps: &[Step], edit: impl Fn(LayoutNode) -> Vec<Rc<LayoutNode>>) -> Vec<Step> {
    steps
        .iter()
        .map(|step| {
            let root = match rebuilt(&step.root, &edit).pop() {
                Some(root) if root.id == step.root.id => Rc::unwrap_or_clone(root),
                _ => step.root.clone(),
            };
            Step { root, ..step.clone() }
        })
        .collect()
}

type Reset = fn(&mut LayoutNode, &LayoutNode);

/// Each puts one property back to what a plain node has.
const RESETS: [Reset; 31] = [
    |node, plain| node.padding = plain.padding,
    |node, plain| node.border = plain.border,
    |node, plain| node.margin = plain.margin,
    |node, plain| node.margin_auto = plain.margin_auto,
    |node, plain| node.position = plain.position,
    |node, plain| node.inset = plain.inset,
    |node, plain| node.width = plain.width,
    |node, plain| node.height = plain.height,
    |node, plain| node.inline_flow = plain.inline_flow,
    |node, plain| node.overflow = plain.overflow,
    |node, plain| (node.overflow_x, node.overflow_y) = (plain.overflow_x, plain.overflow_y),
    |node, plain| node.cell_fallback = plain.cell_fallback,
    |node, plain| node.direction = plain.direction,
    |node, plain| (node.align, node.align_self) = (plain.align, plain.align_self),
    |node, plain| node.justify = plain.justify,
    |node, plain| node.percent_bounds = plain.percent_bounds,
    |node, plain| node.content_sizes = plain.content_sizes,
    |node, _| {
        node.calc.pop();
    },
    |node, plain| node.scroll = plain.scroll,
    |node, plain| node.order = plain.order,
    |node, plain| (node.wrap, node.reverse) = (plain.wrap, plain.reverse),
    |node, plain| node.overlay = plain.overlay,
    |node, plain| node.rtl = plain.rtl,
    |node, plain| (node.flex_grow, node.flex_shrink) = (plain.flex_grow, plain.flex_shrink),
    |node, plain| node.flex_basis = plain.flex_basis,
    |node, plain| (node.gap, node.row_gap) = (plain.gap, plain.row_gap),
    |node, _| node.grid = super::super::LayoutGrid::default(),
    |node, plain| {
        (node.min_width, node.max_width) = (plain.min_width, plain.max_width);
        (node.min_height, node.max_height) = (plain.min_height, plain.max_height);
    },
    |node, plain| (node.content_box, node.scrollbar_width) = (plain.content_box, 0),
    |node, _| {
        if let Some(text) = &mut node.text {
            let inline = text.policy.inline;
            text.policy = super::super::LayoutTextPolicy { inline, ..Default::default() };
            text.size = 1;
        }
    },
    |node, _| {
        if let Some(text) = &mut node.text {
            let fewer = text.content.chars().skip(1).collect::<String>();
            text.content = fewer.into();
        }
    },
];

struct Search {
    steps: Vec<Step>,
    fault: Fault,
    units: LayoutUnits,
}

impl Search {
    /// Keep `steps` if they show the fault too.
    fn take(&mut self, steps: Vec<Step>) -> bool {
        let steps = handed_on(steps);
        match first_fault(&steps, self.units, &Solves::new(0)) {
            Some(fault) if fault.kind == self.fault.kind => {
                self.steps = steps;
                self.steps.truncate(fault.step + 1);
                self.fault = fault;
                true
            }
            _ => false,
        }
    }

    fn fewer_steps(&mut self) -> bool {
        let mut found = false;
        let mut index = self.steps.len();
        while index > 0 {
            index -= 1;
            if index < self.steps.len() && self.steps.len() > 1 {
                let mut steps = self.steps.clone();
                steps.remove(index);
                found |= self.take(steps);
            }
        }
        found
    }

    fn fewer_nodes(&mut self) -> bool {
        let mut ids: Vec<u64> =
            self.steps.iter().flat_map(|step| nodes_of(&step.root)).map(|node| node.id).collect();
        ids.sort_unstable();
        ids.dedup();
        let mut found = false;
        for id in ids {
            let without =
                |node: LayoutNode| if node.id == id { Vec::new() } else { vec![Rc::new(node)] };
            let inside =
                |node: LayoutNode| if node.id == id { node.children } else { vec![Rc::new(node)] };
            found |= self.take_if_other(edited(&self.steps, without));
            found |= self.take_if_other(edited(&self.steps, inside));
        }
        found
    }

    fn plainer_nodes(&mut self) -> bool {
        let mut found = false;
        // In all steps, then in one of them alone.
        for only in std::iter::once(None).chain((0..self.steps.len()).map(Some)) {
            let ids: Vec<u64> = self.steps[only.unwrap_or(0).min(self.steps.len() - 1)..]
                .iter()
                .flat_map(|step| nodes_of(&step.root))
                .map(|node| node.id)
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .collect();
            for id in ids {
                for reset in RESETS {
                    let plainer = |mut node: LayoutNode| {
                        if node.id == id {
                            reset(&mut node, &LayoutNode::new(id));
                        }
                        vec![Rc::new(node)]
                    };
                    let steps = match only {
                        None => edited(&self.steps, plainer),
                        Some(only) => {
                            let Some(step) = self.steps.get(only) else { continue };
                            let one = edited(std::slice::from_ref(step), plainer);
                            let mut steps = self.steps.clone();
                            steps.splice(only..=only, one);
                            steps
                        }
                    };
                    found |= self.take_if_other(steps);
                }
            }
        }
        found
    }

    fn take_if_other(&mut self, steps: Vec<Step>) -> bool {
        let same = self.steps.iter().zip(&steps).all(|(old, new)| old.root == new.root);
        !same && self.take(steps)
    }
}

pub(super) fn smallest(steps: Vec<Step>, fault: Fault, units: LayoutUnits) -> (Vec<Step>, Fault) {
    let mut search = Search { steps, fault, units };
    search.steps.truncate(search.fault.step + 1);
    loop {
        while search.fewer_steps() | search.fewer_nodes() {}
        if !search.plainer_nodes() {
            break;
        }
    }
    (search.steps, search.fault)
}
