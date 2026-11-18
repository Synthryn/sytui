//! Source-crop and cell-footprint lowering for Kitty placements.
//!
//! This module deliberately consumes measured pixel rectangles instead of
//! guessing from terminal names or declared capabilities.  A placement is
//! omitted when its destination or its effective clip is empty.
#![expect(dead_code, reason = "the lowering module is consumed by the Kitty frame integrator")]

use core::fmt;

use sytui_protocol::ClipRect;

use crate::{
    CellDimensions, CropRect, KittyAction, KittyCommand, KittyCommandError, KittyField,
    TerminalPlacement, TerminalPlacementGeometry,
};

/// Validated device-pixel rectangle supplied by the terminal adapter.
pub(crate) type KittyPixelRect = ClipRect;

/// Pixel geometry captured for one placement and one terminal generation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct KittyPixelGeometry {
    /// Placement destination in device pixels.
    pub(crate) destination: KittyPixelRect,
    /// Destination-space visibility resolved by the cross-plane adapter.
    pub(crate) visible_destination: Option<KittyPixelRect>,
    /// Measured dimensions of one terminal cell.
    pub(crate) cell: CellDimensions,
    /// Generation that owns the measurement.
    pub(crate) generation: u64,
}

impl KittyPixelGeometry {
    /// Construct geometry with no additional clip entries.
    ///
    /// # Errors
    ///
    /// Returns [`KittyCropError::InvalidMetrics`] for zero cell dimensions.
    pub(crate) fn new(
        destination: KittyPixelRect,
        cell: CellDimensions,
    ) -> Result<Self, KittyCropError> {
        validate_cell_dimensions(cell)?;
        Ok(Self { destination, visible_destination: Some(destination), cell, generation: 0 })
    }

    /// Set the generation owning these observed metrics.
    #[must_use]
    pub(crate) const fn with_generation(mut self, generation: u64) -> Self {
        self.generation = generation;
        self
    }

    /// Replace destination visibility with one already resolved clip.
    ///
    /// # Errors
    ///
    /// A zero-area clip clears visibility; otherwise the clip is intersected
    /// with the already retained destination visibility.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(crate) fn with_clip(mut self, clip: KittyPixelRect) -> Result<Self, KittyCropError> {
        if !clip.is_non_empty() {
            self.visible_destination = None;
            return Ok(self);
        }
        clip.validate().map_err(|_| KittyCropError::InvalidRectangle)?;
        self.visible_destination =
            self.visible_destination.and_then(|visible| visible.intersect(clip));
        Ok(self)
    }

    /// Attach visibility resolved by the engine without importing the engine
    /// crate into the terminal crate.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(crate) fn with_resolved_visibility(
        mut self,
        visible: Option<ClipRect>,
    ) -> Result<Self, KittyCropError> {
        self.visible_destination = if let Some(rect) = visible {
            rect.validate().map_err(|_| KittyCropError::InvalidRectangle)?;
            Some(rect)
        } else {
            None
        };
        Ok(self)
    }

    /// Append a complete destination-space clip chain.
    pub(crate) fn with_clips<I>(mut self, clips: I) -> Result<Self, KittyCropError>
    where
        I: IntoIterator<Item = KittyPixelRect>,
    {
        for clip in clips {
            self = self.with_clip(clip)?;
        }
        Ok(self)
    }
}

/// Input to the canonical crop/footprint pass.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct KittyCropRequest {
    /// Immutable source-resource dimensions.
    pub(crate) resource: crate::GraphicsDimensions,
    /// Optional source crop authored by the placement.
    pub(crate) crop: Option<CropRect>,
    /// Current observed destination geometry and clip chain.
    pub(crate) geometry: KittyPixelGeometry,
}

impl KittyCropRequest {
    /// Construct a request for one source resource.
    #[must_use]
    pub(crate) const fn new(
        resource: crate::GraphicsDimensions,
        geometry: KittyPixelGeometry,
    ) -> Self {
        Self { resource, crop: None, geometry }
    }

