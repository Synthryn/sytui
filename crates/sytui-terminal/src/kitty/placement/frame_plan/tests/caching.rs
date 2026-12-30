use super::*;

fn commands(bytes: &[u8], action: &[u8]) -> usize {
    bytes.windows(action.len()).filter(|window| *window == action).count()
}

fn resource_plan(count: u64, large: bool) -> KittyFramePlan {
    let mut plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    if large {
        plan.resources[0].width = 1024;
        plan.resources[0].height = 1024;
        plan.resources[0].rgba = vec![255; 4 * 1024 * 1024].into();
    }
    for id in 2..=count {
        plan.resources.push(KittyFrameResource { id, ..plan.resources[0].clone() });
        plan.placements.push(KittyFramePlacement {
            id,
            resource_id: id,
            source_order: id - 1,
            destination: ClipRect::new(8, 0, 8, 16),
            visible_destination: Some(ClipRect::new(8, 0, 8, 16)),
            ..plan.placements[0]
        });
    }
    plan
}

#[test]
fn upload_budget_defers_a_resource_until_the_next_frame() {
    let (text, mut graphics) = proof();
    graphics.encoding = crate::GraphicsCapabilityProfile::partial(7);
    let plan = resource_plan(2, true);
    // The cell layer must cover whichever surface the budget will not show, and
    // asking records nothing: the frame then uploads exactly the others.
    let fresh = KittyFrameBridge::new();
    let deferred_first = fresh.deferred_source_orders(&plan);
    assert_eq!(deferred_first.len(), 1);
    assert_eq!(fresh.deferred_source_orders(&plan), deferred_first, "asking is idempotent");
    let (bridge, first) = fresh
        .prepare(b"cell fallback", &plan, Some(&text), Some(&graphics))
        .expect("bounded first frame");
    assert!(
        bridge.deferred_source_orders(&plan).is_empty(),
        "the resident surface costs no upload, so the next frame fits the deferred one"
    );
    assert_eq!(commands(first.as_bytes(), b"a=t,"), 1);
    assert_eq!(commands(first.as_bytes(), b"a=p,"), 1);
    let text_at = first.as_bytes().windows(13).position(|window| window == b"cell fallback");
    let put_at = first.as_bytes().windows(4).position(|window| window == b"a=p,");
    assert!(text_at.is_some() && text_at < put_at);
    assert!(first.as_bytes().windows(3).any(|window| window == b"o=z"));
    let (bridge, second) = bridge
        .prepare(b"cell fallback", &plan, Some(&text), Some(&graphics))
        .expect("deferred upload");
    assert_eq!(commands(second.as_bytes(), b"a=t,"), 1);
    let deferred = bridge
        .images
        .residencies()
        .find(|image| image.resource_id().get() == 2)
        .expect("deferred resident")
        .image_id()
        .get();
    let placement = format!("a=p,q=1,i={deferred},p=");
    assert!(
        second.as_bytes().windows(placement.len()).any(|window| window == placement.as_bytes())
    );
    assert_eq!(bridge.resource_count(), 2);
    assert_eq!(bridge.residency_count(), 2);
    assert!(bridge.deferred_source_orders(&plan).is_empty(), "both surfaces are now shown");
    let (_, idle) =
        bridge.prepare(b"cell fallback", &plan, Some(&text), Some(&graphics)).expect("idle frame");
    assert!(idle.is_empty());
}

#[test]
fn one_changed_resource_uploads_once_without_replacing_its_neighbor() {
    let (text, graphics) = proof();
    let mut plan = resource_plan(2, false);
    let (bridge, first) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&text), Some(&graphics))
        .expect("initial resources");
    assert_eq!(commands(first.as_bytes(), b"a=t,"), 2);
    plan.resources[0].generation = 2;
    plan.resources[0].rgba = vec![12; 4].into();
    plan.placements[0].resource_generation = 2;
    let (mut bridge, changed) = bridge
        .prepare(b"cells", &plan, Some(&text), Some(&graphics))
        .expect("one changed resource");
    assert_eq!(commands(changed.as_bytes(), b"a=t,"), 1);
    assert_eq!(commands(changed.as_bytes(), b"a=p,"), 1);
    assert_eq!(commands(changed.as_bytes(), b"a=d,"), 2);
    assert_eq!(bridge.residency_count(), 2);
    assert_eq!(bridge.placement_count(), 2);
    let (_, idle) = bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("idle");
    assert!(idle.is_empty());
}

