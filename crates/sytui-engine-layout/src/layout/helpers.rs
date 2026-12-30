//! Small shared helpers: rectangle intersection and the hashers behind reuse fingerprints.

use super::model::{
    LayoutAlign, LayoutAxis, LayoutInset, LayoutInsets, LayoutJustify, LayoutLength, LayoutNode,
    LayoutOverflow, LayoutPosition, LayoutPositionInsets, LayoutRect, LayoutScrollAxes,
};
use super::style::LayoutDisplay;

/// The cells a box shows in where nothing clips it: its border box, and its text past a side of
/// that: the right one, or the left one where the text runs from right to left.
pub(crate) fn shown_rect(rect: LayoutRect, content: LayoutRect) -> LayoutRect {
    let past =
        i64::from(content.x) + i64::from(content.width) - i64::from(rect.x) - i64::from(rect.width);
    if content.width == 0 || (past <= 0 && content.x >= rect.x) {
        return rect;
    }
    let x = rect.x.min(content.x);
    let more = past.max(0) + i64::from(rect.x) - i64::from(x);
    LayoutRect {
        x,
        width: rect.width.saturating_add(u32::try_from(more).unwrap_or(u32::MAX)),
        ..rect
    }
}

pub(crate) fn intersect(left: Option<LayoutRect>, right: LayoutRect) -> Option<LayoutRect> {
    let left = left?;
    let right_edge = i64::from(right.x) + i64::from(right.width);
    let right_bottom = i64::from(right.y) + i64::from(right.height);
    let left_edge = i64::from(left.x) + i64::from(left.width);
    let left_bottom = i64::from(left.y) + i64::from(left.height);
    let x = i64::from(left.x).max(i64::from(right.x));
    let y = i64::from(left.y).max(i64::from(right.y));
    let end_x = left_edge.min(right_edge);
    let end_y = left_bottom.min(right_bottom);
    if end_x <= x || end_y <= y {
        return None;
    }
    Some(LayoutRect {
        x: i32::try_from(x).ok()?,
        y: i32::try_from(y).ok()?,
        width: u32::try_from(end_x - x).ok()?,
        height: u32::try_from(end_y - y).ok()?,
    })
}

pub(crate) fn is_visible(rect: Option<LayoutRect>) -> bool {
    rect.is_some_and(|rect| rect.width > 0 && rect.height > 0)
}

const MIX: u64 = 0x517c_c1b7_2722_0a95;

/// Folds one word into `hash`. Fingerprints only gate reuse that still compares the nodes, so
/// they need spread, not collision resistance.
pub(crate) fn fingerprint_u64(hash: &mut u64, value: u64) {
    *hash = (hash.rotate_left(5) ^ value).wrapping_mul(MIX);
}

/// Multiplicative hasher for engine-local integer keys, which no caller chooses adversarially.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct IdHasher(u64);

impl std::hash::Hasher for IdHasher {
    fn finish(&self) -> u64 {
        self.0
    }

    fn write(&mut self, bytes: &[u8]) {
        for chunk in bytes.chunks(8) {
            let mut word = [0_u8; 8];
            word[..chunk.len()].copy_from_slice(chunk);
            fingerprint_u64(&mut self.0, u64::from_le_bytes(word));
        }
    }

    fn write_u8(&mut self, i: u8) {
        fingerprint_u64(&mut self.0, u64::from(i));
    }

    fn write_u16(&mut self, i: u16) {
        fingerprint_u64(&mut self.0, u64::from(i));
    }

    fn write_u32(&mut self, i: u32) {
        fingerprint_u64(&mut self.0, u64::from(i));
    }

    fn write_u64(&mut self, i: u64) {
        fingerprint_u64(&mut self.0, i);
    }

    fn write_usize(&mut self, i: usize) {
        fingerprint_u64(&mut self.0, u64::try_from(i).unwrap_or(u64::MAX));
    }
}

pub(crate) type IdMap<K, V> =
    std::collections::HashMap<K, V, std::hash::BuildHasherDefault<IdHasher>>;
pub(crate) type IdSet<K> = std::collections::HashSet<K, std::hash::BuildHasherDefault<IdHasher>>;

