use super::*;
use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    ProbeGeneration, TransferRoute, TransferRouteEvidence,
};
use sytui_engine::{
    CrossPlaneClipChain, Engine, FramePipelineOptions, GraphicsFramePlacement, GraphicsFramePlan,
    GraphicsFrameResource, LayoutResult, LayoutViewport, NativeTextSource, PaintClip,
    PaintClipChain, PaintNode, PaintRect, PaintResourceRef, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness, RgbaSurface,
    RgbaSurfaceLimits,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    PropertyValue, TransactionId,
};

fn geometry() -> KittyFrameGeometry {
    KittyFrameGeometry {
        session_generation: 7,
        route_generation: String::from("kitty"),
        resize_generation: 1,
        columns: 10,
        rows: 5,
        cell_width: 8,
        cell_height: 16,
        window_width: 80,
        window_height: 80,
    }
}

fn proof() -> (TerminalTextGeometryCapabilities, KittyGraphicsCapabilities) {
    proof_for(7, "kitty")
}

fn proof_for(
    session: u64,
    route: &str,
) -> (TerminalTextGeometryCapabilities, KittyGraphicsCapabilities) {
    let mut text = TerminalTextGeometryCapabilities::new(session);
    text.observe_cell_dimensions(crate::CellDimensions::new(8, 16));
    text.observe_window_pixels(crate::WindowPixels::new(80, 80));
    assert_eq!(
        text.reconcile_with_size(crate::TerminalSize::new(10, 5)),
        crate::GeometryConfidence::Observed
    );
    let generation = ProbeGeneration::new(session, route).expect("generation");
    let evidence = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        session,
        1,
    );
    let graphics = KittyGraphicsCapabilities::complete_static_for_test(
        generation,
        TransferRouteEvidence::new(TransferRoute::Local, evidence),
    );
    (text, graphics)
}

fn interactive_proof() -> (TerminalTextGeometryCapabilities, KittyGraphicsCapabilities) {
    let (text, mut graphics) = proof();
    graphics.composition.interactive_placement = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        7,
        2,
    );
    (text, graphics)
}

#[test]
fn unsupported_proof_preserves_forced_cell_bytes() {
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (text, _) = proof();
    let (_, envelope) =
        KittyFrameBridge::new().prepare(b"cells", &plan, Some(&text), None).expect("cell fallback");
    assert_eq!(envelope.as_bytes(), b"cells");
}

#[test]
fn encoded_graphics_budget_is_checked_before_transfer_framing() {
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (text, graphics) = proof();
    let error = KittyFrameBridge::new()
        .prepare_with_graphics_budget(b"cells", &plan, Some(&text), Some(&graphics), 1024, 1)
        .expect_err("encoded budget");
    assert_eq!(error.kind(), KittyFramePlanErrorKind::LimitExceeded);
    assert!(error.message().contains("encoded graphics bytes"));
    assert!(error.message().contains("maximum 1"));
}

#[test]
fn upload_slots_release_after_each_serial_transfer() {
    let mut slots = KittyUploadSlots::default();
    slots.reserve().expect("first upload slot");
    assert!(slots.reserve().is_err());
    slots.release();
    slots.reserve().expect("released upload slot");
    slots.release();
    assert_eq!(slots.in_flight, 0);
}

fn bridge_plan(destination: ClipRect, visible_destination: Option<ClipRect>) -> KittyFramePlan {
    KittyFramePlan {
        geometry: geometry(),
        resources: vec![KittyFrameResource {
            id: 1,
            generation: 1,
            width: 1,
            height: 1,
            rgba: vec![255; 4],
        }],
        placements: vec![KittyFramePlacement {
            id: 1,
            resource_id: 1,
            resource_generation: 1,
            destination,
            visible_destination,
            crop: None,
            z_index: 0,
            source_order: 0,
            alpha: 255,
            text_layer: crate::PlacementTextLayer::BelowText,
        }],
    }
}

#[test]
fn bridge_reuses_resources_for_movement_and_retires_offscreen_placements() {
    let (text, graphics) = proof();
    let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"cells", &initial, Some(&text), Some(&graphics)).expect("initial frame");
    assert!(first.as_bytes().windows(4).any(|window| window == b"a=t,"));
    assert!(first.as_bytes().windows(4).any(|window| window == b"a=p,"));
    let placement = b"\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\\";
    assert!(first.as_bytes().windows(placement.len()).any(|window| window == placement));
    assert!(first.as_bytes().ends_with(b"cells"));
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("initial write");
    bridge = next;

    let moved = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
    let (next, movement) =
        bridge.prepare(b"", &moved, Some(&text), Some(&graphics)).expect("movement frame");
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=t,"));
    assert!(movement.as_bytes().windows(4).any(|window| window == b"a=p,"));
    assert_eq!(
            movement.as_bytes(),
            b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\\x1b7\x1b[1;2H\x1b_Ga=p,i=1,p=2,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
        );
    movement.write_to(&mut session, None).expect("movement write");
    bridge = next;

    let retired = bridge_plan(ClipRect::new(8, 0, 8, 16), None);
    let (next, cleanup) =
        bridge.prepare(b"", &retired, Some(&text), Some(&graphics)).expect("retirement frame");
    assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert_eq!(cleanup.as_bytes(), b"\x1b_Ga=d,i=1,p=2,d=i\x1b\\\x1b_Ga=d,i=1,d=I\x1b\\");
    cleanup.write_to(&mut session, None).expect("retirement write");
    bridge = next;
    assert_eq!(bridge.placement_count(), 0);
    assert_eq!(bridge.residency_count(), 0);
}

#[test]
fn bridge_uses_the_current_visible_origin_after_nested_negative_scroll() {
    let (text, graphics) = proof();
    let nested = bridge_plan(ClipRect::new(-24, -16, 32, 32), Some(ClipRect::new(0, 0, 8, 16)));
    let (_, frame) = KittyFrameBridge::new()
        .prepare(b"", &nested, Some(&text), Some(&graphics))
        .expect("negative nested placement");
    assert!(
        frame.as_bytes().ends_with(
            b"\x1b7\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
        )
    );
    assert!(!frame.as_bytes().windows(5).any(|window| window == b"-24"));
    assert!(!frame.as_bytes().windows(4).any(|window| window == b"-16"));
}

#[test]
fn fully_offscreen_plan_does_not_retain_or_transfer_resources() {
    let (text, graphics) = proof();
    let hidden = bridge_plan(ClipRect::new(8, 0, 8, 16), None);
    let (bridge, frame) = KittyFrameBridge::new()
        .prepare(b"cells", &hidden, Some(&text), Some(&graphics))
        .expect("offscreen frame");
    assert_eq!(frame.as_bytes(), b"cells");
    assert!(!frame.has_graphics());
    assert!(!bridge.has_state());
}

