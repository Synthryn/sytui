//! Pure Kitty animation protocol helpers and preflight arithmetic.

use crate::{
    AnimationFrame, GraphicsContentHash, KittyAction, KittyAnimationComposition,
    KittyAnimationError, KittyAnimationFrameInput, KittyAnimationLowerer, KittyAnimationRect,
    KittyCommand, KittyCursorMovement, KittyDeleteTarget, KittyField, KittyFrameEnvelope,
    KittyFrameResource, KittyImageId, KittyTransferFrame, KittyTransferPayload,
    MAX_COMPOSITION_ANIMATION_FRAMES, MAX_KITTY_ANIMATION_FRAME_BYTES, TerminalImageResidency,
    TransferLimits,
};

/// Validate raw image metadata before any lowerer clone or ledger mutation.
pub(crate) fn validate_image(image: &KittyFrameResource) -> Result<(), KittyAnimationError> {
    if image.id == 0 || image.generation == 0 || image.width == 0 || image.height == 0 {
        return Err(KittyAnimationError::InvalidInput);
    }
    let expected = u64::from(image.width)
        .checked_mul(u64::from(image.height))
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or(KittyAnimationError::ArithmeticOverflow)?;
    if expected != u64::try_from(image.rgba.len()).unwrap_or(u64::MAX)
        || expected > u64::try_from(MAX_KITTY_ANIMATION_FRAME_BYTES).unwrap_or(u64::MAX)
    {
        return Err(KittyAnimationError::InvalidInput);
    }
    Ok(())
}

/// Return the frame payload's raw byte count without allocating its payload.
pub(crate) fn raw_payload_bytes(
    image: &KittyFrameResource,
    frame: &KittyAnimationFrameInput,
) -> Result<usize, KittyAnimationError> {
    validate_image(image)?;
    let full = usize::try_from(
        u64::from(image.width)
            .checked_mul(u64::from(image.height))
            .and_then(|pixels| pixels.checked_mul(4))
            .ok_or(KittyAnimationError::ArithmeticOverflow)?,
    )
    .map_err(|_| KittyAnimationError::ArithmeticOverflow)?;
    if frame.rgba.len() != full {
        return Err(KittyAnimationError::InvalidInput);
    }
    match frame.delta {
        Some(delta) => {
            delta.validate(image.width, image.height)?;
            delta.byte_len()
        }
        None => Ok(full),
    }
}

/// Checked base64/chunk/control overhead estimate used before cloning state.
pub(crate) fn encoded_transfer_bytes(
    raw_bytes: usize,
    limits: TransferLimits,
) -> Result<usize, KittyAnimationError> {
    if raw_bytes == 0 || !limits.is_valid() {
        return Err(KittyAnimationError::LimitExceeded);
    }
    let encoded = raw_bytes
        .checked_add(2)
        .ok_or(KittyAnimationError::ArithmeticOverflow)?
        .checked_div(3)
        .and_then(|bytes| bytes.checked_mul(4))
        .ok_or(KittyAnimationError::ArithmeticOverflow)?;
    let chunk_raw = (limits.max_chunk_bytes.min(crate::MAX_KITTY_BASE64_CHUNK_BYTES) / 4)
        .checked_mul(3)
        .ok_or(KittyAnimationError::ArithmeticOverflow)?;
    if chunk_raw == 0 {
        return Err(KittyAnimationError::LimitExceeded);
    }
    let chunks =
        raw_bytes.checked_add(chunk_raw - 1).ok_or(KittyAnimationError::ArithmeticOverflow)?
            / chunk_raw;
    let continuation_control = crate::KITTY_APC_PREFIX
        .len()
        .checked_add(crate::KITTY_APC_TERMINATOR.len())
        .and_then(|bytes| bytes.checked_add(4)) // m=1; plus semicolon
        .and_then(|bytes| bytes.checked_add(4)) // a=f,
        .ok_or(KittyAnimationError::ArithmeticOverflow)?;
    let first_control = crate::MAX_KITTY_CONTROL_BYTES
        .checked_add(crate::KITTY_APC_PREFIX.len())
        .and_then(|bytes| bytes.checked_add(crate::KITTY_APC_TERMINATOR.len()))
        .and_then(|bytes| bytes.checked_add(1)) // semicolon
        .ok_or(KittyAnimationError::ArithmeticOverflow)?;
    let continuation_count = chunks.saturating_sub(1);
    first_control
        .checked_add(encoded)
        .and_then(|bytes| continuation_count.checked_mul(continuation_control)?.checked_add(bytes))
        .ok_or(KittyAnimationError::ArithmeticOverflow)
}