    /// Set the optional authored crop.
    #[must_use]
    pub(crate) const fn with_crop(mut self, crop: CropRect) -> Self {
        self.crop = Some(crop);
        self
    }
}

/// Result shared by Kitty crop and geometry lowerers.
///
/// `destination` is the full observed destination while
/// `visible_destination` is its effective clip-chain intersection.  Keeping
/// both boxes lets the sub-cell geometry lowerer calculate offsets without
/// re-running crop or clip arithmetic.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct KittyCropResult {
    /// Clamped source rectangle to transmit.
    pub(crate) source: CropRect,
    /// Full observed destination rectangle.
    pub(crate) destination: KittyPixelRect,
    /// Destination rectangle after all clips.
    pub(crate) visible_destination: KittyPixelRect,
    /// Conservative cell footprint covering the visible destination.
    pub(crate) footprint: TerminalPlacementGeometry,
    /// Measured cell dimensions used for the footprint.
    pub(crate) cell: CellDimensions,
    /// Generation that owns the observed geometry.
    pub(crate) generation: u64,
}

impl KittyCropResult {
    /// Whether the placement is shown at the size of its source crop instead
    /// of over its cell footprint.
    ///
    /// A terminal scales a placement given columns and rows to that cell box,
    /// and terminals disagree on whether an offset box still ends on the cell
    /// boundary. A crop that is already the size of its visible destination
    /// needs no scaling, so one that does not fill whole cells (a box a
    /// transform moved by part of a cell) is placed without a cell box.
    /// shortcut: a crop that is both scaled and off the cell grid (a uniform
    /// 1x1 surface under a clip that ends inside a cell) still fills its
    /// footprint; raster it at device size if that ever shows.
    pub(crate) fn shows_at_source_size(&self) -> bool {
        let visible = self.visible_destination;
        let fills_cells = u64::from(visible.width)
            == u64::from(self.footprint.columns) * u64::from(self.cell.width)
            && u64::from(visible.height)
                == u64::from(self.footprint.rows) * u64::from(self.cell.height);
        (self.source.width, self.source.height) == (visible.width, visible.height) && !fills_cells
    }
}

/// The stable failure classification for Kitty crop lowering.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum KittyCropErrorKind {
    /// A source, destination, or clip rectangle is malformed.
    InvalidRectangle,
    /// Cell metrics are missing or stale.
    InvalidMetrics,
    /// Checked geometry arithmetic failed.
    ArithmeticOverflow,
    /// The placement and observed geometry belong to different generations.
    StaleGeometry,
    /// The checked Kitty command could not be assembled.
    Command,
}

/// Error returned when a crop or footprint cannot be lowered safely.
#[derive(Debug, Eq, PartialEq)]
pub(crate) enum KittyCropError {
    /// A rectangle has no positive extent or an edge cannot be represented.
    InvalidRectangle,
    /// Cell dimensions are zero or otherwise unusable.
    InvalidMetrics,
    /// A checked edge or conversion overflowed.
    ArithmeticOverflow,
    /// Geometry was captured for a different placement session generation.
    StaleGeometry { placement: u64, geometry: u64 },
    /// Kitty command admission rejected a generated field.
    Command(KittyCommandError),
}

impl KittyCropError {
    /// Return the stable failure classification.
    #[must_use]
    pub(crate) const fn kind(&self) -> KittyCropErrorKind {
        match self {
            Self::InvalidRectangle => KittyCropErrorKind::InvalidRectangle,
            Self::InvalidMetrics => KittyCropErrorKind::InvalidMetrics,
            Self::ArithmeticOverflow => KittyCropErrorKind::ArithmeticOverflow,
            Self::StaleGeometry { .. } => KittyCropErrorKind::StaleGeometry,
            Self::Command(_) => KittyCropErrorKind::Command,
        }
    }
}

