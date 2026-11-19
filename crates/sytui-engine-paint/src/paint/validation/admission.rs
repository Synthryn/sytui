//! Depth-first admission of paint nodes: limits, counts, resources, text and bounds.

use std::{collections::BTreeMap, num::NonZeroU64};

use super::super::geometry::PaintRect;
use super::super::{
    commands::PaintNode,
    text::RasterPromotionMetadata,
    types::{
        MAX_GRADIENT_POSITION, MAX_PAINT_CLIPS, MAX_PAINT_GRADIENT_STOPS, PaintError, PaintLimits,
        PaintResourceKind, ResourceIdentity,
    },
};
use super::geometry::{intersect_bounds, shadow_bounds, transform_rect};
use super::{
    PaintTextBudget, admit_resource, custom_paint_error, union_bounds, validate_native_text_source,
    validate_point, validate_rect, validate_transform,
};
use crate::custom_paint::{
    CustomPaintAuthority, CustomPaintError, CustomPaintId, CustomPaintNode,
    CustomPaintRegistration, CustomPaintUsage,
};
use crate::{Gradient, Image, NativeTextAnchor, PaintClipChainNode, RoundedRect};

/// The counters and registries one traversal accumulates.
pub(super) struct AdmissionState<'a> {
    pub(super) node_count: &'a mut usize,
    pub(super) clip_count: &'a mut usize,
    pub(super) resources: &'a mut BTreeMap<ResourceIdentity, NonZeroU64>,
    pub(super) text_budget: &'a mut PaintTextBudget,
    pub(super) custom_usage: &'a mut CustomPaintUsage,
    pub(super) custom_registrations: &'a mut BTreeMap<CustomPaintId, CustomPaintRegistration>,
    pub(super) custom_authorities: &'a mut BTreeMap<CustomPaintId, CustomPaintAuthority>,
}

pub(super) fn admit(
    node: &PaintNode,
    limits: &PaintLimits,
    depth: usize,
    state: &mut AdmissionState<'_>,
) -> Result<Option<PaintRect>, PaintError> {
    if depth > limits.max_depth {
        return Err(PaintError::limit(format!(
            "paint nesting depth {depth} exceeds maximum {}",
            limits.max_depth
        )));
    }
    *state.node_count = state
        .node_count
        .checked_add(1)
        .ok_or_else(|| PaintError::overflow("paint node count overflowed"))?;
    if *state.node_count > limits.max_nodes {
        return Err(PaintError::limit(format!(
            "paint list has {} nodes; maximum is {}",
            *state.node_count, limits.max_nodes
        )));
    }
    let dimension = limits.max_dimension;
    match node {
        PaintNode::Path(value) => {
            validate_rect(value.bounds, dimension, "path bounds")?;
            value.validate()?;
            Ok(Some(value.bounds))
        }
        PaintNode::Custom(value) => admit_custom(value, dimension, state),
        PaintNode::NativeTextAnchor(value) => admit_native_text(value, dimension, state),
        PaintNode::CellSurface(value) => {
            admit_resource(value.resource, PaintResourceKind::CellSurface, state.resources)?;
            validate_rect(value.bounds, dimension, "cell surface bounds")?;
            Ok(Some(value.bounds))
        }
        PaintNode::Rect(value) => {
            validate_rect(value.bounds, dimension, "rect bounds")?;
            Ok(Some(value.bounds))
        }
        PaintNode::RoundedRect(value) => admit_rounded_rect(value, dimension),
        PaintNode::Gradient(value) => admit_gradient(value, dimension),
        PaintNode::Shadow(value) => {
            validate_rect(value.bounds, dimension, "shadow bounds")?;
            validate_point(value.offset, dimension, "shadow offset")?;
            if value.inset {
                // An inset shadow paints only inside its own shape.
                return Ok(Some(value.bounds));
            }
            shadow_bounds(value.bounds, value.offset, value.blur_radius, value.spread, dimension)
                .map(Some)
        }
        PaintNode::Image(value) => admit_image(value, dimension, state),
        PaintNode::Clip(value) => {
            validate_rect(value.rect, dimension, "clip bounds")?;
            let output =
                admit_children(&value.children, None, (limits, depth), state, "clip output")?;
            intersect_bounds(output, Some(value.rect), dimension, "clip output")
        }
        PaintNode::ClipChain(value) => admit_clip_chain(value, (limits, depth), state),
        PaintNode::Transform(value) => {
            validate_rect(value.bounds, dimension, "transform bounds")?;
            validate_transform(value.transform, dimension)?;
            let output = admit_children(
                &value.children,
                Some(value.bounds),
                (limits, depth),
                state,
                "transform input",
            )?;
            output
                .map(|bounds| {
                    transform_rect(bounds, value.transform, dimension, "transform output")
                })
                .transpose()
        }
        PaintNode::OpacityGroup(value) => {
            validate_rect(value.bounds, dimension, "opacity group bounds")?;
            admit_children(
                &value.children,
                Some(value.bounds),
                (limits, depth),
                state,
                "opacity group output",
            )
        }
    }
}