#[test]
fn near_visible_resource_is_warmed_without_a_stale_placement() {
    let (text, graphics) = proof();
    let near = bridge_plan(ClipRect::new(80, 0, 8, 16), None);
    let (mut bridge, frame) = KittyFrameBridge::new()
        .prepare(b"cells", &near, Some(&text), Some(&graphics))
        .expect("near-visible frame");
    assert_eq!(frame.as_bytes(), b"\x1b_Ga=t,f=32,t=d,s=1,v=1,i=1,m=0;/////w==\x1b\\cells");
    assert_eq!(bridge.resource_count(), 1);
    assert_eq!(bridge.residency_count(), 1);
    assert_eq!(bridge.placement_count(), 0);

    let visible = bridge_plan(ClipRect::new(72, 0, 8, 16), Some(ClipRect::new(72, 0, 8, 16)));
    let (_, frame) =
        bridge.prepare(b"", &visible, Some(&text), Some(&graphics)).expect("near-visible entry");
    assert_eq!(
        frame.as_bytes(),
        b"\x1b7\x1b[1;10H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
    );
}

#[test]
fn leaving_the_near_visible_set_retires_the_image_before_cells() {
    let (text, graphics) = proof();
    let near = bridge_plan(ClipRect::new(80, 0, 8, 16), None);
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"", &near, Some(&text), Some(&graphics))
        .expect("near-visible frame");
    let far = bridge_plan(ClipRect::new(96, 0, 8, 16), None);
    let (bridge, cleanup) = bridge
        .prepare(b"cells", &far, Some(&text), Some(&graphics))
        .expect("near-visible retirement");
    assert_eq!(cleanup.as_bytes(), b"\x1b_Ga=d,i=1,d=I\x1b\\cells");
    assert!(!bridge.has_state());
}

#[test]
fn recycled_application_placement_keeps_the_other_resident_resource() {
    let (text, graphics) = proof();
    let second_resource =
        KittyFrameResource { id: 2, generation: 1, width: 1, height: 1, rgba: vec![1, 2, 3, 4] };
    let mut initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    initial.resources.push(second_resource.clone());
    initial.placements.extend([
        KittyFramePlacement {
            id: 2,
            resource_id: 2,
            destination: ClipRect::new(80, 0, 8, 16),
            visible_destination: None,
            ..initial.placements[0]
        },
        KittyFramePlacement {
            id: 3,
            resource_id: 1,
            destination: ClipRect::new(80, 80, 8, 16),
            visible_destination: None,
            ..initial.placements[0]
        },
    ]);
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"", &initial, Some(&text), Some(&graphics))
        .expect("initial resident set");
    assert_eq!(initial.resources.len(), 2);
    assert_eq!(
        initial.resident_resource_keys(),
        [(1, 1), (2, 1)].into_iter().collect::<BTreeSet<_>>()
    );
    assert_eq!(bridge.residency_count(), 2);
    assert_eq!(bridge.resource_count(), 2);

    let mut recycled = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
    recycled.placements[0].resource_id = 2;
    recycled.resources.push(second_resource);
    recycled.placements.push(KittyFramePlacement {
        id: 3,
        resource_id: 1,
        destination: ClipRect::new(80, 80, 8, 16),
        visible_destination: None,
        ..recycled.placements[0]
    });
    let (mut bridge, frame) =
        bridge.prepare(b"", &recycled, Some(&text), Some(&graphics)).expect("recycled placement");
    assert!(frame.as_bytes().windows(15).any(|window| window == b"a=d,i=1,p=1,d=i"));
    assert!(frame.as_bytes().windows(11).any(|window| window == b"a=p,i=2,p=2"));
    assert_eq!(bridge.resource_count(), 2);
    assert_eq!(bridge.residency_count(), 2);
    assert_eq!(bridge.placement_count(), 1);
}

#[test]
fn stale_resize_plan_preserves_the_published_graphics_candidate() {
    let (text, graphics) = proof();
    let current = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (mut bridge, _) = KittyFrameBridge::new()
        .prepare(b"", &current, Some(&text), Some(&graphics))
        .expect("current frame");
    let mut stale = current;
    stale.geometry.resize_generation = 0;
    let (mut candidate, frame) = bridge
        .prepare(b"cells", &stale, Some(&text), Some(&graphics))
        .expect("stale frame is held");
    assert_eq!(frame.as_bytes(), b"cells");
    assert!(!frame.has_graphics());
    assert_eq!(candidate.placement_count(), bridge.placement_count());
    assert_eq!(candidate.residency_count(), bridge.residency_count());
}

#[test]
fn subcell_scroll_reissues_the_placement_for_a_changed_pixel_offset() {
    let (text, graphics) = proof();
    let initial = bridge_plan(ClipRect::new(0, 0, 7, 16), Some(ClipRect::new(0, 0, 7, 16)));
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"", &initial, Some(&text), Some(&graphics))
        .expect("initial subcell placement");
    let moved = bridge_plan(ClipRect::new(1, 0, 7, 16), Some(ClipRect::new(1, 0, 7, 16)));
    let (_, frame) =
        bridge.prepare(b"", &moved, Some(&text), Some(&graphics)).expect("subcell movement");
    assert_eq!(
        frame.as_bytes(),
        b"\x1b7\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,X=1,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
    );
}

#[test]
fn unsupported_interactive_evidence_recreates_with_absolute_positioning() {
    let (text, graphics) = proof();
    let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"", &initial, Some(&text), Some(&graphics)).expect("initial frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("initial write");
    bridge = next;

    let moved = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
    let (_, movement) =
        bridge.prepare(b"", &moved, Some(&text), Some(&graphics)).expect("movement frame");
    assert!(movement.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(movement.as_bytes().windows(6).any(|window| window == b"\x1b[1;2H"));
    assert!(movement.as_bytes().windows(5).any(|window| window == b"p=2,x"));
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=t,"));
}

#[test]
fn trusted_interactive_evidence_preserves_same_placement_id() {
    let (text, graphics) = interactive_proof();
    let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"", &initial, Some(&text), Some(&graphics)).expect("initial frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("initial write");
    bridge = next;

    let moved = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
    let (_, movement) =
        bridge.prepare(b"", &moved, Some(&text), Some(&graphics)).expect("movement frame");
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(movement.as_bytes().windows(5).any(|window| window == b"p=1,x"));
    assert!(!movement.as_bytes().windows(5).any(|window| window == b"p=2,x"));
}

#[test]
fn unchanged_frame_emits_no_cell_or_graphics_bytes() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (bridge, first) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&text), Some(&graphics))
        .expect("initial frame");
    assert!(!first.is_empty());

    let (mut candidate, repeat) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("unchanged frame");
    assert!(repeat.is_empty());
    assert!(!repeat.has_graphics());
    assert_eq!(candidate.resource_count(), 1);
    assert_eq!(candidate.residency_count(), 1);
    assert_eq!(candidate.placement_count(), 1);
}

