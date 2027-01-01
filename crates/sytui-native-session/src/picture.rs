//! The picture check a host runs before it sends image data.

/// Why `data` is not a picture the engine can draw; `None` when it decodes.
#[must_use]
pub fn native_image_error(data: &[u8]) -> Option<String> {
    sytui_engine::decode_image(data, sytui_engine::ImageDecodeLimits::default())
        .err()
        .map(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_image_that_cannot_be_drawn_says_why() {
        assert_eq!(
            native_image_error(b"GIF89a").as_deref(),
            Some("unsupported image format; convert to PNG or JPEG")
        );
    }
}
