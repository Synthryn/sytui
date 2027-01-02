//! Where the boxes of a layout stand: the frames they count their places from.
//!
//! What a scroll container holds counts from the container's frame, so scrolling it changes the
//! frame and none of the boxes in it. A sticky box opens a frame for the way it is pushed, and a
//! box that can be drawn elsewhere one for how far that is.

use std::sync::OnceLock;

use sytui_engine_core::SharedList;

use super::clip::Clip;
use crate::layout::helpers::{fingerprint_hashed, fingerprint_i32, fingerprint_u64};
use crate::layout::limits::LayoutError;
use crate::layout::model::{
    LayoutInset, LayoutPositionInsets, LayoutRect, LayoutScroll, LayoutSize,
    PERCENT_BASIS_POINTS_PER_HUNDRED,
};

/// The frame of the viewport.
pub(crate) const VIEWPORT: u32 = 0;

/// The frames of one layout: those of its tree in the order of the boxes that open them, then
/// those of the copies in overlays.
pub(crate) type Frames = SharedList<Frame, FrameFacts>;

/// What a block of frames is asked more than once.
#[derive(Debug, Default)]
pub(crate) struct FrameFacts {
    digest: OnceLock<u64>,
    sticky: OnceLock<Box<[usize]>>,
    drawn: OnceLock<Box<[usize]>>,
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(crate) struct Frame {
    /// The frame this one stands in; its own number for the viewport.
    pub(crate) parent: u32,
    /// Position of the box that opened it, of the copied one for a copy.
    pub(crate) opener: u32,
    /// From the parent frame, in units.
    pub(crate) shift: (i32, i32),
    /// What the frame shows, in the coordinates of its parent.
    pub(crate) clip: Clip,
    pub(crate) kind: FrameKind,
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(crate) enum FrameKind {
    Viewport,
    Port(Port),
    Sticky(Sticky),
    /// The box that opened it and all that is laid out in it, drawn `shift` away from where layout
    /// has them: nothing for as long as the layout is not [`drawn`].
    Drawn,
    /// A box out of flow that stands in the parent frame, around what is drawn elsewhere, and is
    /// drawn as far away as what stands in `from`.
    Escaped {
        from: u32,
    },
    /// A frame of the tree as it is for the copies in an overlay.
    Copy {
        source: u32,
        from: u32,
    },
    /// The boxes of an overlay, from where the tree has them.
    Moved,
}

/// What a scroll container shows of its content.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub(crate) struct Port {
    /// The top left corner of the content box, in the parent frame.
    pub(crate) origin: (i32, i32),
    /// Where the content begins: below zero for what reaches past the start of the box.
    pub(crate) leading: (i32, i32),
    pub(crate) offset: LayoutScroll,
    /// Of everything that can be scrolled to.
    pub(crate) extent: LayoutSize,
    /// Of the content box.
    pub(crate) size: LayoutSize,
}

/// A sticky box where the flow puts it, with what it keeps to; in the coordinates of its parent
/// frame.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(crate) struct Sticky {
    pub(crate) flow: LayoutRect,
    /// The box it may travel in.
    pub(crate) block: LayoutRect,
    pub(crate) insets: LayoutPositionInsets,
}

/// Where a frame stands in the viewport, and what it shows there.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Standing {
    pub(crate) at: (i64, i64),
    pub(crate) clip: Clip,
}

pub(crate) fn wide((x, y): (i32, i32)) -> (i64, i64) {
    (x.into(), y.into())
}

/// `by` as a shift; an error past the range of coordinates.
pub(crate) fn narrow((x, y): (i64, i64)) -> Result<(i32, i32), LayoutError> {
    let narrow = |value: i64| i32::try_from(value).map_err(|_| LayoutError::overflow());
    Ok((narrow(x)?, narrow(y)?))
}

/// `frame` as a position in the list of frames.
pub(crate) const fn place(frame: u32) -> usize {
    frame as usize
}

/// A position among boxes or frames, of which a layout admits fewer than `u32` counts.
pub(crate) fn number(index: usize) -> Result<u32, LayoutError> {
    u32::try_from(index).map_err(|_| LayoutError::overflow())
}

impl Frame {
    pub(crate) const fn viewport(clip: Clip) -> Self {
        Self { parent: VIEWPORT, opener: 0, shift: (0, 0), clip, kind: FrameKind::Viewport }
    }

    pub(crate) const fn port(&self) -> Option<&Port> {
        if let FrameKind::Port(port) = &self.kind { Some(port) } else { None }
    }