pub(crate) fn fingerprint_bool(hash: &mut u64, value: bool) {
    fingerprint_u64(hash, u64::from(value));
}

pub(crate) fn fingerprint_option_u64(hash: &mut u64, value: Option<u64>) {
    match value {
        Some(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_u64(hash, value);
        }
        None => fingerprint_u64(hash, 0),
    }
}

pub(crate) fn fingerprint_rect(hash: &mut u64, rect: LayoutRect) {
    fingerprint_i32(hash, rect.x);
    fingerprint_i32(hash, rect.y);
    fingerprint_u64(hash, u64::from(rect.width));
    fingerprint_u64(hash, u64::from(rect.height));
}

pub(crate) fn fingerprint_i32(hash: &mut u64, value: i32) {
    fingerprint_u64(hash, u64::from_ne_bytes(i64::from(value).to_ne_bytes()));
}

pub(crate) fn fingerprint_option_u32(hash: &mut u64, value: Option<u32>) {
    match value {
        Some(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_u64(hash, u64::from(value));
        }
        None => fingerprint_u64(hash, 0),
    }
}

pub(crate) fn fingerprint_option_layout_align(hash: &mut u64, value: Option<LayoutAlign>) {
    match value {
        Some(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_layout_align(hash, value);
        }
        None => fingerprint_u64(hash, 0),
    }
}

pub(crate) fn fingerprint_insets(hash: &mut u64, insets: LayoutInsets) {
    fingerprint_u64(hash, u64::from(insets.top));
    fingerprint_u64(hash, u64::from(insets.right));
    fingerprint_u64(hash, u64::from(insets.bottom));
    fingerprint_u64(hash, u64::from(insets.left));
}

pub(crate) fn fingerprint_layout_axis(hash: &mut u64, axis: LayoutAxis) {
    fingerprint_u64(
        hash,
        match axis {
            LayoutAxis::Row => 0,
            LayoutAxis::Column => 1,
        },
    );
}

pub(crate) fn fingerprint_layout_position(hash: &mut u64, position: LayoutPosition) {
    fingerprint_u64(
        hash,
        match position {
            LayoutPosition::Static => 0,
            LayoutPosition::Relative => 1,
            LayoutPosition::Absolute => 2,
            LayoutPosition::Fixed => 3,
            LayoutPosition::Sticky => 4,
        },
    );
}

pub(crate) fn fingerprint_position_insets(hash: &mut u64, insets: LayoutPositionInsets) {
    for inset in [insets.top, insets.right, insets.bottom, insets.left] {
        match inset {
            LayoutInset::Unset => fingerprint_u64(hash, 0),
            LayoutInset::Auto => fingerprint_u64(hash, 1),
            LayoutInset::Fixed(value) => {
                fingerprint_u64(hash, 2);
                fingerprint_u64(hash, u64::from(value));
            }
            LayoutInset::Percent(value) => {
                fingerprint_u64(hash, 3);
                fingerprint_i32(hash, value);
            }
            LayoutInset::Signed(value) => {
                fingerprint_u64(hash, 4);
                fingerprint_i32(hash, value);
            }
        }
    }
}

pub(crate) fn fingerprint_layout_justify(hash: &mut u64, justify: LayoutJustify) {
    fingerprint_u64(
        hash,
        match justify {
            LayoutJustify::Start => 0,
            LayoutJustify::Center => 1,
            LayoutJustify::End => 2,
            LayoutJustify::SpaceBetween => 3,
            LayoutJustify::SpaceAround => 4,
            LayoutJustify::SpaceEvenly => 5,
            LayoutJustify::Stretch => 6,
            LayoutJustify::SafeCenter => 7,
            LayoutJustify::SafeEnd => 8,
        },
    );
}

pub(crate) fn fingerprint_layout_align(hash: &mut u64, align: LayoutAlign) {
    fingerprint_u64(
        hash,
        match align {
            LayoutAlign::Start => 0,
            LayoutAlign::Center => 1,
            LayoutAlign::End => 2,
            LayoutAlign::Stretch => 3,
            LayoutAlign::Baseline => 4,
            LayoutAlign::SpaceBetween => 5,
            LayoutAlign::SpaceAround => 6,
            LayoutAlign::SpaceEvenly => 7,
            LayoutAlign::SafeCenter => 8,
            LayoutAlign::SafeEnd => 9,
        },
    );
}

