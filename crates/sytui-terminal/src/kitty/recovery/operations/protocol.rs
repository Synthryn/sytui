use super::super::*;

pub(super) fn map_cleanup_error(error: KittyDeleteError) -> KittyRecoveryError {
    match error {
        KittyDeleteError::Session(error) => KittyRecoveryError::Session(error),
        _ => KittyRecoveryError::Cleanup,
    }
}

pub(super) fn write_cleanup_plan_commands<IO, PLATFORM>(
    plan: &KittyDeletePlan,
    session: &mut TerminalSession<IO, PLATFORM>,
) -> Result<(), KittyRecoveryError>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    for command in plan.commands() {
        let bytes = command.encode().map_err(KittyRecoveryError::Command)?;
        session.write_frame(&bytes).map_err(KittyRecoveryError::Session)?;
    }
    Ok(())
}

pub(super) fn cleanup_steps(
    images: &[TerminalImageResidency],
    placements: &[TerminalPlacement],
) -> Result<usize, KittyRecoveryError> {
    images.iter().try_fold(0usize, |steps, image| {
        let placements = placements
            .iter()
            .filter(|placement| {
                placement.image().key() == image.key() && placement.image_id() == image.image_id()
            })
            .count();
        steps.checked_add(placements).and_then(|steps| steps.checked_add(1)).ok_or(
            KittyRecoveryError::ActionLimitExceeded {
                actions: usize::MAX,
                maximum: MAX_KITTY_RECOVERY_ACTIONS,
            },
        )
    })
}

pub(super) fn kitty_format(encoding: GraphicsEncoding) -> Result<KittyFormat, KittyRecoveryError> {
    match encoding {
        GraphicsEncoding::RawRgb => Ok(KittyFormat::Rgb),
        GraphicsEncoding::RawRgba => Ok(KittyFormat::Rgba),
        GraphicsEncoding::Png => Ok(KittyFormat::Png),
        other => Err(KittyRecoveryError::UnsupportedFormat { encoding: other }),
    }
}

pub(super) fn transfer_chunk_count(
    resources: &GraphicsResourceLedger,
    image: TerminalImageResidency,
    limits: TransferLimits,
) -> Result<usize, KittyRecoveryError> {
    let key = image.resource();
    let bytes = resources.bytes(key)?;
    transfer_chunk_count_for_bytes(key, image.format(), bytes, limits)
}

pub(super) fn transfer_chunk_count_for_bytes(
    key: GraphicsResourceKey,
    format: KittyFormat,
    bytes: &[u8],
    limits: TransferLimits,
) -> Result<usize, KittyRecoveryError> {
    let encoding = key.format();
    let expected = kitty_format(encoding)?;
    if format != expected {
        return Err(KittyRecoveryError::FormatMismatch { encoding, requested: format });
    }
    let payload_bytes = bytes.len();
    match format {
        KittyFormat::Rgb => {
            let expected = u64::from(key.dimensions().width)
                .checked_mul(u64::from(key.dimensions().height))
                .and_then(|pixels| pixels.checked_mul(3))
                .ok_or(KittyRecoveryError::Payload(KittyPayloadError::ArithmeticOverflow {
                    operation: crate::KittyPayloadArithmetic::PayloadBytes,
                }))?;
            if expected != u64::try_from(payload_bytes).unwrap_or(u64::MAX) {
                return Err(KittyRecoveryError::Payload(
                    KittyPayloadError::PayloadLengthMismatch {
                        expected: usize::try_from(expected).unwrap_or(usize::MAX),
                        actual: payload_bytes,
                    },
                ));
            }
        }
        KittyFormat::Rgba => {
            let expected = u64::from(key.dimensions().width)
                .checked_mul(u64::from(key.dimensions().height))
                .and_then(|pixels| pixels.checked_mul(4))
                .ok_or(KittyRecoveryError::Payload(KittyPayloadError::ArithmeticOverflow {
                    operation: crate::KittyPayloadArithmetic::PayloadBytes,
                }))?;
            if expected != u64::try_from(payload_bytes).unwrap_or(u64::MAX) {
                return Err(KittyRecoveryError::Payload(
                    KittyPayloadError::PayloadLengthMismatch {
                        expected: usize::try_from(expected).unwrap_or(usize::MAX),
                        actual: payload_bytes,
                    },
                ));
            }
        }
        KittyFormat::Png if payload_bytes == 0 => {
            return Err(KittyRecoveryError::Payload(KittyPayloadError::EmptyPayload));
        }
        KittyFormat::Png => {}
    }
    if !limits.is_valid() {
        return Err(KittyRecoveryError::Framing(KittyFramingError::InvalidLimits { limits }));
    }
    if payload_bytes == 0 {
        return Err(KittyRecoveryError::Framing(KittyFramingError::EmptyPayload));
    }
    if payload_bytes > limits.max_payload_bytes {
        return Err(KittyRecoveryError::Framing(KittyFramingError::PayloadTooLarge {
            bytes: payload_bytes,
            maximum: limits.max_payload_bytes,
        }));
    }
    let encoded_limit = limits.max_chunk_bytes.min(crate::MAX_KITTY_BASE64_CHUNK_BYTES);
    let full_raw = (encoded_limit / 4)
        .checked_mul(3)
        .ok_or(KittyRecoveryError::Framing(KittyFramingError::ArithmeticOverflow))?;
    if full_raw == 0 {
        return Err(KittyRecoveryError::Framing(KittyFramingError::ChunkLimitTooSmall {
            maximum: encoded_limit,
        }));
    }
    payload_bytes
        .checked_add(full_raw - 1)
        .map(|length| length / full_raw)
        .ok_or(KittyRecoveryError::Framing(KittyFramingError::ArithmeticOverflow))
}