    /// The frame for boxes that stand `by` further right and down in its parent.
    pub(crate) fn moved(self, by: (i32, i32)) -> Result<Self, LayoutError> {
        let (x, y) = wide(by);
        let point = |(left, top): (i32, i32)| narrow((i64::from(left) + x, i64::from(top) + y));
        let clip = self.clip.moved((x, y));
        Ok(match self.kind {
            FrameKind::Port(port) => {
                let port = Port { origin: point(port.origin)?, ..port };
                Self { shift: port.shift()?, clip, kind: FrameKind::Port(port), ..self }
            }
            FrameKind::Sticky(sticky) => {
                let moved = |rect: LayoutRect| {
                    point((rect.x, rect.y)).map(|(x, y)| LayoutRect { x, y, ..rect })
                };
                let (flow, block) = (moved(sticky.flow)?, moved(sticky.block)?);
                let kind = FrameKind::Sticky(Sticky { flow, block, ..sticky });
                Self { clip, kind, ..self }
            }
            _ => Self { clip, ..self },
        })
    }

    fn digest(&self) -> u64 {
        let mut hash = 14_695_981_039_346_656_037_u64;
        fingerprint_u64(&mut hash, u64::from(self.parent));
        fingerprint_u64(&mut hash, u64::from(self.opener));
        fingerprint_i32(&mut hash, self.shift.0);
        fingerprint_i32(&mut hash, self.shift.1);
        fingerprint_hashed(&mut hash, &self.clip);
        fingerprint_hashed(&mut hash, &self.kind);
        hash
    }
}

impl Port {
    /// Where the content stands in the parent frame.
    pub(crate) fn shift(&self) -> Result<(i32, i32), LayoutError> {
        let along = |origin: i32, leading: i32, offset: u32| {
            i64::from(origin) - i64::from(leading) - i64::from(offset)
        };
        narrow((
            along(self.origin.0, self.leading.0, self.offset.columns),
            along(self.origin.1, self.leading.1, self.offset.rows),
        ))
    }
}

/// The scroll container whose content stands in `frame`, in the tree or in an overlay.
pub(crate) fn port_of(frames: &Frames, frame: u32) -> Option<&Port> {
    let held = frames.get(place(frame))?;
    source(frames, held).port()
}

/// The frame of the tree that `frame` is or copies.
fn source<'a>(frames: &'a Frames, frame: &'a Frame) -> &'a Frame {
    let FrameKind::Copy { source, .. } = frame.kind else { return frame };
    frames.get(place(source)).unwrap_or(frame)
}

/// How many frames are of the tree, before those of overlays.
pub(crate) fn of_tree(frames: &Frames) -> usize {
    let mut len = frames.len();
    while len > 0
        && frames
            .get(len - 1)
            .is_some_and(|frame| matches!(frame.kind, FrameKind::Copy { .. } | FrameKind::Moved))
    {
        len -= 1;
    }
    len
}

/// Where the frame `frame` stands in the viewport.
pub(crate) fn standing(frames: &Frames, frame: u32) -> Standing {
    let Some(held) = frames.get(place(frame)) else {
        return Standing { at: (0, 0), clip: Clip::NOTHING };
    };
    if frame == VIEWPORT {
        return Standing { at: wide(held.shift), clip: held.clip };
    }
    let around = standing(frames, held.parent);
    let (x, y) = wide(held.shift);
    Standing {
        at: (around.at.0 + x, around.at.1 + y),
        clip: held.clip.moved(around.at).intersect(around.clip),
    }
}

/// Where the frame `frame` stands, with all the scroll containers around it can bring into view
/// for its clip: what they show now, and as far again as each can still be scrolled.
pub(crate) fn reachable(frames: &Frames, frame: u32) -> Standing {
    let standing = standing(frames, frame);
    let Some(held) = frames.get(place(frame)).filter(|_| frame != VIEWPORT) else {
        return standing;
    };
    let around = reachable(frames, held.parent);
    let shown = held.clip.moved(around.at).intersect(around.clip);
    let clip = port_of(frames, frame).map_or(shown, |port| {
        let Port { offset, extent, size, .. } = *port;
        let left = |extent: u32, size: u32, offset: u32| {
            extent.saturating_sub(size).saturating_sub(offset)
        };
        let after = (
            left(extent.width, size.width, offset.columns),
            left(extent.height, size.height, offset.rows),
        );
        shown.widened((offset.columns, offset.rows), after)
    });
    Standing { clip, ..standing }
}

/// Where the frame would stand if nothing were scrolled; what sticks is where it is.
pub(crate) fn unscrolled(frames: &Frames, mut frame: u32) -> (i64, i64) {
    let mut at = (0, 0);
    while frame != VIEWPORT
        && let Some(held) = frames.get(place(frame))
    {
        let (x, y) = wide(held.port().map_or(held.shift, |port| port.origin));
        at = (at.0 + x, at.1 + y);
        frame = held.parent;
    }
    at
}