#[test]
fn quota_evicts_least_recent_overscan_before_freeing_the_image() {
    let (text, graphics) = proof();
    let mut plan = resource_plan(4, true);
    let mut bridge = KittyFrameBridge::new();
    // Four 4 MiB images fill this quota.
    bridge.resource_budget.quota = 16 * 1024 * 1024;
    // Warm four images across four frames. Only image one is visible.
    for placement in &mut plan.placements[1..] {
        placement.destination = ClipRect::new(80, 0, 8, 16);
        placement.visible_destination = None;
    }
    for _ in 0..4 {
        let (next, frame) =
            bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("warm");
        assert_eq!(commands(frame.as_bytes(), b"a=t,"), 1);
        bridge = next;
    }
    assert_eq!(bridge.residency_count(), 4);
    // Touch image two visibly, making image three the oldest overscan image.
    plan.placements[1].destination = ClipRect::new(8, 0, 8, 16);
    plan.placements[1].visible_destination = Some(ClipRect::new(8, 0, 8, 16));
    bridge = bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("touch").0;
    plan.resources.push(KittyFrameResource { id: 5, ..plan.resources[0].clone() });
    let oldest = bridge
        .images
        .residencies()
        .find(|image| image.resource_id().get() == 3)
        .expect("oldest overscan image")
        .image_id()
        .get();
    plan.placements.push(KittyFramePlacement {
        id: 5,
        resource_id: 5,
        source_order: 4,
        ..plan.placements[1]
    });
    let (mut next, frame) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("evict");
    assert_eq!(commands(frame.as_bytes(), b"a=t,"), 1);
    // Frees go last: Kitty before 0.38.1 drops every image without a placement on any `d=I`.
    let deletion = format!("\x1b_Ga=d,i={oldest},d=I\x1b\\");
    assert!(frame.as_bytes().ends_with(deletion.as_bytes()));
    assert_eq!(next.residency_count(), 4);
    assert_eq!(next.resource_count(), 4);
    assert_eq!(next.placement_count(), 3);

    // Replacing the entire working set must delete placements before images.
    let mut replacement = resource_plan(1, true);
    replacement.resources[0].id = 6;
    replacement.placements[0].resource_id = 6;
    let placed_images = next
        .placement_tokens
        .values()
        .map(|token| token.image().image_id().get())
        .collect::<BTreeSet<_>>();
    let (mut final_bridge, replaced) =
        next.prepare(b"cells", &replacement, Some(&text), Some(&graphics)).expect("replace");
    let bytes = String::from_utf8(replaced.into_bytes()).expect("protocol ASCII");
    for id in placed_images {
        let placement = bytes.find(&format!("a=d,i={id},p=")).expect("placement deleted");
        let image = bytes.find(&format!("a=d,i={id},d=I")).expect("image freed");
        assert!(placement < image);
    }
    assert_eq!(final_bridge.residency_count(), 1);
    assert_eq!(final_bridge.placement_count(), 1);
}

