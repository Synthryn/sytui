//! Validation of paint lists: resources, text channels, source ranges and nodes.

use std::{collections::BTreeMap, fmt, num::NonZeroU64};

use crate::custom_paint::{
    CustomPaintAuthority, CustomPaintError, CustomPaintErrorKind, CustomPaintId,
    CustomPaintRegistration, CustomPaintUsage,
};

use super::{
    PAINT_DEBUG_TRUNCATION_MARKER,
    commands::PaintNode,
    geometry::{PaintClip, PaintClipShape, PaintPoint, PaintRect, PaintTransform},
    text::{NativeTextSource, PaintTextRange},
    types::{
        MAX_PAINT_CLIPS, MAX_PAINT_TEXT_BYTES, MAX_PAINT_TEXT_LIST_BYTES,
        MAX_PAINT_TEXT_LIST_RANGES, MAX_PAINT_TEXT_METADATA_BYTES, MAX_PAINT_TEXT_RANGES,
        MAX_PAINT_TRANSFORM_COMPONENT, PaintError, PaintErrorKind, PaintLimits, PaintResourceKind,
        PaintResourceRef, ResourceIdentity, validate_resource,
    },
};

mod admission;
mod geometry;
use admission::{AdmissionState, admit};
pub(super) use geometry::validate_transform;
use geometry::{intersect_bounds, transform_rect_optional};

fn custom_paint_error(error: &CustomPaintError) -> PaintError {
    let kind = match error.kind() {
        CustomPaintErrorKind::InvalidBounds | CustomPaintErrorKind::InvalidClip => {
            PaintErrorKind::InvalidGeometry
        }
        CustomPaintErrorKind::LimitExceeded => PaintErrorKind::LimitExceeded,
        CustomPaintErrorKind::ArithmeticOverflow => PaintErrorKind::ArithmeticOverflow,
        CustomPaintErrorKind::InvalidIdentity
        | CustomPaintErrorKind::IncompatibleRevision
        | CustomPaintErrorKind::DuplicateRegistration
        | CustomPaintErrorKind::ConflictingRegistration
        | CustomPaintErrorKind::UnknownRegistration
        | CustomPaintErrorKind::InvalidPayload
        | CustomPaintErrorKind::InvalidDamage
        | CustomPaintErrorKind::InvalidSemantics
        | CustomPaintErrorKind::MissingFallback => PaintErrorKind::InvalidInput,
    };
    PaintError::new(kind, error.message())
}