/// Whether a scroll container is between `frame` and `around`, which it is somewhere in.
pub(crate) fn scrolls_between(frames: &Frames, mut frame: u32, around: u32) -> bool {
    while frame != around
        && frame != VIEWPORT
        && let Some(held) = frames.get(place(frame))
    {
        if held.port().is_some() {
            return true;
        }
        frame = held.parent;
    }
    false
}

/// Whether the place of `frame` depends on what sticks.
pub(crate) fn follows_stick(frames: &Frames, mut frame: u32) -> bool {
    while frame != VIEWPORT
        && let Some(held) = frames.get(place(frame))
    {
        if matches!(held.kind, FrameKind::Sticky(_)) {
            return true;
        }
        frame = held.parent;
    }
    false
}

/// Whether what stands in `frame` is or can be drawn elsewhere than what stands in `around`,
/// which it is somewhere in.
pub(crate) fn drawn_between(frames: &Frames, mut frame: u32, around: u32) -> bool {
    while frame != around
        && frame != VIEWPORT
        && let Some(held) = frames.get(place(frame))
    {
        if matches!(held.kind, FrameKind::Drawn | FrameKind::Escaped { .. }) {
            return true;
        }
        frame = held.parent;
    }
    false
}

/// How far what stands in `frame` is drawn from where layout has it, against what stands in
/// `around`; `None` when nothing between the two is drawn elsewhere.
pub(crate) fn drawn_shift(frames: &Frames, mut frame: u32, around: u32) -> Option<(i64, i64)> {
    let mut by = None;
    while frame != around
        && frame != VIEWPORT
        && let Some(held) = frames.get(place(frame))
    {
        if matches!(source(frames, held).kind, FrameKind::Drawn | FrameKind::Escaped { .. })
            && held.shift != (0, 0)
        {
            let (x, y) = wide(held.shift);
            let above = by.unwrap_or((0, 0));
            by = Some((above.0 + x, above.1 + y));
        }
        frame = held.parent;
    }
    by
}

/// Draw each box of the tree that can be drawn elsewhere as far away as `step` says for the
/// number of its frame.
pub(crate) fn draw(
    frames: &mut Frames,
    mut step: impl FnMut(u32) -> (i32, i32),
) -> Result<(), LayoutError> {
    let drawn: Vec<usize> = drawn_frames(frames).collect();
    // A frame comes after those around it, and after the one it escapes from.
    for index in drawn {
        let Some(frame) = frames.get(index).copied() else { continue };
        let shift = match frame.kind {
            FrameKind::Escaped { from } => {
                narrow(drawn_shift(frames, from, frame.parent).unwrap_or_default())?
            }
            _ => step(number(index)?),
        };
        if shift != frame.shift
            && let Some(frame) = frames.get_mut(index)
        {
            frame.shift = shift;
        }
    }
    Ok(())
}

/// The frames of boxes that can be drawn elsewhere, ascending.
pub(crate) fn drawn_frames(frames: &Frames) -> impl Iterator<Item = usize> {
    frames.blocks().flat_map(|(start, held, facts)| {
        let found = facts.drawn.get_or_init(|| {
            let drawn = |(at, frame): (usize, &Frame)| {
                matches!(frame.kind, FrameKind::Drawn | FrameKind::Escaped { .. }).then_some(at)
            };
            held.iter().enumerate().filter_map(drawn).collect()
        });
        found.iter().map(move |at| start + at)
    })
}

/// Put the frames of the copies in overlays where those they copy now are.
pub(crate) fn follow_sources(frames: &mut Frames) -> Result<(), LayoutError> {
    for index in of_tree(frames)..frames.len() {
        let Some(frame) = frames.get(index).copied() else { continue };
        let FrameKind::Copy { source, from } = frame.kind else { continue };
        let Some(source) = frames.get(place(source)).copied() else { continue };
        let shift = if matches!(source.kind, FrameKind::Escaped { .. }) {
            // An overlay is a layer of its own: what moves the boxes around it does not move it.
            narrow(drawn_shift(frames, from, frame.parent).unwrap_or_default())?
        } else {
            source.shift
        };
        if (shift, source.clip) != (frame.shift, frame.clip)
            && let Some(frame) = frames.get_mut(index)
        {
            (frame.shift, frame.clip) = (shift, source.clip);
        }
    }
    Ok(())
}