/// Counts the chain's entries against the clip budget, then admits what it clips.
fn admit_clip_chain(
    value: &PaintClipChainNode,
    (limits, depth): (&PaintLimits, usize),
    state: &mut AdmissionState<'_>,
) -> Result<Option<PaintRect>, PaintError> {
    let dimension = limits.max_dimension;
    *state.clip_count = state
        .clip_count
        .checked_add(value.chain.len())
        .ok_or_else(|| PaintError::overflow("paint clip count overflowed"))?;
    if *state.clip_count > MAX_PAINT_CLIPS {
        return Err(PaintError::limit(format!(
            "paint list has {} clip entries; maximum is {}",
            *state.clip_count, MAX_PAINT_CLIPS
        )));
    }
    let clip_bounds = value.chain.effective_bounds_for_limits(*limits)?;
    let output =
        admit_children(&value.children, None, (limits, depth), state, "clip chain output")?;
    if value.chain.is_unbounded() {
        Ok(output)
    } else {
        intersect_bounds(output, clip_bounds, dimension, "clip chain output")
    }
}

fn admit_rounded_rect(
    value: &RoundedRect,
    dimension: u32,
) -> Result<Option<PaintRect>, PaintError> {
    validate_rect(value.bounds, dimension, "rounded rect bounds")?;
    let max_radius = value.bounds.width.min(value.bounds.height) / 2;
    if value.radii.max() > max_radius {
        return Err(PaintError::geometry(format!(
            "rounded rect radius {} exceeds maximum {max_radius}",
            value.radii.max()
        )));
    }
    Ok(Some(value.bounds))
}

/// Unions the bounds of `children`, one level below `depth`, onto `output`.
fn admit_children(
    children: &[PaintNode],
    mut output: Option<PaintRect>,
    (limits, depth): (&PaintLimits, usize),
    state: &mut AdmissionState<'_>,
    label: &str,
) -> Result<Option<PaintRect>, PaintError> {
    for child in children {
        let child_output = admit(child, limits, depth.saturating_add(1), state)?;
        output = union_bounds(output, child_output, limits.max_dimension, label)?;
    }
    Ok(output)
}

