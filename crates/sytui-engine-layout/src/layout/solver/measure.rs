use taffy::prelude::{AvailableSpace, Size};

use super::super::helpers::{fingerprint_hashed_value, fingerprint_u64};
use super::super::limits::LayoutError;
use super::super::measurement::{IntrinsicMeasurementCache, IntrinsicMeasurementKey};
use super::super::model::LayoutSize;
use super::super::text_flow;
use super::super::units::LayoutUnits;
use super::Leaf;
use super::convert::float;
use super::inline::whole_columns;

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

fn shape_code(leaf: &Leaf, units: LayoutUnits) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    let mut mix = |value: u64| fingerprint_u64(&mut hash, value);
    if !units.is_cell() {
        mix(fingerprint_hashed_value(&units));
    }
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
    if let Some(content) = &leaf.inline {
        mix(3);
        mix(content.key());
    }
    hash
}

pub(super) struct Measure<'cache> {
    pub(super) cache: &'cache mut IntrinsicMeasurementCache,
    pub(super) units: LayoutUnits,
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
            shape_code(leaf, self.units),
            [known_code(known.width), known_code(known.height)],
            [space_code(available.width), space_code(available.height)],
        );
        if let Some(size) = self.cache.get(&key) {
            return size;
        }
        // `known` is the border box; `available` already holds the content box of it (padding,
        // border and scrollbar gutter taken off), which is the width the text wraps in.
        let room = match available.width {
            AvailableSpace::Definite(value) => Some(whole_columns(value)),
            AvailableSpace::MinContent => Some(0),
            AvailableSpace::MaxContent => None,
        };
        let size = if let Some(content) = &leaf.inline {
            let (width, height) = content.measure(room.unwrap_or(usize::MAX));
            LayoutSize { width, height }
        } else if let Some(text) = &leaf.text {
            // A display size lays text out as if each cell were `size` cells; proportional text
            // is measured in layout units already and only its rows are `size` tall.
            let size = text.size.max(1);
            let scale = if text.measure.is_some() { 1 } else { size * self.units.columns };
            let columns = room.map_or(usize::MAX, |room| room / scale as usize);
            let (width, height) =
                text_flow::measure(&text.content, &text.policy, columns, text.measure.as_ref());
            let cells = |value: usize, scale: u32| {
                u32::try_from(value).unwrap_or(u32::MAX).saturating_mul(scale)
            };
            LayoutSize { width: cells(width, scale), height: cells(height, size * self.units.rows) }
        } else {
            leaf.intrinsic.unwrap_or_default()
        };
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
