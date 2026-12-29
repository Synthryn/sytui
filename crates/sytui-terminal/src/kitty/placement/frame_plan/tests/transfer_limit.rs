use super::*;

const SIDE: u32 = 512;

/// One picture of `SIDE` pixels squared in which no pixel repeats its neighbour: 1 MiB that
/// compression does not shrink much.
fn picture_plan() -> KittyFramePlan {
    let destination = ClipRect::new(0, 0, SIDE, SIDE);
    let mut plan = bridge_plan(destination, Some(destination));
    plan.geometry.window_width = SIDE;
    plan.geometry.window_height = SIDE;
    plan.geometry.columns = u16::try_from(SIDE / 8).expect("columns");
    plan.geometry.rows = u16::try_from(SIDE / 16).expect("rows");
    let mut seed = 1_u32;
    let rgba = (0..SIDE * SIDE).flat_map(|_| {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        let [red, green, blue, _] = seed.to_le_bytes();
        [red, green, blue, 255]
    });
    plan.resources[0].rgba = rgba.collect();
    (plan.resources[0].width, plan.resources[0].height) = (SIDE, SIDE);
    plan
}

fn uploads(frame: &[u8]) -> usize {
    frame.windows(4).filter(|window| *window == b"a=t,").count()
}

#[test]
fn a_picture_goes_out_over_several_frames_and_shows_once_whole() {
    let (_, graphics) = proof();
    let mut text = TerminalTextGeometryCapabilities::new(7);
    text.observe_cell_dimensions(crate::CellDimensions::new(8, 16));
    text.observe_window_pixels(crate::WindowPixels::new(SIDE, SIDE));
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the test asserts the resulting state, not the call result"
    )]
    let _ = text.reconcile_with_size(crate::TerminalSize::new(64, 32));
    let mut plan = picture_plan();
    plan.split_oversized_resources();
    assert_eq!(plan.resources.len(), 2);

    let bridge = KittyFrameBridge::new();
    let (bridge, first) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("first frame");
    assert_eq!(uploads(first.as_bytes()), 1);
    assert!(first.as_bytes().len() < 800 * 1024, "{} bytes", first.as_bytes().len());
    assert_eq!(bridge.deferred_placement_count(&plan), 0, "the next frame has room for the rest");
    let (_, second) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("second frame");
    assert_eq!(uploads(second.as_bytes()), 1);
    let placed = second.as_bytes().windows(4).filter(|window| *window == b"a=p,").count();
    assert_eq!(placed, 2, "both parts show together");
}

#[test]
fn pixels_sent_through_a_file_are_not_held_back() {
    let mut plan = picture_plan();
    plan.split_oversized_resources();
    let mut bridge = KittyFrameBridge::new();
    assert_eq!(bridge.deferred_placement_count(&plan), 1);
    bridge.set_file_uploads(true);
    assert_eq!(bridge.deferred_placement_count(&plan), 0);
}