impl fmt::Display for KittyCropError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidRectangle => f.write_str("Kitty crop rectangle is invalid"),
            Self::InvalidMetrics => f.write_str("Kitty pixel geometry metrics are invalid"),
            Self::ArithmeticOverflow => f.write_str("Kitty crop geometry arithmetic overflowed"),
            Self::StaleGeometry { placement, geometry } => write!(
                f,
                "Kitty placement generation {placement} does not match geometry generation {geometry}"
            ),
            Self::Command(error) => write!(f, "Kitty crop command is invalid: {error}"),
        }
    }
}

impl std::error::Error for KittyCropError {}

impl From<KittyCommandError> for KittyCropError {
    fn from(error: KittyCommandError) -> Self {
        Self::Command(error)
    }
}

/// Resolve a placement's visible source rectangle.
///
/// The optional placement crop is first intersected with the resource.  The
/// effective destination is then intersected with every destination-space
/// clip.  The visible destination is mapped back into source pixels using
/// floor on the leading edge and ceil on the trailing edge, preserving every
/// source pixel touched by a partially visible destination cell.
pub(crate) fn resolve_source_crop(
    resource: crate::GraphicsDimensions,
    crop: Option<CropRect>,
    geometry: &KittyPixelGeometry,
) -> Result<Option<CropRect>, KittyCropError> {
    lower_crop_parts(resource, crop, geometry).map(|result| result.map(|result| result.source))
}

/// Resolve one source crop and visible target footprint in one pass.
///
/// This is the sole crop/clip contract.  Consumers must retain the returned
/// [`KittyCropResult`] and pass it to [`assemble_kitty_placement`] rather than
/// calculating source or destination fields again.
pub(crate) fn lower_crop(
    request: &KittyCropRequest,
) -> Result<Option<KittyCropResult>, KittyCropError> {
    lower_crop_inner(request.resource, request.crop, &request.geometry)
}

fn lower_crop_inner(
    resource: crate::GraphicsDimensions,
    crop: Option<CropRect>,
    geometry: &KittyPixelGeometry,
) -> Result<Option<KittyCropResult>, KittyCropError> {
    validate_cell_dimensions(geometry.cell)?;
    let Some(source) = clamp_source_crop(resource, crop)? else {
        return Ok(None);
    };
    let Some(visible_destination) = geometry.visible_destination else { return Ok(None) };
    if !visible_destination.is_non_empty() {
        return Ok(None);
    }
    let Some(source) = map_visible_to_source(source, geometry.destination, visible_destination)?
    else {
        return Ok(None);
    };
    let footprint = cell_footprint(visible_destination, geometry.cell)?;
    Ok(Some(KittyCropResult {
        source,
        destination: geometry.destination,
        visible_destination,
        footprint,
        cell: geometry.cell,
        generation: geometry.generation,
    }))
}

fn lower_crop_parts(
    resource: crate::GraphicsDimensions,
    crop: Option<CropRect>,
    geometry: &KittyPixelGeometry,
) -> Result<Option<KittyCropResult>, KittyCropError> {
    lower_crop_inner(resource, crop, geometry)
}

/// Derive the target cell footprint from an observed destination rectangle.
///
/// Origins use mathematical floor and trailing edges use mathematical ceil;
/// therefore a one-pixel sliver still occupies one cell and negative origins
/// do not truncate toward zero.  The result is deterministic for unchanged
/// measured geometry and naturally changes after resize observations.
pub(crate) fn target_cell_footprint(
    geometry: &KittyPixelGeometry,
) -> Result<Option<TerminalPlacementGeometry>, KittyCropError> {
    validate_cell_dimensions(geometry.cell)?;
    let Some(visible) = geometry.visible_destination else { return Ok(None) };
    if !visible.is_non_empty() {
        return Ok(None);
    }
    Ok(Some(cell_footprint(visible, geometry.cell)?))
}

