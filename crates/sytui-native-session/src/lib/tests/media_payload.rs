use super::{prelude::*, support::*};
use sytui_engine::SaturatingFrom;
use sytui_protocol::{BoundedBytes, Limits, MAX_MEDIA_BYTES};

fn crc32(chunks: &[&[u8]]) -> u32 {
    let mut crc = u32::MAX;
    for byte in chunks.iter().flat_map(|chunk| chunk.iter()) {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = if crc & 1 == 1 { (crc >> 1) ^ 0xedb8_8320 } else { crc >> 1 };
        }
    }
    !crc
}

fn chunk(png: &mut Vec<u8>, kind: [u8; 4], data: &[u8]) {
    png.extend_from_slice(&u32::saturating_from(data.len()).to_be_bytes());
    png.extend_from_slice(&kind);
    png.extend_from_slice(data);
    png.extend_from_slice(&crc32(&[&kind, data]).to_be_bytes());
}

/// An opaque RGBA PNG of deterministic noise stored without compression, so its size
/// is `width * height * 4` plus a small constant regardless of any encoder.
pub(super) fn noise_png(width: u32, height: u32) -> Vec<u8> {
    let mut raw = Vec::with_capacity((width as usize * 4 + 1) * height as usize);
    let mut state = 0x2545_f491_u32;
    for _ in 0..height {
        raw.extend_from_slice(&[0]); // filter type: none
        for _ in 0..width {
            for _ in 0..3 {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                raw.push((state >> 24) as u8);
            }
            raw.push(255);
        }
    }
    let (mut low, mut high) = (1_u32, 0_u32);
    for byte in &raw {
        low = (low + u32::from(*byte)) % 65_521;
        high = (high + low) % 65_521;
    }
    let mut zlib = vec![0x78, 0x01];
    let blocks = raw.chunks(65_535).collect::<Vec<_>>();
    for (index, block) in blocks.iter().enumerate() {
        zlib.push(u8::from(index + 1 == blocks.len()));
        zlib.extend_from_slice(&u16::saturating_from(block.len()).to_le_bytes());
        zlib.extend_from_slice(&(!u16::saturating_from(block.len())).to_le_bytes());
        zlib.extend_from_slice(block);
    }
    zlib.extend_from_slice(&((high << 16) | low).to_be_bytes());
    let mut header = Vec::new();
    header.extend_from_slice(&width.to_be_bytes());
    header.extend_from_slice(&height.to_be_bytes());
    header.extend_from_slice(&[8, 6, 0, 0, 0]);
    let mut png = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
    chunk(&mut png, *b"IHDR", &header);
    chunk(&mut png, *b"IDAT", &zlib);
    chunk(&mut png, *b"IEND", &[]);
    png
}

fn property(name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetProperty {
        handle: handle(2),
        name: BoundedText::try_from_str(name, MAX_TEXT_BYTES).assert_value("name"),
        value,
    }
}

fn size(name: &str, cells: i64) -> Mutation {
    Mutation::SetStyle {
        handle: handle(2),
        name: BoundedText::try_from_str(name, MAX_TEXT_BYTES).assert_value("name"),
        value: PropertyValue::Integer(cells),
    }
}

fn scene(source: &[u8], limits: Limits) -> Vec<u8> {
    sized_scene(source, limits, 12, 6)
}

fn sized_scene(source: &[u8], limits: Limits, columns: i64, rows: i64) -> Vec<u8> {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        size("width", columns),
        size("height", rows),
        property(
            "image.source",
            PropertyValue::Bytes(
                BoundedBytes::try_from_slice(source, u32::MAX).assert_value("source"),
            ),
        ),
    ];
    operations.push(Mutation::Commit { transaction: TransactionId::new(1).assert_value("tx") });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
        .assert_value("batch")
        .encode_with_limits(limits)
        .assert_value("wire")
}

fn wide() -> Limits {
    Limits::DEFAULT
        .with_media_limits(2 * MAX_MEDIA_BYTES, 4 * MAX_MEDIA_BYTES)
        .assert_value("media limits")
}

