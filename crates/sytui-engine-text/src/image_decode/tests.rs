use super::*;

fn png_fixture(
    width: u32,
    height: u32,
    color: png::ColorType,
    depth: png::BitDepth,
    pixels: &[u8],
    palette: Option<(&[u8], &[u8])>,
) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(color);
        encoder.set_depth(depth);
        if let Some((rgb, alpha)) = palette {
            encoder.set_palette(rgb);
            encoder.set_trns(alpha);
        }
        encoder.write_header()?.write_image_data(pixels)?;
    };
    Ok(bytes)
}

#[test]
fn normalizes_png_samples_without_premultiplication() -> Result<(), Box<dyn std::error::Error>> {
    let cases = [
        (
            png::ColorType::Rgba,
            png::BitDepth::Eight,
            vec![200, 100, 50, 80],
            vec![200, 100, 50, 80],
        ),
        (png::ColorType::Rgb, png::BitDepth::Eight, vec![9, 20, 30], vec![9, 20, 30, 255]),
        (png::ColorType::Grayscale, png::BitDepth::Eight, vec![77], vec![77, 77, 77, 255]),
        (png::ColorType::GrayscaleAlpha, png::BitDepth::Eight, vec![77, 20], vec![77, 77, 77, 20]),
        (
            png::ColorType::Rgba,
            png::BitDepth::Sixteen,
            vec![0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0],
            vec![0x12, 0x56, 0x9a, 0xde],
        ),
    ];
    for (color, depth, input, expected) in cases {
        let bytes = png_fixture(1, 1, color, depth, &input, None)?;
        let decoded = decode_image(&bytes, ImageDecodeLimits::default())?;
        assert_eq!((decoded.width, decoded.height), (1, 1));
        assert_eq!(decoded.rgba, expected);
        assert_eq!(decoded.content_hash, GraphicsResourceContentHash::from_bytes(&bytes));
    }
    Ok(())
}

#[test]
fn expands_palette_transparency_and_packed_gray() -> Result<(), Box<dyn std::error::Error>> {
    let bytes = png_fixture(
        2,
        1,
        png::ColorType::Indexed,
        png::BitDepth::One,
        &[0b0100_0000],
        Some((&[200, 100, 50, 3, 4, 5], &[80, 0])),
    )?;
    assert_eq!(
        decode_image(&bytes, ImageDecodeLimits::default())?.rgba,
        [200, 100, 50, 80, 3, 4, 5, 0]
    );
    let bytes =
        png_fixture(2, 1, png::ColorType::Grayscale, png::BitDepth::One, &[0b0100_0000], None)?;
    assert_eq!(
        decode_image(&bytes, ImageDecodeLimits::default())?.rgba,
        [0, 0, 0, 255, 255, 255, 255, 255]
    );
    Ok(())
}

#[test]
fn expands_truecolor_transparency() -> Result<(), Box<dyn std::error::Error>> {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, 2, 1);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_trns([0, 3, 0, 4, 0, 5].as_slice());
        encoder.write_header()?.write_image_data(&[3, 4, 5, 6, 7, 8])?;
    };
    assert_eq!(
        decode_image(&bytes, ImageDecodeLimits::default())?.rgba,
        [3, 4, 5, 0, 6, 7, 8, 255]
    );
    Ok(())
}

#[test]
fn refuses_dimensions_at_header_before_image_data() -> Result<(), Box<dyn std::error::Error>> {
    let mut bytes = Vec::new();
    {
        let _writer = png::Encoder::new(&mut bytes, 65535, 65535).write_header()?;
    }
    // Header only: a pixel allocation or IDAT read would fail differently.
    assert!(matches!(
        decode_image(&bytes, ImageDecodeLimits::default()),
        Err(ImageDecodeError::LimitExceeded { resource: "width", actual: 65535, maximum: 4096 })
    ));
    Ok(())
}

