use std::collections::BTreeMap;

use super::limits::LayoutError;
use super::model::{LayoutNode, LayoutPlacement};

pub(crate) fn build_placement_ranges(
    node: &LayoutNode,
    placements: &[LayoutPlacement],
) -> Result<BTreeMap<u64, (usize, usize)>, LayoutError> {
    fn visit(
        node: &LayoutNode,
        placements: &[LayoutPlacement],
        cursor: &mut usize,
        ranges: &mut BTreeMap<u64, (usize, usize)>,
    ) -> Result<(), LayoutError> {
        let start = *cursor;
        let placement = placements
            .get(*cursor)
            .ok_or_else(|| LayoutError::invalid("layout placement range is incomplete"))?;
        if placement.id != node.id || placement.is_overlay {
            return Err(LayoutError::invalid("layout placement order is not retained preorder"));
        }
        *cursor = (*cursor).saturating_add(1);
        for child in &node.children {
            visit(child, placements, cursor, ranges)?;
        }
        ranges.insert(node.id, (start, *cursor));
        Ok(())
    }

    let mut cursor = 0;
    let mut ranges = BTreeMap::new();
    visit(node, placements, &mut cursor, &mut ranges)?;
    Ok(ranges)
}

pub(crate) fn build_node_paths(
    node: &LayoutNode,
) -> Result<BTreeMap<(u64, u64), Vec<usize>>, LayoutError> {
    fn visit(
        node: &LayoutNode,
        path: &mut Vec<usize>,
        paths: &mut BTreeMap<(u64, u64), Vec<usize>>,
    ) -> Result<(), LayoutError> {
        let key = (node.id, node.generation);
        if paths.insert(key, path.clone()).is_some() {
            return Err(LayoutError::invalid("layout node path identity is duplicated"));
        }
        for (index, child) in node.children.iter().enumerate() {
            path.push(index);
            visit(child, path, paths)?;
            path.pop();
        }
        Ok(())
    }

    let mut paths = BTreeMap::new();
    visit(node, &mut Vec::new(), &mut paths)?;
    Ok(paths)
}

pub(crate) fn node_at_path<'node>(
    root: &'node LayoutNode,
    path: &[usize],
) -> Option<&'node LayoutNode> {
    path.iter().try_fold(root, |node, index| node.children.get(*index).map(|child| &**child))
}
