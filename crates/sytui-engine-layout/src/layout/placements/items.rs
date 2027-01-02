//! The boxes of a layout as they are kept: each in the coordinates of its frame, in units.

use std::ops::Range;
use std::sync::OnceLock;

use sytui_engine_core::SharedList;

use super::clip::Clip;
use super::frames::{Frames, Standing, VIEWPORT, place, port_of};
use crate::layout::helpers::{
    fingerprint_bool, fingerprint_hashed, fingerprint_i32, fingerprint_option_u64,
    fingerprint_rect, fingerprint_u64, shown_rect,
};
use crate::layout::limits::LayoutError;
use crate::layout::model::{
    LayoutInsets, LayoutNode, LayoutPlacement, LayoutPosition, LayoutRect, LayoutScroll,
    LayoutScrollAxes, LayoutSize,
};
use crate::layout::scroll_style::{LayoutScrollSnap, LayoutScrollStyle};

/// The boxes of one layout: those of its tree in preorder, then the copies in overlays.
pub(crate) type Items = SharedList<Item, ItemFacts>;

/// What a block of boxes is asked more than once.
#[derive(Debug, Default)]
pub(crate) struct ItemFacts {
    pub(super) digest: OnceLock<u64>,
    /// For each frame that boxes of the block are in, a region around all they show; see `view`.
    pub(super) reach: OnceLock<Box<[(u32, Clip)]>>,
    half_rows: OnceLock<bool>,
    /// The places in the block of the boxes that snap or are snapped to.
    snaps: OnceLock<Box<[u32]>>,
}

#[expect(clippy::struct_excessive_bools, reason = "independent traits of one box")]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Item {
    pub(crate) id: u64,
    pub(crate) generation: u64,
    pub(crate) owner_id: Option<u64>,
    pub(crate) rect: LayoutRect,
    pub(crate) content_rect: LayoutRect,
    /// What the boxes around it clip, short of what the clips of its frames do.
    pub(crate) clip: Clip,
    pub(crate) scroll_extent: LayoutSize,
    pub(crate) scroll_style: LayoutScrollStyle,
    pub(crate) padding: LayoutInsets,
    pub(crate) paint_lift: i32,
    pub(crate) column_shift: i32,
    pub(crate) row_shift: i32,
    pub(crate) z_index: i32,
    pub(crate) frame: u32,
    /// The axes on which the box around it scrolls, where text counts in full.
    pub(crate) scrolls: LayoutScrollAxes,
    /// The frame it opened as a scroll container; the viewport for any other box.
    pub(crate) port: u32,
    pub(crate) scroll_axes: LayoutScrollAxes,
    pub(crate) user_scroll_axes: LayoutScrollAxes,
    pub(crate) is_overlay: bool,
    pub(crate) cell_fallback: bool,
    /// Its copies in an overlay show instead of it.
    pub(crate) hidden: bool,
    /// Whether the rows its container shows may be told from it: it is in flow and does not stick.
    pub(crate) can_anchor: bool,
}

/// `rect` moved by `by`; an error past the range of coordinates.
pub(crate) fn moved_rect(rect: LayoutRect, by: (i64, i64)) -> Result<LayoutRect, LayoutError> {
    let along = |start: i32, by: i64| {
        i32::try_from(i64::from(start) + by).map_err(|_| LayoutError::overflow())
    };
    Ok(LayoutRect { x: along(rect.x, by.0)?, y: along(rect.y, by.1)?, ..rect })
}

/// `rect` moved by `by` as far as coordinates go.
fn placed_rect(rect: LayoutRect, by: (i64, i64)) -> LayoutRect {
    let along = |start: i32, by: i64| {
        let at = i64::from(start) + by;
        i32::try_from(at).unwrap_or(if at < 0 { i32::MIN } else { i32::MAX })
    };
    LayoutRect { x: along(rect.x, by.0), y: along(rect.y, by.1), ..rect }
}

impl Item {
    /// The box of `node` in the viewport, with nothing around it.
    pub(crate) fn of(node: &LayoutNode, rect: LayoutRect, content_rect: LayoutRect) -> Self {
        Self {
            id: node.id,
            generation: node.generation,
            owner_id: None,
            rect,
            content_rect,
            clip: Clip::EVERYWHERE,
            scroll_extent: LayoutSize { width: content_rect.width, height: content_rect.height },
            scroll_style: node.scroll_style,
            padding: node.padding,
            paint_lift: 0,
            column_shift: 0,
            row_shift: 0,
            z_index: 0,
            frame: VIEWPORT,
            port: VIEWPORT,
            scroll_axes: LayoutScrollAxes::default(),
            user_scroll_axes: LayoutScrollAxes::default(),
            is_overlay: false,
            cell_fallback: false,
            hidden: false,
            scrolls: LayoutScrollAxes::default(),
            can_anchor: node.is_in_flow()
                && node.position != LayoutPosition::Sticky
                && !node.scroll_style.unanchored,
        }
    }

    pub(crate) fn moved(self, by: (i64, i64)) -> Result<Self, LayoutError> {
        Ok(Self {
            rect: moved_rect(self.rect, by)?,
            content_rect: moved_rect(self.content_rect, by)?,
            clip: self.clip.moved(by),
            ..self
        })
    }

    /// What it shows in where nothing clips it, in its frame.
    pub(crate) fn shown(&self) -> Clip {
        if self.hidden {
            return Clip::NOTHING;
        }
        // An overlay shows nothing past the box it copies.
        Clip::of(if self.is_overlay { self.rect } else { shown_rect(self.rect, self.content_rect) })
    }