pub(super) fn encode_transfer(
    resources: &GraphicsResourceLedger,
    image: TerminalImageResidency,
    limits: TransferLimits,
) -> Result<EncodedTransfer, KittyRecoveryError> {
    let key = image.resource();
    let encoding = key.format();
    let expected = kitty_format(encoding)?;
    if image.format() != expected {
        return Err(KittyRecoveryError::FormatMismatch { encoding, requested: image.format() });
    }
    let bytes = resources.bytes(key)?;
    let dimensions = key.dimensions();
    let payload = match image.format() {
        KittyFormat::Rgb => KittyTransferPayload::rgb(dimensions.width, dimensions.height, bytes)?,
        KittyFormat::Rgba => {
            KittyTransferPayload::rgba(dimensions.width, dimensions.height, bytes)?
        }
        KittyFormat::Png => KittyTransferPayload::png(bytes)?,
    };
    let frame = KittyTransferFrame::new(&payload, limits)?;
    patch_transfer_image_id(&frame, image.image_id())
}

fn patch_transfer_image_id(
    frame: &KittyTransferFrame,
    image_id: KittyImageId,
) -> Result<EncodedTransfer, KittyRecoveryError> {
    let chunks = frame.chunks().collect::<Vec<_>>();
    let first = chunks.first().copied().ok_or(KittyRecoveryError::Cleanup)?;
    let marker = b",m=";
    let marker_at = first
        .windows(marker.len())
        .position(|window| window == marker)
        .ok_or(KittyRecoveryError::Cleanup)?;
    let insertion = format!(",i={}", image_id.get());
    let first_len = first.len().saturating_add(insertion.len());
    let mut output = Vec::new();
    output
        .try_reserve_exact(frame.len().saturating_add(insertion.len()))
        .map_err(|_| KittyRecoveryError::Cleanup)?;
    output.extend_from_slice(&first[..marker_at]);
    output.extend_from_slice(insertion.as_bytes());
    output.extend_from_slice(&first[marker_at..]);
    for chunk in chunks.iter().skip(1) {
        output.extend_from_slice(chunk);
    }
    let mut non_final_boundaries = Vec::new();
    if chunks.len() > 1 {
        non_final_boundaries.push(first_len);
    }
    let mut boundary = first_len;
    for (index, chunk) in chunks.iter().skip(1).enumerate() {
        boundary += chunk.len();
        if index + 2 < chunks.len() {
            non_final_boundaries.push(boundary);
        }
    }
    Ok(EncodedTransfer { bytes: output, non_final_boundaries })
}

