//! Property tests for image decoding: any bytes, damaged real images included, are either
//! refused or decode to exactly `width * height` RGBA pixels inside the limits.

use proptest::prelude::*;
use sytui_engine_text::{ImageDecodeLimits, decode_image};

fn png_of(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let pixels = vec![7; (width * height * 4) as usize];
    let written = encoder.write_header().and_then(|mut writer| writer.write_image_data(&pixels));
    assert!(written.is_ok(), "{written:?}");
    bytes
}

fn check(bytes: &[u8]) -> Result<(), TestCaseError> {
    let limits = ImageDecodeLimits::default();
    if let Ok(image) = decode_image(bytes, limits) {
        let pixels = u64::from(image.width) * u64::from(image.height);
        prop_assert!(image.width <= limits.max_width && image.height <= limits.max_height);
        prop_assert!(pixels >= 1 && pixels <= limits.max_pixels);
        prop_assert_eq!(image.rgba.len() as u64, pixels * 4);
    }
    Ok(())
}

proptest! {
    #![proptest_config(ProptestConfig { failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn arbitrary_bytes_never_panic(
        head in prop::sample::select(vec![&b""[..], b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff"]),
        tail in prop::collection::vec(any::<u8>(), 0..1024),
    ) {
        check(&[head, &tail].concat())?;
    }

    #[test]
    fn damaged_images_never_panic(
        width in 1_u32..24,
        height in 1_u32..24,
        damage in prop::collection::vec((any::<prop::sample::Index>(), any::<u8>()), 0..6),
        keep in any::<prop::sample::Index>(),
    ) {
        let mut bytes = png_of(width, height);
        for (at, value) in damage {
            let at = at.index(bytes.len());
            bytes[at] = value;
        }
        check(&bytes)?;
        check(&bytes[..keep.index(bytes.len() + 1)])?;
    }
}
