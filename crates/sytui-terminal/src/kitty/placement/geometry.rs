//! Sub-cell offset lowering for Kitty placements.
//!
//! Source crops and destination footprints belong to [`crate::kitty_crop`].
//! This module only derives `X`/`Y` from the already clipped destination and
//! sends those fields through the canonical command assembler.  Missing or
//! contradictory capability evidence downgrades to the cell path; a stale
//! crop/capability/placement generation is rejected instead.
#![expect(dead_code, reason = "the lowering module is consumed by the Kitty frame integrator")]

use core::fmt;

use crate::kitty_crop::{KittyCropResult, assemble_kitty_placement};
use crate::{
    CellDimensions, KittyField, KittyGraphicsCapabilities, TerminalPlacement,
    TerminalTextGeometryCapabilities,
};

/// Stable classifications for sub-cell geometry failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum KittyGeometryErrorKind {
    /// A result, capability, or placement has a stale generation.
    StalePair,
    /// The crop result contains unusable geometry or metrics.
    InvalidGeometry,
}

/// Error returned when sub-cell placement geometry cannot be admitted.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum KittyGeometryError {
    /// The crop, capability, or placement generation is not current.
    StalePair {
        /// Generation supplied by the caller as current.
        expected: u64,
        /// Generation found on the stale value.
        actual: u64,
    },
    /// The crop result contains an empty destination or invalid cell metrics.
    InvalidGeometry,
}

impl KittyGeometryError {
    /// Return the stable failure classification.
    #[must_use]
    pub(crate) const fn kind(self) -> KittyGeometryErrorKind {
        match self {
            Self::StalePair { .. } => KittyGeometryErrorKind::StalePair,
            Self::InvalidGeometry => KittyGeometryErrorKind::InvalidGeometry,
        }
    }
}

impl fmt::Display for KittyGeometryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::StalePair { expected, actual } => {
                write!(f, "Kitty geometry generation {actual} is stale; expected {expected}")
            }
            Self::InvalidGeometry => f.write_str("Kitty placement geometry is invalid"),
        }
    }
}

impl std::error::Error for KittyGeometryError {}

/// Lower only the sub-cell fields for an already lowered crop result.
///
/// The crop result owns the source rectangle and cell footprint.  Re-emitting
/// either here would allow duplicate or divergent fields at assembly time.
/// `Ok(None)` is the safe cell fallback when observations or protocol support
/// are unavailable.  A result whose generation is stale is an error so a
/// caller cannot accidentally pair old crop data with a new terminal.
pub(crate) fn lower_geometry(
    result: &KittyCropResult,
    capabilities: &TerminalTextGeometryCapabilities,
    protocol: Option<&KittyGraphicsCapabilities>,
    expected_generation: u64,
) -> Result<Option<Vec<KittyField>>, KittyGeometryError> {
    require_generation(result.generation, expected_generation)?;
    if !result.destination.is_non_empty()
        || !result.visible_destination.is_non_empty()
        || !result.cell.is_valid()
        || result.footprint.columns == 0
        || result.footprint.rows == 0
    {
        return Err(KittyGeometryError::InvalidGeometry);
    }
    require_generation(capabilities.session_generation(), expected_generation)?;
    let Some(protocol) = protocol else { return Ok(None) };
    if protocol.generation.session() != expected_generation {
        return Err(KittyGeometryError::StalePair {
            expected: expected_generation,
            actual: protocol.generation.session(),
        });
    }
    if !protocol.supports_media() {
        return Ok(None);
    }
    let Some(cell) = observed_cell(capabilities) else { return Ok(None) };
    if cell != result.cell {
        return Err(KittyGeometryError::StalePair {
            expected: expected_generation,
            actual: capabilities.session_generation(),
        });
    }
    let offset_x = checked_offset(result.visible_destination.x, cell.width)?;
    let offset_y = checked_offset(result.visible_destination.y, cell.height)?;
    let mut fields = Vec::with_capacity(2);
    if offset_x != 0 {
        fields.push(KittyField::OffsetX(u64::from(offset_x)));
    }
    if offset_y != 0 {
        fields.push(KittyField::OffsetY(u64::from(offset_y)));
    }
    Ok(Some(fields))
}