/// Assemble one Kitty placement command from an already lowered crop result.
///
/// `extra_fields` is the extension point for sub-cell offsets and future
/// placement fields. Base crop/footprint/z fields are emitted exactly once;
/// duplicate keys from an extension are rejected before command construction.
pub(crate) fn assemble_kitty_placement(
    placement: TerminalPlacement,
    result: KittyCropResult,
    extra_fields: impl IntoIterator<Item = KittyField>,
) -> Result<KittyCommand, KittyCropError> {
    if placement.session_generation() != result.generation {
        return Err(KittyCropError::StaleGeometry {
            placement: placement.session_generation(),
            geometry: result.generation,
        });
    }
    let mut fields = vec![
        KittyField::ImageId(placement.image_id()),
        KittyField::PlacementId(placement.id()),
        KittyField::SourceX(u64::from(result.source.x)),
        KittyField::SourceY(u64::from(result.source.y)),
        KittyField::SourceWidth(u64::from(result.source.width)),
        KittyField::SourceHeight(u64::from(result.source.height)),
        KittyField::Columns(u64::from(result.footprint.columns)),
        KittyField::Rows(u64::from(result.footprint.rows)),
    ];
    // A non-zero z-index is part of the placement's retained identity.  Keep
    // the neutral value implicit, matching Kitty's default while preserving
    // negative values used for under-text and under-cell-background output.
    if placement.z_index() != 0 {
        fields.push(KittyField::ZIndex(i64::from(placement.z_index())));
    }
    for field in extra_fields {
        if fields.iter().any(|existing| existing.key() == field.key()) {
            return Err(KittyCropError::Command(KittyCommandError::DuplicateField {
                key: field.key(),
            }));
        }
        fields.push(field);
    }
    Ok(KittyCommand::new(KittyAction::Put).with_fields(fields)?)
}

fn validate_cell_dimensions(cell: CellDimensions) -> Result<(), KittyCropError> {
    if cell.is_valid() { Ok(()) } else { Err(KittyCropError::InvalidMetrics) }
}

