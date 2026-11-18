use std::sync::Arc;
use sytui_engine::SaturatingFrom;

use super::super::bridge::PAYLOADS_BUILT;
use super::*;

const CELLS: &[u8] = b"cells";

/// One visible image whose samples differ between colour spaces and compress well.
fn image_plan() -> Arc<KittyFramePlan> {
    let mut plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    plan.resources[0].width = 16;
    plan.resources[0].height = 16;
    plan.resources[0].rgba = [200, 30, 90, 255].repeat(16 * 16);
    Arc::new(plan)
}

/// Evidence that also proves zlib, so an in-band upload is compressed.
fn zlib_proof() -> KittyGraphicsCapabilities {
    let (_, mut graphics) = proof();
    graphics.encoding = crate::GraphicsCapabilityProfile::partial(7);
    graphics
}

fn payloads_built() -> usize {
    PAYLOADS_BUILT.with(std::cell::Cell::get)
}

fn unprepared(
    bridge: &KittyFrameBridge,
    plan: &KittyFramePlan,
    graphics: &KittyGraphicsCapabilities,
) -> Vec<u8> {
    let (text, _) = proof();
    bridge
        .prepare(CELLS, plan, Some(&text), Some(graphics))
        .expect("unprepared frame")
        .1
        .into_bytes()
}

fn with_uploads(
    bridge: &KittyFrameBridge,
    uploads: &KittyPreparedUploads,
    graphics: &KittyGraphicsCapabilities,
) -> (KittyFrameBridge, Vec<u8>) {
    let (text, _) = proof();
    let (candidate, envelope) = bridge
        .prepare_with_uploads(
            CELLS,
            uploads,
            Some(&text),
            Some(graphics),
            MAX_KITTY_FRAME_OUTPUT_BYTES,
            MAX_KITTY_ENCODED_BYTES,
        )
        .expect("prepared frame");
    (candidate, envelope.into_bytes())
}

#[test]
fn a_frame_takes_its_prepared_payload_and_is_the_same_bytes() {
    let graphics = zlib_proof();
    let plan = image_plan();
    let bridge = KittyFrameBridge::new();
    let expected = unprepared(&bridge, &plan, &graphics);
    assert!(expected.windows(3).any(|window| window == b"o=z"), "the upload is compressed");

    let before = payloads_built();
    let uploads = bridge.prepare_uploads(Arc::clone(&plan), &graphics, &mut || false);
    assert_eq!(payloads_built(), before + 1, "the new image is encoded ahead of the frame");
    let (candidate, bytes) = with_uploads(&bridge, &uploads, &graphics);
    assert_eq!(payloads_built(), before + 1, "the frame does not encode it again");
    assert_eq!(bytes, expected);
    assert_eq!(candidate.residency_count(), 1);

    // The image is resident now, so nothing is left to prepare for the same plan.
    let uploads = candidate.prepare_uploads(Arc::clone(&plan), &graphics, &mut || false);
    assert_eq!(payloads_built(), before + 1);
    assert!(with_uploads(&candidate, &uploads, &graphics).1.is_empty());
}

#[test]
fn preparing_uploads_leaves_the_bridge_as_it_was() {
    let graphics = zlib_proof();
    let plan = image_plan();
    let bridge = KittyFrameBridge::new();
    drop(bridge.prepare_uploads(Arc::clone(&plan), &graphics, &mut || false));
    assert!(!bridge.has_state());
    assert_eq!(bridge.deferred_source_orders(&plan), BTreeSet::new());
    assert_eq!(
        unprepared(&bridge, &plan, &graphics),
        unprepared(&KittyFrameBridge::new(), &plan, &graphics)
    );
}