/// Assemble a complete Kitty placement after lowering sub-cell offsets.
///
/// Crop, source, footprint, and z-index fields are emitted exactly once by
/// [`crate::kitty_crop::assemble_kitty_placement`].  This wrapper contributes
/// only the geometry fields returned by [`lower_geometry`].
#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(crate) fn assemble_kitty_geometry(
    placement: TerminalPlacement,
    result: KittyCropResult,
    capabilities: &TerminalTextGeometryCapabilities,
    protocol: Option<&KittyGraphicsCapabilities>,
    expected_generation: u64,
) -> Result<Option<crate::KittyCommand>, KittyGeometryError> {
    if placement.session_generation() != expected_generation {
        return Err(KittyGeometryError::StalePair {
            expected: expected_generation,
            actual: placement.session_generation(),
        });
    }
    let Some(fields) = lower_geometry(&result, capabilities, protocol, expected_generation)? else {
        return Ok(None);
    };
    assemble_kitty_placement(placement, result, fields)
        .map(Some)
        .map_err(|_| KittyGeometryError::InvalidGeometry)
}

/// Compatibility spelling matching the crop lowerer's verb.
pub(crate) fn lower_kitty_geometry(
    result: &KittyCropResult,
    capabilities: &TerminalTextGeometryCapabilities,
    protocol: Option<&KittyGraphicsCapabilities>,
    expected_generation: u64,
) -> Result<Option<Vec<KittyField>>, KittyGeometryError> {
    lower_geometry(result, capabilities, protocol, expected_generation)
}

fn require_generation(actual: u64, expected: u64) -> Result<(), KittyGeometryError> {
    if actual == expected {
        Ok(())
    } else {
        Err(KittyGeometryError::StalePair { expected, actual })
    }
}