#[test]
fn enforces_each_admission_bound() -> Result<(), Box<dyn std::error::Error>> {
    let bytes = png_fixture(2, 2, png::ColorType::Rgba, png::BitDepth::Eight, &[0; 16], None)?;
    for (limits, resource) in [
        (
            ImageDecodeLimits { max_encoded_bytes: bytes.len() - 1, ..Default::default() },
            "encoded bytes",
        ),
        (ImageDecodeLimits { max_height: 1, ..Default::default() }, "height"),
        (ImageDecodeLimits { max_pixels: 3, ..Default::default() }, "pixels"),
        (ImageDecodeLimits { max_decoded_bytes: 15, ..Default::default() }, "decoded bytes"),
    ] {
        assert!(
            matches!(decode_image(&bytes, limits), Err(ImageDecodeError::LimitExceeded { resource: actual, .. }) if actual == resource)
        );
    }
    let mut header = Vec::new();
    {
        let _writer = png::Encoder::new(&mut header, 4096, 4096).write_header()?;
    }
    assert!(matches!(
        decode_image(&header, ImageDecodeLimits::default()),
        Err(ImageDecodeError::LimitExceeded { resource: "pixels", .. })
    ));
    Ok(())
}

// Hand-built 8x8 flat JPEG: quantizers = 1, DC = 0, all AC = 0.
// Inverse DCT is exactly 128; neutral chroma produces RGB (128,128,128).
// One-bit Huffman codes encode category 0 and EOB; remaining bits are 1 padding.
fn jpeg_fixture(components: u8, progressive: bool) -> Vec<u8> {
    fn segment(bytes: &mut Vec<u8>, marker: u8, payload: &[u8]) {
        bytes.extend([255, marker]);
        bytes.extend(u16::try_from(payload.len() + 2).unwrap_or(0).to_be_bytes());
        bytes.extend(payload);
    }
    let mut bytes = vec![255, 216];
    let mut quant = vec![0];
    quant.extend([1; 64]);
    segment(&mut bytes, 219, &quant);
    for class in [0, 16] {
        let mut table = vec![class, 1];
        table.extend([0; 15]);
        table.push(0);
        segment(&mut bytes, 196, &table);
    }
    let mut frame = vec![8, 0, 8, 0, 8, components];
    for id in 1..=components {
        frame.extend([id, 0x11, 0]);
    }
    segment(&mut bytes, if progressive { 194 } else { 192 }, &frame);
    let mut scan = vec![components];
    for id in 1..=components {
        scan.extend([id, 0]);
    }
    scan.extend([0, if progressive { 0 } else { 63 }, 0]);
    segment(&mut bytes, 218, &scan);
    let bits = if progressive { components } else { components * 2 };
    bytes.push(0xff_u8.checked_shr(u32::from(bits)).unwrap_or(0));
    if progressive {
        for id in 1..=components {
            segment(&mut bytes, 218, &[1, id, 0, 1, 63, 0]);
            bytes.push(0x7f);
        }
    }
    bytes.extend([255, 217]);
    bytes
}

#[test]
fn an_oversized_jpeg_is_reported_as_over_the_limit() {
    let mut bytes = jpeg_fixture(3, false);
    // The frame header: marker, segment length, precision, height, then width.
    let frame = bytes.windows(2).position(|pair| pair == [255, 192]).expect("frame header");
    bytes[frame + 7..frame + 9].copy_from_slice(&5000_u16.to_be_bytes());

    assert_eq!(
        decode_image(&bytes, ImageDecodeLimits::default()),
        Err(ImageDecodeError::LimitExceeded { resource: "width", actual: 5000, maximum: 4096 })
    );
}