#[test]
fn resize_invalidates_cells_without_retiring_graphics_state() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (mut bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&text), Some(&graphics))
        .expect("initial frame");
    bridge.invalidate_cell_cache();

    let mut resized = plan;
    resized.geometry.resize_generation = 2;
    let (mut candidate, frame) =
        bridge.prepare(b"cells", &resized, Some(&text), Some(&graphics)).expect("resized frame");
    assert_eq!(frame.as_bytes(), b"cells");
    assert_eq!(candidate.resource_count(), 1);
    assert_eq!(candidate.residency_count(), 1);
    assert_eq!(candidate.placement_count(), 1);
}

#[test]
fn interactive_movement_reuses_resource_and_updates_placement_in_place() {
    let (text, graphics) = interactive_proof();
    let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &initial, Some(&text), Some(&graphics))
        .expect("initial frame");

    let moved = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
    let (mut candidate, movement) =
        bridge.prepare(b"cells", &moved, Some(&text), Some(&graphics)).expect("movement frame");
    assert_eq!(
        movement.as_bytes(),
        b"\x1b7\x1b[1;2H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
    );
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=t,"));
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert_eq!(candidate.resource_count(), 1);
    assert_eq!(candidate.residency_count(), 1);
    assert_eq!(candidate.placement_count(), 1);
}

#[test]
fn cleanup_is_idempotent_after_the_first_successful_retirement() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&text), Some(&graphics))
        .expect("initial frame");
    let generation = ProbeGeneration::new(7, "kitty").expect("generation");
    let (mut clean, cleanup) =
        bridge.prepare_cleanup_for_generation(b"cells", usize::MAX, &generation).expect("cleanup");
    assert_eq!(cleanup.as_bytes(), b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\\x1b_Ga=d,i=1,d=I\x1b\\");
    assert_eq!(clean.resource_count(), 0);
    assert_eq!(clean.residency_count(), 0);
    assert_eq!(clean.placement_count(), 0);

    let (repeat, idle) = clean
        .prepare_cleanup_for_generation(b"cells", usize::MAX, &generation)
        .expect("idempotent cleanup");
    assert!(idle.is_empty());
    assert!(!repeat.has_state());
}

#[test]
fn fresh_visibility_recomputes_subcell_offset_even_when_footprint_is_unchanged() {
    let (text, graphics) = interactive_proof();
    let mut initial = bridge_plan(ClipRect::new(0, 0, 16, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"", &initial, Some(&text), Some(&graphics)).expect("initial frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("initial write");
    bridge = next;
    initial.placements[0].visible_destination = Some(ClipRect::new(1, 0, 7, 16));
    let (_, update) =
        bridge.prepare(b"", &initial, Some(&text), Some(&graphics)).expect("fresh visibility");
    assert!(!update.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(update.as_bytes().windows(3).any(|window| window == b"X=1"));
    assert!(update.as_bytes().windows(5).any(|window| window == b"p=1,x"));
}

#[test]
fn bridge_candidate_is_not_published_when_the_envelope_write_fails() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let bridge = KittyFrameBridge::new();
    let (candidate, envelope) =
        bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
    let mut io = crate::testing::FakeTerminalIo::default();
    io.fail_after_bytes(2, crate::TerminalIoError::Failed);
    let mut session =
        crate::TerminalSession::open_headless(io, crate::testing::FakeTerminalPlatform::default())
            .expect("session");
    assert!(envelope.write_to(&mut session, None).is_err());
    assert_eq!(bridge.residency_count(), 0);
    let (_, retry) = bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("retry frame");
    assert!(retry.as_bytes().windows(4).any(|window| window == b"a=t,"));
    let _ = candidate;
}

#[test]
fn failed_reflow_cleanup_retains_old_and_candidate_placement_ids() {
    let (text, graphics) = proof();
    let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"", &initial, Some(&text), Some(&graphics)).expect("initial frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("initial write");
    bridge = next;

    let moved = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
    let (candidate, _) =
        bridge.prepare(b"", &moved, Some(&text), Some(&graphics)).expect("movement frame");
    let generation = ProbeGeneration::new(7, "kitty").expect("generation");
    let (_, cleanup) = bridge
        .prepare_cleanup_after_failure(&candidate, b"cells", usize::MAX, &generation)
        .expect("failure cleanup");
    let bytes = cleanup.as_bytes();
    assert!(bytes.windows(6).any(|window| window == b"p=1,d="));
    assert!(bytes.windows(6).any(|window| window == b"p=2,d="));
    let first_delete = bytes
        .windows(6)
        .position(|window| window == b"p=1,d=")
        .unwrap_or_else(|| panic!("old placement delete"));
    let second_delete = bytes
        .windows(6)
        .position(|window| window == b"p=2,d=")
        .unwrap_or_else(|| panic!("candidate placement delete"));
    let image_free = bytes
        .windows(3)
        .position(|window| window == b"d=I")
        .unwrap_or_else(|| panic!("image free"));
    assert!(first_delete < second_delete && second_delete < image_free);
    assert!(bytes.ends_with(b"cells"));
}

#[test]
fn capability_loss_emits_cleanup_without_publishing_until_delete_succeeds() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("initial frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("initial write");
    bridge = next;
    assert_eq!(bridge.residency_count(), 1);

    let generation = ProbeGeneration::new(7, "kitty").expect("generation");
    let (clean, cleanup) = bridge
        .prepare_cleanup_for_generation(b"cells", usize::MAX, &generation)
        .expect("capability downgrade cleanup");
    assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert_eq!(bridge.residency_count(), 1);
    assert_eq!(clean.residency_count(), 0);
    cleanup.write_to(&mut session, None).expect("cleanup write");
}

#[test]
fn missing_kitty_proof_keeps_cell_fallback_free_of_unproven_deletes() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let bridge = KittyFrameBridge::new();
    let (bridge, first) = bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("write");

    let (_, fallback) = bridge.prepare(b"cells", &plan, Some(&text), None).expect("cell fallback");
    assert_eq!(fallback.as_bytes(), b"cells");
    assert!(bridge.has_state());
}

#[test]
fn route_change_never_sends_cleanup_to_the_replacement_endpoint() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("write");
    bridge = next;
    let candidate = bridge
        .prepare_cleanup_after_failure(
            &bridge,
            b"cells",
            usize::MAX,
            &ProbeGeneration::new(7, "other-route").expect("generation"),
        )
        .expect("route cleanup");
    assert_eq!(candidate.1.as_bytes(), b"cells");
    assert!(!candidate.1.as_bytes().windows(4).any(|window| window == b"a=d,"));
}

