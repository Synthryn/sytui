//! The records word by word, and a host that keeps what it is sent.

use std::collections::BTreeMap;

use sytui_engine::{
    LayoutRect, LayoutScroll, LayoutScrollAxes, LayoutScrollMargin, LayoutScrollStyle, LayoutSize,
    LocalClip, LocalFrame, LocalPlacement,
};

use super::packed::{
    FRAME_WORDS, HIT_REGION_WORDS, PLACEMENT_WORDS, PlacementFacts, RegionFacts, pack_frame,
    pack_placement, pack_region, pack_scroll_style,
};
use super::{
    KeptGeometry, NativeGeometryMask, NativeGeometryRect, NativeGeometryTarget,
    NativeGeometryVisibleChildAnchor, NativeId,
};
use crate::NativeGeometryPacked;

/// What a host holds after the messages it was sent, as the contract of the format says.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Host {
    header: Vec<u32>,
    placements: Vec<Vec<u32>>,
    frames: Vec<Vec<u32>>,
    regions: Vec<(Vec<u32>, Vec<u8>)>,
    scroll_styles: BTreeMap<Vec<u32>, Vec<u32>>,
    view: [Vec<u32>; 3],
}

const NATIVE_NODE: std::ops::Range<usize> = 7..9;

fn region_key(region: &[u32]) -> Vec<u32> {
    [&region[5..7], &region[11..13]].concat()
}

fn records(words: &[u32], width: usize) -> impl Iterator<Item = Vec<u32>> {
    assert_eq!(words.len() % width, 0);
    words.chunks_exact(width).map(<[u32]>::to_vec)
}

/// Replaces the entry with the same key, or puts a new one at the end.
fn put<T>(entries: &mut Vec<T>, entry: T, key: impl Fn(&T) -> Vec<u32>) {
    match entries.iter_mut().find(|held| key(held) == key(&entry)) {
        Some(held) => *held = entry,
        None => entries.push(entry),
    }
}

impl Host {
    pub(crate) fn of(geometry: &KeptGeometry) -> Self {
        let mut host = Self::default();
        host.take(&geometry.packed_snapshot().expect("snapshot"));
        host
    }

    /// Takes what differs in `now` from `before`, which it holds, and checks that it then holds
    /// what it would after being sent all of it. Returns whether it was sent only what differs.
    pub(crate) fn follow(&mut self, now: &KeptGeometry, before: &KeptGeometry) -> bool {
        let whole = Self::of(now);
        let delta = if before.is_delta_baseline() {
            now.packed_delta_from(before).expect("delta")
        } else {
            None
        };
        let Some(delta) = delta else {
            *self = whole;
            return false;
        };
        self.take(&delta);
        self.header[1] = 0;
        assert_eq!(*self, whole);
        true
    }

    fn take(&mut self, sent: &NativeGeometryPacked) {
        if sent.header[1] == 0 {
            *self = Self::default();
        }
        self.header.clone_from(&sent.header);
        for run in records(&sent.shifts, 4) {
            let start = usize::try_from(run[0]).expect("position");
            let count = usize::try_from(run[1]).expect("count");
            for placement in &mut self.placements[start..start + count] {
                // The corners of the rect, the content rect and, where it is one, of the clip.
                let corners = if placement[0] & 4 == 0 { &[12, 16][..] } else { &[12, 16, 20] };
                for corner in corners {
                    placement[*corner] = placement[*corner].wrapping_add(run[2]);
                    placement[*corner + 1] = placement[*corner + 1].wrapping_add(run[3]);
                }
            }
        }
        for node in records(&sent.removed_placements, 2) {
            let held = self.placements.len();
            self.placements.retain(|placement| placement[NATIVE_NODE] != node);
            assert_eq!(self.placements.len(), held - 1, "{node:?} was not held");
            self.scroll_styles.remove(&node);
        }
        for placement in records(&sent.placements, PLACEMENT_WORDS) {
            self.scroll_styles.remove(&placement[NATIVE_NODE]);
            put(&mut self.placements, placement, |held| held[NATIVE_NODE].to_vec());
        }
        for style in records(&sent.scroll_styles, 11) {
            self.scroll_styles.insert(style[..2].to_vec(), style[2..].to_vec());
        }
        for key in records(&sent.removed_hit_regions, 4) {
            let held = self.regions.len();
            self.regions.retain(|(region, _)| region_key(region) != key);
            assert_eq!(self.regions.len(), held - 1, "{key:?} was not held");
        }
        let mut masks = sent.masks.iter().copied();
        for region in records(&sent.hit_regions, HIT_REGION_WORDS) {
            let bytes = usize::try_from(region[31]).expect("bytes");
            let mask = masks.by_ref().take(bytes).collect();
            put(&mut self.regions, (region, mask), |(held, _)| region_key(held));
        }
        assert_eq!(masks.next(), None);
        for frame in records(&sent.frames, FRAME_WORDS) {
            put(&mut self.frames, frame, |held| held[..1].to_vec());
        }
        let count = usize::try_from(sent.header[6]).expect("count");
        self.frames.truncate(count);
        assert!((0_u32..).zip(&self.frames).all(|(number, frame)| frame[0] == number));
        assert_eq!(self.frames.len(), count);
        self.view = [&sent.in_view, &sent.half_rows, &sent.hit_region_parts].map(Clone::clone);
    }
}

