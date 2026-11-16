#![allow(dead_code, reason = "each test binary uses a subset of the helpers")]
use sytui_engine::{
    LayoutAxis, LayoutLength, LayoutNode, LayoutOverflow, LayoutRequest, LayoutScroll, LayoutSize,
    LayoutViewport,
};

pub(crate) fn request(first_revision: u64, scroll: u32) -> LayoutRequest {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(20);
    root.height = LayoutLength::fixed(2);
    root.direction = LayoutAxis::Row;
    root.gap = 1;
    root.scroll = LayoutScroll { columns: scroll, rows: 0 };

    let mut first = LayoutNode::new(2);
    first.width = LayoutLength::fixed(4);
    first.height = LayoutLength::fixed(1);
    first.content_revision = first_revision;
    // A new revision also re-measures: a layout input changes, so the request takes the
    // partial path even though the fixed size keeps the geometry.
    first.intrinsic =
        Some(LayoutSize { width: if first_revision == 0 { 4 } else { 3 }, height: 1 });

    let mut second = LayoutNode::new(3);
    second.width = LayoutLength::fixed(4);
    second.height = LayoutLength::fixed(1);
    second.intrinsic = Some(LayoutSize { width: 4, height: 1 });

    root.set_children(vec![first, second]);
    LayoutRequest::new(LayoutViewport { columns: 20, rows: 2 }, root)
}

pub(crate) fn wide_request(children: usize, changed_child: Option<usize>) -> LayoutRequest {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(u32::try_from(children).expect("wide request width"));
    root.height = LayoutLength::fixed(1);
    root.direction = LayoutAxis::Row;
    root.set_children((0..children).map(|index| {
        let mut child = LayoutNode::new(u64::try_from(index + 2).expect("wide child ID"));
        child.width = LayoutLength::fixed(1);
        child.height = LayoutLength::fixed(1);
        child.content_revision = u64::from(changed_child == Some(index));
        if changed_child == Some(index) {
            // A re-measured leaf: a layout input changes while the fixed size keeps the geometry.
            child.intrinsic = Some(LayoutSize { width: 1, height: 1 });
        }
        child
    }));
    LayoutRequest::new(
        LayoutViewport { columns: u32::try_from(children).expect("wide viewport"), rows: 1 },
        root,
    )
}

pub(crate) fn measured_scroll_request(width: u32, scroll: u32, heights: &[u32]) -> LayoutRequest {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(width);
    root.height = LayoutLength::fixed(4);
    root.direction = LayoutAxis::Column;
    root.overflow_y = Some(LayoutOverflow::Scroll);
    root.scroll.rows = scroll;
    root.set_children(heights.iter().enumerate().map(|(index, height)| {
        let mut child = LayoutNode::new(u64::try_from(index + 2).expect("scroll child ID"));
        child.width = LayoutLength::fixed(width);
        child.intrinsic = Some(LayoutSize { width, height: *height });
        child
    }));
    LayoutRequest::new(LayoutViewport { columns: width, rows: 4 }, root)
}