pub(crate) fn fingerprint_layout_overflow(hash: &mut u64, overflow: LayoutOverflow) {
    fingerprint_u64(
        hash,
        match overflow {
            LayoutOverflow::Clip => 0,
            LayoutOverflow::Scroll => 1,
            LayoutOverflow::Visible => 2,
            LayoutOverflow::Hidden => 3,
        },
    );
}

pub(crate) fn fingerprint_option_layout_overflow(hash: &mut u64, overflow: Option<LayoutOverflow>) {
    match overflow {
        Some(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_layout_overflow(hash, value);
        }
        None => fingerprint_u64(hash, 0),
    }
}

pub(crate) fn fingerprint_layout_length(hash: &mut u64, length: LayoutLength) {
    match length {
        LayoutLength::Fixed(value) => {
            fingerprint_u64(hash, 0);
            fingerprint_u64(hash, u64::from(value));
        }
        LayoutLength::Percent(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_u64(hash, u64::from(value));
        }
        LayoutLength::Auto => fingerprint_u64(hash, 2),
        LayoutLength::Flex { grow, shrink } => {
            fingerprint_u64(hash, 3);
            fingerprint_u64(hash, u64::from(grow));
            fingerprint_u64(hash, u64::from(shrink));
        }
    }
}

pub(crate) fn authored_overflow(node: &LayoutNode) -> (LayoutOverflow, LayoutOverflow) {
    (node.overflow_x.unwrap_or(node.overflow), node.overflow_y.unwrap_or(node.overflow))
}

/// The overflow of each axis as CSS computes it: beside an axis that scrolls or hides, `visible`
/// scrolls once its content is too long and `clip` hides.
pub(crate) fn overflow_axes(node: &LayoutNode) -> (LayoutOverflow, LayoutOverflow) {
    let (horizontal, vertical) = authored_overflow(node);
    if !horizontal.contains() && !vertical.contains() {
        return (horizontal, vertical);
    }
    let computed = |overflow| match overflow {
        LayoutOverflow::Visible => LayoutOverflow::Scroll,
        LayoutOverflow::Clip => LayoutOverflow::Hidden,
        LayoutOverflow::Hidden | LayoutOverflow::Scroll => overflow,
    };
    (computed(horizontal), computed(vertical))
}

/// Whether what a leaf shows is cut or scaled into its box, so none of it overflows: pictures,
/// and text that ends in an ellipsis.
pub(crate) fn fills_its_box(node: &LayoutNode) -> bool {
    node.children.is_empty()
        && node
            .text
            .as_ref()
            .is_none_or(|text| text.policy.truncate || text.policy.line_clamp.is_some())
}

/// The axes, columns first, on which what overflows `node` counts as overflow of its parent.
pub(crate) fn overflow_escapes(node: &LayoutNode) -> (bool, bool) {
    let (horizontal, vertical) = overflow_axes(node);
    if fills_its_box(node) || horizontal.contains() || vertical.contains() {
        return (false, false);
    }
    (horizontal == LayoutOverflow::Visible, vertical == LayoutOverflow::Visible)
}

/// The axes a person can scroll.
pub(crate) fn user_scroll_axes(node: &LayoutNode) -> LayoutScrollAxes {
    let (horizontal, vertical) = overflow_axes(node);
    LayoutScrollAxes {
        columns: horizontal == LayoutOverflow::Scroll,
        rows: vertical == LayoutOverflow::Scroll,
    }
}

/// The scrolling axes whose start is their far edge, by a reversed main axis or a right-to-left
/// direction: such a container opens scrolled to that edge.
pub(crate) fn reversed_axes(node: &LayoutNode) -> LayoutScrollAxes {
    let reversed = node.reverse && node.display == LayoutDisplay::Flex;
    let scrolls = scroll_axes(node);
    LayoutScrollAxes {
        columns: (reversed && node.direction == LayoutAxis::Row) != node.rtl && scrolls.columns,
        rows: reversed && node.direction == LayoutAxis::Column && scrolls.rows,
    }
}

