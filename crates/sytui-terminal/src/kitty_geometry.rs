//! Checked conversion of pixel boxes to Kitty's cell-relative placement fields.
//!
//! Kitty accepts a pixel offset only inside the first destination cell.  This
//! module keeps that offset bounded by the observed cell metrics and returns
//! `None` when either geometry evidence or KGP support is not current.  A
//! caller can then select the ordinary cell fallback without emitting a
//! partially valid graphics command.
#![cfg_attr(
    not(test),
    expect(dead_code, reason = "the isolated Kitty lowerer is wired by the placement pipeline")
)]

use core::fmt;

use crate::{
    CropRect, GraphicsDimensions, KittyField, KittyGraphicsCapabilities, MAX_GRAPHICS_DIMENSION,
    MAX_GRAPHICS_PIXELS, PlacementOffset, TerminalPlacementGeometry, TerminalSize,
    TerminalTextGeometryCapabilities,
};

/// A pixel-space box supplied by the engine's geometry projection.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct KittyPixelRect {
    /// Horizontal origin in device pixels.
    pub x: i32,
    /// Vertical origin in device pixels.
    pub y: i32,
    /// Width in device pixels.
    pub width: u32,
    /// Height in device pixels.
    pub height: u32,
}

impl KittyPixelRect {
    /// Construct a pixel box. Zero extents are rejected by the lowerer.
    #[must_use]
    pub(crate) const fn new(x: i32, y: i32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }

    fn validate(self) -> Result<(), KittyGeometryError> {
        if self.width == 0 || self.height == 0 {
            return Err(KittyGeometryError::EmptyBounds);
        }
        i64::from(self.x)
            .checked_add(i64::from(self.width))
            .ok_or(KittyGeometryError::ArithmeticOverflow)?;
        i64::from(self.y)
            .checked_add(i64::from(self.height))
            .ok_or(KittyGeometryError::ArithmeticOverflow)?;
        Ok(())
    }
}

/// Input needed to lower one image box.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct KittyGeometryRequest {
    /// Device-pixel destination box from the engine.
    pub bounds: KittyPixelRect,
    /// Complete source image dimensions.
    pub source: GraphicsDimensions,
    /// Optional source crop. The crop is retained exactly when present.
    pub crop: Option<CropRect>,
}

impl KittyGeometryRequest {
    /// Construct a request without a source crop.
    #[must_use]
    pub(crate) const fn new(bounds: KittyPixelRect, source: GraphicsDimensions) -> Self {
        Self { bounds, source, crop: None }
    }

    /// Add a source crop to the request.
    #[must_use]
    pub(crate) const fn with_crop(mut self, crop: CropRect) -> Self {
        self.crop = Some(crop);
        self
    }

    fn validate(self) -> Result<(), KittyGeometryError> {
        self.bounds.validate()?;
        if self.source.width == 0
            || self.source.height == 0
            || self.source.width > MAX_GRAPHICS_DIMENSION
            || self.source.height > MAX_GRAPHICS_DIMENSION
            || u64::from(self.source.width) * u64::from(self.source.height) > MAX_GRAPHICS_PIXELS
        {
            return Err(KittyGeometryError::InvalidSource);
        }
        if let Some(crop) = self.crop {
            if crop.width == 0
                || crop.height == 0
                || crop.x.checked_add(crop.width).is_none_or(|right| right > self.source.width)
                || crop.y.checked_add(crop.height).is_none_or(|bottom| bottom > self.source.height)
            {
                return Err(KittyGeometryError::InvalidCrop);
            }
        }
        Ok(())
    }
}

/// Pixel offsets and cell placement derived from one checked request.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct KittyPlacementGeometry {
    /// Cell-relative destination geometry.
    placement: TerminalPlacementGeometry,
    /// Pixel x-offset in the first destination cell.
    offset_x: u32,
    /// Pixel y-offset in the first destination cell.
    offset_y: u32,
    /// Complete source dimensions used to validate and normalize the crop.
    source: GraphicsDimensions,
    /// Optional source crop, omitted when the complete source is displayed.
    crop: Option<CropRect>,
}

impl KittyPlacementGeometry {
    /// Return the destination cell geometry.
    #[must_use]
    pub(crate) const fn placement(self) -> TerminalPlacementGeometry {
        self.placement
    }

    /// Return the signed destination cell origin.
    #[must_use]
    pub(crate) const fn position(self) -> PlacementOffset {
        self.placement.position()
    }

    /// Return the destination cell count.
    #[must_use]
    pub(crate) const fn size(self) -> crate::PlacementSize {
        self.placement.size()
    }