#[test]
fn decodes_baseline_progressive_and_gray_jpeg() -> Result<(), Box<dyn std::error::Error>> {
    for (components, progressive) in [(1, false), (3, false), (1, true), (3, true)] {
        let bytes = jpeg_fixture(components, progressive);
        let decoded = decode_image(&bytes, ImageDecodeLimits::default())?;
        assert_eq!((decoded.width, decoded.height), (8, 8));
        assert_eq!(decoded.rgba.len(), 256);
        for pixel in decoded.rgba.as_chunks::<4>().0 {
            assert!(pixel[..3].iter().all(|&value| value.abs_diff(128) <= 1));
            assert_eq!(pixel[3], 255);
        }
        assert!(matches!(
            decode_image(&bytes, ImageDecodeLimits { max_pixels: 63, ..Default::default() }),
            Err(ImageDecodeError::LimitExceeded { resource: "pixels", .. })
        ));
    }
    Ok(())
}

#[test]
fn rejects_cmyk_jpeg() {
    assert_eq!(
        decode_image(&jpeg_fixture(4, false), ImageDecodeLimits::default()),
        Err(ImageDecodeError::UnsupportedColorSpace)
    );
}

#[test]
fn rejects_unsupported_truncated_and_corrupt_inputs() -> Result<(), Box<dyn std::error::Error>> {
    for bytes in [b"GIF89a".as_slice(), b"RIFF1234WEBP", b"garbage", b""] {
        assert_eq!(
            decode_image(bytes, ImageDecodeLimits::default()),
            Err(ImageDecodeError::UnsupportedFormat)
        );
    }
    let png = png_fixture(1, 1, png::ColorType::Rgba, png::BitDepth::Eight, &[1, 2, 3, 4], None)?;
    for end in [4, 16, png.len() - 5] {
        decode_image(&png[..end], ImageDecodeLimits::default()).unwrap_err();
    }
    let mut corrupt = png;
    corrupt[29] ^= 1; // IHDR checksum.
    assert_eq!(
        decode_image(&corrupt, ImageDecodeLimits::default()),
        Err(ImageDecodeError::CorruptData)
    );
    let mut jpeg = jpeg_fixture(3, false);
    jpeg.truncate(jpeg.len() - 2);
    assert_eq!(
        decode_image(&jpeg, ImageDecodeLimits::default()),
        Err(ImageDecodeError::TruncatedData)
    );
    decode_image(b"\xff\xd8garbage", ImageDecodeLimits::default()).unwrap_err();
    Ok(())
}

#[test]
fn a_photo_stored_on_its_side_is_reported_and_drawn_upright() {
    // Little- and big-endian EXIF blocks asking for a quarter turn, over a 16 by 8 frame.
    let little = b"Exif\0\0II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0";
    let big = b"Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0";
    let mut plain = jpeg_fixture(1, false);
    let frame = plain.windows(2).position(|pair| pair == [255, 192]).expect("frame header");
    plain[frame + 7..frame + 9].copy_from_slice(&16_u16.to_be_bytes());
    // Two blocks now, four zero bits each, then padding.
    let end = plain.len() - 2;
    plain[end - 1] = 0;
    for exif in [little.as_slice(), big.as_slice()] {
        let mut bytes = vec![255, 216, 255, 225];
        bytes.extend(u16::try_from(exif.len() + 2).expect("short block").to_be_bytes());
        bytes.extend_from_slice(exif);
        bytes.extend_from_slice(&plain[2..]);

        let decoded = decode_image(&bytes, ImageDecodeLimits::default()).expect("JPEG");

        assert_eq!((decoded.width, decoded.height), (8, 16));
    }
}

#[test]
fn a_quarter_turn_moves_the_first_column_to_the_top() {
    // Two by one: red then blue, to be turned clockwise and counter-clockwise.
    let stored = vec![255, 0, 0, 255, 0, 0, 255, 255];
    let top = |orientation| {
        let (width, height, rgba) = super::orient(2, 1, stored.clone(), orientation).expect("turn");
        assert_eq!((width, height), (1, 2));
        rgba[..4].to_vec()
    };

    assert_eq!(top(6), [255, 0, 0, 255]);
    assert_eq!(top(8), [0, 0, 255, 255]);
}