#[test]
fn a_payload_prepared_under_other_evidence_is_built_again() {
    let graphics = zlib_proof();
    let plan = image_plan();
    let bridge = KittyFrameBridge::new();
    let uploads = bridge.prepare_uploads(Arc::clone(&plan), &graphics, &mut || false);

    let (_, uncompressed) = proof();
    let expected = unprepared(&bridge, &plan, &uncompressed);
    assert!(!expected.windows(3).any(|window| window == b"o=z"));
    assert_eq!(with_uploads(&bridge, &uploads, &uncompressed).1, expected);

    let wide = bridge.clone().with_image_color_space(crate::KittyImageColorSpace::DisplayP3);
    let expected = unprepared(&wide, &plan, &graphics);
    assert_ne!(expected, unprepared(&bridge, &plan, &graphics), "the samples differ");
    assert_eq!(with_uploads(&wide, &uploads, &graphics).1, expected);
}

#[test]
fn a_temporary_file_route_prepares_no_payload() {
    let (_, mut graphics) = proof();
    graphics.transfer = graphics.transfer.with_temp_file(CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        7,
        1,
    ));
    let plan = image_plan();
    let bridge = KittyFrameBridge::new();
    let before = payloads_built();
    let uploads = bridge.prepare_uploads(Arc::clone(&plan), &graphics, &mut || false);
    assert_eq!(payloads_built(), before);
    assert!(bridge.temp_files.lock().expect("ledger").is_empty(), "the write creates the file");
    let (_, bytes) = with_uploads(&bridge, &uploads, &graphics);
    assert!(bytes.windows(3).any(|window| window == b"t=t"));
}

fn noise(len: usize) -> Vec<u8> {
    let mut state = 0x2545_f491_u32;
    (0..len)
        .map(|_| {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (state >> 24) as u8
        })
        .collect()
}

/// One visible image of `width` by `height` pixels holding `rgba`.
fn sized_plan(width: u32, height: u32, rgba: Vec<u8>) -> Arc<KittyFramePlan> {
    let mut plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    plan.resources[0].width = width;
    plan.resources[0].height = height;
    plan.resources[0].rgba = rgba;
    Arc::new(plan)
}

const STRIDE: usize = crate::kitty::transfer::deflate::INTERRUPT_STRIDE_BYTES;

#[test]
fn a_stop_during_a_large_upload_ends_it_within_a_stride_and_leaves_no_trace() {
    const BYTES: usize = 4 * 512 * 512;
    let graphics = zlib_proof();
    let plan = sized_plan(512, 512, noise(BYTES));
    let bridge = KittyFrameBridge::new();

    let mut asked = 0;
    let whole = bridge.prepare_uploads(Arc::clone(&plan), &graphics, &mut || {
        asked += 1;
        false
    });
    let strides = BYTES / STRIDE;
    assert!(asked >= 2 * strides, "{asked} looks over {strides} strides hashed and compressed");

    let expected = unprepared(&bridge, &plan, &graphics);
    assert_eq!(with_uploads(&bridge, &whole, &graphics).1, expected);

    // Halfway through hashing, and halfway through compressing.
    for stop_at in [strides / 2, strides + strides / 2] {
        let mut asked = 0;
        let stopped = bridge.prepare_uploads(Arc::clone(&plan), &graphics, &mut || {
            asked += 1;
            asked == stop_at
        });
        assert_eq!(asked, stop_at, "no stride is started after the stop");
        assert!(!bridge.has_state() && bridge.residency_count() == 0);
        assert_eq!(bridge.deferred_source_orders(&plan), BTreeSet::new());
        let built = payloads_built();
        assert_eq!(with_uploads(&bridge, &stopped, &graphics).1, expected);
        assert_eq!(payloads_built(), built + 1, "the frame encodes the abandoned image itself");
    }
}

