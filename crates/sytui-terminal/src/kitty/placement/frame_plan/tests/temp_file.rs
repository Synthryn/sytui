use super::*;
use crate::{TransferMedia, TransferRoute};

fn file_evidence() -> CapabilityEvidenceRecord {
    CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        7,
        1,
    )
}

fn prepared(graphics: &KittyGraphicsCapabilities) -> (KittyFrameBridge, Vec<u8>) {
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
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
