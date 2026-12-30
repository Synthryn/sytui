use super::*;

#[test]
fn bridge_reuses_resources_for_movement_and_retires_offscreen_placements() {
    let (text, graphics) = proof();
    let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"cells", &initial, Some(&text), Some(&graphics)).expect("initial frame");
    assert!(first.as_bytes().windows(4).any(|window| window == b"a=t,"));
    assert!(first.as_bytes().windows(4).any(|window| window == b"a=p,"));
    let placement = b"\x1b[1;1H\x1b_Ga=p,q=1,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1024\x1b\\";
    assert!(first.as_bytes().windows(placement.len()).any(|window| window == placement));
    let text_at = first.as_bytes().windows(5).position(|window| window == b"cells");
    let put_at = first.as_bytes().windows(4).position(|window| window == b"a=p,");
    assert!(text_at.is_some() && text_at < put_at);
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
            b"\x1b7\x1b[1;2H\x1b_Ga=p,q=1,i=1,p=2,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1024\x1b\\\x1b8\x1b[5n\x1b_Ga=d,i=1,p=1,d=i\x1b\\"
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
    assert!(frame.as_bytes().ends_with(
        b"\x1b7\x1b[1;1H\x1b_Ga=p,q=1,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1024\x1b\\\x1b8\x1b[5n"
    ));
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
        b"\x1b7\x1b[1;10H\x1b_Ga=p,q=1,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1024\x1b\\\x1b8\x1b[5n"
    );
}

#[test]
fn an_image_uploaded_ahead_gets_a_virtual_placement_that_only_its_free_removes() {
    let (text, graphics) = proof();
    let near = bridge_plan(ClipRect::new(80, 0, 8, 16), None);
    let (bridge, frame) = KittyFrameBridge::new()
        .with_virtual_placements_on_upload(true)
        .prepare(b"", &near, Some(&text), Some(&graphics))
        .expect("near-visible frame");
    assert_eq!(
        frame.as_bytes(),
        b"\x1b_Ga=t,f=32,t=d,s=1,v=1,i=1,m=0;/////w==\x1b\\\x1b_Ga=p,q=1,i=1,c=1,r=1,U=1\x1b\\"
    );

    let far = bridge_plan(ClipRect::new(96, 0, 8, 16), None);
    let (mut bridge, cleanup) =
        bridge.prepare(b"", &far, Some(&text), Some(&graphics)).expect("near-visible retirement");
    assert_eq!(cleanup.as_bytes(), b"\x1b_Ga=d,i=1,d=I\x1b\\");
    assert_eq!(bridge.placement_count(), 0);
    assert_eq!(bridge.residency_count(), 0);
}

#[test]
fn leaving_the_near_visible_set_retires_the_image_after_cells() {
    let (text, graphics) = proof();
    let near = bridge_plan(ClipRect::new(80, 0, 8, 16), None);
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"", &near, Some(&text), Some(&graphics))
        .expect("near-visible frame");
    let far = bridge_plan(ClipRect::new(96, 0, 8, 16), None);
    let (bridge, cleanup) = bridge
        .prepare(b"cells", &far, Some(&text), Some(&graphics))
        .expect("near-visible retirement");
    assert_eq!(cleanup.as_bytes(), b"cells\x1b_Ga=d,i=1,d=I\x1b\\");
    assert!(!bridge.has_state());
}

#[test]
fn recycled_application_placement_keeps_the_other_resident_resource() {
    let (text, graphics) = proof();
    let second_resource = KittyFrameResource {
        id: 2,
        generation: 1,
        width: 1,
        height: 1,
        rgba: vec![1, 2, 3, 4].into(),
    };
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
    assert!(frame.as_bytes().windows(15).any(|window| window == b"a=p,q=1,i=2,p=2"));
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
    let surface = |x| {
        let bounds = ClipRect::new(x, 0, 7, 16);
        let mut plan = bridge_plan(bounds, Some(bounds));
        plan.resources[0].width = 7;
        plan.resources[0].height = 16;
        plan.resources[0].rgba = vec![255; 7 * 16 * 4].into();
        plan
    };
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"", &surface(0), Some(&text), Some(&graphics))
        .expect("initial subcell placement");
    let (_, frame) =
        bridge.prepare(b"", &surface(1), Some(&text), Some(&graphics)).expect("subcell movement");
    assert_eq!(
        frame.as_bytes(),
        b"\x1b7\x1b[1;1H\x1b_Ga=p,q=1,i=1,p=1,w=7,h=16,X=1,C=1,z=-1024\x1b\\\x1b8\x1b[5n"
    );
}

#[test]
fn a_scaled_image_off_the_cell_grid_fills_its_cells_without_an_offset() {
    let (text, graphics) = proof();
    let bounds = ClipRect::new(1, 5, 7, 16);
    let (_, frame) = KittyFrameBridge::new()
        .prepare(b"", &bridge_plan(bounds, Some(bounds)), Some(&text), Some(&graphics))
        .expect("frame");
    let placement =
        b"\x1b[1;1H\x1b_Ga=p,q=1,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=2,C=1,z=-1024\x1b\\\x1b8\x1b[5n";
    assert!(
        frame.as_bytes().ends_with(placement),
        "{:?}",
        String::from_utf8_lossy(frame.as_bytes())
    );
}