#[test]
fn failed_new_route_frame_cleans_current_route_candidate_ids() {
    let (text, graphics) = proof();
    let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let bridge = KittyFrameBridge::new();
    let (bridge, first) =
        bridge.prepare(b"", &initial, Some(&text), Some(&graphics)).expect("frame");
    assert_eq!(bridge.generation.as_ref().map(|generation| generation.1.as_str()), Some("kitty"));
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("write");
    let mut changed = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    changed.geometry.session_generation = 8;
    changed.geometry.route_generation = String::from("other-route");
    changed.placements[0].id = 2;
    changed.placements.push(KittyFramePlacement {
        id: 3,
        source_order: 1,
        ..changed.placements[0]
    });
    let (next_text, mut next_graphics) = proof_for(8, "other-route");
    next_graphics.composition.static_composition = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        8,
        2,
    );
    let (candidate, _) = bridge
        .prepare(b"", &changed, Some(&next_text), Some(&next_graphics))
        .expect("new route frame");
    assert_eq!(
        candidate.generation.as_ref().map(|generation| generation.1.as_str()),
        Some("other-route")
    );
    assert_eq!(candidate.placement_tokens.keys().copied().collect::<Vec<_>>(), vec![2, 3]);
    let cleanup = bridge
        .prepare_cleanup_after_failure(
            &candidate,
            b"cells",
            usize::MAX,
            &ProbeGeneration::new(8, "other-route").expect("generation"),
        )
        .expect("candidate cleanup")
        .1;
    assert!(cleanup.as_bytes().windows(5).any(|window| window == b"p=2,d"));
}

#[test]
fn same_route_resize_cleanup_precedes_cells_before_namespace_reuse() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let bridge = KittyFrameBridge::new();
    let (bridge, first) = bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("write");
    let resized = ProbeGeneration::new(8, "kitty").expect("generation");
    let (candidate, cleanup) = bridge
        .prepare_cleanup_for_generation(b"cells", usize::MAX, &resized)
        .expect("same route cleanup");
    assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(cleanup.as_bytes().ends_with(b"cells"));
    assert!(!candidate.has_state());
}

#[test]
fn same_route_generation_reset_cleans_old_namespace_before_new_frame() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let bridge = KittyFrameBridge::new();
    let (bridge, first) = bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("write");
    let mut next_plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    next_plan.geometry.session_generation = 8;
    let (next_text, next_graphics) = proof_for(8, "kitty");
    next_plan.geometry.cell_width = 8;
    next_plan.geometry.cell_height = 16;
    next_plan.geometry.window_width = 80;
    next_plan.geometry.window_height = 80;
    let (_, frame) = bridge
        .prepare(b"cells", &next_plan, Some(&next_text), Some(&next_graphics))
        .expect("reset frame");
    let bytes = frame.as_bytes();
    let delete = bytes
        .windows(4)
        .position(|window| window == b"a=d,")
        .unwrap_or_else(|| panic!("old cleanup"));
    let transfer = bytes
        .windows(4)
        .position(|window| window == b"a=t,")
        .unwrap_or_else(|| panic!("new transfer"));
    assert!(delete < transfer);
    assert!(bytes.ends_with(b"cells"));
}

#[test]
fn older_same_route_generation_cannot_repopulate_graphics_state() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let bridge = KittyFrameBridge::new();
    let (bridge, first) = bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("write");
    let mut stale = plan;
    stale.geometry.session_generation = 6;
    let (mut candidate, fallback) =
        bridge.prepare(b"cells", &stale, Some(&text), Some(&graphics)).expect("stale fallback");
    assert_eq!(fallback.as_bytes(), b"cells");
    assert_eq!(candidate.placement_count(), 1);
}

#[test]
fn oversized_scene_is_rejected_before_bridge_state_admission() {
    let (text, graphics) = proof();
    let mut plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let template = plan.placements[0];
    for id in 2..=u64::try_from(crate::MAX_TERMINAL_PLACEMENTS).unwrap_or(u64::MAX) + 1 {
        plan.placements.push(KittyFramePlacement { id, source_order: id, ..template });
    }
    let bridge = KittyFrameBridge::new();
    let error =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect_err("placement bound");
    assert_eq!(error.kind(), KittyFramePlanErrorKind::LimitExceeded);
    assert_eq!(bridge.resource_count(), 0);
}

#[test]
fn route_change_abandons_old_ids_without_sending_them_to_the_new_route() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("initial frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("initial write");
    bridge = next;

    let mut changed = plan;
    changed.geometry.route_generation = String::from("replacement");
    let (candidate, abandoned) =
        bridge.prepare(b"cells", &changed, None, None).expect("route replacement");
    assert!(!abandoned.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert_eq!(bridge.residency_count(), 1);
    assert_eq!(candidate.residency_count(), 0);
}

#[test]
fn output_budget_rejects_before_candidate_admission() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let bridge = KittyFrameBridge::new();
    let error = bridge
        .prepare_with_budget(b"cells", &plan, Some(&text), Some(&graphics), 32)
        .expect_err("output budget");
    assert_eq!(error.kind(), KittyFramePlanErrorKind::LimitExceeded);
    assert_eq!(bridge.residency_count(), 0);
}

#[test]
fn same_generation_resource_metadata_and_bytes_cannot_change_in_place() {
    let (text, graphics) = proof();
    let original = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, _) =
        bridge.prepare(b"", &original, Some(&text), Some(&graphics)).expect("initial frame");
    bridge = next;
    let mut changed = original;
    changed.resources[0].width = 2;
    changed.resources[0].height = 2;
    changed.resources[0].rgba = vec![1; 16];
    let error = bridge
        .prepare(b"", &changed, Some(&text), Some(&graphics))
        .expect_err("same-generation mutation");
    assert_eq!(error.kind(), KittyFramePlanErrorKind::StaleGeneration);
}

