//! Changes to a layout tree that keep what they leave alone shared, as a mapped page does.

use std::rc::Rc;

use sytui_engine::LayoutNode;

/// The child indexes that lead from `root` to the node `id`.
fn path(root: &LayoutNode, id: u64) -> Option<Vec<usize>> {
    if root.id == id {
        return Some(Vec::new());
    }
    root.children.iter().enumerate().find_map(|(index, child)| {
        let mut rest = path(child, id)?;
        rest.insert(0, index);
        Some(rest)
    })
}

/// Changes the node `id`; the nodes around it are copied, all others stay shared.
pub(crate) fn edit(root: &mut LayoutNode, id: u64, change: impl FnOnce(&mut LayoutNode)) {
    let Some(path) = path(root, id) else { return };
    let mut node = root;
    for index in path {
        node = node.child_mut(index);
    }
    change(node);
}

pub(crate) fn find(root: &LayoutNode, id: u64) -> Option<&LayoutNode> {
    let mut node = root;
    for index in path(root, id)? {
        node = node.children.get(index)?;
    }
    Some(node)
}

pub(crate) fn parent_of(root: &LayoutNode, id: u64) -> Option<u64> {
    let mut path = path(root, id)?;
    path.pop()?;
    let mut node = root;
    for index in path {
        node = node.children.get(index)?;
    }
    Some(node.id)
}

/// Takes the node `id` out of its parent.
pub(super) fn take(root: &mut LayoutNode, id: u64) -> Option<Rc<LayoutNode>> {
    let parent = parent_of(root, id)?;
    let mut taken = None;
    edit(root, parent, |parent| {
        if let Some(index) = parent.children.iter().position(|child| child.id == id) {
            taken = Some(parent.children.remove(index));
        }
    });
    taken
}

/// Calls `visit` for `node` and everything in it, in document order.
pub(super) fn each<'a>(node: &'a LayoutNode, visit: &mut impl FnMut(&'a LayoutNode)) {
    visit(node);
    for child in &node.children {
        each(child, visit);
    }
}

/// The ids of `node` and everything in it for which `wanted` holds.
pub(super) fn ids(node: &LayoutNode, wanted: impl Fn(&LayoutNode) -> bool) -> Vec<u64> {
    let mut found = Vec::new();
    each(node, &mut |node| {
        if wanted(node) {
            found.push(node.id);
        }
    });
    found
}

/// The ids of the menu `root` and everything in it, without the menus mounted in it.
pub(super) fn ids_in_menu(root: &LayoutNode) -> Vec<u64> {
    let mut found = vec![root.id];
    for child in root.children.iter().filter(|child| !child.overlay) {
        found.extend(ids_in_menu(child));
    }
    found
}