    /// Return the pixel x-offset in the first destination cell.
    #[must_use]
    pub(crate) const fn offset_x(self) -> u32 {
        self.offset_x
    }

    /// Return the pixel y-offset in the first destination cell.
    #[must_use]
    pub(crate) const fn offset_y(self) -> u32 {
        self.offset_y
    }

    /// Return the source crop, if one was explicitly requested.
    #[must_use]
    pub(crate) const fn crop(self) -> Option<CropRect> {
        self.crop
    }

    /// Return the effective source rectangle, including the uncropped image.
    #[must_use]
    pub(crate) const fn source_rect(self) -> CropRect {
        match self.crop {
            Some(crop) => crop,
            None => CropRect::new(0, 0, self.source.width, self.source.height),
        }
    }

    /// Return fields for a Kitty placement command.
    ///
    /// The complete source image is represented by omitted crop fields. The
    /// command encoder performs the final duplicate, range, and envelope
    /// checks after these fields are combined with image identity fields.
    #[must_use]
    pub(crate) fn fields(self) -> Vec<KittyField> {
        let mut fields = Vec::with_capacity(8);
        if let Some(crop) = self.crop {
            fields.extend([
                KittyField::SourceX(u64::from(crop.x)),
                KittyField::SourceY(u64::from(crop.y)),
                KittyField::SourceWidth(u64::from(crop.width)),
                KittyField::SourceHeight(u64::from(crop.height)),
            ]);
        }
        if self.offset_x != 0 {
            fields.push(KittyField::OffsetX(u64::from(self.offset_x)));
        }
        if self.offset_y != 0 {
            fields.push(KittyField::OffsetY(u64::from(self.offset_y)));
        }
        fields.extend([
            KittyField::Columns(u64::from(self.placement.columns)),
            KittyField::Rows(u64::from(self.placement.rows)),
        ]);
        fields
    }
}

/// Classification for a rejected Kitty geometry request.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum KittyGeometryError {
    /// The destination box has a zero extent.
    EmptyBounds,
    /// Source dimensions are malformed.
    InvalidSource,
    /// The source crop is empty or outside the source image.
    InvalidCrop,
    /// Checked edge or cell-count arithmetic overflowed.
    ArithmeticOverflow,
    /// Explicit cell metrics are missing or invalid.
    InvalidMetrics,
}

impl fmt::Display for KittyGeometryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::EmptyBounds => "Kitty geometry bounds must be non-empty",
            Self::InvalidSource => "Kitty geometry source dimensions are invalid",
            Self::InvalidCrop => "Kitty geometry source crop is invalid",
            Self::ArithmeticOverflow => "Kitty geometry arithmetic overflowed",
            Self::InvalidMetrics => "Kitty geometry cell metrics are invalid",
        })
    }
}

impl std::error::Error for KittyGeometryError {}

/// Stable classifications for [`KittyGeometryError`].
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum KittyGeometryErrorKind {
    /// The destination box has a zero extent.
    EmptyBounds,
    /// Source dimensions are malformed.
    InvalidSource,
    /// The source crop is outside the source image.
    InvalidCrop,
    /// Checked arithmetic overflowed.
    ArithmeticOverflow,
    /// Cell metrics are missing or invalid.
    InvalidMetrics,
}

impl KittyGeometryError {
    /// Return the stable classification for this error.
    #[must_use]
    pub(crate) const fn kind(self) -> KittyGeometryErrorKind {
        match self {
            Self::EmptyBounds => KittyGeometryErrorKind::EmptyBounds,
            Self::InvalidSource => KittyGeometryErrorKind::InvalidSource,
            Self::InvalidCrop => KittyGeometryErrorKind::InvalidCrop,
            Self::ArithmeticOverflow => KittyGeometryErrorKind::ArithmeticOverflow,
            Self::InvalidMetrics => KittyGeometryErrorKind::InvalidMetrics,
        }
    }
}

/// Return a geometry result only when current observed metrics and KGP support
/// can represent it. Missing, stale, or contradictory evidence downgrades to
/// `Ok(None)` rather than producing a command with guessed offsets.
pub(crate) fn resolve_kitty_geometry(
    request: KittyGeometryRequest,
    terminal_size: TerminalSize,
    capabilities: &TerminalTextGeometryCapabilities,
    protocol: Option<&KittyGraphicsCapabilities>,
) -> Result<Option<KittyPlacementGeometry>, KittyGeometryError> {
    request.validate()?;
    let Some(metrics) = observed_metrics(capabilities, terminal_size) else { return Ok(None) };
    let Some(protocol) = protocol else { return Ok(None) };
    if !protocol.supports_media()
        || protocol.generation.session() != capabilities.session_generation()
    {
        return Ok(None);
    }
    Ok(Some(snap_geometry(request, metrics.0, metrics.1)?))
}