#[test]
fn half_mebibyte_png_commits_and_uploads_through_the_kitty_route() {
    let png = noise_png(400, 330);
    assert!(png.len() > 500_000 && png.len() < 600_000, "fixture is {} bytes", png.len());
    let session = NativeSession::with_event_limit_and_trusted_graphics(4);
    let wire = scene(&png, Limits::DEFAULT);
    assert!(wire.len() > 500_000, "the batch carries the whole PNG");
    session.commit_handle(&wire).assert_value("admit");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "1");
    let output = session.drain_output_handle(u32::MAX).assert_value("output");
    let text = String::from_utf8_lossy(&output);
    assert!(text.contains("\x1b_G") && text.contains("a=t"), "no Kitty upload");
    assert!(text.contains("a=p"), "no Kitty placement");
    session.dispose_handle().assert_value("dispose");
}

/// An image filling a 120 by 40 viewport of 8 by 16 pixel cells: 2.46 MiB of new pixels, far
/// more than the worker can hash and compress inside the shutdown deadline in a test build.
fn large_upload() -> Vec<u8> {
    sized_scene(&noise_png(480, 320), Limits::DEFAULT, 120, 40)
}

fn large_viewport() -> NativeSession {
    let session = NativeSession::with_event_limit_and_trusted_graphics(4);
    session.resize_handle(120, 40).assert_value("resize");
    let _ = drain_ready_input(&session, 1);
    session
}

/// A session whose frame with [`large_upload`] is laid out and waits for its decision, so the
/// worker is preparing the upload.
fn preparing_a_large_upload() -> NativeSession {
    let session = large_viewport();
    session.defer_presentation_handle().assert_value("defer");
    session.commit_handle(&large_upload()).assert_value("admit");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "1");
    session
}

#[test]
#[expect(
    clippy::disallowed_methods,
    reason = "The bound under test is wall-clock time between a decision and its completion."
)]
fn a_discard_during_the_preparation_of_a_large_upload_completes_within_the_shutdown_deadline() {
    let immediate = large_viewport();
    immediate.commit_handle(&large_upload()).assert_value("admit");
    assert_eq!(drain_ready_events(&immediate, 1)[0].transaction, "1");
    let expected = immediate.drain_output_handle(u32::MAX).assert_value("output");
    assert!(String::from_utf8_lossy(&expected).contains("a=t"), "the frame uploads the image");
    immediate.dispose_handle().assert_value("dispose");

    let session = preparing_a_large_upload();
    let decided = std::time::Instant::now();
    session
        .present_commit_handle("1", true)
        .assert_value("discard")
        .wait_handle()
        .assert_value("discarded");
    let waited = decided.elapsed();
    // The worker's shutdown deadline, which a dispose in the same state is held to.
    assert!(
        waited < std::time::Duration::from_millis(100),
        "the discard waited {waited:?} behind the preparation"
    );
    assert_eq!(session.pending_output_handle().assert_value("pending output"), 0);

    // Nothing of the abandoned preparation stayed: the successor uploads the image whole.
    session.commit_handle(&batch(2)).assert_value("successor");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "2");
    session
        .present_commit_handle("2", false)
        .assert_value("present")
        .wait_handle()
        .assert_value("presented");
    assert_eq!(session.drain_output_handle(u32::MAX).assert_value("output"), expected);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn a_dispose_during_the_preparation_of_a_large_upload_completes_within_the_shutdown_deadline() {
    let session = preparing_a_large_upload();
    // One call, no retry: a worker still preparing past the deadline fails it.
    session.dispose_handle().assert_value("dispose inside the shutdown deadline");
    assert!(session.is_disposed_handle().assert_value("disposed"));
}

#[test]
fn session_admits_one_mebibyte_and_refuses_one_byte_more() {
    let session = NativeSession::with_event_limit(4);
    // Not decodable as an image: admission is a wire/engine property, decoding a producer concern.
    session
        .commit_handle(&scene(&vec![0_u8; MAX_MEDIA_BYTES as usize], Limits::DEFAULT))
        .assert_value("1 MiB media property is admitted");
    let refused = session
        .commit_handle(&scene(&vec![0_u8; MAX_MEDIA_BYTES as usize + 1], wide()))
        .expect_err("1 MiB + 1 is refused at the wire");
    assert_eq!(refused.kind(), BindingErrorKind::InvalidInput);
    session.dispose_handle().assert_value("dispose");
}