fn target(native: u64) -> NativeGeometryTarget {
    NativeGeometryTarget {
        node: NativeId(native + 1000),
        generation: NativeId(3),
        native_node: NativeId(native),
    }
}

const fn rect(x: i32, y: i32) -> LayoutRect {
    LayoutRect { x, y, width: 7, height: 9 }
}

fn plain() -> PlacementFacts {
    PlacementFacts {
        own: LocalPlacement {
            id: 7,
            generation: 3,
            owner_id: None,
            rect: rect(1, 2),
            content_rect: rect(2, 20),
            clip: LocalClip::Everywhere,
            scroll_extent: LayoutSize { width: 0, height: 0 },
            scroll_style: LayoutScrollStyle::default(),
            scroll_axes: LayoutScrollAxes::default(),
            user_scroll_axes: LayoutScrollAxes::default(),
            z_index: 0,
            is_overlay: false,
            frame: 0,
            port: 0,
        },
        node: 7,
        owner: None,
        backdrop: false,
        modal_scope: None,
        position: 0,
        paint_rank: 0,
    }
}

#[test]
fn a_placement_record_holds_every_field_at_its_documented_word() {
    let full = PlacementFacts {
        own: LocalPlacement {
            owner_id: Some(6),
            rect: rect(-4, -2),
            clip: LocalClip::Rect(rect(0, -1)),
            scroll_extent: LayoutSize { width: 11, height: 12 },
            z_index: -3,
            is_overlay: true,
            frame: 13,
            port: 14,
            ..plain().own
        },
        node: u64::MAX,
        owner: Some(5),
        backdrop: true,
        modal_scope: Some(target(8)),
        position: 15,
        paint_rank: 16,
    };
    let mut words = Vec::new();
    pack_placement(&mut words, &full);
    #[rustfmt::skip]
    let expected = [
        0xff - 8,
        u32::MAX, u32::MAX, 3, 0, 5, 0, 7, 0, 6, 0,
        13,
        0xffff_fffc, 0xffff_fffe, 7, 9,
        2, 20, 7, 9,
        0, 0xffff_ffff, 7, 9,
        11, 12, 0xffff_fffd, 15,
        1008, 0, 3, 0, 8, 0,
        14, 16, 0,
    ];
    assert_eq!(words.len(), PLACEMENT_WORDS);
    assert_eq!(words, expected);

    for (clip, flags) in [(LocalClip::Everywhere, 0), (LocalClip::Nothing, 8)] {
        let mut words = Vec::new();
        pack_placement(
            &mut words,
            &PlacementFacts { own: LocalPlacement { clip, ..plain().own }, ..plain() },
        );
        assert_eq!(words[0], flags);
        // Absent optional fields are zero with their flags clear.
        assert_eq!((&words[5..7], &words[9..11]), (&[0, 0][..], &[0, 0][..]));
        assert_eq!(words[20..26], [0; 6]);
        assert_eq!(words[28..PLACEMENT_WORDS], [0; 9]);
    }
}