pub(super) fn admit_resource(
    resource: PaintResourceRef,
    expected: PaintResourceKind,
    resources: &mut BTreeMap<ResourceIdentity, NonZeroU64>,
) -> Result<(), PaintError> {
    validate_resource(resource, expected)?;
    let identity = ResourceIdentity::from(resource);
    if let Some(generation) = resources.get(&identity) {
        if *generation != resource.generation {
            return Err(PaintError::resource("resource generation is stale"));
        }
    } else {
        resources.insert(identity, resource.generation);
    }
    Ok(())
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(super) struct PaintTextBudget {
    pub(super) bytes: usize,
    pub(super) ranges: usize,
    sources: BTreeMap<PaintResourceRef, NativeTextSource>,
}

impl PaintTextBudget {
    pub(super) fn add_source(
        &mut self,
        resource: PaintResourceRef,
        source: &NativeTextSource,
    ) -> Result<(), PaintError> {
        if let Some(existing) = self.sources.get(&resource) {
            return if existing == source {
                Ok(())
            } else {
                Err(PaintError::resource("native text resource has conflicting source metadata"))
            };
        }
        let bytes = source.metadata_bytes()?;
        let total_bytes = self
            .bytes
            .checked_add(bytes)
            .ok_or_else(|| PaintError::overflow("paint text metadata byte count overflowed"))?;
        if total_bytes > MAX_PAINT_TEXT_LIST_BYTES {
            return Err(PaintError::limit(format!(
                "paint text metadata exceeds maximum {MAX_PAINT_TEXT_LIST_BYTES} bytes"
            )));
        }
        let total_ranges = self
            .ranges
            .checked_add(source.source_ranges.len())
            .ok_or_else(|| PaintError::overflow("paint text source range count overflowed"))?;
        if total_ranges > MAX_PAINT_TEXT_LIST_RANGES {
            return Err(PaintError::limit(format!(
                "paint text source ranges exceed maximum {MAX_PAINT_TEXT_LIST_RANGES}"
            )));
        }
        self.bytes = total_bytes;
        self.ranges = total_ranges;
        self.sources.insert(resource, source.clone());
        Ok(())
    }
}

pub(super) fn validate_text_channel(text: &str, label: &str) -> Result<(), PaintError> {
    if text.len() > MAX_PAINT_TEXT_BYTES {
        return Err(PaintError::limit(format!(
            "native {label} text exceeds maximum {MAX_PAINT_TEXT_BYTES} bytes"
        )));
    }
    Ok(())
}

pub(super) fn checked_text_metadata_bytes(
    display_text: &str,
    semantic_text: &str,
    copy_text: &str,
    search_text: &str,
) -> Result<usize, PaintError> {
    display_text
        .len()
        .checked_add(semantic_text.len())
        .and_then(|bytes| bytes.checked_add(copy_text.len()))
        .and_then(|bytes| bytes.checked_add(search_text.len()))
        .ok_or_else(|| PaintError::overflow("native text metadata byte count overflowed"))
}

pub(super) fn validate_text_channels(
    display_text: &str,
    semantic_text: &str,
    copy_text: &str,
    search_text: &str,
) -> Result<usize, PaintError> {
    for (label, text) in [
        ("display", display_text),
        ("semantic", semantic_text),
        ("copy", copy_text),
        ("search", search_text),
    ] {
        validate_text_channel(text, label)?;
    }
    let bytes = checked_text_metadata_bytes(display_text, semantic_text, copy_text, search_text)?;
    if bytes > MAX_PAINT_TEXT_METADATA_BYTES {
        return Err(PaintError::limit(format!(
            "native text metadata exceeds maximum {MAX_PAINT_TEXT_METADATA_BYTES} bytes"
        )));
    }
    Ok(bytes)
}

pub(super) fn collect_bounded_ranges<I>(ranges: I) -> Result<Vec<PaintTextRange>, PaintError>
where
    I: IntoIterator<Item = PaintTextRange>,
{
    let mut iterator = ranges.into_iter();
    let mut collected = Vec::with_capacity(iterator.size_hint().0.min(MAX_PAINT_TEXT_RANGES));
    for _ in 0..MAX_PAINT_TEXT_RANGES {
        let Some(range) = iterator.next() else { return Ok(collected) };
        collected.push(range);
    }
    if iterator.next().is_some() {
        return Err(PaintError::limit(format!(
            "native text source ranges exceed maximum {MAX_PAINT_TEXT_RANGES}"
        )));
    }
    Ok(collected)
}

pub(super) fn validate_source_ranges(
    display_text: &str,
    semantic_text: &str,
    ranges: &[PaintTextRange],
) -> Result<(), PaintError> {
    let mut previous_display_end = 0;
    let mut previous_source_end = 0;
    for range in ranges {
        if range.display_start < previous_display_end
            || range.display_end <= range.display_start
            || range.display_end > display_text.len()
            || !display_text.is_char_boundary(range.display_start)
            || !display_text.is_char_boundary(range.display_end)
            || range.source_start < previous_source_end
            || range.source_end <= range.source_start
            || range.source_end > semantic_text.len()
            || !semantic_text.is_char_boundary(range.source_start)
            || !semantic_text.is_char_boundary(range.source_end)
        {
            return Err(PaintError::invalid("native text source ranges are invalid"));
        }
        previous_display_end = range.display_end;
        previous_source_end = range.source_end;
    }
    Ok(())
}

pub(super) fn validate_native_text_source(source: &NativeTextSource) -> Result<(), PaintError> {
    validate_text_channels(
        &source.display_text,
        &source.semantic_text,
        &source.copy_text,
        &source.search_text,
    )?;
    if source.source_ranges.len() > MAX_PAINT_TEXT_RANGES {
        return Err(PaintError::limit(format!(
            "native text source ranges exceed maximum {MAX_PAINT_TEXT_RANGES}"
        )));
    }
    validate_source_ranges(&source.display_text, &source.semantic_text, &source.source_ranges)
}

#[expect(
    clippy::too_many_arguments,
    reason = "one depth-first traversal keeps all admission counters and registries atomic"
)]
pub(super) fn admit_node(
    node: &PaintNode,
    limits: &PaintLimits,
    depth: usize,
    node_count: &mut usize,
    clip_count: &mut usize,
    resources: &mut BTreeMap<ResourceIdentity, NonZeroU64>,
    text_budget: &mut PaintTextBudget,
    custom_usage: &mut CustomPaintUsage,
    custom_registrations: &mut BTreeMap<CustomPaintId, CustomPaintRegistration>,
    custom_authorities: &mut BTreeMap<CustomPaintId, CustomPaintAuthority>,
) -> Result<Option<PaintRect>, PaintError> {
    let mut state = AdmissionState {
        node_count,
        clip_count,
        resources,
        text_budget,
        custom_usage,
        custom_registrations,
        custom_authorities,
    };
    admit(node, limits, depth, &mut state)
}