pub(crate) fn scroll_axes(node: &LayoutNode) -> LayoutScrollAxes {
    let (horizontal, vertical) = overflow_axes(node);
    let shorthand_clip = node.overflow == LayoutOverflow::Clip
        && node.overflow_x.is_none()
        && node.overflow_y.is_none();
    LayoutScrollAxes {
        columns: horizontal.contains() || (shorthand_clip && horizontal == LayoutOverflow::Clip),
        rows: vertical.contains() || (shorthand_clip && vertical == LayoutOverflow::Clip),
    }
}

pub(crate) fn scrollbar_gutters(node: &LayoutNode) -> (u32, u32) {
    let (horizontal, vertical) = authored_overflow(node);
    (
        if vertical.reserves_scrollbar() { node.scrollbar_width } else { 0 },
        if horizontal.reserves_scrollbar() { node.scrollbar_width } else { 0 },
    )
}

/// The CSS clip rectangle of an `overflow` container: its padding box. `content` is the node's
/// content rectangle; padding is added back on each side, except the side of an axis that
/// reserves a scrollbar gutter, where the gutter takes the padding's place: the far one, or the
/// left one where the inline axis starts at the right.
pub(crate) fn padding_clip_rect(content: LayoutRect, node: &LayoutNode) -> LayoutRect {
    let (gutter_columns, gutter_rows) = scrollbar_gutters(node);
    let padding = node.padding;
    let far = |gutter: u32, pad: u32| if gutter == 0 { i64::from(pad) } else { 0 };
    let (left_gutter, right_gutter) =
        if node.rtl { (gutter_columns, 0) } else { (0, gutter_columns) };
    let left = i64::from(content.x) - far(left_gutter, padding.left);
    let top = i64::from(content.y) - i64::from(padding.top);
    let right = i64::from(content.x) + i64::from(content.width) + far(right_gutter, padding.right);
    let bottom =
        i64::from(content.y) + i64::from(content.height) + far(gutter_rows, padding.bottom);
    let clamp =
        |value: i64| i32::try_from(value).unwrap_or(if value < 0 { i32::MIN } else { i32::MAX });
    let (left, top) = (clamp(left), clamp(top));
    LayoutRect {
        x: left,
        y: top,
        width: u32::try_from((i64::from(clamp(right)) - i64::from(left)).max(0))
            .unwrap_or(u32::MAX),
        height: u32::try_from((i64::from(clamp(bottom)) - i64::from(top)).max(0))
            .unwrap_or(u32::MAX),
    }
}

impl LayoutNode {
    /// The clip the boxes inside this node take: `inherited` narrowed by its overflow, when its
    /// content box is at `content`.
    #[must_use]
    pub fn child_clip(
        &self,
        content: LayoutRect,
        inherited: Option<LayoutRect>,
    ) -> Option<LayoutRect> {
        clip_for_axes(
            inherited,
            padding_clip_rect(content, self),
            overflow_axes(self),
            scrollbar_gutters(self) != (0, 0),
        )
    }
}

pub(crate) fn clip_for_axes(
    inherited: Option<LayoutRect>,
    padding_box: LayoutRect,
    (horizontal, vertical): (LayoutOverflow, LayoutOverflow),
    reserve_gutter: bool,
) -> Option<LayoutRect> {
    let inherited = inherited?;
    let horizontal = if !reserve_gutter && !horizontal.clips() {
        inherited
    } else {
        intersect(
            Some(inherited),
            LayoutRect {
                x: padding_box.x,
                y: inherited.y,
                width: padding_box.width,
                height: inherited.height,
            },
        )?
    };
    if !reserve_gutter && !vertical.clips() {
        Some(horizontal)
    } else {
        intersect(
            Some(horizontal),
            LayoutRect {
                x: horizontal.x,
                y: padding_box.y,
                width: horizontal.width,
                height: padding_box.height,
            },
        )
    }
}

pub(crate) fn fingerprint_hashed_value<T: std::hash::Hash>(value: &T) -> u64 {
    use std::hash::Hasher;
    let mut hasher = IdHasher::default();
    value.hash(&mut hasher);
    hasher.finish()
}

pub(crate) fn fingerprint_hashed<T: std::hash::Hash>(hash: &mut u64, value: &T) {
    fingerprint_u64(hash, fingerprint_hashed_value(value));
}
