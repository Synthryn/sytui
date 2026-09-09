//! Two-phase Kitty animation lifecycle and residency publication helpers.

use crate::{KittyAnimationError, KittyAnimationLowerer, KittyFrameEnvelope, KittyFrameResource};

use crate::kitty_animation_protocol as protocol;

pub(crate) fn ensure_image(
    lowerer: &mut KittyAnimationLowerer,
    image: &KittyFrameResource,
    envelope: &mut KittyFrameEnvelope,
) -> Result<crate::kitty_animation::AnimationImageState, KittyAnimationError> {
    if let Some(current) = lowerer.image {
        if current.application_id != image.id {
            return Err(KittyAnimationError::InvalidInput);
        }
        if image.generation < current.application_generation {
            return Err(KittyAnimationError::StaleGeneration);
        }
        if image.generation == current.application_generation {
            if current.width != image.width
                || current.height != image.height
                || lowerer
                    .resources
                    .bytes(current.key)
                    .map_err(|_| KittyAnimationError::StaleResource)?
                    != image.rgba.as_slice()
            {
                return Err(KittyAnimationError::StaleResource);
            }
            if current.residency.is_lost() {
                let residency = lowerer
                    .images
                    .upload(current.key, crate::KittyFormat::Rgba)
                    .map_err(KittyAnimationError::from)?;
                let state = crate::kitty_animation::AnimationImageState { residency, ..current };
                let transfer = protocol::root_transfer(image, residency, lowerer.transfer_limits)?;
                protocol::append_transfer(envelope, &transfer);
                lowerer.image = Some(state);
                lowerer.frames.clear();
                lowerer.next_terminal_frame = 2;
                return Ok(state);
            }
            return Ok(current);
        }
        protocol::append_delete_frames(envelope, current.residency.image_id())?;
        protocol::append_delete_image(envelope, current.residency.image_id())?;
        lowerer.images.mark_lost(current.residency).map_err(KittyAnimationError::from)?;
        let id = crate::GraphicsResourceId::new(image.id)
            .map_err(|_| KittyAnimationError::InvalidInput)?;
        let input = crate::GraphicsResourceInput::new(
            id,
            crate::GraphicsResourceKind::Media,
            crate::GraphicsEncoding::RawRgba,
            image.width,
            image.height,
            &image.rgba,
        );
        let key = lowerer.resources.replace(input).map_err(KittyAnimationError::from)?;
        let residency = lowerer
            .images
            .upload(key, crate::KittyFormat::Rgba)
            .map_err(KittyAnimationError::from)?;
        let state = crate::kitty_animation::AnimationImageState {
            application_id: image.id,
            application_generation: image.generation,
            key,
            residency,
            width: image.width,
            height: image.height,
        };
        let transfer = protocol::root_transfer(image, residency, lowerer.transfer_limits)?;
        protocol::append_transfer(envelope, &transfer);
        lowerer.image = Some(state);
        lowerer.frames.clear();
        lowerer.next_terminal_frame = 2;
        return Ok(state);
    }
    let id =
        crate::GraphicsResourceId::new(image.id).map_err(|_| KittyAnimationError::InvalidInput)?;
    let input = crate::GraphicsResourceInput::new(
        id,
        crate::GraphicsResourceKind::Media,
        crate::GraphicsEncoding::RawRgba,
        image.width,
        image.height,
        &image.rgba,
    );
    let key = lowerer.resources.insert(input).map_err(KittyAnimationError::from)?;
    let residency =
        lowerer.images.upload(key, crate::KittyFormat::Rgba).map_err(KittyAnimationError::from)?;
    let state = crate::kitty_animation::AnimationImageState {
        application_id: image.id,
        application_generation: image.generation,
        key,
        residency,
        width: image.width,
        height: image.height,
    };
    let transfer = protocol::root_transfer(image, residency, lowerer.transfer_limits)?;
    protocol::append_transfer(envelope, &transfer);
    lowerer.image = Some(state);
    lowerer.frames.clear();
    lowerer.next_terminal_frame = 2;
    Ok(state)
}

pub(crate) fn retire(
    lowerer: &mut KittyAnimationLowerer,
    cell_bytes: &[u8],
) -> Result<KittyFrameEnvelope, KittyAnimationError> {
    let mut envelope = KittyFrameEnvelope::new(Vec::new());
    if let Some(image) = lowerer.image {
        protocol::append_delete_frames(&mut envelope, image.residency.image_id())?;
        protocol::append_delete_image(&mut envelope, image.residency.image_id())?;
    }
    envelope.push_cells_after_graphics(cell_bytes);
    clear_state(lowerer);
    Ok(envelope)
}

pub(crate) fn retire_for_fallback(
    lowerer: &mut KittyAnimationLowerer,
    cell_bytes: &[u8],
) -> Result<KittyFrameEnvelope, KittyAnimationError> {
    retire(lowerer, cell_bytes)
}

pub(crate) fn clear_state(lowerer: &mut KittyAnimationLowerer) {
    lowerer.image = None;
    lowerer.handle = None;
    lowerer.frames.clear();
    lowerer.next_terminal_frame = 1;
    lowerer.resources.clear();
    lowerer.images = crate::TerminalImageResidencyLedger::for_session(lowerer.session_generation);
}