/// Convert one pixel box using explicit cell metrics.
///
/// This lower-level operation is useful to callers that already proved the
/// terminal witness. It still validates every offset and extent, so protocol
/// fields cannot exceed the cell bounds.
pub(crate) fn snap_geometry(
    request: KittyGeometryRequest,
    cell_width: u32,
    cell_height: u32,
) -> Result<KittyPlacementGeometry, KittyGeometryError> {
    request.validate()?;
    if cell_width == 0 || cell_height == 0 {
        return Err(KittyGeometryError::InvalidMetrics);
    }

    let x = i64::from(request.bounds.x);
    let y = i64::from(request.bounds.y);
    let cell_width = i64::from(cell_width);
    let cell_height = i64::from(cell_height);
    let cell_x = x.div_euclid(cell_width);
    let cell_y = y.div_euclid(cell_height);
    let offset_x = u32::try_from(x.rem_euclid(cell_width))
        .map_err(|_| KittyGeometryError::ArithmeticOverflow)?;
    let offset_y = u32::try_from(y.rem_euclid(cell_height))
        .map_err(|_| KittyGeometryError::ArithmeticOverflow)?;
    let columns = cell_count(offset_x, request.bounds.width, cell_width)?;
    let rows = cell_count(offset_y, request.bounds.height, cell_height)?;
    let x = i32::try_from(cell_x).map_err(|_| KittyGeometryError::ArithmeticOverflow)?;
    let y = i32::try_from(cell_y).map_err(|_| KittyGeometryError::ArithmeticOverflow)?;
    Ok(KittyPlacementGeometry {
        placement: TerminalPlacementGeometry::new(x, y, columns, rows),
        offset_x,
        offset_y,
        source: request.source,
        crop: request.crop,
    })
}

fn observed_metrics(
    capabilities: &TerminalTextGeometryCapabilities,
    terminal_size: TerminalSize,
) -> Option<(u32, u32)> {
    if !terminal_size.is_valid() || !capabilities.supports_compositing() {
        return None;
    }
    let cell = capabilities.observed.cell_dimensions?;
    let window = capabilities.observed.window_pixels?;
    if !cell.is_valid() || !window.is_valid() {
        return None;
    }
    let expected_width = u64::from(terminal_size.columns) * u64::from(cell.width);
    let expected_height = u64::from(terminal_size.rows) * u64::from(cell.height);
    (expected_width == u64::from(window.width) && expected_height == u64::from(window.height))
        .then_some((cell.width, cell.height))
}