#[test]
fn newer_resource_generation_frees_the_old_terminal_image_before_replacement() {
    let (text, graphics) = proof();
    let original = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"", &original, Some(&text), Some(&graphics)).expect("initial frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("initial write");
    bridge = next;

    let mut replacement = original;
    replacement.resources[0].generation = 2;
    replacement.placements[0].resource_generation = 2;
    replacement.resources[0].rgba = vec![1; 4];
    let (_, envelope) =
        bridge.prepare(b"", &replacement, Some(&text), Some(&graphics)).expect("replacement frame");
    assert!(envelope.as_bytes().windows(3).any(|window| window == b"d=I"));
    assert!(envelope.as_bytes().windows(4).any(|window| window == b"a=t,"));
}

const LOCAL_COLUMNS: u16 = 16;
const LOCAL_ROWS: u32 = 2;
const LOCAL_ROOT: u64 = 1;
const LOCAL_NATIVE: u64 = 2;
const LOCAL_RASTER: u64 = 3;
const LOCAL_NEIGHBOR: u64 = 4;

fn local_handle(node: u64) -> sytui_protocol::HostHandle {
    sytui_protocol::HostHandle::new(
        sytui_protocol::SessionId::new(1).expect("session"),
        sytui_protocol::NodeId::new(node).expect("node"),
        sytui_protocol::NodeGeneration::new(1).expect("generation"),
    )
}

fn local_text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("bounded text")
}

fn local_style(handle: HostHandle, name: &str, value: &str) -> Mutation {
    Mutation::SetStyle {
        handle,
        name: local_text(name),
        value: sytui_protocol::PropertyValue::Text(local_text(value)),
    }
}

fn local_style_int(handle: HostHandle, name: &str, value: i64) -> Mutation {
    Mutation::SetStyle { handle, name: local_text(name), value: PropertyValue::Integer(value) }
}

fn local_property(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetProperty { handle, name: local_text(name), value }
}

fn local_batch(transaction: u64, mut operations: Vec<Mutation>) -> MutationBatch {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("mutation batch")
}

fn local_scene() -> MutationBatch {
    local_batch(
        1,
        vec![
            Mutation::CreateRoot { handle: local_handle(LOCAL_ROOT) },
            Mutation::CreateView {
                handle: local_handle(LOCAL_NATIVE),
                parent: local_handle(LOCAL_ROOT),
            },
            Mutation::CreateView {
                handle: local_handle(LOCAL_RASTER),
                parent: local_handle(LOCAL_ROOT),
            },
            Mutation::CreateView {
                handle: local_handle(LOCAL_NEIGHBOR),
                parent: local_handle(LOCAL_ROOT),
            },
            local_property(
                local_handle(LOCAL_NATIVE),
                "text",
                PropertyValue::Text(local_text("NAT")),
            ),
            local_property(
                local_handle(LOCAL_NEIGHBOR),
                "text",
                PropertyValue::Text(local_text("NEIGH")),
            ),
            local_style(local_handle(LOCAL_ROOT), "direction", "row"),
            local_style_int(local_handle(LOCAL_ROOT), "width", 16),
            local_style_int(local_handle(LOCAL_ROOT), "height", 2),
            local_style_int(local_handle(LOCAL_ROOT), "gap", 1),
            local_style_int(local_handle(LOCAL_NATIVE), "width", 4),
            local_style_int(local_handle(LOCAL_NATIVE), "height", 1),
            local_style(local_handle(LOCAL_NATIVE), "background", "default"),
            local_style_int(local_handle(LOCAL_RASTER), "width", 5),
            local_style_int(local_handle(LOCAL_RASTER), "height", 2),
            local_style(local_handle(LOCAL_RASTER), "background", "default"),
            local_style_int(local_handle(LOCAL_NEIGHBOR), "width", 5),
            local_style_int(local_handle(LOCAL_NEIGHBOR), "height", 1),
            local_style(local_handle(LOCAL_NEIGHBOR), "background", "default"),
        ],
    )
}

fn local_update(transaction: u64, node: u64, background: &str) -> MutationBatch {
    local_batch(transaction, vec![local_style(local_handle(node), "background", background)])
}

fn local_native_update() -> MutationBatch {
    local_batch(
        2,
        vec![
            local_style(local_handle(LOCAL_NATIVE), "background", "blue"),
            local_property(local_handle(LOCAL_NATIVE), "inputFocused", PropertyValue::Bool(true)),
            local_property(local_handle(LOCAL_NATIVE), "inputCursor", PropertyValue::Integer(1)),
        ],
    )
}

fn local_generation() -> PixelGeometryGeneration {
    PixelGeometryGeneration::new(7, "kitty", 1).expect("geometry generation")
}

fn local_witness(layout: &LayoutResult) -> PixelGeometryWitness {
    let generation = local_generation();
    let cell = PixelGeometryEvidence::observed(
        PixelDimensions::try_new(2, 2).expect("cell dimensions"),
        generation.clone(),
    );
    let window = PixelGeometryEvidence::observed(
        PixelDimensions::try_new(
            layout.viewport.columns.saturating_mul(2),
            layout.viewport.rows.saturating_mul(2),
        )
        .expect("window dimensions"),
        generation.clone(),
    );
    PixelGeometryWitness::try_new(layout.viewport, generation, cell, window)
        .expect("geometry witness")
}

fn local_paint(
    bounds: PaintRect,
    radius: u32,
    resource: PaintResourceRef,
) -> sytui_engine::PaintIR {
    let clip = PaintClipChain::from_clip(PaintClip::rounded_rect(bounds, radius))
        .expect("rounded paint clip");
    let text = PaintNode::native_text_with_source(
        resource,
        bounds,
        NativeTextSource::new("raster control").expect("text source"),
    );
    sytui_engine::PaintIR::from_nodes(vec![PaintNode::opacity_group(
        bounds,
        128,
        vec![PaintNode::clip_chain(clip, vec![text])],
    )])
    .expect("paint IR")
}

fn local_surface(
    bounds: PaintRect,
    radius: u32,
    pixel: [u8; 4],
) -> (RgbaSurface, sytui_engine::CrossPlaneClipVisibility) {
    let clip = PaintClipChain::from_clip(PaintClip::rounded_rect(bounds, radius))
        .expect("rounded surface clip");
    let chain = CrossPlaneClipChain::from_paint_chain(clip).expect("cross-plane clip");
    let visibility = chain.resolve_with_mask(bounds).expect("rounded visibility");
    let mut surface =
        RgbaSurface::from_cross_plane_clip_visibility(&visibility, RgbaSurfaceLimits::default())
            .expect("surface allocation")
            .expect("visible surface");
    surface.fill(pixel);
    if let Some(mask) = visibility.mask().cloned() {
        mask.apply_to(&mut surface).expect("rounded mask");
    }
    (surface, visibility)
}