fn admit_custom(
    value: &CustomPaintNode,
    dimension: u32,
    state: &mut AdmissionState<'_>,
) -> Result<Option<PaintRect>, PaintError> {
    value.validate().map_err(|error| custom_paint_error(&error))?;
    let Some(authority) = value.authority() else {
        return Err(PaintError::invalid("custom paint registry authority is missing"));
    };
    validate_rect(value.bounds(), dimension, "custom paint bounds")?;
    if let Some(clip) = value.clip() {
        validate_rect(clip, dimension, "custom paint clip")?;
    }
    validate_rect(value.damage(), dimension, "custom paint damage")?;
    let usage = state.custom_usage.add_node(value).map_err(|error| custom_paint_error(&error))?;
    if let Some(previous) = state.custom_registrations.get(value.id()) {
        if previous != value.registration() {
            return Err(custom_paint_error(&CustomPaintError::conflicting_registration(format!(
                "custom paint identity {} has conflicting registration schemas",
                value.id()
            ))));
        }
        if state.custom_authorities.get(value.id()).copied() != Some(authority) {
            return Err(custom_paint_error(&CustomPaintError::conflicting_registration(format!(
                "custom paint identity {} has a conflicting registry authority",
                value.id()
            ))));
        }
    } else {
        state.custom_registrations.insert(value.id().clone(), value.registration().clone());
        state.custom_authorities.insert(value.id().clone(), authority);
    }
    *state.custom_usage = usage;
    Ok(value.visible_bounds())
}

fn admit_native_text(
    value: &NativeTextAnchor,
    dimension: u32,
    state: &mut AdmissionState<'_>,
) -> Result<Option<PaintRect>, PaintError> {
    admit_resource(value.resource, PaintResourceKind::NativeText, state.resources)?;
    validate_rect(value.bounds, dimension, "native text bounds")?;
    super::validate_coordinate(value.baseline, dimension, "native text baseline")?;
    if value.policy.requires_native()
        && value.promotion.as_ref().is_some_and(RasterPromotionMetadata::is_promoted)
    {
        return Err(PaintError::invalid(
            "native-required text cannot carry raster promotion metadata",
        ));
    }
    if value.promotion.as_ref().is_some_and(RasterPromotionMetadata::is_promoted)
        && value.source.is_none()
    {
        return Err(PaintError::invalid("raster-promoted text requires semantic source metadata"));
    }
    if let Some(source) = &value.source {
        validate_native_text_source(source)?;
        state.text_budget.add_source(value.resource, source)?;
    }
    if let Some(promotion) = &value.promotion {
        promotion.validate()?;
    }
    Ok(Some(value.bounds))
}

fn admit_gradient(value: &Gradient, dimension: u32) -> Result<Option<PaintRect>, PaintError> {
    validate_rect(value.bounds, dimension, "gradient bounds")?;
    validate_point(value.start, dimension, "gradient start")?;
    validate_point(value.end, dimension, "gradient end")?;
    if value.stops.is_empty() {
        return Err(PaintError::invalid("gradient must contain at least one stop"));
    }
    if value.stops.len() > MAX_PAINT_GRADIENT_STOPS {
        return Err(PaintError::limit(format!(
            "gradient has {} stops; maximum is {}",
            value.stops.len(),
            MAX_PAINT_GRADIENT_STOPS
        )));
    }
    let mut previous = 0;
    for (index, stop) in value.stops.iter().enumerate() {
        if stop.position > MAX_GRADIENT_POSITION {
            return Err(PaintError::invalid(format!(
                "gradient stop {index} has position {} outside 0..={MAX_GRADIENT_POSITION}",
                stop.position
            )));
        }
        if index > 0 && stop.position < previous {
            return Err(PaintError::invalid("gradient stops must be ordered"));
        }
        previous = stop.position;
    }
    Ok(Some(value.bounds))
}

fn admit_image(
    value: &Image,
    dimension: u32,
    state: &mut AdmissionState<'_>,
) -> Result<Option<PaintRect>, PaintError> {
    admit_resource(value.resource, PaintResourceKind::Image, state.resources)?;
    validate_rect(value.bounds, dimension, "image bounds")?;
    if value.alt.as_ref().is_some_and(|alt| alt.len() > 16_384) {
        return Err(PaintError::limit("image summary exceeds 16384 bytes"));
    }
    if let Some(source) = value.source {
        validate_rect(source, dimension, "image source bounds")?;
        if source.x < 0 || source.y < 0 {
            return Err(PaintError::geometry("image source origin must not be negative"));
        }
    }
    Ok(Some(value.bounds))
}
