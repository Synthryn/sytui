use crate::kitty_framing::encode_base64;
use crate::{GraphicsCapabilityProfile, TransferCapability};

use super::model::{
    ITERM2_OSC_PREFIX, ITERM2_OSC_TERMINATOR, Iterm2MediaError, Iterm2MediaFrame, Iterm2MediaImage,
    MAX_ITERM2_METADATA_BYTES, MAX_ITERM2_OUTPUT_BYTES,
};
use super::transfer::admit;

impl Iterm2MediaFrame {
    /// Encode an image after checking independent encoding and route evidence.
    ///
    /// # Errors
    ///
    /// Returns an error when positive encoding/route evidence is missing or
    /// the complete request exceeds the output budget.
    pub(super) fn new(
        image: &Iterm2MediaImage,
        profile: &GraphicsCapabilityProfile,
        transfer: TransferCapability,
    ) -> Result<Self, Iterm2MediaError> {
        admit(image, profile, transfer)?;

        let mut metadata = Vec::new();
        metadata
            .try_reserve_exact(MAX_ITERM2_METADATA_BYTES)
            .map_err(|_| Iterm2MediaError::AllocationFailed { bytes: MAX_ITERM2_METADATA_BYTES })?;
        metadata.extend_from_slice(ITERM2_OSC_PREFIX);
        if !image.name.is_empty() {
            metadata.extend_from_slice(b"name=");
            let name_len = base64_len(image.name.len())?;
            let mut encoded_name = Vec::new();
            encoded_name
                .try_reserve_exact(name_len)
                .map_err(|_| Iterm2MediaError::AllocationFailed { bytes: name_len })?;
            encode_base64(image.name.as_bytes(), &mut encoded_name);
            metadata.extend_from_slice(&encoded_name);
            metadata.push(b';');
        }
        metadata.extend_from_slice(b"width=");
        append_decimal(&mut metadata, image.dimensions.width);
        metadata.extend_from_slice(b"px");
        metadata.extend_from_slice(b";height=");
        append_decimal(&mut metadata, image.dimensions.height);
        metadata.extend_from_slice(b"px");
        metadata.extend_from_slice(b";preserveAspectRatio=0;inline=1:");

        if metadata.len() > MAX_ITERM2_METADATA_BYTES {
            return Err(Iterm2MediaError::OutputTooLarge {
                bytes: metadata.len(),
                maximum: MAX_ITERM2_METADATA_BYTES,
            });
        }

        let encoded_len = base64_len(image.payload.len())?;
        let total = metadata
            .len()
            .checked_add(encoded_len)
            .and_then(|length| length.checked_add(ITERM2_OSC_TERMINATOR.len()))
            .ok_or(Iterm2MediaError::ArithmeticOverflow)?;
        if total > MAX_ITERM2_OUTPUT_BYTES {
            return Err(Iterm2MediaError::OutputTooLarge {
                bytes: total,
                maximum: MAX_ITERM2_OUTPUT_BYTES,
            });
        }
        let mut bytes = Vec::new();
        bytes
            .try_reserve_exact(total)
            .map_err(|_| Iterm2MediaError::AllocationFailed { bytes: total })?;
        bytes.extend_from_slice(&metadata);
        encode_base64(image.payload, &mut bytes);
        bytes.extend_from_slice(ITERM2_OSC_TERMINATOR);
        debug_assert_eq!(bytes.len(), total);
        Ok(Self {
            bytes,
            feature_generation: profile.session_generation(),
            route_generation: transfer.route_evidence.session_generation,
        })
    }

    /// Return the complete OSC 1337 request.
    #[must_use]
    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Transfer ownership of the complete OSC 1337 request.
    #[must_use]
    pub fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }

    /// Return the serialized request length.
    #[must_use]
    pub fn len(&self) -> usize {
        self.bytes.len()
    }

    /// Return whether this frame is empty.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }
}

fn base64_len(bytes: usize) -> Result<usize, Iterm2MediaError> {
    bytes
        .checked_add(2)
        .and_then(|length| (length / 3).checked_mul(4))
        .ok_or(Iterm2MediaError::ArithmeticOverflow)
}

fn append_decimal(output: &mut Vec<u8>, mut value: u32) {
    let mut digits = [0; 10];
    let mut index = digits.len();
    loop {
        index -= 1;
        digits[index] = b'0' + (value % 10) as u8;
        value /= 10;
        if value == 0 {
            break;
        }
    }
    output.extend_from_slice(&digits[index..]);
}