fn local_plan(
    pixels: &PixelGeometry,
    revision: u64,
    bounds: PaintRect,
    paint: sytui_engine::PaintIR,
    image: PaintResourceRef,
    surface: &RgbaSurface,
    damage: &[PaintRect],
) -> GraphicsFramePlan {
    let mut plan = GraphicsFramePlan::for_geometry_with_paint(pixels, paint)
        .expect("graphics plan paint")
        .with_revision(revision);
    plan.push_resource(GraphicsFrameResource::from_surface(image, surface).expect("resource"))
        .expect("resource admission");
    let window = ClipRect::new(
        0,
        0,
        pixels.identity().window_pixels().width(),
        pixels.identity().window_pixels().height(),
    );
    let visible = as_clip(bounds)
        .intersect(window)
        .map(|rect| PaintRect::new(rect.x, rect.y, rect.width, rect.height));
    plan.push_placement(
        GraphicsFramePlacement::new(7, image, bounds).with_visible_destination(visible),
    )
    .expect("placement admission");
    plan.set_damage(damage.iter().copied()).expect("damage admission");
    plan.validate().expect("graphics plan validation");
    plan
}

fn as_clip(rect: PaintRect) -> ClipRect {
    ClipRect::new(rect.x, rect.y, rect.width, rect.height)
}

fn local_kitty_plan(plan: &GraphicsFramePlan) -> KittyFramePlan {
    let identity = plan.geometry().expect("geometry identity");
    let resources = plan
        .resources()
        .iter()
        .map(|resource| KittyFrameResource {
            id: resource.resource().get(),
            generation: resource.resource().generation(),
            width: resource.width(),
            height: resource.height(),
            rgba: resource.rgba().to_vec(),
        })
        .collect();
    let placements = plan
        .placements()
        .iter()
        .map(|placement| KittyFramePlacement {
            id: placement.id(),
            resource_id: placement.resource().get(),
            resource_generation: placement.resource().generation(),
            destination: as_clip(placement.destination()),
            visible_destination: placement.visible_destination().map(as_clip),
            crop: placement
                .crop()
                .map(|crop| crate::CropRect::new(crop.x, crop.y, crop.width, crop.height)),
            z_index: placement.z_index(),
            source_order: placement.source_order() as u64,
            alpha: u8::MAX,
            text_layer: crate::PlacementTextLayer::BelowText,
        })
        .collect();
    KittyFramePlan { geometry: local_kitty_geometry(identity), resources, placements }
}

fn local_kitty_geometry(identity: &sytui_engine::PixelGeometryIdentity) -> KittyFrameGeometry {
    KittyFrameGeometry {
        session_generation: identity.generation().session(),
        route_generation: identity.generation().route().to_owned(),
        resize_generation: identity.generation().resize(),
        columns: u16::try_from(identity.viewport().columns).expect("bounded columns"),
        rows: u16::try_from(identity.viewport().rows).expect("bounded rows"),
        cell_width: identity.cell_dimensions().width(),
        cell_height: identity.cell_dimensions().height(),
        window_width: identity.window_pixels().width(),
        window_height: identity.window_pixels().height(),
    }
}

fn local_proof(
    geometry: &KittyFrameGeometry,
) -> (TerminalTextGeometryCapabilities, KittyGraphicsCapabilities) {
    let generation =
        ProbeGeneration::new(geometry.session_generation, geometry.route_generation.clone())
            .expect("terminal generation");
    let mut text = TerminalTextGeometryCapabilities::new(geometry.session_generation);
    text.observe_cell_dimensions(crate::CellDimensions::new(
        geometry.cell_width,
        geometry.cell_height,
    ));
    text.observe_window_pixels(crate::WindowPixels::new(
        geometry.window_width,
        geometry.window_height,
    ));
    assert_eq!(
        text.reconcile_with_size(crate::TerminalSize::new(geometry.columns, geometry.rows)),
        crate::GeometryConfidence::Observed
    );
    let evidence = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        geometry.session_generation,
        1,
    );
    let graphics = KittyGraphicsCapabilities::complete_static_for_test(
        generation,
        TransferRouteEvidence::new(TransferRoute::Local, evidence),
    );
    (text, graphics)
}

fn local_apc_frames(bytes: &[u8]) -> (Vec<u8>, Vec<&[u8]>) {
    let mut cells = Vec::new();
    let mut frames = Vec::new();
    let mut offset = 0;
    while offset < bytes.len() {
        let remaining = &bytes[offset..];
        if remaining.starts_with(b"\x1b_G") {
            let end = remaining[3..]
                .windows(2)
                .position(|window| window == b"\x1b\\")
                .map(|end| end + 5)
                .expect("APC terminator");
            frames.push(&remaining[..end]);
            offset += end;
            continue;
        }
        if remaining.starts_with(KITTY_CURSOR_SAVE) || remaining.starts_with(KITTY_CURSOR_RESTORE) {
            offset += 2;
            continue;
        }
        if remaining.starts_with(b"\x1b[?2026h") || remaining.starts_with(b"\x1b[?2026l") {
            cells.extend_from_slice(&remaining[..8]);
            offset += 8;
            continue;
        }
        if remaining.starts_with(b"\x1b[") {
            let end = remaining[2..]
                .iter()
                .position(|byte| (0x40..=0x7e).contains(byte))
                .map(|offset| offset + 2)
                .expect("CSI terminator");
            let sequence = &remaining[..=end];
            if remaining[end] == b'H' && remaining[end + 1..].starts_with(b"\x1b_G") {
                offset += sequence.len();
                continue;
            }
            cells.extend_from_slice(sequence);
            offset += sequence.len();
            continue;
        }
        cells.push(remaining[0]);
        offset += 1;
    }
    (cells, frames)
}

