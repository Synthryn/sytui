use super::*;
use crate::{KITTY_PLACEHOLDER, KITTY_PLACEHOLDER_DIACRITICS, KittyPlacementMode};

fn placeholder_bridge(behind_tmux: bool) -> KittyFrameBridge {
    KittyFrameBridge::new().with_placement_route(KittyPlacementMode::Placeholder, behind_tmux)
}

fn first_cell() -> String {
    let mark = char::from_u32(KITTY_PLACEHOLDER_DIACRITICS[0]).expect("diacritic");
    format!("{KITTY_PLACEHOLDER}{mark}{mark}")
}

fn upload() -> &'static str {
    "\x1b_Ga=t,f=32,t=d,s=1,v=1,i=1,m=0;/////w==\x1b\\"
}

#[test]
fn placeholder_frame_places_virtually_then_writes_cells_after_the_frame_cells() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (_, frame) = placeholder_bridge(false)
        .prepare(b"cells", &plan, Some(&text), Some(&graphics))
        .expect("placeholder frame");
    let expected = format!(
        "{}\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,U=1\x1b\\cells\x1b7\x1b[38;5;1;58;5;1m\x1b[1;1H\x1b[49m{}\x1b[39;49;59m\x1b8",
        upload(),
        first_cell(),
    );
    assert_eq!(String::from_utf8(frame.as_bytes().to_vec()).expect("utf8"), expected);
}

#[test]
fn placeholder_text_is_repainted_when_cells_change_but_not_when_idle() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (bridge, _) = placeholder_bridge(false)
        .prepare(b"cells", &plan, Some(&text), Some(&graphics))
        .expect("first frame");
    let (bridge, idle) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("idle frame");
    assert!(idle.as_bytes().is_empty(), "{:?}", idle.as_bytes());
    let (_, repaint) =
        bridge.prepare(b"more", &plan, Some(&text), Some(&graphics)).expect("cell change");
    let expected =
        format!("more\x1b7\x1b[38;5;1;58;5;1m\x1b[1;1H\x1b[49m{}\x1b[39;49;59m\x1b8", first_cell());
    assert_eq!(String::from_utf8(repaint.as_bytes().to_vec()).expect("utf8"), expected);
}

#[test]
fn moved_placeholder_placement_replaces_the_virtual_placement_and_repaints_cells() {
    // The cells name the placement they show, so even a terminal that can move a placement
    // gets a new one here.
    for (text, graphics) in [proof(), interactive_proof()] {
        let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let (bridge, _) = placeholder_bridge(false)
            .prepare(b"", &plan, Some(&text), Some(&graphics))
            .expect("first frame");
        let moved = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
        let (_, frame) = bridge.prepare(b"", &moved, Some(&text), Some(&graphics)).expect("moved");
        let expected = format!(
            "\x1b_Ga=d,i=1,p=1,d=i\x1b\\\x1b_Ga=p,i=1,p=2,x=0,y=0,w=1,h=1,c=1,r=1,C=1,U=1\x1b\\\x1b7\x1b[38;5;1;58;5;2m\x1b[1;2H\x1b[49m{}\x1b[39;49;59m\x1b8",
            first_cell()
        );
        assert_eq!(String::from_utf8(frame.as_bytes().to_vec()).expect("utf8"), expected);
    }
}

#[test]
fn tmux_wraps_every_kitty_command_but_not_cell_bytes() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (_, frame) = KittyFrameBridge::new()
        .with_placement_route(KittyPlacementMode::Direct, true)
        .prepare(b"cells", &plan, Some(&text), Some(&graphics))
        .expect("tmux direct frame");
    let expected = b"\x1bPtmux;\x1b\x1b_Ga=t,f=32,t=d,s=1,v=1,i=1,m=0;/////w==\x1b\x1b\\\x1b\\\x1b7\x1b[1;1H\x1bPtmux;\x1b\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\x1b\\\x1b\\\x1b8cells";
    assert_eq!(frame.as_bytes(), expected.as_slice());
}

#[test]
fn tmux_placeholder_frame_wraps_graphics_and_leaves_placeholder_cells_plain() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (bridge, frame) = placeholder_bridge(true)
        .prepare(b"cells", &plan, Some(&text), Some(&graphics))
        .expect("tmux placeholder frame");
    assert!(bridge.behind_tmux());
    let expected = format!(
        "\x1bPtmux;\x1b\x1b_Ga=t,f=32,t=d,s=1,v=1,i=1,m=0;/////w==\x1b\x1b\\\x1b\\\x1bPtmux;\x1b\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,U=1\x1b\x1b\\\x1b\\cells\x1b7\x1b[38;5;1;58;5;1m\x1b[1;1H\x1b[49m{}\x1b[39;49;59m\x1b8",
        first_cell()
    );
    assert_eq!(String::from_utf8(frame.as_bytes().to_vec()).expect("utf8"), expected);
}

#[test]
fn placement_route_survives_cleanup_and_generation_replacement() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (bridge, _) = placeholder_bridge(true)
        .prepare(b"", &plan, Some(&text), Some(&graphics))
        .expect("first frame");
    let generation = ProbeGeneration::new(8, "kitty").expect("generation");
    let (replacement, cleanup) =
        bridge.prepare_cleanup_for_generation(b"cells", usize::MAX, &generation).expect("cleanup");
    assert_eq!(replacement.placement_mode(), KittyPlacementMode::Placeholder);
    assert!(replacement.behind_tmux());
    assert!(cleanup.as_bytes().starts_with(b"\x1bPtmux;\x1b\x1b_Ga=d,"));
}