#[test]
fn churn_retires_each_previous_image_and_leaves_no_stale_state() {
    let (text, graphics) = proof();
    let mut plan = resource_plan(1, false);
    let mut bridge = KittyFrameBridge::new();
    for generation in 1..=32 {
        plan.resources[0].generation = generation;
        let byte = u8::try_from(generation).expect("byte");
        redraw(&mut plan.resources[0].rgba, |rgba| rgba[0] = byte);
        plan.placements[0].resource_generation = generation;
        let old_image = bridge.images.residencies().next().map(|image| image.image_id().get());
        let (mut next, frame) =
            bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("churn");
        assert_eq!(commands(frame.as_bytes(), b"a=t,"), 1);
        assert_eq!(commands(frame.as_bytes(), b"a=p,"), 1);
        if let Some(old) = old_image {
            let bytes = String::from_utf8(frame.into_bytes()).expect("protocol ASCII");
            let placement = bytes.find(&format!("a=d,i={old},p=")).expect("old placement");
            let image = bytes.find(&format!("a=d,i={old},d=I")).expect("old image");
            let upload = bytes.find("a=t,").expect("replacement upload");
            let put = bytes.find("a=p,").expect("replacement placement");
            assert!(upload < put && put < placement && placement < image);
        }
        assert_eq!(next.residency_count(), 1);
        assert_eq!(next.placement_count(), 1);
        bridge = next;
    }
    plan.resources.clear();
    plan.placements.clear();
    let (bridge, cleanup) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("final cleanup");
    assert_eq!(commands(cleanup.as_bytes(), b"a=d,"), 2);
    assert!(!bridge.has_state());
}

#[test]
fn rotating_working_set_keeps_the_resource_ledger_within_the_resident_budget() {
    let (text, graphics) = proof();
    let mut bridge = KittyFrameBridge::new();
    bridge.resource_budget.quota = 16 * 1024 * 1024;
    for frame in 0..48_u64 {
        let mut plan = resource_plan(24, false);
        for (index, resource) in plan.resources.iter_mut().enumerate() {
            let id = frame + u64::try_from(index).expect("index") + 1;
            resource.id = id;
            resource.generation = 1;
            resource.width = 512;
            resource.height = 512;
            resource.rgba = vec![u8::try_from(id % 251).expect("byte"); 4 * 512 * 512].into();
            plan.placements[index].resource_id = id;
            plan.placements[index].resource_generation = 1;
            plan.placements[index].id = id;
        }
        bridge = bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("rotate").0;
        assert!(bridge.resources.resident_bytes() <= 16 * 1024 * 1024, "frame {frame}");
        assert_eq!(bridge.resources.len(), bridge.resource_keys.len(), "frame {frame}");
    }
}

/// 40 distinct 1 MiB images, all visible, fit the default quota.
#[test]
fn a_visible_working_set_past_sixteen_mebibytes_stays_resident_in_the_default_quota() {
    let (text, graphics) = proof();
    let mut plan = resource_plan(40, false);
    for (index, resource) in plan.resources.iter_mut().enumerate() {
        let byte = u8::try_from(index + 1).expect("byte");
        resource.width = 512;
        resource.height = 512;
        resource.rgba = vec![byte; 4 * 512 * 512].into();
    }
    let mut bridge = KittyFrameBridge::new();
    // Uploads are metered per frame, so the set lands over several frames.
    for _ in 0..16 {
        bridge = bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("frame").0;
    }
    assert_eq!(bridge.residency_count(), 40);
    assert!(bridge.deferred_source_orders(&plan).is_empty(), "every surface is shown");
}

/// Over the quota the large surfaces are the ones left to cells, so text and controls keep
/// their images.
#[test]
fn over_the_quota_the_smaller_visible_images_stay_resident_first() {
    let mut plan = resource_plan(3, false);
    plan.resources[0].rgba = vec![1; 4 * 512 * 512].into();
    plan.resources[0].width = 512;
    plan.resources[0].height = 512;
    for (resource, byte) in plan.resources.iter_mut().zip([1_u8, 2, 3]).skip(1) {
        resource.rgba = vec![byte; 4].into();
        resource.width = 1;
        resource.height = 1;
    }
    let mut bridge = KittyFrameBridge::new();
    bridge.resource_budget.quota = 4 * 512 * 512 - 4;
    let admitted = bridge.select_frame_resources(&plan);
    assert_eq!(admitted.len(), 2);
    assert!(!admitted.contains(&(plan.resources[0].id, plan.resources[0].generation)));
    assert_eq!(bridge.deferred_source_orders(&plan).len(), 1);
}