#[test]
fn a_frame_given_part_of_its_uploads_is_the_bytes_of_an_unprepared_one() {
    let graphics = zlib_proof();
    let mut plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    plan.resources[0].width = 16;
    plan.resources[0].height = 16;
    plan.resources[0].rgba = [200, 30, 90, 255].repeat(16 * 16);
    plan.resources.push(KittyFrameResource {
        id: 2,
        rgba: [10, 220, 40, 255].repeat(16 * 16),
        ..plan.resources[0].clone()
    });
    plan.placements.push(KittyFramePlacement {
        id: 2,
        resource_id: 2,
        source_order: 1,
        destination: ClipRect::new(8, 0, 8, 16),
        visible_destination: Some(ClipRect::new(8, 0, 8, 16)),
        ..plan.placements[0]
    });
    let plan = Arc::new(plan);
    let bridge = KittyFrameBridge::new();
    let expected = unprepared(&bridge, &plan, &graphics);
    assert_eq!(expected.windows(4).filter(|window| window == b"a=t,").count(), 2);

    // The stop arrives while the second image is being encoded.
    let before = payloads_built();
    let part =
        bridge.prepare_uploads(Arc::clone(&plan), &graphics, &mut || payloads_built() > before + 1);
    assert_eq!(payloads_built(), before + 2);
    let (candidate, bytes) = with_uploads(&bridge, &part, &graphics);
    assert_eq!(payloads_built(), before + 3, "only the abandoned image is encoded again");
    assert_eq!(bytes, expected);
    assert_eq!(candidate.residency_count(), 2);
}

/// Prints what an interrupted preparation costs; run in release:
/// `cargo test -p sytui-terminal --lib --release preparation_bench -- --ignored --nocapture`.
#[test]
#[ignore = "benchmark: run explicitly in release mode"]
#[expect(
    clippy::disallowed_methods,
    reason = "The benchmark reports wall-clock time between two looks at the stop request."
)]
fn preparation_bench() {
    use std::time::{Duration, Instant};
    let graphics = zlib_proof();
    let flat = |len: usize| [30_u8, 58, 138, 255].repeat(len / 4);
    // A card: flat fill with a gradient band, like the showcase's rounded surfaces.
    let card = |len: usize| {
        (0..len / 4)
            .flat_map(|pixel| {
                [
                    u8::saturating_from((pixel / 640)),
                    58,
                    u8::saturating_from((pixel % 640 / 3)),
                    255,
                ]
            })
            .collect()
    };
    let cases: [(&str, u32, u32, Vec<u8>); 7] = [
        ("card 64 KiB", 128, 128, card(4 * 128 * 128)),
        ("card 256 KiB", 256, 256, card(4 * 256 * 256)),
        ("flat 2.46 MiB", 960, 640, flat(4 * 960 * 640)),
        ("card 2.46 MiB", 960, 640, card(4 * 960 * 640)),
        ("noise 2.46 MiB", 960, 640, noise(4 * 960 * 640)),
        ("card 4 MiB", 1024, 1024, card(4 * 1024 * 1024)),
        ("noise 4 MiB", 1024, 1024, noise(4 * 1024 * 1024)),
    ];
    for (name, width, height, rgba) in cases {
        let plan = sized_plan(width, height, rgba);
        for space in [crate::KittyImageColorSpace::Srgb, crate::KittyImageColorSpace::DisplayP3] {
            let bridge = KittyFrameBridge::new().with_image_color_space(space);
            let (mut whole, mut gap) = (Duration::MAX, Duration::ZERO);
            for _ in 0..5 {
                let started = Instant::now();
                let mut last = started;
                let mut worst = Duration::ZERO;
                drop(bridge.prepare_uploads(Arc::clone(&plan), &graphics, &mut || {
                    worst = worst.max(last.elapsed());
                    last = Instant::now();
                    false
                }));
                worst = worst.max(last.elapsed());
                whole = whole.min(started.elapsed());
                gap = gap.max(worst);
            }
            println!(
                "{name} {space:?}: whole preparation {:.3} ms, longest wait for a stop {:.3} ms",
                whole.as_secs_f64() * 1e3,
                gap.as_secs_f64() * 1e3
            );
        }
    }
}