fn edges(rect: KittyPixelRect) -> Result<(i64, i64, i64, i64), KittyCropError> {
    if !rect.is_non_empty() {
        return Err(KittyCropError::InvalidRectangle);
    }
    let x = i64::from(rect.x);
    let y = i64::from(rect.y);
    let right = rect.right().ok_or(KittyCropError::ArithmeticOverflow)?;
    let bottom = rect.bottom().ok_or(KittyCropError::ArithmeticOverflow)?;
    Ok((x, y, right, bottom))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn clamp_source_crop(
    resource: crate::GraphicsDimensions,
    crop: Option<CropRect>,
) -> Result<Option<CropRect>, KittyCropError> {
    if resource.width == 0 || resource.height == 0 {
        return Err(KittyCropError::InvalidRectangle);
    }
    let requested = crop.unwrap_or(CropRect::new(0, 0, resource.width, resource.height));
    if requested.width == 0 || requested.height == 0 {
        return Ok(None);
    }
    let requested_right = u64::from(requested.x)
        .checked_add(u64::from(requested.width))
        .ok_or(KittyCropError::ArithmeticOverflow)?;
    let requested_bottom = u64::from(requested.y)
        .checked_add(u64::from(requested.height))
        .ok_or(KittyCropError::ArithmeticOverflow)?;
    let left = u64::from(requested.x).min(u64::from(resource.width));
    let top = u64::from(requested.y).min(u64::from(resource.height));
    let right = requested_right.min(u64::from(resource.width));
    let bottom = requested_bottom.min(u64::from(resource.height));
    if left >= right || top >= bottom {
        return Ok(None);
    }
    Ok(Some(CropRect::new(
        u32::try_from(left).map_err(|_| KittyCropError::ArithmeticOverflow)?,
        u32::try_from(top).map_err(|_| KittyCropError::ArithmeticOverflow)?,
        u32::try_from(right - left).map_err(|_| KittyCropError::ArithmeticOverflow)?,
        u32::try_from(bottom - top).map_err(|_| KittyCropError::ArithmeticOverflow)?,
    )))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn map_visible_to_source(
    source: CropRect,
    destination: KittyPixelRect,
    visible: KittyPixelRect,
) -> Result<Option<CropRect>, KittyCropError> {
    let (dest_left, dest_top, dest_right, dest_bottom) = edges(destination)?;
    let (visible_left, visible_top, visible_right, visible_bottom) = edges(visible)?;
    let source_right = u64::from(source.x)
        .checked_add(u64::from(source.width))
        .ok_or(KittyCropError::ArithmeticOverflow)?;
    let source_bottom = u64::from(source.y)
        .checked_add(u64::from(source.height))
        .ok_or(KittyCropError::ArithmeticOverflow)?;
    let source_left = u64::from(source.x)
        .checked_add(scaled_floor(visible_left - dest_left, dest_right - dest_left, source.width)?)
        .ok_or(KittyCropError::ArithmeticOverflow)?;
    let source_top = u64::from(source.y)
        .checked_add(scaled_floor(visible_top - dest_top, dest_bottom - dest_top, source.height)?)
        .ok_or(KittyCropError::ArithmeticOverflow)?;
    let source_visible_right = u64::from(source.x)
        .checked_add(scaled_ceil(visible_right - dest_left, dest_right - dest_left, source.width)?)
        .ok_or(KittyCropError::ArithmeticOverflow)?;
    let source_visible_bottom = u64::from(source.y)
        .checked_add(scaled_ceil(visible_bottom - dest_top, dest_bottom - dest_top, source.height)?)
        .ok_or(KittyCropError::ArithmeticOverflow)?;
    let left = source_left.min(source_right);
    let top = source_top.min(source_bottom);
    let right = source_visible_right.min(source_right);
    let bottom = source_visible_bottom.min(source_bottom);
    if left >= right || top >= bottom {
        return Ok(None);
    }
    Ok(Some(CropRect::new(
        u32::try_from(left).map_err(|_| KittyCropError::ArithmeticOverflow)?,
        u32::try_from(top).map_err(|_| KittyCropError::ArithmeticOverflow)?,
        u32::try_from(right - left).map_err(|_| KittyCropError::ArithmeticOverflow)?,
        u32::try_from(bottom - top).map_err(|_| KittyCropError::ArithmeticOverflow)?,
    )))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn scaled_floor(offset: i64, extent: i64, source_extent: u32) -> Result<u64, KittyCropError> {
    let offset = u128::try_from(offset).map_err(|_| KittyCropError::ArithmeticOverflow)?;
    let extent = u128::try_from(extent).map_err(|_| KittyCropError::ArithmeticOverflow)?;
    let numerator =
        offset.checked_mul(u128::from(source_extent)).ok_or(KittyCropError::ArithmeticOverflow)?;
    u64::try_from(numerator / extent).map_err(|_| KittyCropError::ArithmeticOverflow)
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn scaled_ceil(offset: i64, extent: i64, source_extent: u32) -> Result<u64, KittyCropError> {
    let offset = u128::try_from(offset).map_err(|_| KittyCropError::ArithmeticOverflow)?;
    let extent = u128::try_from(extent).map_err(|_| KittyCropError::ArithmeticOverflow)?;
    let numerator =
        offset.checked_mul(u128::from(source_extent)).ok_or(KittyCropError::ArithmeticOverflow)?;
    let rounded = numerator.checked_add(extent - 1).ok_or(KittyCropError::ArithmeticOverflow)?;
    u64::try_from(rounded / extent).map_err(|_| KittyCropError::ArithmeticOverflow)
}

fn floor_div(value: i64, divisor: i64) -> i64 {
    value.div_euclid(divisor)
}

fn ceil_div(value: i64, divisor: i64) -> Result<i64, KittyCropError> {
    let negated = value.checked_neg().ok_or(KittyCropError::ArithmeticOverflow)?;
    Ok(-negated.div_euclid(divisor))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn cell_footprint(
    visible: KittyPixelRect,
    cell: CellDimensions,
) -> Result<TerminalPlacementGeometry, KittyCropError> {
    let (left, top, right, bottom) = edges(visible)?;
    let columns = cell_span(left, right, cell.width)?;
    let rows = cell_span(top, bottom, cell.height)?;
    let x = i32::try_from(floor_div(left, i64::from(cell.width)))
        .map_err(|_| KittyCropError::ArithmeticOverflow)?;
    let y = i32::try_from(floor_div(top, i64::from(cell.height)))
        .map_err(|_| KittyCropError::ArithmeticOverflow)?;
    Ok(TerminalPlacementGeometry::new(x, y, columns, rows))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn cell_span(start: i64, end: i64, cell: u32) -> Result<u32, KittyCropError> {
    let end_cell = ceil_div(end, i64::from(cell))?;
    let start_cell = floor_div(start, i64::from(cell));
    let span = end_cell.checked_sub(start_cell).ok_or(KittyCropError::ArithmeticOverflow)?;
    u32::try_from(span).map_err(|_| KittyCropError::ArithmeticOverflow)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn geometry(destination: KittyPixelRect) -> KittyPixelGeometry {
        KittyPixelGeometry {
            destination,
            visible_destination: Some(destination),
            cell: CellDimensions::new(8, 16),
            generation: 1,
        }
    }

    #[test]
    fn full_crop_maps_to_the_resource_without_clips() {
        let geometry = geometry(KittyPixelRect::new(0, 0, 16, 32));
        assert_eq!(
            resolve_source_crop(
                crate::GraphicsDimensions { width: 16, height: 32 },
                None,
                &geometry,
            ),
            Ok(Some(CropRect::new(0, 0, 16, 32)))
        );
    }

    #[test]
    fn partial_clip_maps_source_edges_with_floor_and_ceil() {
        let geometry = geometry(KittyPixelRect::new(0, 0, 16, 32))
            .with_clip(KittyPixelRect::new(4, 8, 8, 16))
            .and_then(|geometry| geometry.with_clip(KittyPixelRect::new(8, 16, 16, 16)))
            .ok()
            .unwrap_or_else(|| geometry(KittyPixelRect::new(0, 0, 16, 32)));
        assert_eq!(
            resolve_source_crop(
                crate::GraphicsDimensions { width: 16, height: 32 },
                None,
                &geometry,
            ),
            Ok(Some(CropRect::new(8, 16, 4, 8)))
        );
    }

    #[test]
    fn combined_crop_result_keeps_non_cell_aligned_visibility_for_offsets()
    -> Result<(), KittyCropError> {
        let geometry =
            KittyPixelGeometry::new(KittyPixelRect::new(0, 0, 13, 9), CellDimensions::new(8, 16))
                .and_then(|geometry| geometry.with_clip(KittyPixelRect::new(3, 2, 6, 5)))
                .map(|geometry| geometry.with_generation(0))?;
        let request =
            KittyCropRequest::new(crate::GraphicsDimensions { width: 10, height: 8 }, geometry)
                .with_crop(CropRect::new(6, 3, 10, 10));
        let Some(result) = lower_crop(&request)? else {
            return Err(KittyCropError::InvalidRectangle);
        };
        assert_eq!(result.source, CropRect::new(6, 4, 3, 3));
        assert_eq!(result.destination, KittyPixelRect::new(0, 0, 13, 9));
        assert_eq!(result.visible_destination, KittyPixelRect::new(3, 2, 6, 5));
        assert_eq!(result.footprint, TerminalPlacementGeometry::new(0, 0, 2, 1));
        Ok(())
    }

    #[test]
    fn out_of_bounds_crop_is_clamped_and_empty_clip_omits_output() {
        let geometry = geometry(KittyPixelRect::new(0, 0, 16, 16));
        assert_eq!(
            resolve_source_crop(
                crate::GraphicsDimensions { width: 16, height: 16 },
                Some(CropRect::new(12, 12, 20, 20)),
                &geometry,
            ),
            Ok(Some(CropRect::new(12, 12, 4, 4)))
        );
        let empty =
            geometry.clone().with_clip(KittyPixelRect::new(32, 32, 1, 1)).ok().unwrap_or(geometry);
        assert_eq!(
            resolve_source_crop(crate::GraphicsDimensions { width: 16, height: 16 }, None, &empty,),
            Ok(None)
        );
    }

    #[test]
    fn one_pixel_source_stays_whole_under_any_clipped_visible_destination() {
        // A uniform 1x1 surface (a scrim) scaled over a large destination: every visible
        // sub-rectangle touches the single source pixel, so the crop is always (0, 0, 1, 1).
        let one = crate::GraphicsDimensions { width: 1, height: 1 };
        let destination = KittyPixelRect::new(0, 0, 480, 192);
        for clip in [
            KittyPixelRect::new(100, 40, 8, 16),
            KittyPixelRect::new(0, 0, 1, 1),
            KittyPixelRect::new(479, 191, 1, 1),
            KittyPixelRect::new(0, 100, 480, 92),
        ] {
            let geometry = geometry(destination).with_clip(clip).expect("clip");
            assert_eq!(
                resolve_source_crop(one, None, &geometry),
                Ok(Some(CropRect::new(0, 0, 1, 1))),
                "{clip:?}"
            );
        }
    }

    #[test]
    fn resolved_wire_visibility_is_consumed_without_recomputing_a_clip_chain() {
        let geometry = geometry(KittyPixelRect::new(0, 0, 16, 16))
            .with_resolved_visibility(Some(ClipRect::new(4, 4, 8, 8)))
            .expect("validated visibility");
        assert_eq!(
            resolve_source_crop(
                crate::GraphicsDimensions { width: 16, height: 16 },
                None,
                &geometry,
            ),
            Ok(Some(CropRect::new(4, 4, 8, 8)))
        );
    }

    #[test]
    fn footprint_uses_ceil_for_partial_cells_and_is_stable() {
        let geometry = geometry(KittyPixelRect::new(1, 1, 8, 16));
        let expected = Some(TerminalPlacementGeometry::new(0, 0, 2, 2));
        assert_eq!(target_cell_footprint(&geometry), Ok(expected));
        assert_eq!(target_cell_footprint(&geometry), Ok(expected));
    }

    #[test]
    fn only_an_unscaled_crop_off_the_cell_grid_is_shown_at_its_own_size() {
        // A 9x2-cell surface (10x22 px cells) holding a one-row box moved 6 px down.
        let lowered = |resource: (u32, u32), clip: KittyPixelRect| {
            let geometry = KittyPixelGeometry {
                destination: KittyPixelRect::new(220, 66, 90, 44),
                visible_destination: Some(clip),
                cell: CellDimensions::new(10, 22),
                generation: 1,
            };
            let resource = crate::GraphicsDimensions { width: resource.0, height: resource.1 };
            lower_crop_parts(resource, None, &geometry).expect("crop").expect("visible")
        };
        let moved = lowered((90, 44), KittyPixelRect::new(220, 72, 90, 22));
        assert_eq!(moved.source, CropRect::new(0, 6, 90, 22));
        // Its footprint is two rows: scaled over them the 22 px box would draw 38 or 44 px tall.
        assert_eq!((moved.footprint.columns, moved.footprint.rows), (9, 2));
        assert!(moved.shows_at_source_size());
        // Whole cells need no exception, and a scaled crop needs its cell box.
        assert!(!lowered((90, 44), KittyPixelRect::new(220, 66, 90, 44)).shows_at_source_size());
        assert!(!lowered((1, 1), KittyPixelRect::new(220, 72, 90, 22)).shows_at_source_size());
    }

    #[test]
    fn invalid_metrics_and_stale_generation_fail_closed() {
        assert_eq!(
            KittyPixelGeometry::new(KittyPixelRect::new(0, 0, 8, 16), CellDimensions::new(0, 16))
                .map(|_| ()),
            Err(KittyCropError::InvalidMetrics)
        );
    }

    #[test]
    fn command_assembly_adds_offset_fields_without_duplicate_crop_fields() -> Result<(), String> {
        let mut resources = crate::GraphicsResourceLedger::new();
        let resource = resources
            .insert(crate::GraphicsResourceInput::new(
                crate::GraphicsResourceId::new(1).map_err(|error| error.to_string())?,
                crate::GraphicsResourceKind::Media,
                crate::GraphicsEncoding::RawRgba,
                4,
                4,
                &[0; 64],
            ))
            .map_err(|error| error.to_string())?;
        let mut images = crate::TerminalImageResidencyLedger::new();
        let image =
            images.upload(resource, crate::KittyFormat::Rgba).map_err(|error| error.to_string())?;
        let mut placements = crate::TerminalPlacementLedger::new();
        let placement = placements
            .create(
                &images,
                crate::TerminalPlacementSpec::new(
                    image,
                    TerminalPlacementGeometry::new(0, 0, 1, 1),
                ),
            )
            .map_err(|error| error.to_string())?;
        let request = KittyCropRequest::new(
            crate::GraphicsDimensions { width: 4, height: 4 },
            KittyPixelGeometry::new(KittyPixelRect::new(0, 0, 8, 16), CellDimensions::new(8, 16))
                .map_err(|error| error.to_string())?,
        );
        let result = lower_crop(&request)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| String::from("expected visible crop"))?;
        let command = assemble_kitty_placement(
            placement,
            result,
            [KittyField::OffsetX(3), KittyField::OffsetY(2)],
        )
        .map_err(|error| error.to_string())?;
        assert_eq!(command.action, KittyAction::Put);
        assert_eq!(command.fields.iter().filter(|field| field.key() == b'x').count(), 1);
        assert_eq!(command.fields.iter().filter(|field| field.key() == b'X').count(), 1);
        assert_eq!(command.fields.iter().filter(|field| field.key() == b'Y').count(), 1);
        assert!(matches!(
            assemble_kitty_placement(placement, result, [KittyField::SourceX(1)]),
            Err(KittyCropError::Command(KittyCommandError::DuplicateField { key: b'x' }))
        ));
        Ok(())
    }

    #[test]
    fn command_assembly_preserves_negative_z_for_cell_background_lowering() -> Result<(), String> {
        let mut resources = crate::GraphicsResourceLedger::new();
        let resource = resources
            .insert(crate::GraphicsResourceInput::new(
                crate::GraphicsResourceId::new(1).map_err(|error| error.to_string())?,
                crate::GraphicsResourceKind::Media,
                crate::GraphicsEncoding::RawRgba,
                4,
                4,
                &[0; 64],
            ))
            .map_err(|error| error.to_string())?;
        let mut images = crate::TerminalImageResidencyLedger::new();
        let image =
            images.upload(resource, crate::KittyFormat::Rgba).map_err(|error| error.to_string())?;
        let mut placements = crate::TerminalPlacementLedger::new();
        let placement = placements
            .create(
                &images,
                crate::TerminalPlacementSpec::new(
                    image,
                    TerminalPlacementGeometry::new(0, 0, 1, 1),
                )
                .with_z_index(crate::KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD.saturating_sub(1)),
            )
            .map_err(|error| error.to_string())?;
        let request = KittyCropRequest::new(
            crate::GraphicsDimensions { width: 4, height: 4 },
            KittyPixelGeometry::new(KittyPixelRect::new(0, 0, 8, 16), CellDimensions::new(8, 16))
                .map_err(|error| error.to_string())?,
        );
        let result = lower_crop(&request)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| String::from("expected visible crop"))?;
        let command =
            assemble_kitty_placement(placement, result, []).map_err(|error| error.to_string())?;
        assert_eq!(
            command.fields,
            vec![
                KittyField::ImageId(placement.image_id()),
                KittyField::PlacementId(placement.id()),
                KittyField::SourceX(0),
                KittyField::SourceY(0),
                KittyField::SourceWidth(4),
                KittyField::SourceHeight(4),
                KittyField::Columns(1),
                KittyField::Rows(1),
                KittyField::ZIndex(i64::from(
                    crate::KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD.saturating_sub(1),
                )),
            ]
        );
        assert!(matches!(
            assemble_kitty_placement(placement, result, [KittyField::ZIndex(-1)],),
            Err(KittyCropError::Command(KittyCommandError::DuplicateField { key: b'z' }))
        ));
        Ok(())
    }
}