/// How far the sticky box of a frame in `parent` is pushed: it stays within its insets of the
/// scroll container that moves it, without leaving its block (CSS sticky positioning; margins do
/// not enter). Where nothing scrolls it, it stays in flow.
pub(crate) fn pushed(
    frames: &Frames,
    parent: u32,
    sticky: &Sticky,
) -> Result<(i32, i32), LayoutError> {
    // What sticks between the box and the scroll container has moved the box already.
    let (mut x, mut y) = (0, 0);
    let mut at = parent;
    let port = loop {
        let Some(held) = frames.get(place(at)) else { return Ok((0, 0)) };
        match &held.kind {
            FrameKind::Port(port) => break port,
            FrameKind::Sticky(_) => {
                (x, y) = (x + i64::from(held.shift.0), y + i64::from(held.shift.1));
                at = held.parent;
            }
            // It sticks where it is laid out, wherever that is drawn.
            FrameKind::Drawn | FrameKind::Escaped { .. } => at = held.parent,
            FrameKind::Viewport | FrameKind::Copy { .. } | FrameKind::Moved => return Ok((0, 0)),
        }
    };
    let Sticky { flow, block, insets } = sticky;
    let start = |leading: i32, offset: u32| i64::from(leading) + i64::from(offset);
    let (left, top) = (i64::from(flow.x) + x, i64::from(flow.y) + y);
    let stuck = (
        stick_axis(
            (left, flow.width.into()),
            (start(port.leading.0, port.offset.columns), port.size.width.into()),
            (i64::from(block.x) + x, block.width.into()),
            (insets.left, insets.right),
        ),
        stick_axis(
            (top, flow.height.into()),
            (start(port.leading.1, port.offset.rows), port.size.height.into()),
            (i64::from(block.y) + y, block.height.into()),
            (insets.top, insets.bottom),
        ),
    );
    narrow((stuck.0 - left, stuck.1 - top))
}

/// Push every sticky box to where the scroll containers around it now have it.
pub(crate) fn push_sticky(frames: &mut Frames) -> Result<(), LayoutError> {
    let sticky: Vec<usize> = frames
        .blocks()
        .flat_map(|(start, held, facts)| {
            let found = facts.sticky.get_or_init(|| {
                let sticky = |(at, frame): (usize, &Frame)| {
                    matches!(frame.kind, FrameKind::Sticky(_)).then_some(at)
                };
                held.iter().enumerate().filter_map(sticky).collect()
            });
            found.iter().map(move |at| start + at)
        })
        .collect();
    // A frame comes after those around it, so what a box is pushed by is settled before it.
    for index in sticky {
        let Some(frame) = frames.get(index) else { continue };
        let FrameKind::Sticky(held) = &frame.kind else { continue };
        let shift = pushed(frames, frame.parent, held)?;
        if shift != frame.shift
            && let Some(frame) = frames.get_mut(index)
        {
            frame.shift = shift;
        }
    }
    Ok(())
}

pub(crate) fn digest(frames: &Frames) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    for (_, held, facts) in frames.blocks() {
        let digest = facts.digest.get_or_init(|| {
            let mut hash = 14_695_981_039_346_656_037_u64;
            for frame in held {
                fingerprint_u64(&mut hash, frame.digest());
            }
            hash
        });
        fingerprint_u64(&mut hash, *digest);
    }
    hash
}

/// Resolve a sticky inset in cells against the scrollport extent; `None` leaves the edge free.
fn sticky_inset(inset: LayoutInset, extent: i64) -> Option<i64> {
    match inset {
        LayoutInset::Unset | LayoutInset::Auto => None,
        LayoutInset::Fixed(cells) => Some(i64::from(cells)),
        LayoutInset::Signed(cells) => Some(i64::from(cells)),
        LayoutInset::Percent(points) => {
            Some(extent * i64::from(points) / i64::from(PERCENT_BASIS_POINTS_PER_HUNDRED))
        }
    }
}

/// New start of a sticky box on one axis. Each argument is `(start, length)`; the start inset
/// pushes the box down to the port start, the end inset pulls it up to the port end, and the
/// containing block bounds both. The box never moves against its flow position.
fn stick_axis(
    (start, length): (i64, i64),
    (port_start, port_length): (i64, i64),
    (block_start, block_length): (i64, i64),
    (lead, trail): (LayoutInset, LayoutInset),
) -> i64 {
    let mut at = start;
    if let Some(lead) = sticky_inset(lead, port_length) {
        at = at.max((port_start + lead).min(block_start + block_length - length));
    }
    if let Some(trail) = sticky_inset(trail, port_length) {
        at = at.min((port_start + port_length - trail - length).max(block_start));
    }
    at
}