pub(super) type ClipAdmission = (Vec<Option<PaintRect>>, Option<PaintRect>, usize);

pub(super) fn admit_clip_entries(
    clips: &[PaintClip],
    limits: &PaintLimits,
) -> Result<ClipAdmission, PaintError> {
    if clips.len() > limits.max_nodes || clips.len() > MAX_PAINT_CLIPS {
        return Err(PaintError::limit(format!(
            "paint clip chain exceeds maximum {} entries",
            limits.max_nodes.min(MAX_PAINT_CLIPS)
        )));
    }

    let mut effective_per_clip = Vec::with_capacity(clips.len());
    let mut depths: Vec<usize> = Vec::with_capacity(clips.len());
    let mut effective_bounds = None;
    let mut max_depth = 0;
    for (index, clip) in clips.iter().copied().enumerate() {
        let depth = match clip.parent() {
            Some(parent) if parent < index => depths[parent]
                .checked_add(1)
                .ok_or_else(|| PaintError::overflow("paint clip depth overflowed"))?,
            Some(_) => {
                return Err(PaintError::invalid(
                    "paint clip parent must reference an earlier entry",
                ));
            }
            None => 1,
        };
        if depth > limits.max_depth {
            return Err(PaintError::limit(format!(
                "paint clip depth {depth} exceeds maximum {}",
                limits.max_depth
            )));
        }
        validate_clip(clip, limits.max_dimension)?;
        let own_bounds = transform_clip_bounds(clip, limits.max_dimension)?;
        let parent_bounds =
            clip.parent().and_then(|parent| effective_per_clip.get(parent).copied().flatten());
        let effective = if clip.parent().is_some() {
            intersect_bounds(own_bounds, parent_bounds, limits.max_dimension, "paint clip")?
        } else {
            own_bounds
        };
        effective_per_clip.push(effective);
        depths.push(depth);
        max_depth = max_depth.max(depth);
        effective_bounds = if index == 0 {
            effective
        } else {
            intersect_bounds(effective_bounds, effective, limits.max_dimension, "paint clip chain")?
        };
    }
    Ok((effective_per_clip, effective_bounds, max_depth))
}

pub(super) fn validate_clip(clip: PaintClip, dimension: u32) -> Result<(), PaintError> {
    validate_transform(clip.transform(), dimension)?;
    match clip.shape() {
        PaintClipShape::Rect(bounds) => validate_rect(bounds, dimension, "paint clip bounds"),
        PaintClipShape::RoundedRect { bounds, radii } => {
            validate_rect(bounds, dimension, "paint rounded clip bounds")?;
            let max_radius = bounds.width.min(bounds.height) / 2;
            let radius = radii.max();
            if radius > max_radius {
                return Err(PaintError::geometry(format!(
                    "paint rounded clip radius {radius} exceeds maximum {max_radius}"
                )));
            }
            Ok(())
        }
        PaintClipShape::Empty => Ok(()),
    }
}

fn transform_clip_bounds(clip: PaintClip, dimension: u32) -> Result<Option<PaintRect>, PaintError> {
    let Some(bounds) = clip.bounds() else {
        return Ok(None);
    };
    transform_rect_optional(bounds, clip.transform(), dimension, "paint clip output")
}

pub(super) fn validate_point(
    point: PaintPoint,
    dimension: u32,
    label: &str,
) -> Result<(), PaintError> {
    if i64::from(point.x).abs() > i64::from(dimension)
        || i64::from(point.y).abs() > i64::from(dimension)
    {
        return Err(PaintError::geometry(format!("{label} is outside paint bounds")));
    }
    Ok(())
}

pub(super) fn validate_coordinate(
    value: i32,
    dimension: u32,
    label: &str,
) -> Result<(), PaintError> {
    if i64::from(value).abs() > i64::from(dimension) {
        return Err(PaintError::geometry(format!("{label} is outside paint bounds")));
    }
    Ok(())
}

