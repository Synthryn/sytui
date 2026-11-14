use std::sync::Arc;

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
    let uploads = bridge.prepare_uploads(Arc::clone(&plan), &graphics);
    assert_eq!(payloads_built(), before + 1, "the new image is encoded ahead of the frame");
    let (candidate, bytes) = with_uploads(&bridge, &uploads, &graphics);
    assert_eq!(payloads_built(), before + 1, "the frame does not encode it again");
    assert_eq!(bytes, expected);
    assert_eq!(candidate.residency_count(), 1);

    // The image is resident now, so nothing is left to prepare for the same plan.
    let uploads = candidate.prepare_uploads(Arc::clone(&plan), &graphics);
    assert_eq!(payloads_built(), before + 1);
    assert!(with_uploads(&candidate, &uploads, &graphics).1.is_empty());
}

#[test]
fn preparing_uploads_leaves_the_bridge_as_it_was() {
    let graphics = zlib_proof();
    let plan = image_plan();
    let bridge = KittyFrameBridge::new();
    drop(bridge.prepare_uploads(Arc::clone(&plan), &graphics));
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
    let uploads = bridge.prepare_uploads(Arc::clone(&plan), &graphics);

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
    let uploads = bridge.prepare_uploads(Arc::clone(&plan), &graphics);
    assert_eq!(payloads_built(), before);
    assert!(bridge.temp_files.lock().expect("ledger").is_empty(), "the write creates the file");
    let (_, bytes) = with_uploads(&bridge, &uploads, &graphics);
    assert!(bytes.windows(3).any(|window| window == b"t=t"));
}
