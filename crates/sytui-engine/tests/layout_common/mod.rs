use sytui_engine::{LayoutAxis, LayoutLength, LayoutNode};

pub(crate) fn root(children: Vec<LayoutNode>, width: u32, height: u32) -> LayoutNode {
    let mut node = LayoutNode::new(1);
    node.direction = LayoutAxis::Row;
    node.width = LayoutLength::fixed(width);
    node.height = LayoutLength::fixed(height);
    node.set_children(children);
    node
}

pub(crate) fn placement(
    result: &sytui_engine::LayoutResult,
    id: u64,
) -> sytui_engine::LayoutPlacement {
    let matching = result.placements.all().iter().find(|placement| placement.id == id).copied();
    assert!(matching.is_some(), "contract fixture must contain the requested placement");
    matching.unwrap_or_default()
}

pub(crate) fn column(id: u64, children: Vec<LayoutNode>, height: u32) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.direction = LayoutAxis::Column;
    node.width = LayoutLength::fixed(6);
    node.height = LayoutLength::fixed(height);
    node.set_children(children);
    node
}

/// An empty row that keeps its height in a column with too little room.
pub(crate) fn row(id: u64) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.width = LayoutLength::fixed(6);
    node.height = LayoutLength::fixed(1);
    node.flex_shrink = 0;
    node
}