#[test]
#[expect(
    clippy::too_many_lines,
    reason = "This one contract test traces the complete retained-to-Kitty pipeline."
)]
fn retained_hover_focus_and_raster_damage_cross_the_production_boundaries() {
    let viewport = LayoutViewport { columns: u32::from(LOCAL_COLUMNS), rows: LOCAL_ROWS };
    let mut native = Engine::new();
    native.apply_batch(&local_scene()).expect("native scene");
    let native_layout = native.layout(viewport).expect("native layout");
    let native_baseline = native
        .commit_frame_with_graphics_plan(
            FramePipelineOptions::new(LOCAL_COLUMNS),
            GraphicsFramePlan::empty().with_revision(native.revision()),
        )
        .expect("native baseline");
    assert!(native_baseline.graphics().is_empty());
    native.apply_batch(&local_native_update()).expect("native hover");
    let native_revision = native.revision();
    assert_eq!(
        native.dirty(local_handle(LOCAL_NATIVE)).expect("native dirty").paint_revision(),
        native_revision
    );
    assert_eq!(
        native.dirty(local_handle(LOCAL_NEIGHBOR)).expect("neighbor dirty").paint_revision(),
        1
    );
    native.layout(viewport).expect("native hover layout");
    let native_frame = native
        .commit_frame_with_graphics_plan(
            FramePipelineOptions::new(LOCAL_COLUMNS),
            GraphicsFramePlan::empty().with_revision(native.revision()),
        )
        .expect("native hover frame");
    assert_eq!(native_frame.revision(), native_revision);
    assert!(native_frame.graphics().is_empty());
    assert_eq!(
        native_frame.composite().cursor().map(|cursor| (cursor.column(), cursor.row())),
        Some((1, 0))
    );
    assert!(!native_frame.diff().is_noop());
    assert!(native_frame.diff().operations().iter().all(|operation| match operation {
        sytui_engine::DiffOperation::ReplaceSpan(replacement) => {
            replacement.column < 4
                && replacement.new.as_ref().map_or(replacement.old_width, |span| span.width)
                    <= 4 - replacement.column
        }
        sytui_engine::DiffOperation::ReplaceStyle(replacement) => {
            replacement.column < 4 && replacement.width <= 4 - replacement.column
        }
        sytui_engine::DiffOperation::Resize { .. } => false,
    }));
    assert_eq!(native_frame.screen().text_at(0, 0), Some("N"));
    assert_eq!(native_frame.screen().text_at(0, 11), Some("N"));
    assert!(!native_frame.ansi().bytes().windows(3).any(|window| window == b"\x1b_G"));
    let native_pixels = PixelGeometry::from_observed(
        &native_layout,
        Some(&local_witness(&native_layout)),
        &local_generation(),
    )
    .expect("native pixel projection")
    .expect("native observed geometry");
    let native_plan = KittyFramePlan {
        geometry: local_kitty_geometry(&native_pixels.identity()),
        resources: Vec::new(),
        placements: Vec::new(),
    };
    let (text_proof, graphics_proof) = local_proof(&native_plan.geometry);
    let (_, native_envelope) = KittyFrameBridge::new()
        .prepare(
            native_frame.ansi().bytes(),
            &native_plan,
            Some(&text_proof),
            Some(&graphics_proof),
        )
        .expect("native envelope");
    assert_eq!(native_envelope.as_bytes(), native_frame.ansi().bytes());
    let (native_prefix, native_frames) = local_apc_frames(native_envelope.as_bytes());
    assert_eq!(native_prefix, native_frame.ansi().bytes());
    assert!(native_frames.is_empty());

    let mut raster = Engine::new();
    raster.apply_batch(&local_scene()).expect("raster scene");
    let raster_layout = raster.layout(viewport).expect("raster layout");
    let pixels = PixelGeometry::from_observed(
        &raster_layout,
        Some(&local_witness(&raster_layout)),
        &local_generation(),
    )
    .expect("pixel projection")
    .expect("observed pixel geometry");
    let raster_placement = raster_layout
        .placements
        .iter()
        .find(|placement| placement.id == LOCAL_RASTER)
        .copied()
        .expect("raster placement");
    let raster_pixels = pixels
        .placements()
        .iter()
        .find(|placement| placement.id() == LOCAL_RASTER)
        .expect("raster pixels");
    let neighbor_pixels = pixels
        .placements()
        .iter()
        .find(|placement| placement.id() == LOCAL_NEIGHBOR)
        .expect("neighbor pixels");
    let old_device = raster_pixels.rect().device();
    let old_bounds =
        PaintRect::new(old_device.x(), old_device.y(), old_device.width(), old_device.height());
    let new_bounds =
        PaintRect::new(old_bounds.x - 2, old_bounds.y, old_bounds.width + 4, old_bounds.height + 2);
    assert_eq!(old_bounds, PaintRect::new(10, 0, 10, 4));
    assert_eq!(new_bounds, PaintRect::new(8, 0, 14, 6));
    assert_eq!(raster_placement.rect.x, 5);
    assert_eq!(neighbor_pixels.rect().device().x(), 22);
    assert_eq!(new_bounds.x + i32::try_from(new_bounds.width).expect("effect width"), 22);

    let image_old = PaintResourceRef::image(91, 1).expect("old image");
    let image_new = PaintResourceRef::image(91, 2).expect("new image");
    let (old_surface, old_visibility) = local_surface(old_bounds, 2, [20, 30, 40, 255]);
    let (new_surface, new_visibility) = local_surface(new_bounds, 3, [50, 60, 70, 255]);
    assert!(old_visibility.requires_mask());
    assert!(new_visibility.requires_mask());
    assert_eq!(old_visibility.visible_bounds(), Some(old_bounds));
    assert_eq!(new_visibility.visible_bounds(), Some(new_bounds));
    assert_eq!(old_surface.pixel(0, 0), Some([0, 0, 0, 0]));
    assert_eq!(new_surface.pixel(0, 0), Some([0, 0, 0, 0]));
    assert_ne!(old_surface.data(), new_surface.data());
    let damage =
        sytui_engine::damage_regions(Some(old_bounds), Some(new_bounds)).expect("raster damage");
    assert_eq!(damage.previous(), Some(old_bounds));
    assert_eq!(damage.current(), Some(new_bounds));
    assert_eq!(damage.regions(), &[old_bounds, new_bounds]);
    assert_eq!(damage.bounds(), Some(new_bounds));

    let old_plan = local_plan(
        &pixels,
        raster.revision(),
        old_bounds,
        local_paint(old_bounds, 2, PaintResourceRef::native_text(92, 1).expect("old text")),
        image_old,
        &old_surface,
        &[old_bounds],
    );
    let new_plan = local_plan(
        &pixels,
        raster.revision().saturating_add(1),
        new_bounds,
        local_paint(new_bounds, 3, PaintResourceRef::native_text(92, 2).expect("new text")),
        image_new,
        &new_surface,
        damage.regions(),
    );
    assert_eq!(old_plan.damage(), &[old_bounds]);
    assert_eq!(new_plan.damage(), &[old_bounds, new_bounds]);
    assert_eq!(old_plan.resources()[0].rgba(), old_surface.data());
    assert_eq!(new_plan.resources()[0].rgba(), new_surface.data());
    assert_eq!(old_plan.promotion().expect("old promotion").promotions()[0].bounds(), old_bounds);
    assert_eq!(new_plan.promotion().expect("new promotion").promotions()[0].bounds(), new_bounds);

    let mut raster_output = raster
        .commit_frame_with_graphics_plan(FramePipelineOptions::new(LOCAL_COLUMNS), old_plan)
        .expect("raster baseline frame");
    assert!(raster_output.graphics().placements()[0].is_visible());
    let old_kitty = local_kitty_plan(raster_output.graphics());
    let (text_proof, graphics_proof) = local_proof(&old_kitty.geometry);
    let (bridge, initial_envelope) = KittyFrameBridge::new()
        .prepare(raster_output.ansi().bytes(), &old_kitty, Some(&text_proof), Some(&graphics_proof))
        .expect("initial raster envelope");
    let (initial_prefix, initial_frames) = local_apc_frames(initial_envelope.as_bytes());
    assert_eq!(initial_prefix, raster_output.ansi().bytes());
    assert_eq!(initial_frames.len(), 2);
    let initial_payload =
        KittyTransferPayload::rgba(old_surface.width(), old_surface.height(), old_surface.data())
            .expect("initial payload");
    let initial_transfer = KittyTransferFrame::new(
        &initial_payload,
        TransferLimits::default_for(crate::TransferMedia::Chunked),
    )
    .expect("initial transfer")
    .with_image_id(crate::KittyImageId::new(1).expect("initial image"))
    .expect("initial image id");
    assert_eq!(initial_frames[0], initial_transfer.as_bytes());
    assert_eq!(initial_frames[1], b"\x1b_Ga=p,i=1,p=1,x=0,y=0,w=10,h=4,c=5,r=2,C=1,z=-1\x1b\\");

    raster.apply_batch(&local_update(2, LOCAL_RASTER, "blue")).expect("raster hover");
    let raster_revision = raster.revision();
    assert_eq!(
        raster.dirty(local_handle(LOCAL_RASTER)).expect("raster dirty").paint_revision(),
        raster_revision
    );
    assert_eq!(
        raster.dirty(local_handle(LOCAL_NEIGHBOR)).expect("neighbor dirty").paint_revision(),
        1
    );
    raster.layout(viewport).expect("raster hover layout");
    raster_output = raster
        .commit_frame_with_graphics_plan(FramePipelineOptions::new(LOCAL_COLUMNS), new_plan.clone())
        .expect("raster hover frame");
    assert!(
        raster_output
            .diff()
            .operations()
            .iter()
            .any(|operation| { matches!(operation, sytui_engine::DiffOperation::ReplaceStyle(_)) })
    );
    assert!(!raster_output.ansi().bytes().is_empty());
    let new_kitty = local_kitty_plan(raster_output.graphics());
    let (next_bridge, hover_envelope) = bridge
        .prepare(raster_output.ansi().bytes(), &new_kitty, Some(&text_proof), Some(&graphics_proof))
        .expect("hover raster envelope");
    let (hover_prefix, hover_frames) = local_apc_frames(hover_envelope.as_bytes());
    assert_eq!(hover_prefix, raster_output.ansi().bytes());
    assert_eq!(hover_frames.len(), 4);
    assert!(hover_frames[0].windows(4).any(|window| window == b"a=d,"));
    assert!(hover_frames[1].windows(4).any(|window| window == b"a=d,"));
    assert!(hover_frames[2].windows(4).any(|window| window == b"a=t,"));
    assert!(hover_frames[3].windows(4).any(|window| window == b"a=p,"));
    assert!(hover_frames.iter().all(|frame| frame.windows(3).any(|window| window == b"\x1b_G")));
    let hover_payload =
        KittyTransferPayload::rgba(new_surface.width(), new_surface.height(), new_surface.data())
            .expect("hover payload");
    let hover_transfer = KittyTransferFrame::new(
        &hover_payload,
        TransferLimits::default_for(crate::TransferMedia::Chunked),
    )
    .expect("hover transfer")
    .with_image_id(crate::KittyImageId::new(2).expect("hover image"))
    .expect("hover image id");
    assert_eq!(hover_frames[2], hover_transfer.as_bytes());
    assert_eq!(hover_frames[3], b"\x1b_Ga=p,i=2,p=2,x=0,y=0,w=14,h=4,c=7,r=2,C=1,z=-1\x1b\\");
    let (_, repeat_envelope) = next_bridge
        .prepare(&[], &new_kitty, Some(&text_proof), Some(&graphics_proof))
        .expect("unchanged hover envelope");
    assert!(repeat_envelope.as_bytes().is_empty());
    assert!(next_bridge.has_state());
    assert_eq!(new_bounds.x + i32::try_from(new_bounds.width).expect("effect width"), 22);

    let mut repeat_raster = Engine::new();
    repeat_raster.apply_batch(&local_scene()).expect("repeat raster scene");
    let repeat_layout = repeat_raster.layout(viewport).expect("repeat raster layout");
    let repeat_pixels = PixelGeometry::from_observed(
        &repeat_layout,
        Some(&local_witness(&repeat_layout)),
        &local_generation(),
    )
    .expect("repeat projection")
    .expect("repeat observed geometry");
    let repeat_old = local_plan(
        &repeat_pixels,
        repeat_raster.revision(),
        old_bounds,
        local_paint(old_bounds, 2, PaintResourceRef::native_text(92, 1).expect("repeat text")),
        image_old,
        &old_surface,
        &[old_bounds],
    );
    let repeat_baseline = repeat_raster
        .commit_frame_with_graphics_plan(FramePipelineOptions::new(LOCAL_COLUMNS), repeat_old)
        .expect("repeat baseline frame");
    let repeat_kitty_baseline = local_kitty_plan(repeat_baseline.graphics());
    let (repeat_bridge, _) = KittyFrameBridge::new()
        .prepare(
            repeat_baseline.ansi().bytes(),
            &repeat_kitty_baseline,
            Some(&text_proof),
            Some(&graphics_proof),
        )
        .expect("repeat baseline envelope");
    repeat_raster.apply_batch(&local_update(2, LOCAL_RASTER, "blue")).expect("repeat hover");
    repeat_raster.layout(viewport).expect("repeat hover layout");
    let repeat_output = repeat_raster
        .commit_frame_with_graphics_plan(FramePipelineOptions::new(LOCAL_COLUMNS), new_plan)
        .expect("repeat hover frame");
    let repeat_kitty = local_kitty_plan(repeat_output.graphics());
    let (_, repeat_envelope) = repeat_bridge
        .prepare(
            repeat_output.ansi().bytes(),
            &repeat_kitty,
            Some(&text_proof),
            Some(&graphics_proof),
        )
        .expect("repeat hover envelope");
    assert_eq!(hover_envelope.as_bytes(), repeat_envelope.as_bytes());
}