/// Preflight all bounded input and output arithmetic before cloning ledgers.
pub(crate) fn preflight(
    lowerer: &KittyAnimationLowerer,
    request: &crate::AnimationFrameRequest,
    image: &KittyFrameResource,
    frame: &KittyAnimationFrameInput,
    cell_bytes: &[u8],
    limits: TransferLimits,
) -> Result<(), KittyAnimationError> {
    validate_image(image)?;
    let scheduler_frame = request.frame.index();
    if scheduler_frame >= MAX_COMPOSITION_ANIMATION_FRAMES {
        return Err(KittyAnimationError::LimitExceeded);
    }
    if frame.rgba.len() > MAX_KITTY_ANIMATION_FRAME_BYTES {
        return Err(KittyAnimationError::LimitExceeded);
    }
    let raw = raw_payload_bytes(image, frame)?;
    if let Some(composition) = frame.composition {
        composition.source.validate(image.width, image.height)?;
        composition.destination.validate(image.width, image.height)?;
        if composition.source.width != composition.destination.width
            || composition.source.height != composition.destination.height
        {
            return Err(KittyAnimationError::InvalidRectangle);
        }
    }
    let mut estimate = cell_bytes.len();
    let root_needed = lowerer.image.is_none()
        || lowerer.image.is_some_and(|current| {
            current.residency.is_lost()
                || current.application_id != image.id
                || current.application_generation != image.generation
        });
    if root_needed {
        estimate = estimate
            .checked_add(encoded_transfer_bytes(image.rgba.len(), limits)?)
            .ok_or(KittyAnimationError::ArithmeticOverflow)?;
    }
    let frame_needed = scheduler_frame == 0
        || lowerer
            .frames
            .get(&scheduler_frame)
            .is_none_or(|existing| existing.digest != frame_digest(&frame.rgba));
    if scheduler_frame != 0 && frame_needed {
        estimate = estimate
            .checked_add(encoded_transfer_bytes(raw, limits)?)
            .ok_or(KittyAnimationError::ArithmeticOverflow)?;
    }
    // Commands and cleanup fields are bounded independently of payload bytes.
    estimate = estimate.checked_add(3 * 1_024).ok_or(KittyAnimationError::ArithmeticOverflow)?;
    if estimate > lowerer.maximum_output {
        return Err(KittyAnimationError::LimitExceeded);
    }
    Ok(())
}

/// Hash full-frame pixels for repeat/edit detection.
#[must_use]
pub(crate) fn frame_digest(rgba: &[u8]) -> GraphicsContentHash {
    GraphicsContentHash::from_bytes(rgba)
}

/// Extract a full-frame or rectangular payload after preflight succeeds.
pub(crate) fn frame_payload(
    image: &KittyFrameResource,
    frame: &KittyAnimationFrameInput,
) -> Result<(KittyTransferPayload, Option<KittyAnimationRect>), KittyAnimationError> {
    let expected = usize::try_from(
        u64::from(image.width)
            .checked_mul(u64::from(image.height))
            .and_then(|pixels| pixels.checked_mul(4))
            .ok_or(KittyAnimationError::ArithmeticOverflow)?,
    )
    .map_err(|_| KittyAnimationError::ArithmeticOverflow)?;
    if frame.rgba.len() != expected {
        return Err(KittyAnimationError::InvalidInput);
    }
    let Some(delta) = frame.delta else {
        let payload = KittyTransferPayload::rgba(image.width, image.height, &frame.rgba)
            .map_err(|_| KittyAnimationError::Framing)?;
        return Ok((payload, None));
    };
    delta.validate(image.width, image.height)?;
    let row_bytes = usize::try_from(image.width)
        .ok()
        .and_then(|width| width.checked_mul(4))
        .ok_or(KittyAnimationError::ArithmeticOverflow)?;
    let delta_row_bytes = usize::try_from(delta.width)
        .ok()
        .and_then(|width| width.checked_mul(4))
        .ok_or(KittyAnimationError::ArithmeticOverflow)?;
    let mut pixels = Vec::with_capacity(delta.byte_len()?);
    for row in 0..delta.height {
        let source_row = u64::from(delta.y)
            .checked_add(u64::from(row))
            .ok_or(KittyAnimationError::ArithmeticOverflow)?;
        let source_start = usize::try_from(source_row)
            .ok()
            .and_then(|row| row.checked_mul(row_bytes))
            .and_then(|offset| offset.checked_add(usize::try_from(delta.x).ok()?.checked_mul(4)?))
            .ok_or(KittyAnimationError::ArithmeticOverflow)?;
        let source_end = source_start
            .checked_add(delta_row_bytes)
            .ok_or(KittyAnimationError::ArithmeticOverflow)?;
        pixels.extend_from_slice(
            frame.rgba.get(source_start..source_end).ok_or(KittyAnimationError::InvalidInput)?,
        );
    }
    let payload = KittyTransferPayload::rgba(delta.width, delta.height, pixels)
        .map_err(|_| KittyAnimationError::Framing)?;
    Ok((payload, Some(delta)))
}

