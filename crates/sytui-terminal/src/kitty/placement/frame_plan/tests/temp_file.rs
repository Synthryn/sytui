use super::super::bridge::PAYLOADS_BUILT;
use super::*;
use crate::TransferMedia;

fn file_evidence() -> CapabilityEvidenceRecord {
    CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        7,
        1,
    )
}

/// A frame of square images with these sides, large enough for a file from 64 pixels on.
fn squares(sides: &[u32]) -> KittyFramePlan {
    let mut plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let placement = plan.placements[0];
    (plan.resources, plan.placements) = (1..)
        .zip(sides)
        .map(|(id, &side)| {
            let shade = u8::try_from(id).expect("few images");
            let rgba = vec![shade; (side * side * 4) as usize].into();
            let resource =
                KittyFrameResource { id, generation: 1, width: side, height: side, rgba };
            (resource, KittyFramePlacement { id, resource_id: id, source_order: id, ..placement })
        })
        .unzip();
    plan
}

/// The sides of the images that `frame` sends by `medium`, in the order sent.
fn sent(frame: &[u8], medium: &str) -> Vec<u32> {
    let frame = String::from_utf8_lossy(frame);
    let uploads = frame.split("\x1b_Ga=t,").skip(1);
    let fields = uploads.filter_map(|upload| upload.split(';').next());
    fields
        .map(|fields| fields.split(',').collect::<Vec<_>>())
        .filter(|fields| fields.contains(&medium))
        .filter_map(|fields| fields.iter().find_map(|field| field.strip_prefix("s=")?.parse().ok()))
        .collect()
}

fn fill(bridge: &KittyFrameBridge, free: usize) {
    for _ in free..crate::MAX_PENDING_KITTY_TEMP_FILES {
        let unread = crate::KittyTempFile::create(&[0; 4]).expect("file");
        bridge.temp_files.lock().expect("ledger").retain(unread);
    }
}

fn prepared(graphics: &KittyProbeCapabilities) -> (KittyFrameBridge, Vec<u8>) {
    let plan = squares(&[64]);
    let (text, _) = proof();
    let (bridge, envelope) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&text), Some(graphics))
        .expect("prepared frame");
    (bridge, envelope.as_bytes().to_vec())
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|window| window == needle)
}

#[test]
fn proven_temp_file_uploads_by_path_and_tracks_the_file() {
    let (_, mut graphics) = proof();
    graphics.transfer = graphics.transfer.with_temp_file(file_evidence());
    assert!(graphics.transfer.supports(TransferMedia::TemporaryFile));
    let (bridge, bytes) = prepared(&graphics);
    assert!(contains(&bytes, b"t=t"), "{}", String::from_utf8_lossy(&bytes));
    assert!(!contains(&bytes, b"t=d"));
    assert!(
        !contains(&bytes, b",S="),
        "a size key makes Ghostty reject the transfer: {}",
        String::from_utf8_lossy(&bytes)
    );
    let paths = bridge.temp_files.lock().expect("ledger").paths();
    assert_eq!(paths.len(), 1, "the unread file stays until the terminal consumes it");
    assert!(paths[0].exists());
    drop(bridge);
    assert!(!paths[0].exists(), "dropping the bridge removes unread files");
}

#[test]
fn unproven_or_remote_routes_keep_the_in_band_upload() {
    let (_, graphics) = proof();
    let (bridge, bytes) = prepared(&graphics);
    assert!(contains(&bytes, b"t=d") && !contains(&bytes, b"t=t"));
    assert!(bridge.temp_files.lock().expect("ledger").is_empty());

    for route in [TransferRoute::Ssh, TransferRoute::Multiplexer] {
        let evidence = file_evidence();
        let mut transfer = crate::TransferCapabilities::from_observations(
            crate::TransferRouteEvidence::new(route, evidence),
            &[],
        );
        transfer = transfer.with_temp_file(evidence);
        assert!(!transfer.supports(TransferMedia::TemporaryFile), "{route:?}");
    }
}

#[test]
fn stale_generation_evidence_does_not_enable_temp_file() {
    let (_, graphics) = proof();
    let stale = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        6,
        1,
    );
    assert!(!graphics.transfer.with_temp_file(stale).supports(TransferMedia::TemporaryFile));
    let unsupported = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Unsupported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        7,
        1,
    );
    assert!(!graphics.transfer.with_temp_file(unsupported).supports(TransferMedia::TemporaryFile));
}

#[test]
fn a_terminal_with_unread_files_gets_the_next_image_in_band() {
    let (text, mut graphics) = proof();
    graphics.transfer = graphics.transfer.with_temp_file(file_evidence());
    let bridge = KittyFrameBridge::new();
    fill(&bridge, 0);
    let unread = bridge.temp_files.lock().expect("ledger").paths();
    let plan = squares(&[64]);
    let (_bridge, envelope) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("prepared frame");
    let bytes = envelope.as_bytes();
    assert!(contains(bytes, b"t=d") && !contains(bytes, b"t=t"));
    assert!(unread.iter().all(|path| path.exists()), "no unread file was removed to make room");
}

#[test]
fn the_largest_images_get_the_files_left_and_small_ones_go_in_band() {
    let (text, mut graphics) = proof();
    graphics.transfer = graphics.transfer.with_temp_file(file_evidence());
    let plan = squares(&[70, 63, 90, 64, 80]);
    let send = |free: usize| {
        let bridge = KittyFrameBridge::new();
        fill(&bridge, free);
        let (_bridge, envelope) =
            bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("frame");
        (sent(envelope.as_bytes(), "t=t"), sent(envelope.as_bytes(), "t=d"))
    };
    assert_eq!(send(2), (vec![90, 80], vec![70, 63, 64]));
    assert_eq!(send(5), (vec![70, 90, 64, 80], vec![63]), "a free file is no reason to use one");
}

#[test]
fn many_small_images_leave_the_link_free_by_going_by_file() {
    let (text, mut graphics) = proof();
    graphics.transfer = graphics.transfer.with_temp_file(file_evidence());
    // 60 images of 15,876 bytes: more than one frame sends in band.
    let plan = squares(&[63; 60]);
    let (_bridge, envelope) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&text), Some(&graphics))
        .expect("frame");
    let in_band = sent(envelope.as_bytes(), "t=d").len();
    assert_eq!((in_band, sent(envelope.as_bytes(), "t=t").len()), (33, 27));
}

#[test]
fn payloads_are_prepared_for_the_images_that_go_in_band() {
    let (text, mut graphics) = proof();
    graphics.transfer = graphics.transfer.with_temp_file(file_evidence());
    let plan = std::sync::Arc::new(squares(&[90, 63]));
    let bridge = KittyFrameBridge::new();
    let before = PAYLOADS_BUILT.get();
    let built = || PAYLOADS_BUILT.get() - before;
    let uploads = bridge.prepare_uploads(plan, &graphics, &mut || false);
    assert_eq!(built(), 1, "the file holds the pixels of the other");
    let limit = crate::MAX_KITTY_FRAME_OUTPUT_BYTES;
    let (_bridge, envelope) = bridge
        .prepare_with_uploads(b"cells", &uploads, Some(&text), Some(&graphics), limit, limit)
        .expect("frame");
    assert_eq!(sent(envelope.as_bytes(), "t=d"), [63]);
    assert_eq!(built(), 1, "the frame sends the prepared payload");
}