pub(super) fn validate_rect(
    rect: PaintRect,
    dimension: u32,
    label: &str,
) -> Result<(), PaintError> {
    if rect.width == 0 || rect.height == 0 {
        return Err(PaintError::geometry(format!("{label} must be non-empty")));
    }
    if rect.width > dimension || rect.height > dimension {
        return Err(PaintError::geometry(format!("{label} exceeds paint dimensions")));
    }
    validate_coordinate(rect.x, dimension, label)?;
    validate_coordinate(rect.y, dimension, label)?;
    let right = i64::from(rect.x)
        .checked_add(i64::from(rect.width))
        .ok_or_else(|| PaintError::overflow(format!("{label} horizontal extent overflowed")))?;
    let bottom = i64::from(rect.y)
        .checked_add(i64::from(rect.height))
        .ok_or_else(|| PaintError::overflow(format!("{label} vertical extent overflowed")))?;
    if right.abs() > i64::from(dimension) || bottom.abs() > i64::from(dimension) {
        return Err(PaintError::geometry(format!("{label} extent is outside paint bounds")));
    }
    Ok(())
}

fn rect_edges(rect: PaintRect) -> (i64, i64, i64, i64) {
    (
        i64::from(rect.x),
        i64::from(rect.y),
        i64::from(rect.x) + i64::from(rect.width),
        i64::from(rect.y) + i64::from(rect.height),
    )
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn rect_from_edges(
    left: i64,
    top: i64,
    right: i64,
    bottom: i64,
    dimension: u32,
    label: &str,
) -> Result<PaintRect, PaintError> {
    if right <= left || bottom <= top {
        return Err(PaintError::geometry(format!("{label} is empty")));
    }
    let x = i32::try_from(left)
        .map_err(|_| PaintError::overflow(format!("{label} horizontal origin overflowed")))?;
    let y = i32::try_from(top)
        .map_err(|_| PaintError::overflow(format!("{label} vertical origin overflowed")))?;
    let width = u32::try_from(right - left)
        .map_err(|_| PaintError::overflow(format!("{label} width overflowed")))?;
    let height = u32::try_from(bottom - top)
        .map_err(|_| PaintError::overflow(format!("{label} height overflowed")))?;
    let rect = PaintRect::new(x, y, width, height);
    validate_rect(rect, dimension, label)?;
    Ok(rect)
}

pub(super) fn union_bounds(
    left: Option<PaintRect>,
    right: Option<PaintRect>,
    dimension: u32,
    label: &str,
) -> Result<Option<PaintRect>, PaintError> {
    match (left, right) {
        (None, bounds) | (bounds, None) => Ok(bounds),
        (Some(left), Some(right)) => {
            let (left_x, left_y, left_right, left_bottom) = rect_edges(left);
            let (right_x, right_y, right_right, right_bottom) = rect_edges(right);
            rect_from_edges(
                left_x.min(right_x),
                left_y.min(right_y),
                left_right.max(right_right),
                left_bottom.max(right_bottom),
                dimension,
                label,
            )
            .map(Some)
        }
    }
}

pub(super) struct CappedDebugWriter {
    output: String,
    limit: usize,
    truncated: bool,
}

impl CappedDebugWriter {
    pub(super) fn new(limit: usize) -> Self {
        Self { output: String::new(), limit, truncated: false }
    }

    pub(super) fn finish(mut self) -> String {
        if self.truncated {
            if self.limit >= PAINT_DEBUG_TRUNCATION_MARKER.len() {
                let prefix = self.limit - PAINT_DEBUG_TRUNCATION_MARKER.len();
                self.output.truncate(prefix.min(self.output.len()));
                self.output.push_str(PAINT_DEBUG_TRUNCATION_MARKER);
            } else {
                self.output.truncate(self.limit);
            }
        }
        self.output
    }
}

impl fmt::Write for CappedDebugWriter {
    fn write_str(&mut self, s: &str) -> fmt::Result {
        if self.truncated {
            return Ok(());
        }
        let remaining = self.limit.saturating_sub(self.output.len());
        if s.len() <= remaining {
            self.output.push_str(s);
            return Ok(());
        }
        let mut length = remaining;
        while length > 0 && !s.is_char_boundary(length) {
            length -= 1;
        }
        self.output.push_str(&s[..length]);
        self.truncated = true;
        Ok(())
    }
}
