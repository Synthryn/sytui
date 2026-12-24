//! PNG and JPEG decoding exactly as the engine configures it.
#![no_main]

use libfuzzer_sys::fuzz_target;
use sytui_engine_text::{ImageDecodeLimits, decode_image};

fuzz_target!(|data: &[u8]| {
    if let Ok(image) = decode_image(data, ImageDecodeLimits::default()) {
        // A decoded image must be exactly width * height RGBA pixels inside the hard limits.
        let pixels = u64::from(image.width) * u64::from(image.height);
        assert!(image.width >= 1 && image.height >= 1);
        assert!(image.width <= 4096 && image.height <= 4096 && pixels <= 4 * 1024 * 1024);
        assert_eq!(image.rgba.len() as u64, pixels * 4);
    }
});