    /// What of it shows in the viewport, its frame standing at `standing`.
    pub(crate) fn clipped(&self, standing: &Standing) -> Clip {
        let clip = self.clip.moved(standing.at).intersect(standing.clip);
        self.shown().moved(standing.at).intersect(clip)
    }

    pub(crate) fn offset(&self, frames: &Frames) -> LayoutScroll {
        port_of(frames, self.port).map_or_else(LayoutScroll::default, |port| port.offset)
    }

    /// The box at `source_order` in the viewport, in units.
    pub(super) fn told(
        &self,
        source_order: usize,
        standing: &Standing,
        scroll_offset: LayoutScroll,
    ) -> LayoutPlacement {
        let clipped_rect = self.clipped(standing).rect();
        LayoutPlacement {
            id: self.id,
            generation: self.generation,
            owner_id: self.owner_id,
            rect: placed_rect(self.rect, standing.at),
            content_rect: placed_rect(self.content_rect, standing.at),
            clipped_rect,
            inherited_clip: self.clip.moved(standing.at).intersect(standing.clip).rect(),
            scroll_extent: self.scroll_extent,
            scroll_offset,
            scroll_axes: self.scroll_axes,
            user_scroll_axes: self.user_scroll_axes,
            scroll_style: self.scroll_style,
            padding: self.padding,
            visible: clipped_rect.is_some(),
            is_overlay: self.is_overlay,
            cell_fallback: self.cell_fallback,
            paint_lift: self.paint_lift,
            column_shift: self.column_shift,
            row_shift: self.row_shift,
            z_index: self.z_index,
            source_order,
        }
    }

    /// Four independent chains keep the multiplies of one box, and those of the next, in flight
    /// together instead of serializing every word.
    fn digest(&self) -> u64 {
        let mut lanes = [14_695_981_039_346_656_037_u64; 4];
        fingerprint_u64(&mut lanes[0], self.id);
        fingerprint_u64(&mut lanes[0], self.generation);
        fingerprint_option_u64(&mut lanes[0], self.owner_id);
        fingerprint_rect(&mut lanes[1], self.rect);
        fingerprint_rect(&mut lanes[1], self.content_rect);
        fingerprint_u64(&mut lanes[1], u64::from(self.frame) << 32 | u64::from(self.port));
        for edge in [self.clip.left, self.clip.top, self.clip.right, self.clip.bottom] {
            fingerprint_i32(&mut lanes[2], edge);
        }
        for shift in [self.paint_lift, self.column_shift, self.row_shift, self.z_index] {
            fingerprint_i32(&mut lanes[2], shift);
        }
        fingerprint_u64(&mut lanes[3], u64::from(self.scroll_extent.width));
        fingerprint_u64(&mut lanes[3], u64::from(self.scroll_extent.height));
        for trait_of in [
            self.scroll_axes.columns,
            self.scroll_axes.rows,
            self.user_scroll_axes.columns,
            self.user_scroll_axes.rows,
            self.is_overlay,
            self.cell_fallback,
            self.hidden,
            self.can_anchor,
        ] {
            fingerprint_bool(&mut lanes[3], trait_of);
        }
        if self.scroll_style != LayoutScrollStyle::default() {
            fingerprint_hashed(&mut lanes[0], &self.scroll_style);
        }
        if self.padding != LayoutInsets::default() {
            fingerprint_hashed(&mut lanes[0], &self.padding);
        }
        let mut digest = lanes[0];
        for (lane, turn) in lanes.iter().skip(1).zip([13, 26, 39]) {
            fingerprint_u64(&mut digest, lane.rotate_left(turn));
        }
        digest
    }
}

/// Whether any box stands, or holds its content, half a row off its cells.
pub(super) fn have_half_rows(items: &Items) -> bool {
    items.blocks().any(|(_, held, facts)| {
        let off = |item: &Item| item.row_shift != 0 || item.paint_lift != 0;
        *facts.half_rows.get_or_init(|| held.iter().any(off))
    })
}

/// The nodes' boxes in `range` that snap or are snapped to, with their positions.
pub(super) fn snapping(
    items: &Items,
    range: Range<usize>,
) -> impl Iterator<Item = (usize, LayoutScrollSnap)> + '_ {
    let (first, end) = (range.start, range.end);
    items
        .blocks()
        .filter(move |(start, held, _)| *start < end && start + held.len() > first)
        .flat_map(|(start, held, facts)| {
            let snaps = facts.snaps.get_or_init(|| {
                let snaps = |item: &Item| {
                    !item.is_overlay && item.scroll_style.snap != LayoutScrollSnap::default()
                };
                (0_u32..).zip(held).filter(|(_, item)| snaps(item)).map(|(at, _)| at).collect()
            });
            snaps.iter().filter_map(move |at| {
                let at = place(*at);
                Some((start + at, held.get(at)?.scroll_style.snap))
            })
        })
        .filter(move |(index, _)| (first..end).contains(index))
}

pub(super) fn digest(items: &Items) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    for (_, held, facts) in items.blocks() {
        let digest = facts.digest.get_or_init(|| {
            let mut hash = 14_695_981_039_346_656_037_u64;
            for item in held {
                fingerprint_u64(&mut hash, item.digest());
            }
            hash
        });
        fingerprint_u64(&mut hash, *digest);
    }
    hash
}
