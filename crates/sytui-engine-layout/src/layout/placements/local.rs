//! The boxes and frames of a layout as they are kept, for readers that keep them that way too.

use std::collections::BTreeSet;
use std::ops::Range;

use sytui_engine_core::SHARED_BLOCK;

use super::LayoutPlacements;
use super::clip::Clip;
use super::frames::{Frame, FrameKind, VIEWPORT, place, port_of};
use super::items::Item;
use crate::layout::model::{LayoutRect, LayoutScroll, LayoutScrollAxes, LayoutSize};
use crate::layout::scroll_style::LayoutScrollStyle;

/// What a clip lets through, in the coordinates of a frame.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LocalClip {
    /// All of it.
    Everywhere,
    /// What is in the rectangle. An axis that is not clipped runs from [`Self::OPEN_START`] over
    /// [`Self::OPEN_SIZE`].
    Rect(LayoutRect),
    /// None of it.
    Nothing,
}

impl LocalClip {
    /// Where an axis that is not clipped begins.
    pub const OPEN_START: i32 = -(1 << 30);
    /// How far an axis that is not clipped reaches.
    pub const OPEN_SIZE: u32 = 1 << 31;

    fn of(clip: Clip) -> Self {
        if clip == Clip::EVERYWHERE {
            return Self::Everywhere;
        }
        let Some(mut rect) = clip.rect() else { return Self::Nothing };
        if (clip.left, clip.right) == (i32::MIN, i32::MAX) {
            (rect.x, rect.width) = (Self::OPEN_START, Self::OPEN_SIZE);
        }
        if (clip.top, clip.bottom) == (i32::MIN, i32::MAX) {
            (rect.y, rect.height) = (Self::OPEN_START, Self::OPEN_SIZE);
        }
        Self::Rect(rect)
    }
}

/// A placement in the coordinates of its frame, in the units of the solve. A node that an overlay
/// shows elsewhere stands where its copy does.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct LocalPlacement {
    /// Identity of the node, or of the overlay.
    pub id: u64,
    /// Generation of the node.
    pub generation: u64,
    /// The node around it, or the one an overlay belongs to.
    pub owner_id: Option<u64>,
    /// Border box.
    pub rect: LayoutRect,
    /// Content box.
    pub content_rect: LayoutRect,
    /// What the boxes around it clip, short of what the clips of its frames do.
    pub clip: LocalClip,
    /// Of everything in it that can be scrolled to.
    pub scroll_extent: LayoutSize,
    /// How it scrolls and is scrolled to.
    pub scroll_style: LayoutScrollStyle,
    /// The axes it scrolls along.
    pub scroll_axes: LayoutScrollAxes,
    /// Those of them the user can scroll along.
    pub user_scroll_axes: LayoutScrollAxes,
    /// Stacking order along the z axis.
    pub z_index: i32,
    /// Whether it is that of an overlay.
    pub is_overlay: bool,
    /// Number of the frame it stands in.
    pub frame: usize,
    /// Number of the frame its content stands in when it is a scroll container, else 0.
    pub port: usize,
}

/// A frame: where what stands in it has its origin, and what it shows of it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct LocalFrame {
    /// Number of the frame it stands in; its own for the viewport, which is frame 0.
    pub parent: usize,
    /// The node of the box that opened it; `None` for the viewport.
    pub opener: Option<u64>,
    /// From the origin of the parent frame, in the units of the solve.
    pub shift: (i32, i32),
    /// In the coordinates of the parent frame.
    pub clip: LocalClip,
    /// Cells the scroll container that opened it is scrolled by.
    pub scroll_offset: LayoutScroll,
    /// Whether a scroll container opened it for its content.
    pub is_port: bool,
}

impl LayoutPlacements {
    /// The placement at `index` as it is kept.
    #[must_use]
    pub fn local_at(&self, index: usize) -> Option<LocalPlacement> {
        let own = self.items.get(index)?;
        let shown = match self.copies.get(&own.id) {
            Some(copy) if !own.is_overlay => self.items.get(*copy)?,
            _ => own,
        };
        Some(LocalPlacement {
            id: own.id,
            generation: own.generation,
            owner_id: own.owner_id,
            rect: shown.rect,
            content_rect: shown.content_rect,
            clip: LocalClip::of(self.local_clip(shown)),
            scroll_extent: shown.scroll_extent,
            scroll_style: shown.scroll_style,
            scroll_axes: shown.scroll_axes,
            user_scroll_axes: shown.user_scroll_axes,
            z_index: shown.z_index,
            is_overlay: own.is_overlay,
            frame: place(shown.frame),
            port: place(shown.port),
        })
    }

    fn local_clip(&self, item: &Item) -> Clip {
        if item.is_overlay {
            // Text past the box of an overlay shows only on a grid finer than cells, and where any
            // of the box does.
            let shown = item.shown();
            return if self.units.is_cell() || shown.is_nothing() {
                item.clip.intersect(shown)
            } else {
                item.clip
            };
        }
        if item.hidden { Clip::NOTHING } else { item.clip }
    }

    /// How many frames there are, the viewport among them.
    #[must_use]
    pub fn frame_count(&self) -> usize {
        self.frames.len()
    }

    /// The frame with the number `index`.
    #[must_use]
    pub fn local_frame(&self, index: usize) -> Option<LocalFrame> {
        let frame = self.frames.get(index)?;
        let port = u32::try_from(index).ok().and_then(|index| port_of(&self.frames, index));
        let is_viewport = index == place(VIEWPORT);
        Some(LocalFrame {
            parent: if is_viewport { index } else { place(frame.parent) },
            opener: self
                .items
                .get(place(frame.opener))
                .filter(|_| !is_viewport)
                .map(|opener| opener.id),
            shift: frame.shift,
            clip: LocalClip::of(frame.clip),
            scroll_offset: self
                .units
                .scroll_cells(port.map_or_else(LayoutScroll::default, |port| port.offset)),
            is_port: port.is_some(),
        })
    }