#[test]
fn an_unscaled_surface_cut_inside_a_cell_is_placed_at_its_own_size() {
    // A two-row surface holding a one-row box a transform moved 5 px down, cut to that box.
    // With `c=2,r=2` Kitty draws the 16 px crop 27 px tall and Ghostty 32.
    let (text, graphics) = proof();
    let mut plan = bridge_plan(ClipRect::new(16, 0, 16, 32), Some(ClipRect::new(16, 5, 16, 16)));
    plan.resources[0].width = 16;
    plan.resources[0].height = 32;
    plan.resources[0].rgba = vec![255; 16 * 32 * 4].into();
    let (_, frame) =
        KittyFrameBridge::new().prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
    let placement =
        b"\x1b[1;3H\x1b_Ga=p,q=1,i=1,p=1,y=5,w=16,h=16,Y=5,C=1,z=-1024\x1b\\\x1b8\x1b[5n";
    assert!(
        frame.as_bytes().ends_with(placement),
        "{:?}",
        String::from_utf8_lossy(frame.as_bytes())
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
fn clearing_repaint_precedes_uploads_and_placements() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let clearing = b"\x1b[2J\x1b[Hcells";
    let position = |bytes: &[u8], needle: &[u8]| {
        bytes.windows(needle.len()).position(|window| window == needle)
    };
    // Kitty frees every image and placement on ED 2, so each full repaint
    // must clear first, then upload, then place.
    let ordered = |bytes: &[u8]| {
        let clear = position(bytes, b"\x1b[2J").expect("clear is written");
        let upload = position(bytes, b"a=t,").expect("image is uploaded after the clear");
        let place = position(bytes, b"a=p,").expect("placement is written");
        assert!(clear < upload && upload < place, "clear {clear}, upload {upload}, place {place}");
    };
    let (mut bridge, first) = KittyFrameBridge::new()
        .prepare(clearing, &plan, Some(&text), Some(&graphics))
        .expect("initial clearing frame");
    ordered(first.as_bytes());

    bridge.invalidate_cell_cache();
    let (mut candidate, repaint) =
        bridge.prepare(clearing, &plan, Some(&text), Some(&graphics)).expect("repaint");
    ordered(repaint.as_bytes());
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
        b"\x1b7\x1b[1;2H\x1b_Ga=p,q=1,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1024\x1b\\\x1b8\x1b[5n"
    );
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=t,"));
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert_eq!(candidate.resource_count(), 1);
    assert_eq!(candidate.residency_count(), 1);
    assert_eq!(candidate.placement_count(), 1);
}

#[test]
fn an_image_that_scrolls_under_a_new_placement_id_is_moved_not_deleted_and_placed() {
    let (text, graphics) = interactive_proof();
    // Two placements of one image; paint order numbers them 5 and 6.
    let mut initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    initial.placements[0].id = 5;
    let mut second = initial.placements[0];
    second.id = 6;
    second.source_order = 1;
    second.destination = ClipRect::new(16, 0, 8, 16);
    second.visible_destination = Some(ClipRect::new(16, 0, 8, 16));
    initial.placements.push(second);
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &initial, Some(&text), Some(&graphics))
        .expect("initial frame");

    // Content above them scrolled away, so the same two are numbered 1 and 2 now, one cell
    // further right each.
    let mut scrolled = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
    let mut entering = scrolled.placements[0];
    entering.id = 2;
    entering.source_order = 1;
    entering.destination = ClipRect::new(24, 0, 8, 16);
    entering.visible_destination = Some(ClipRect::new(24, 0, 8, 16));
    scrolled.placements.push(entering);
    let (mut candidate, movement) =
        bridge.prepare(b"cells", &scrolled, Some(&text), Some(&graphics)).expect("scrolled frame");
    let bytes = String::from_utf8_lossy(movement.as_bytes()).into_owned();

    assert!(!bytes.contains("a=d,"), "{bytes:?}");
    assert!(!bytes.contains("a=t,"), "{bytes:?}");
    assert_eq!(bytes.matches("a=p,").count(), 2, "{bytes:?}");
    assert!(bytes.contains("\x1b[1;2H\x1b_Ga=p,q=1,i=1,p=1,"), "{bytes:?}");
    assert!(bytes.contains("\x1b[1;4H\x1b_Ga=p,q=1,i=1,p=2,"), "{bytes:?}");
    assert_eq!(candidate.placement_count(), 2);
}

#[test]
fn a_placement_nobody_takes_over_is_still_deleted() {
    let (text, graphics) = interactive_proof();
    let mut initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut second = initial.placements[0];
    second.id = 2;
    second.source_order = 1;
    second.destination = ClipRect::new(16, 0, 8, 16);
    second.visible_destination = Some(ClipRect::new(16, 0, 8, 16));
    initial.placements.push(second);
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &initial, Some(&text), Some(&graphics))
        .expect("initial frame");

    // Only one copy remains, under an id neither had.
    let mut remaining = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
    remaining.placements[0].id = 9;
    let (mut candidate, update) =
        bridge.prepare(b"cells", &remaining, Some(&text), Some(&graphics)).expect("update");
    let bytes = String::from_utf8_lossy(update.as_bytes()).into_owned();

    assert_eq!(bytes.matches("a=d,").count(), 1, "{bytes:?}");
    assert_eq!(bytes.matches("a=p,").count(), 1, "{bytes:?}");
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