fn cell_count(offset: u32, extent: u32, cell: i64) -> Result<u32, KittyGeometryError> {
    let pixels = i64::from(offset)
        .checked_add(i64::from(extent))
        .ok_or(KittyGeometryError::ArithmeticOverflow)?;
    let cells = (pixels + cell - 1) / cell;
    u32::try_from(cells).map_err(|_| KittyGeometryError::ArithmeticOverflow)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord,
        CapabilityEvidenceSource, GeometryConfidence, KittyGraphicsCapabilities, ProbeGeneration,
        TransferRoute, TransferRouteEvidence,
    };

    fn capabilities(session: u64, size: TerminalSize) -> TerminalTextGeometryCapabilities {
        let mut capabilities = TerminalTextGeometryCapabilities::new(session);
        capabilities.observe_cell_dimensions(crate::CellDimensions::new(8, 16));
        capabilities.observe_window_pixels(crate::WindowPixels::new(
            u32::from(size.columns) * 8,
            u32::from(size.rows) * 16,
        ));
        assert_eq!(capabilities.reconcile_with_size(size), GeometryConfidence::Observed);
        capabilities
    }

    fn protocol(session: u64) -> KittyGraphicsCapabilities {
        let generation = ProbeGeneration::new(session, "pty").expect("generation");
        let record = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            session,
            1,
        );
        KittyGraphicsCapabilities::supported(
            generation,
            TransferRouteEvidence::new(TransferRoute::Local, record),
        )
    }

    #[test]
    fn snaps_offsets_inside_the_first_cell() {
        let request = KittyGeometryRequest::new(
            KittyPixelRect::new(9, 17, 7, 15),
            GraphicsDimensions { width: 100, height: 80 },
        );
        let geometry = snap_geometry(request, 8, 16).expect("geometry");
        assert_eq!(geometry.position(), PlacementOffset::new(1, 1));
        assert_eq!(geometry.placement(), TerminalPlacementGeometry::new(1, 1, 1, 1));
        assert_eq!(geometry.offset_x(), 1);
        assert_eq!(geometry.offset_y(), 1);
        assert_eq!(geometry.source_rect(), CropRect::new(0, 0, 100, 80));
        assert_eq!(geometry.size(), crate::PlacementSize::new(1, 1));
        assert!(geometry.offset_x() < 8);
        assert!(geometry.offset_y() < 16);
    }

    #[test]
    fn negative_pixel_origins_use_euclidean_cell_snap() {
        let request = KittyGeometryRequest::new(
            KittyPixelRect::new(-1, -1, 8, 8),
            GraphicsDimensions { width: 8, height: 8 },
        );
        let geometry = snap_geometry(request, 8, 8).expect("geometry");
        assert_eq!(geometry.position(), PlacementOffset::new(-1, -1));
        assert_eq!((geometry.offset_x(), geometry.offset_y()), (7, 7));
        assert_eq!(geometry.size(), crate::PlacementSize::new(2, 2));
    }

    #[test]
    fn missing_or_inconsistent_evidence_downgrades_without_geometry() {
        let size = TerminalSize::new(10, 5);
        let request = KittyGeometryRequest::new(
            KittyPixelRect::new(0, 0, 8, 16),
            GraphicsDimensions { width: 8, height: 16 },
        );
        let unknown = TerminalTextGeometryCapabilities::new(7);
        assert_eq!(
            resolve_kitty_geometry(request, size, &unknown, Some(&protocol(7)))
                .expect("missing evidence is a safe downgrade"),
            None
        );

        let mut contradictory = capabilities(7, size);
        contradictory.observe_window_pixels(crate::WindowPixels::new(1, 1));
        assert_eq!(
            resolve_kitty_geometry(request, size, &contradictory, Some(&protocol(7)))
                .expect("contradictory evidence is a safe downgrade"),
            None
        );
    }

    #[test]
    fn stale_or_unsupported_protocol_downgrades() {
        let size = TerminalSize::new(10, 5);
        let request = KittyGeometryRequest::new(
            KittyPixelRect::new(0, 0, 8, 16),
            GraphicsDimensions { width: 8, height: 16 },
        );
        let capabilities = capabilities(7, size);
        assert_eq!(
            resolve_kitty_geometry(request, size, &capabilities, Some(&protocol(8)))
                .expect("stale protocol is a safe downgrade"),
            None
        );
        assert_eq!(
            resolve_kitty_geometry(request, size, &capabilities, None)
                .expect("missing protocol is a safe downgrade"),
            None
        );
    }

    #[test]
    fn crop_and_scale_fields_are_deterministic() {
        let size = TerminalSize::new(10, 5);
        let crop = CropRect::new(10, 20, 30, 40);
        let request = KittyGeometryRequest::new(
            KittyPixelRect::new(1, 0, 23, 32),
            GraphicsDimensions { width: 100, height: 100 },
        )
        .with_crop(crop);
        let geometry =
            resolve_kitty_geometry(request, size, &capabilities(7, size), Some(&protocol(7)))
                .expect("geometry")
                .expect("all evidence is current");
        assert_eq!(geometry.crop(), Some(crop));
        assert_eq!(geometry.size(), crate::PlacementSize::new(3, 2));
        assert_eq!(
            geometry.fields(),
            vec![
                KittyField::SourceX(10),
                KittyField::SourceY(20),
                KittyField::SourceWidth(30),
                KittyField::SourceHeight(40),
                KittyField::OffsetX(1),
                KittyField::Columns(3),
                KittyField::Rows(2),
            ]
        );
    }

    #[test]
    fn invalid_crop_and_empty_bounds_are_rejected() {
        let source = GraphicsDimensions { width: 10, height: 10 };
        assert_eq!(
            snap_geometry(
                KittyGeometryRequest::new(KittyPixelRect::new(0, 0, 1, 1), source)
                    .with_crop(CropRect::new(9, 9, 2, 1)),
                8,
                16,
            )
            .expect_err("crop must stay inside source")
            .kind(),
            KittyGeometryErrorKind::InvalidCrop
        );
        assert_eq!(
            snap_geometry(
                KittyGeometryRequest::new(KittyPixelRect::new(0, 0, 0, 1), source),
                8,
                16,
            )
            .expect_err("empty bounds must be rejected")
            .kind(),
            KittyGeometryErrorKind::EmptyBounds
        );
    }
}
