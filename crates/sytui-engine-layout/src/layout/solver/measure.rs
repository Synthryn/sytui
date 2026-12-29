use taffy::prelude::{AvailableSpace, Size};

use super::super::helpers::{fingerprint_hashed_value, fingerprint_u64};
use super::super::limits::LayoutError;
use super::super::measurement::{IntrinsicMeasurementCache, IntrinsicMeasurementKey};
use super::super::model::LayoutSize;
use super::super::text_flow;
use super::Leaf;
use super::convert::{columns, float};

fn space_code(space: AvailableSpace) -> u64 {
    match space {
        AvailableSpace::Definite(value) => u64::from(value.to_bits()),
        AvailableSpace::MinContent => 1 << 40,
        AvailableSpace::MaxContent => 2 << 40,
    }
}

fn known_code(value: Option<f32>) -> u64 {
    value.map_or(1 << 40, |value| u64::from(value.to_bits()))
}

fn shape_code(leaf: &Leaf) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    let mut mix = |value: u64| fingerprint_u64(&mut hash, value);
    match leaf.intrinsic {
        Some(size) => {
            mix(1);
            mix(u64::from(size.width));
            mix(u64::from(size.height));
        }
        None => mix(0),
    }
    if let Some(text) = &leaf.text {
        mix(2);
        mix(u64::try_from(text.content.len()).unwrap_or(u64::MAX));
        mix(fingerprint_hashed_value(&text.policy));
        mix(u64::from(text.size));
        mix(text.measure.as_ref().map_or(0, |measure| measure.0.key()));
    }
    if leaf.is_run {
        mix(3);
        mix(u64::from(leaf.run.width));
        mix(u64::from(leaf.run.height));
    }
    hash
}

pub(super) struct Measure<'cache> {
    pub(super) cache: &'cache mut IntrinsicMeasurementCache,
    pub(super) visits: usize,
    pub(super) error: Option<LayoutError>,
}

impl Measure<'_> {
    fn content_size(
        &mut self,
        leaf: &Leaf,
        known: Size<Option<f32>>,
        available: Size<AvailableSpace>,
    ) -> LayoutSize {
        let key = IntrinsicMeasurementKey::leaf(
            leaf.id,
            leaf.generation,
            leaf.content_revision,
            leaf.profile,
            shape_code(leaf),
            [known_code(known.width), known_code(known.height)],
            [space_code(available.width), space_code(available.height)],
        );
        if let Some(size) = self.cache.get(&key) {
            return size;
        }
        let size = if let Some(text) = &leaf.text {
            // `known` is the border box; `available` already holds the content box of it (padding,
            // border and scrollbar gutter taken off), which is the width the text wraps in.
            let width = match available.width {
                // Down to whole cells: rounding the box's two edges can leave it one cell
                // narrower than its solved width, and a line wrapped wider loses its end.
                AvailableSpace::Definite(value) => Some(columns((value + 0.01).floor())),
                AvailableSpace::MinContent => Some(0),
                AvailableSpace::MaxContent => None,
            };
            // A display size lays text out as if each cell were `size` cells; proportional text
            // is measured in layout cells already and only its rows are `size` tall.
            let size = text.size.max(1);
            let scale = if text.measure.is_some() { 1 } else { size };
            // A run of a longer line is one unbroken line in the box it rounds to, though that
            // can be narrower than its text; it breaks only where the line itself is too narrow.
            let run_columns = usize::try_from(leaf.run.width).unwrap_or(usize::MAX);
            let whole = leaf.is_run && width.is_none_or(|width| width == 0 || width >= run_columns);
            let columns =
                width.filter(|_| !whole).map_or(usize::MAX, |width| width / scale as usize);
            let (width, height) =
                text_flow::measure(&text.content, &text.policy, columns, text.measure.as_ref());
            let cells = |value: usize, scale: u32| {
                u32::try_from(value).unwrap_or(u32::MAX).saturating_mul(scale)
            };
            LayoutSize { width: cells(width, scale), height: cells(height, size) }
        } else {
            leaf.intrinsic.unwrap_or_default()
        };
        let size = if leaf.is_run && size.height == leaf.run.height { leaf.run } else { size };
        self.cache.insert(&key, size, 1);
        size
    }

    pub(super) fn leaf(
        &mut self,
        leaf: Option<&Leaf>,
        known: Size<Option<f32>>,
        available: Size<AvailableSpace>,
    ) -> Size<f32> {
        let Some(leaf) = leaf else { return Size::ZERO };
        if let (Some(width), Some(height)) = (known.width, known.height) {
            return Size { width, height };
        }
        self.visits = self.visits.saturating_add(1);
        self.cache.record_visit();
        let limits = self.cache.limits();
        if leaf.depth >= limits.max_depth {
            self.error.get_or_insert_with(|| {
                LayoutError::limit("intrinsic measurement depth", leaf.depth + 1, limits.max_depth)
            });
            return Size::ZERO;
        }
        if self.visits > limits.max_visits {
            self.error.get_or_insert_with(|| {
                LayoutError::limit("intrinsic measurement visits", self.visits, limits.max_visits)
            });
            return Size::ZERO;
        }
        let size = self.content_size(leaf, known, available);
        Size {
            width: known.width.unwrap_or_else(|| float(size.width)),
            height: known.height.unwrap_or_else(|| float(size.height)),
        }
    }
}