fn observed_cell(capabilities: &TerminalTextGeometryCapabilities) -> Option<CellDimensions> {
    if !capabilities.supports_compositing() {
        return None;
    }
    let cell = capabilities.observed.cell_dimensions?;
    let window = capabilities.observed.window_pixels?;
    (cell.is_valid() && window.is_valid()).then_some(cell)
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn checked_offset(origin: i32, cell_extent: u32) -> Result<u32, KittyGeometryError> {
    if cell_extent == 0 {
        return Err(KittyGeometryError::InvalidGeometry);
    }
    let cell_extent = i64::from(cell_extent);
    let offset = i64::from(origin).rem_euclid(cell_extent);
    let offset = u32::try_from(offset).map_err(|_| KittyGeometryError::InvalidGeometry)?;
    (offset < u32::try_from(cell_extent).map_err(|_| KittyGeometryError::InvalidGeometry)?)
        .then_some(offset)
        .ok_or(KittyGeometryError::InvalidGeometry)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kitty_crop::{KittyCropRequest, KittyPixelGeometry, KittyPixelRect, lower_crop};
    use crate::{
        CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord,
        CapabilityEvidenceSource, GeometryConfidence, ProbeGeneration, TerminalSize, TransferRoute,
        TransferRouteEvidence, WindowPixels,
    };

    fn capabilities(session: u64, size: TerminalSize) -> TerminalTextGeometryCapabilities {
        let mut capabilities = TerminalTextGeometryCapabilities::new(session);
        capabilities.observe_cell_dimensions(CellDimensions::new(8, 16));
        capabilities.observe_window_pixels(WindowPixels::new(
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
        KittyGraphicsCapabilities::complete_static_for_test(
            generation,
            TransferRouteEvidence::new(TransferRoute::Local, record),
        )
    }

    fn clipped_result(generation: u64) -> KittyCropResult {
        let geometry =
            KittyPixelGeometry::new(KittyPixelRect::new(0, 0, 13, 9), CellDimensions::new(8, 16))
                .expect("metrics")
                .with_clip(KittyPixelRect::new(3, 2, 6, 5))
                .expect("clip")
                .with_generation(generation);
        lower_crop(&KittyCropRequest::new(
            crate::GraphicsDimensions { width: 10, height: 8 },
            geometry,
        ))
        .expect("crop")
        .expect("visible result")
    }

    #[test]
    fn clipped_non_cell_aligned_crop_emits_only_bounded_offsets() {
        let size = TerminalSize::new(10, 5);
        let result = clipped_result(7);
        let fields = lower_geometry(&result, &capabilities(7, size), Some(&protocol(7)), 7)
            .expect("geometry")
            .expect("supported geometry");
        assert_eq!(fields, vec![KittyField::OffsetX(3), KittyField::OffsetY(2)]);
        assert!(matches!(fields[0], KittyField::OffsetX(value) if value < 8));
        assert!(matches!(fields[1], KittyField::OffsetY(value) if value < 16));
    }

    #[test]
    fn stale_crop_and_capability_pair_is_rejected() {
        let size = TerminalSize::new(10, 5);
        let result = clipped_result(8);
        assert_eq!(
            lower_geometry(&result, &capabilities(7, size), Some(&protocol(7)), 7),
            Err(KittyGeometryError::StalePair { expected: 7, actual: 8 })
        );
        let current = clipped_result(7);
        assert_eq!(
            lower_geometry(&current, &capabilities(7, size), Some(&protocol(8)), 7),
            Err(KittyGeometryError::StalePair { expected: 7, actual: 8 })
        );
    }

    #[test]
    fn missing_or_inconsistent_witness_downgrades_to_cells() {
        let size = TerminalSize::new(10, 5);
        let result = clipped_result(7);
        let unknown = TerminalTextGeometryCapabilities::new(7);
        assert_eq!(
            lower_geometry(&result, &unknown, Some(&protocol(7)), 7)
                .expect("missing evidence is safe"),
            None
        );
        let mut contradictory = capabilities(7, size);
        contradictory.observe_window_pixels(WindowPixels::new(1, 1));
        assert_eq!(
            lower_geometry(&result, &contradictory, Some(&protocol(7)), 7)
                .expect("contradictory evidence is safe"),
            None
        );
    }

    #[test]
    fn extreme_cell_metrics_do_not_wrap_sub_cell_offsets() {
        let cell = CellDimensions::new(u32::MAX, u32::MAX);
        let geometry = KittyPixelGeometry::new(KittyPixelRect::new(i32::MIN, i32::MIN, 1, 1), cell)
            .expect("positive metrics")
            .with_generation(7);
        let result = lower_crop(&KittyCropRequest::new(
            crate::GraphicsDimensions { width: 1, height: 1 },
            geometry,
        ))
        .expect("crop")
        .expect("visible result");
        let mut capabilities = TerminalTextGeometryCapabilities::new(7);
        capabilities.observe_cell_dimensions(cell);
        capabilities.observe_window_pixels(WindowPixels::new(u32::MAX, u32::MAX));
        assert_eq!(
            capabilities.reconcile_with_size(TerminalSize::new(1, 1)),
            GeometryConfidence::Observed
        );
        let fields = lower_geometry(&result, &capabilities, Some(&protocol(7)), 7)
            .expect("geometry")
            .expect("supported geometry");
        assert_eq!(
            fields,
            vec![KittyField::OffsetX(2_147_483_647), KittyField::OffsetY(2_147_483_647)]
        );
    }

    #[test]
    fn complete_assembly_does_not_duplicate_crop_or_footprint_fields() -> Result<(), String> {
        let mut resources = crate::GraphicsResourceLedger::new();
        let resource = resources
            .insert(crate::GraphicsResourceInput::new(
                crate::GraphicsResourceId::new(1).map_err(|error| error.to_string())?,
                crate::GraphicsResourceKind::Media,
                crate::GraphicsEncoding::RawRgba,
                10,
                8,
                &[0; 320],
            ))
            .map_err(|error| error.to_string())?;
        let mut images = crate::TerminalImageResidencyLedger::for_session(7);
        let image =
            images.upload(resource, crate::KittyFormat::Rgba).map_err(|error| error.to_string())?;
        let mut placements = crate::TerminalPlacementLedger::for_session(7);
        let placement = placements
            .create(
                &images,
                crate::TerminalPlacementSpec::new(
                    image,
                    crate::TerminalPlacementGeometry::new(0, 0, 2, 1),
                ),
            )
            .map_err(|error| error.to_string())?;
        let result = clipped_result(7);
        let size = TerminalSize::new(10, 5);
        let command = assemble_kitty_geometry(
            placement,
            result,
            &capabilities(7, size),
            Some(&protocol(7)),
            7,
        )
        .map_err(|error| error.to_string())?
        .ok_or_else(|| String::from("expected command"))?;
        assert_eq!(command.fields.iter().filter(|field| field.key() == b'x').count(), 1);
        assert_eq!(command.fields.iter().filter(|field| field.key() == b'X').count(), 1);
        assert_eq!(command.fields.iter().filter(|field| field.key() == b'c').count(), 1);
        Ok(())
    }
}