pub(super) fn placement_command(
    placement: TerminalPlacement,
) -> Result<KittyCommand, KittyRecoveryError> {
    let geometry = placement.geometry();
    let mut fields = vec![
        KittyField::ImageId(placement.image_id()),
        KittyField::PlacementId(placement.id()),
        KittyField::Columns(u64::from(geometry.columns)),
        KittyField::Rows(u64::from(geometry.rows)),
    ];
    if let Some(crop) = placement.crop() {
        fields.extend([
            KittyField::SourceX(u64::from(crop.x)),
            KittyField::SourceY(u64::from(crop.y)),
            KittyField::SourceWidth(u64::from(crop.width)),
            KittyField::SourceHeight(u64::from(crop.height)),
        ]);
    }
    if placement.z_index() != 0 {
        fields.push(KittyField::ZIndex(i64::from(placement.z_index())));
    }
    fields.push(KittyField::CursorMovement(KittyCursorMovement::Stay));
    Ok(KittyCommand::new(KittyAction::Put).with_fields(fields)?)
}

pub(super) fn absolute_cursor_position(
    geometry: TerminalPlacementGeometry,
) -> Result<Vec<u8>, KittyRecoveryError> {
    if geometry.x < 0 || geometry.y < 0 {
        return Err(KittyRecoveryError::Placement(TerminalPlacementError::InvalidGeometry));
    }
    let column = u64::try_from(geometry.x)
        .ok()
        .and_then(|column| column.checked_add(1))
        .ok_or(KittyRecoveryError::Placement(TerminalPlacementError::InvalidGeometry))?;
    let row = u64::try_from(geometry.y)
        .ok()
        .and_then(|row| row.checked_add(1))
        .ok_or(KittyRecoveryError::Placement(TerminalPlacementError::InvalidGeometry))?;
    let column = column.to_string();
    let row = row.to_string();
    let mut bytes = Vec::with_capacity(3 + row.len() + column.len());
    bytes.extend_from_slice(b"\x1b[");
    bytes.extend_from_slice(row.as_bytes());
    bytes.push(b';');
    bytes.extend_from_slice(column.as_bytes());
    bytes.push(b'H');
    Ok(bytes)
}

pub(super) fn validate_geometry_for_replacement(
    geometry: TerminalPlacementGeometry,
) -> Result<(), KittyRecoveryError> {
    if geometry.x >= 0 && geometry.y >= 0 && geometry.is_non_empty() {
        Ok(())
    } else {
        Err(KittyRecoveryError::Placement(TerminalPlacementError::InvalidGeometry))
    }
}

pub(super) fn validate_crop_for_replacement(
    dimensions: crate::GraphicsDimensions,
    crop: Option<crate::CropRect>,
) -> Result<(), KittyRecoveryError> {
    let Some(crop) = crop else { return Ok(()) };
    let right = crop
        .x
        .checked_add(crop.width)
        .ok_or(KittyRecoveryError::Placement(TerminalPlacementError::InvalidCrop))?;
    let bottom = crop
        .y
        .checked_add(crop.height)
        .ok_or(KittyRecoveryError::Placement(TerminalPlacementError::InvalidCrop))?;
    if crop.width == 0 || crop.height == 0 || right > dimensions.width || bottom > dimensions.height
    {
        return Err(KittyRecoveryError::Placement(TerminalPlacementError::InvalidCrop));
    }
    Ok(())
}

pub(super) fn write_action<IO, PLATFORM>(
    session: &mut TerminalSession<IO, PLATFORM>,
    action: &RecoveryAction,
) -> Result<(), KittyRecoveryError>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    let mut envelope = crate::kitty_frame::KittyFrameEnvelope::new(Vec::new());
    if let Some(transfer) = &action.transfer {
        envelope.push_graphics(&transfer.bytes);
    }
    for (_, cursor, command) in &action.placements {
        envelope.push_graphics(cursor);
        envelope.push_command(command)?;
    }
    let bytes = envelope.into_bytes();
    if bytes.is_empty() {
        return Err(KittyRecoveryError::Cleanup);
    }
    let boundaries = action
        .transfer
        .as_ref()
        .map_or(&[] as &[usize], |transfer| transfer.non_final_boundaries.as_slice());
    let mut accepted = 0;
    let result = session
        .write_frame_with_progress(
            &bytes,
            crate::WritePolicy::new(bytes.len(), bytes.len().max(1)),
            |offset| accepted = offset,
        )
        .map(|_| ())
        .map_err(KittyRecoveryError::Session);
    if result.is_err() && boundaries.iter().any(|boundary| *boundary <= accepted) {
        session.fence_output();
    }
    result
}