pub(crate) fn root_transfer(
    image: &KittyFrameResource,
    residency: TerminalImageResidency,
    limits: TransferLimits,
) -> Result<KittyTransferFrame, KittyAnimationError> {
    let payload = KittyTransferPayload::rgba(image.width, image.height, &image.rgba)
        .map_err(|_| KittyAnimationError::Framing)?;
    KittyTransferFrame::new_with_action(
        &payload,
        limits,
        KittyAction::TransmitAndDisplay,
        [
            KittyField::ImageId(residency.image_id()),
            KittyField::CursorMovement(KittyCursorMovement::Stay),
        ],
    )
    .map_err(KittyAnimationError::from)
}

pub(crate) fn append_transfer(envelope: &mut KittyFrameEnvelope, transfer: &KittyTransferFrame) {
    let current = std::mem::replace(envelope, KittyFrameEnvelope::new(Vec::new()));
    *envelope = current.with_transfer(transfer);
}

#[derive(Clone, Copy)]
pub(crate) struct FrameTransferSpec {
    pub(crate) image_id: KittyImageId,
    pub(crate) terminal_frame: u32,
    pub(crate) edit: bool,
    pub(crate) base_terminal_frame: Option<u32>,
}

/// Serialize a new frame or an edit of an existing terminal frame.
pub(crate) fn append_frame_transfer(
    envelope: &mut KittyFrameEnvelope,
    spec: FrameTransferSpec,
    payload: (KittyTransferPayload, Option<KittyAnimationRect>),
    frame: &KittyAnimationFrameInput,
    limits: TransferLimits,
) -> Result<(), KittyAnimationError> {
    let (payload, delta) = payload;
    let mut fields = vec![KittyField::ImageId(spec.image_id)];
    if spec.edit {
        fields.push(KittyField::Rows(u64::from(spec.terminal_frame)));
    } else if let Some(base) = spec.base_terminal_frame {
        fields.push(KittyField::Columns(u64::from(base)));
    }
    if let Some(delta) = delta {
        fields.extend([
            KittyField::SourceX(u64::from(delta.x)),
            KittyField::SourceY(u64::from(delta.y)),
        ]);
    }
    if frame.replace {
        fields.push(KittyField::OffsetX(1));
    }
    if let Some(gap) = frame.gap_millis {
        fields.push(KittyField::ZIndex(i64::from(gap)));
    }
    let transfer =
        KittyTransferFrame::new_with_action(&payload, limits, KittyAction::TransmitFrame, fields)
            .map_err(KittyAnimationError::from)?;
    append_transfer(envelope, &transfer);
    Ok(())
}

pub(crate) fn append_animation_selection(
    envelope: &mut KittyFrameEnvelope,
    image_id: KittyImageId,
    terminal_frame: u32,
    final_frame: bool,
    gap_millis: Option<i32>,
) -> Result<(), KittyAnimationError> {
    let mut fields =
        vec![KittyField::ImageId(image_id), KittyField::Columns(u64::from(terminal_frame))];
    if final_frame {
        fields.push(KittyField::Width(1));
    }
    if let Some(gap) = gap_millis {
        fields.extend([
            KittyField::Rows(u64::from(terminal_frame)),
            KittyField::ZIndex(i64::from(gap)),
        ]);
    }
    let command = KittyCommand::new(KittyAction::Animate).with_fields(fields)?;
    envelope.push_command(&command).map_err(KittyAnimationError::from)
}