#[test]
fn cleanup_snapshot_drops_resource_payloads_but_keeps_failure_cleanup() {
    let (text, graphics) = proof();
    let plan = resource_plan(3, true);
    let source = KittyFrameBridge::new();
    let (candidate, _) =
        source.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("prepare");
    assert!(candidate.resources.resident_bytes() > 0);
    let snapshot = candidate.clone().into_cleanup_snapshot();
    assert_eq!(snapshot.resource_count(), 0);
    assert_eq!(snapshot.resources.resident_bytes(), 0);
    let generation = crate::ProbeGeneration::new(
        plan.geometry.session_generation,
        plan.geometry.route_generation,
    )
    .expect("generation");
    let full = source
        .prepare_cleanup_after_failure(&candidate, b"", 1 << 20, &generation)
        .expect("full cleanup")
        .1;
    let slim = source
        .into_cleanup_snapshot()
        .prepare_cleanup_after_failure(&snapshot, b"", 1 << 20, &generation)
        .expect("snapshot cleanup")
        .1;
    assert_ne!(full.as_bytes(), []);
    assert_eq!(full.as_bytes(), slim.as_bytes());
}

/// Every Kitty command of a frame in order: action and delete kind, and the image it names.
fn sequence(bytes: &[u8]) -> Vec<(String, u32)> {
    let text = String::from_utf8_lossy(bytes).into_owned();
    text.split("\x1b_G")
        .skip(1)
        .filter_map(|command| {
            let keys = command.split([';', '\x1b']).next()?;
            let key = |name: &str| {
                keys.split(',').find_map(|field| field.strip_prefix(name)).map(str::to_owned)
            };
            let kind = format!("{}{}", key("a=")?, key("d=").unwrap_or_default());
            Some((kind, key("i=")?.parse().ok()?))
        })
        .collect()
}

#[test]
fn every_free_follows_the_last_placement_of_its_frame() {
    let (text, graphics) = proof();
    let mut plan = resource_plan(3, false);
    let mut bridge = KittyFrameBridge::new();
    for step in 1..=6_u8 {
        // One image is replaced, one moves, one leaves and comes back.
        plan.resources[0].generation = u64::from(step);
        redraw(&mut plan.resources[0].rgba, |rgba| rgba[0] = step);
        plan.placements[0].resource_generation = u64::from(step);
        let away = step % 2 == 0;
        let column = if away { 16 } else { 8 };
        plan.placements[1].destination = ClipRect::new(column, 0, 8, 16);
        plan.placements[1].visible_destination = Some(ClipRect::new(column, 0, 8, 16));
        let mut shown = plan.clone();
        if away {
            shown.resources.truncate(2);
            shown.placements.truncate(2);
        }
        let (next, frame) =
            bridge.prepare(b"cells", &shown, Some(&text), Some(&graphics)).expect("frame");
        let sequence = sequence(frame.as_bytes());
        let last_put = sequence.iter().rposition(|(kind, _)| kind == "p").expect("a placement");
        assert!(sequence[..last_put].iter().all(|(kind, _)| kind != "dI"), "{sequence:?}");
        if step > 1 {
            assert!(sequence[last_put..].iter().any(|(kind, _)| kind == "dI"), "{sequence:?}");
        }
        bridge = next;
    }
}

#[test]
fn a_resize_frees_old_numbers_before_it_uploads_them_again() {
    let (text, graphics) = proof();
    let mut plan = resource_plan(3, false);
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&text), Some(&graphics))
        .expect("first frame");
    // A resize proves the terminal again under a new session generation, and image ids start over.
    plan.geometry.session_generation = 8;
    let (text, graphics) = proof_for(8, "kitty");
    let (_, frame) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("resized frame");
    let sequence = sequence(frame.as_bytes());
    assert_eq!(sequence.iter().filter(|(kind, _)| kind == "t").count(), 3);
    assert_eq!(sequence.iter().filter(|(kind, _)| kind == "dI").count(), 3);
    for (index, (kind, image)) in sequence.iter().enumerate() {
        if kind == "t" {
            let late = sequence[index..].iter().any(|(kind, freed)| kind == "dI" && freed == image);
            assert!(!late, "image {image} is freed after its new upload: {sequence:?}");
        }
    }
}
