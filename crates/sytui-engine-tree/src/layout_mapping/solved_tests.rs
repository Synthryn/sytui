//! Styles mapped and solved together: lengths only the solve can finish.

use std::collections::BTreeMap;
use std::sync::Arc;

use sytui_protocol::{BoundedText, HostHandle, NodeGeneration, NodeId, PropertyValue, SessionId};

use super::LayoutMapper;
use crate::node::RetainedNode;
use crate::tree::EngineState;
use crate::{LayoutAdapter, LayoutCache, LayoutLimits, LayoutRequest, LayoutViewport, NodeKind};

/// A view: its id, its parent's id and its declarations.
type View<'a> = (u64, u64, &'a [(&'a str, &'a str)]);

/// Views as `(id, parent, styles)`, parents first; `parent` 0 is the root, node 1.
fn solve(columns: u32, views: &[View<'_>]) -> BTreeMap<u64, (i32, i32, u32, u32)> {
    solve_with(columns, views, |_, _| {})
}

/// [`solve`] with a last word on each node before it is mapped.
fn solve_with(
    columns: u32,
    views: &[View<'_>],
    adjust: impl Fn(u64, &mut RetainedNode),
) -> BTreeMap<u64, (i32, i32, u32, u32)> {
    let session = SessionId::new(1).expect("session");
    let generation = NodeGeneration::new(1).expect("generation");
    let handle = |id| HostHandle::new(session, NodeId::new(id).expect("node"), generation);
    let root_id = NodeId::new(1).expect("root");
    let mut nodes = BTreeMap::new();
    nodes.insert(root_id, RetainedNode::new(handle(1), NodeKind::Root, None));
    for &(id, parent, styles) in views {
        let parent = NodeId::new(parent.max(1)).expect("parent");
        let mut node = RetainedNode::new(handle(id), NodeKind::View, None);
        node.parent = Some(parent);
        for &(key, value) in styles {
            let value = BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES);
            node.styles.insert(key.into(), PropertyValue::Text(value.expect("style text")));
        }
        adjust(id, &mut node);
        let child = NodeId::new(id).expect("node");
        nodes.get_mut(&parent).expect("parent first").children.push(child);
        nodes.insert(child, node);
    }
    let mut state = EngineState::default();
    for (id, node) in nodes {
        state.nodes.insert(id, Arc::new(node));
    }
    state.roots.push(root_id);
    let viewport = LayoutViewport { columns, rows: 20 };
    let mapped = LayoutMapper::new(LayoutLimits::new(64, 16, 1000).expect("limits"))
        .map_state(&state, &BTreeMap::new(), viewport)
        .expect("maps");
    let ids: Vec<u64> = views.iter().map(|view| view.0).collect();
    let result = LayoutAdapter::new()
        .solve_incremental(&LayoutRequest::new(viewport, mapped), &mut LayoutCache::new(), &ids)
        .expect("solves");
    ids.iter()
        .map(|&id| {
            let rect =
                result.placements.all().iter().find(|entry| entry.id == id).expect("rect").rect;
            (id, (rect.x, rect.y, rect.width, rect.height))
        })
        .collect()
}

#[test]
fn lengths_with_a_percentage_in_a_flexed_pane_follow_the_solved_width() {
    let ch = |cells: i32| format!("sum(0,0,0,0,0,{cells})");
    let (forty, ten, two, zero) = (ch(40), ch(10), ch(2), ch(0));
    let row = ("height", "sum(16,0,0,0,0,0)");
    let rects = solve(
        40,
        &[
            (2, 0, &[("width", &forty), ("flexDirection", "row")]),
            (3, 2, &[("flex-grow", "1"), ("flex-basis", &zero), ("flexDirection", "column")]),
            (4, 2, &[("width", &ten), row]),
            (5, 3, &[("maxWidth", "sum(0,100,0,0,0,-4)"), row]),
            (6, 3, &[("margin-left", "sum(0,50,0,0,0,-1)"), ("width", &two), row]),
            (7, 3, &[("width", "min(sum(0,100,0,0,0,0),sum(0,0,0,0,0,40))"), row]),
            (8, 3, &[("width", "max(sum(0,50,0,0,0,0),sum(0,0,0,0,0,4))"), row]),
            (9, 3, &[("position", "relative"), ("left", "sum(0,50,0,0,0,-1)"), row]),
            (10, 3, &[("flexDirection", "row")]),
            (11, 10, &[("flex-basis", "sum(0,50,0,0,0,-1)"), row]),
            (12, 3, &[("minWidth", "sum(0,100,0,0,0,-4)"), ("alignSelf", "start"), row]),
            (13, 3, &[("paddingLeft", "sum(0,10,0,0,0,0)")]),
            (14, 13, &[row]),
        ],
    );
    assert_eq!(rects[&3].2, 30);
    assert_eq!(rects[&5].2, 26, "max-width");
    assert_eq!(rects[&6].0, 14, "margin-left");
    assert_eq!(rects[&7].2, 30, "min()");
    assert_eq!(rects[&8].2, 15, "max()");
    assert_eq!(rects[&9].0, 14, "left");
    assert_eq!(rects[&11].2, 14, "flex-basis");
    assert_eq!(rects[&12].2, 26, "min-width");
    assert_eq!(rects[&14].0, 3, "padding-left");
}

#[test]
fn a_keyword_width_shrinks_a_block_box_to_its_content() {
    for keyword in ["fit-content", "max-content", "min-content"] {
        let rects = solve(
            40,
            &[
                (2, 0, &[("display", "block")]),
                (3, 2, &[("width", keyword), ("display", "block")]),
                (4, 3, &[("width", "sum(0,0,0,0,0,8)"), ("height", "sum(16,0,0,0,0,0)")]),
            ],
        );
        assert_eq!(rects[&3].2, 8, "{keyword}");
    }
}

#[test]
fn a_text_area_nothing_sizes_is_twenty_columns_within_its_container() {
    for container in [30, 10] {
        for (direction, align) in [("row", "stretch"), ("column", "start"), ("column", "stretch")] {
            let cells = format!("sum(0,0,0,0,0,{container})");
            let styles =
                [("width", cells.as_str()), ("flexDirection", direction), ("alignItems", align)];
            let rects = solve_with(40, &[(2, 0, &styles), (3, 2, &[])], |id, node| {
                if id == 3 {
                    node.kind = NodeKind::Text;
                    let value = BoundedText::try_from_str(&"word ".repeat(40), 1000);
                    let value = value.expect("value");
                    node.text = Some(value.as_str().into());
                    node.properties.insert("value".into(), PropertyValue::Text(value));
                    node.properties.insert("inputWrap".into(), PropertyValue::Bool(true));
                }
            });
            let stretched = direction == "column" && align == "stretch";
            let width = if stretched { container } else { container.min(20) };
            assert_eq!(rects[&3].2, width, "{direction} {align} in {container}");
        }
    }
}