/// Start terminal-controlled playback after cached frame data is available.
pub(crate) fn append_animation_start(
    envelope: &mut KittyFrameEnvelope,
    image_id: KittyImageId,
) -> Result<(), KittyAnimationError> {
    let command = KittyCommand::new(KittyAction::Animate).with_fields([
        KittyField::ImageId(image_id),
        // Kitty's `s=3` mode runs the cached animation and loops normally.
        KittyField::Custom { key: b's', value: b"3".to_vec() },
    ])?;
    envelope.push_command(&command).map_err(KittyAnimationError::from)
}

pub(crate) fn append_delete_frames(
    envelope: &mut KittyFrameEnvelope,
    image_id: KittyImageId,
) -> Result<(), KittyAnimationError> {
    let command = KittyCommand::new(KittyAction::Delete).with_fields([
        KittyField::Delete(KittyDeleteTarget::FreeFrames),
        KittyField::ImageId(image_id),
    ])?;
    envelope.push_command(&command).map_err(KittyAnimationError::from)
}

pub(crate) fn append_delete_image(
    envelope: &mut KittyFrameEnvelope,
    image_id: KittyImageId,
) -> Result<(), KittyAnimationError> {
    let command = KittyCommand::new(KittyAction::Delete).with_fields([
        KittyField::Delete(KittyDeleteTarget::FreeImage),
        KittyField::ImageId(image_id),
    ])?;
    envelope.push_command(&command).map_err(KittyAnimationError::from)
}

pub(crate) fn resolve_base_frame(
    lowerer: &KittyAnimationLowerer,
    base: Option<AnimationFrame>,
) -> Result<Option<u32>, KittyAnimationError> {
    let scheduler = base.map_or(0, AnimationFrame::index);
    lowerer
        .frames
        .get(&scheduler)
        .map(|residency| Some(residency.terminal_frame))
        .ok_or(KittyAnimationError::InvalidInput)
}

pub(crate) fn append_composition(
    envelope: &mut KittyFrameEnvelope,
    lowerer: &KittyAnimationLowerer,
    composition: KittyAnimationComposition,
    image_id: KittyImageId,
    image_width: u32,
    image_height: u32,
) -> Result<(), KittyAnimationError> {
    composition.source.validate(image_width, image_height)?;
    composition.destination.validate(image_width, image_height)?;
    if composition.source.width != composition.destination.width
        || composition.source.height != composition.destination.height
    {
        return Err(KittyAnimationError::InvalidRectangle);
    }
    let source = lowerer
        .frames
        .get(&composition.source_frame.index())
        .ok_or(KittyAnimationError::InvalidInput)?
        .terminal_frame;
    let destination = lowerer
        .frames
        .get(&composition.destination_frame.index())
        .ok_or(KittyAnimationError::InvalidInput)?
        .terminal_frame;
    if source == destination && rectangles_overlap(composition.source, composition.destination) {
        return Err(KittyAnimationError::InvalidRectangle);
    }
    let command = KittyCommand::new(KittyAction::Compose).with_fields([
        KittyField::ImageId(image_id),
        KittyField::Rows(u64::from(destination)),
        KittyField::Columns(u64::from(source)),
        KittyField::SourceX(u64::from(composition.destination.x)),
        KittyField::SourceY(u64::from(composition.destination.y)),
        KittyField::SourceWidth(u64::from(composition.destination.width)),
        KittyField::SourceHeight(u64::from(composition.destination.height)),
        KittyField::OffsetX(u64::from(composition.source.x)),
        KittyField::OffsetY(u64::from(composition.source.y)),
        KittyField::CursorMovement(if composition.replace {
            KittyCursorMovement::Stay
        } else {
            KittyCursorMovement::Move
        }),
    ])?;
    envelope.push_command(&command).map_err(KittyAnimationError::from)
}

fn rectangles_overlap(first: KittyAnimationRect, second: KittyAnimationRect) -> bool {
    let first_right = first.x.saturating_add(first.width);
    let first_bottom = first.y.saturating_add(first.height);
    let second_right = second.x.saturating_add(second.width);
    let second_bottom = second.y.saturating_add(second.height);
    first.x < second_right
        && second.x < first_right
        && first.y < second_bottom
        && second.y < first_bottom
}