    /// The frames the content of the node `id` stands in: that in the tree, and that in an
    /// overlay that shows the node.
    pub fn ports_of(&self, id: u64) -> impl Iterator<Item = usize> + '_ {
        let copy = self.copies.get(&id).copied();
        let ports = self.index_of(id).into_iter().chain(copy).filter_map(|index| {
            self.items.get(index).map(|item| item.port).filter(|port| *port != VIEWPORT)
        });
        ports.map(place)
    }

    /// The positions whose placements, as they are kept, can differ from those of `before`, a
    /// layout: all but those of the stretches both share, as far as both reach.
    #[must_use]
    pub fn stretches_changed_from(&self, before: &Self) -> Vec<Range<usize>> {
        if self.same_items(before) && self.copies == before.copies {
            return Vec::new();
        }
        // What is kept of a node an overlay shows is with the overlay.
        let shown: BTreeSet<usize> = [self, before]
            .into_iter()
            .flat_map(|side| side.copies.keys().filter_map(|id| side.index_of(*id)))
            .map(|index| index / SHARED_BLOCK)
            .collect();
        let pairs = self.items.blocks().zip(before.items.blocks()).enumerate();
        pairs
            .filter(|(at, ((_, held, _), (_, was, _)))| {
                !std::ptr::eq(*held, *was) || shown.contains(at)
            })
            .map(|(_, ((start, held, _), _))| start..start + held.len())
            .collect()
    }

    /// Whether both place the same nodes in the same order, each in the same one and on the same
    /// layer.
    #[must_use]
    pub fn same_nodes(&self, before: &Self) -> bool {
        self.len() == before.len()
            && self.copies == before.copies
            && self.same_nodes_until(before) == self.len()
    }

    /// The first position where the two do not place the same node in the same one and on the same
    /// layer. What both share is not looked at.
    #[must_use]
    pub fn same_nodes_until(&self, before: &Self) -> usize {
        let named = |item: &Item| {
            (item.id, item.generation, item.owner_id, item.z_index, item.is_overlay, item.hidden)
        };
        for ((start, held, _), (_, was, _)) in self.items.blocks().zip(before.items.blocks()) {
            if std::ptr::eq(held, was) {
                continue;
            }
            let same = held.iter().zip(was).take_while(|(now, was)| named(now) == named(was));
            let same = same.count();
            if same < held.len().max(was.len()) {
                return start + same;
            }
        }
        self.len().min(before.len())
    }

    /// The positions of the overlays, which stand behind the boxes of the page.
    #[must_use]
    pub fn overlays(&self) -> Range<usize> {
        let end = self.items.len();
        let count = (0..end)
            .rev()
            .take_while(|index| self.items.get(*index).is_some_and(|item| item.is_overlay))
            .count();
        end - count..end
    }

    /// The positions of the box of the node `id` and of all in it.
    #[must_use]
    pub fn subtree(&self, id: u64) -> Option<Range<usize>> {
        if let Some(places) = &self.places {
            return places.range(id);
        }
        let start = self.index_of(id)?;
        let is_inside = |index: &usize| {
            !self.items.get(*index).is_some_and(|item| item.is_overlay)
                && self.around(*index).is_some_and(|around| (start..*index).contains(&around))
        };
        let inside = (start + 1..self.items.len()).take_while(is_inside).count();
        Some(start..start + 1 + inside)
    }

    /// The number of the node or overlay whose box is at `index`.
    #[must_use]
    pub fn node_at(&self, index: usize) -> Option<u64> {
        self.items.get(index).map(|item| item.id)
    }

    /// The position of the box that the one at `index` is in.
    #[must_use]
    pub fn around(&self, index: usize) -> Option<usize> {
        self.index_of(self.items.get(index)?.owner_id?)
    }

    /// The numbers, ascending, of the frames that are not as in `before`. Both place the same
    /// nodes [up to](Self::same_nodes_until) `head`.
    #[must_use]
    pub fn frames_changed_from(&self, before: &Self, head: usize) -> Vec<usize> {
        let known = before.frames.len();
        let mut changed = Vec::new();
        let mut was = before.frames.blocks();
        for (start, held, _) in self.frames.blocks() {
            let was = was.next().map(|(_, was, _)| was);
            // A frame tells the node that opened it.
            let is_known = |frame: &Frame| place(frame.opener) < head;
            if was.is_some_and(|was| std::ptr::eq(held, was)) && held.iter().all(is_known) {
                continue;
            }
            changed.extend((start..start + held.len()).filter(|index| {
                *index >= known || self.local_frame(*index) != before.local_frame(*index)
            }));
        }
        // The frame of a copy tells the offset of the frame it copies.
        let copies = (super::frames::of_tree(&self.frames)..self.frames.len()).filter(|index| {
            self.frames
                .get(*index)
                .is_some_and(|frame| matches!(frame.kind, FrameKind::Copy { .. }))
                && changed.binary_search(index).is_err()
                && self.local_frame(*index) != before.local_frame(*index)
        });
        let copies: Vec<usize> = copies.collect();
        if !copies.is_empty() {
            changed.extend(copies);
            changed.sort_unstable();
        }
        changed
    }

    /// The memory the boxes and frames take, which other layouts can share.
    #[must_use]
    pub fn resident_bytes(&self) -> usize {
        self.items
            .len()
            .saturating_mul(size_of::<Item>())
            .saturating_add(self.frames.len().saturating_mul(size_of::<super::frames::Frame>()))
    }
}
