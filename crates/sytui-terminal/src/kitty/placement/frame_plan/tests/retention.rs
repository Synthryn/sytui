use super::*;

const SIDE: u32 = 64;

/// One visible `SIDE`-square image per `ids` entry, its pixels derived from the id.
fn frame(ids: &[u64]) -> KittyFramePlan {
    let destination = ClipRect::new(0, 0, 8, 16);
    let mut plan = bridge_plan(destination, Some(destination));
    let resource = plan.resources.remove(0);
    let placement = plan.placements.remove(0);
    for &id in ids {
        plan.resources.push(KittyFrameResource {
            id,
            width: SIDE,
            height: SIDE,
            rgba: vec![id.to_le_bytes()[0]; (SIDE * SIDE * 4) as usize].into(),
            ..resource.clone()
        });
        plan.placements.push(KittyFramePlacement {
            id,
            resource_id: id,
            source_order: id,
            ..placement
        });
    }
    plan
}

const IMAGE_BYTES: usize = (SIDE * SIDE * 4) as usize;

fn retaining() -> KittyFrameBridge {
    KittyFrameBridge::new().with_virtual_placements_on_upload(true)
}

fn show(bridge: &KittyFrameBridge, ids: &[u64]) -> (KittyFrameBridge, Vec<u8>) {
    show_plan(bridge, &frame(ids), b"")
}

fn show_plan(
    bridge: &KittyFrameBridge,
    plan: &KittyFramePlan,
    cells: &[u8],
) -> (KittyFrameBridge, Vec<u8>) {
    let (text, graphics) = proof();
    let (bridge, envelope) =
        bridge.prepare(cells, plan, Some(&text), Some(&graphics)).expect("frame");
    (bridge, envelope.as_bytes().to_vec())
}

fn count(bytes: &[u8], needle: &str) -> usize {
    bytes.windows(needle.len()).filter(|window| *window == needle.as_bytes()).count()
}

fn uploads(bytes: &[u8]) -> usize {
    count(bytes, "a=t,")
}

/// Images the envelope frees, data included.
fn frees(bytes: &[u8]) -> usize {
    count(bytes, "d=I")
}

#[test]
fn reopening_an_unchanged_overlay_only_places_it() {
    let (bridge, _) = show(&retaining(), &[1]);
    let (bridge, opened) = show(&bridge, &[1, 2]);
    assert_eq!(uploads(&opened), 1);
    let (bridge, closed) = show(&bridge, &[1]);
    assert_eq!(frees(&closed), 0);
    assert_eq!(bridge.residency_count(), 2);
    let (bridge, reopened) = show(&bridge, &[1, 2]);
    assert_eq!(uploads(&reopened), 0);
    assert!(reopened.len() * 100 < opened.len(), "{} of {}", reopened.len(), opened.len());
    assert_eq!(bridge.residency_count(), 2);
}

#[test]
fn a_terminal_without_virtual_placements_frees_and_uploads_again() {
    let (bridge, _) = show(&KittyFrameBridge::new(), &[1]);
    let (bridge, closed) = show(&bridge, &[]);
    assert_eq!(frees(&closed), 1);
    let (_, reopened) = show(&bridge, &[1]);
    assert_eq!(uploads(&reopened), 1);
}

#[test]
fn kept_images_fit_what_live_ones_leave_of_the_quota_and_go_first() {
    let mut bridge = retaining();
    bridge.resource_budget.quota = 3 * IMAGE_BYTES;
    let (bridge, _) = show(&bridge, &[1, 2, 3]);
    // 2 and 3 close and are kept; 4 needs the room of the older one.
    let (bridge, _) = show(&bridge, &[1]);
    assert_eq!(bridge.residency_count(), 3);
    let (bridge, opened) = show(&bridge, &[1, 4]);
    assert_eq!((uploads(&opened), frees(&opened)), (1, 1));
    assert_eq!(bridge.residency_count(), 3);
    // Three live images leave kept ones nothing.
    let (bridge, full) = show(&bridge, &[1, 4, 5]);
    assert_eq!(frees(&full), 1);
    assert_eq!(bridge.residency_count(), 3);
}

#[test]
fn a_resize_or_erase_frees_kept_images() {
    let (bridge, _) = show(&retaining(), &[1, 2]);
    let (kept, _) = show(&bridge, &[1]);

    let mut resized = frame(&[1]);
    resized.geometry.resize_generation = 2;
    let (after, bytes) = show_plan(&kept, &resized, b"");
    assert_eq!(frees(&bytes), 1);
    assert_eq!(after.residency_count(), 1);

    // A virtual placement keeps the shown image through the erase, so it is freed too.
    let (after, bytes) = show_plan(&kept, &frame(&[]), b"\x1b[2J");
    assert_eq!(frees(&bytes), 2);
    assert_eq!(after.residency_count(), 0);
}

#[test]
fn lost_trust_a_new_route_or_session_and_exit_free_kept_images() {
    let (bridge, _) = show(&retaining(), &[1, 2]);
    let (kept, _) = show(&bridge, &[]);
    assert_eq!(kept.residency_count(), 2);
    for (session, route) in [(7, "kitty"), (7, "tmux"), (8, "kitty")] {
        let generation = ProbeGeneration::new(session, route).expect("generation");
        let (after, envelope) =
            kept.prepare_cleanup_for_generation(b"", usize::MAX, &generation).expect("cleanup");
        assert!(!after.has_state(), "{session} {route}");
        if route == "kitty" && session == 7 {
            // Exit and same-route shutdown write the deletes.
            assert_eq!(frees(envelope.as_bytes()), 2);
        }
    }
}

#[test]
fn a_picture_opening_on_top_places_nothing_under_it_again() {
    let (bridge, _) = show(&KittyFrameBridge::new(), &[1, 2]);
    let (_, opened) = show(&bridge, &[1, 2, 3]);
    assert_eq!(count(&opened, "a=p,"), 1);
}
