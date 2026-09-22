use crate::{
    CropRect, TerminalImageResidency, TerminalImageResidencyLedger, TerminalImageResidencyState,
};

use super::{TerminalPlacementError, TerminalPlacementGeometry};

pub(super) fn validate_image(
    images: &TerminalImageResidencyLedger,
    session_generation: u64,
    image: TerminalImageResidency,
) -> Result<(), TerminalPlacementError> {
    if images.session_generation() != session_generation {
        return Err(TerminalPlacementError::StaleSession {
            expected: session_generation,
            actual: images.session_generation(),
        });
    }
    if image.session_generation() != session_generation {
        return Err(TerminalPlacementError::StaleSession {
            expected: session_generation,
            actual: image.session_generation(),
        });
    }
    let current = images.lookup(image.key()).map_err(TerminalPlacementError::ImageResidency)?;
    if current.image_id() != image.image_id() {
        return Err(TerminalPlacementError::IdentityCollision { placement_id: image.image_id() });
    }
    if current.state() == TerminalImageResidencyState::Lost {
        return Err(TerminalPlacementError::ImageLost { image_id: current.image_id() });
    }
    Ok(())
}

pub(super) fn validate_geometry(
    geometry: TerminalPlacementGeometry,
) -> Result<(), TerminalPlacementError> {
    if geometry.is_non_empty() { Ok(()) } else { Err(TerminalPlacementError::InvalidGeometry) }
}

pub(super) fn validate_crop(
    image: TerminalImageResidency,
    crop: Option<CropRect>,
) -> Result<(), TerminalPlacementError> {
    let Some(crop) = crop else {
        return Ok(());
    };
    let dimensions = image.dimensions();
    let Some(right) = crop.x.checked_add(crop.width) else {
        return Err(TerminalPlacementError::InvalidCrop);
    };
    let Some(bottom) = crop.y.checked_add(crop.height) else {
        return Err(TerminalPlacementError::InvalidCrop);
    };
    if crop.width == 0 || crop.height == 0 || right > dimensions.width || bottom > dimensions.height
    {
        return Err(TerminalPlacementError::InvalidCrop);
    }
    Ok(())
}