#[test]
fn a_scroll_style_record_names_its_placement_and_the_axes_the_user_cannot_scroll() {
    let margin = LayoutScrollMargin { top: 1, right: 2, bottom: 3, left: -4 };
    let own = LocalPlacement {
        scroll_style: LayoutScrollStyle { margin, ..LayoutScrollStyle::default() },
        scroll_axes: LayoutScrollAxes { columns: true, rows: true },
        user_scroll_axes: LayoutScrollAxes { columns: true, rows: false },
        scroll_extent: LayoutSize { width: 70, height: 10 },
        ..plain().own
    };
    let mut words = Vec::new();
    pack_scroll_style(&mut words, &own);
    assert_eq!(words, [7, 0, 2, 1, 2, 3, u32::MAX - 3, 0, 0, 0, 0]);
    words.clear();
    pack_scroll_style(&mut words, &plain().own);
    assert_eq!(words, [] as [u32; 0]);
}

#[test]
fn a_frame_record_holds_every_field_at_its_documented_word() {
    let frame = LocalFrame {
        parent: 2,
        opener: Some(1 << 32),
        shift: (-5, 6),
        clip: LocalClip::Rect(rect(3, -4)),
        scroll_offset: LayoutScroll { columns: 10, rows: 11 },
        is_port: true,
    };
    let anchor = NativeGeometryVisibleChildAnchor {
        child: target(9),
        intra_child_row: 16,
        viewport_row: 17,
    };
    let mut words = Vec::new();
    pack_frame(&mut words, 4, &frame, Some(&anchor));
    pack_frame(&mut words, 5, &LocalFrame { clip: LocalClip::Nothing, ..frame }, None);
    #[rustfmt::skip]
    let expected = [
        4, 2, 0, 1, 5,
        0xffff_fffb, 6,
        3, 0xffff_fffc, 7, 9,
        10, 11,
        1009, 0, 3, 0, 9, 0,
        16, 17, 0,
    ];
    assert_eq!(words.len(), 2 * FRAME_WORDS);
    assert_eq!(words[..FRAME_WORDS], expected);
    assert_eq!(
        (words[FRAME_WORDS + 4], &words[FRAME_WORDS + 7..FRAME_WORDS + 11]),
        (2, &[0; 4][..])
    );
    assert_eq!(words[FRAME_WORDS + 13..], [0; 9]);
}

#[test]
fn a_hit_region_record_holds_every_field_and_its_mask_bytes_in_order() {
    let full = RegionFacts {
        target: target(1),
        owner: target(2),
        placed: 90,
        placed_owner: 1,
        paint_rank: 12,
        position: 13,
        backdrop: true,
        modal_scope: Some(target(8)),
    };
    let mask = |data: Vec<u8>| NativeGeometryMask {
        bounds: NativeGeometryRect { column: 3, row: -4, width: 7, height: 9 },
        depth: 2,
        shape_generation: (1_u64 << 32).to_string(),
        data,
    };
    let bare = RegionFacts { backdrop: false, modal_scope: None, ..full };
    let (mut words, mut masks) = (Vec::new(), Vec::new());
    pack_region(&mut words, &mut masks, &full, Some(&mask(vec![1, 2]))).expect("record");
    pack_region(&mut words, &mut masks, &bare, None).expect("record");
    pack_region(&mut words, &mut masks, &bare, Some(&mask(vec![3]))).expect("record");
    #[rustfmt::skip]
    let expected = [
        0b10_0111,
        1001, 0, 3, 0, 1, 0,
        1002, 0, 3, 0, 2, 0,
        90, 0, 1, 0,
        12,
        1008, 0, 3, 0, 8, 0,
        3, 0xffff_fffc, 7, 9,
        2, 0, 1, 2,
        13, 0,
    ];
    assert_eq!(words.len(), 3 * HIT_REGION_WORDS);
    assert_eq!(words[..HIT_REGION_WORDS], expected);
    assert_eq!(words[HIT_REGION_WORDS], 1);
    assert_eq!(words[HIT_REGION_WORDS + 18..2 * HIT_REGION_WORDS - 2], [0; 14]);
    assert_eq!(masks, [1, 2, 3]);

    let unnumbered = NativeGeometryMask { shape_generation: String::from("x"), ..mask(Vec::new()) };
    pack_region(&mut words, &mut masks, &bare, Some(&unnumbered)).unwrap_err();
}
