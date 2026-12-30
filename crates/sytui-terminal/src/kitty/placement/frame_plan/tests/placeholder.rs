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
        "{}cells\x1b_Ga=p,q=1,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,U=1\x1b\\\x1b7\x1b[38;5;1;58;2;0;0;1m\x1b[1;1H\x1b[49m{}\x1b[39;49;59m\x1b8\x1b[5n",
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
    let expected = format!(
        "more\x1b7\x1b[38;5;1;58;2;0;0;1m\x1b[1;1H\x1b[49m{}\x1b[39;49;59m\x1b8",
        first_cell()
    );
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
            "\x1b_Ga=p,q=1,i=1,p=2,x=0,y=0,w=1,h=1,c=1,r=1,C=1,U=1\x1b\\\x1b7\x1b[38;5;1;58;2;0;0;2m\x1b[1;2H\x1b[49m{}\x1b[39;49;59m\x1b8\x1b[5n\x1b_Ga=d,i=1,p=1,d=i\x1b\\",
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
    let expected = b"\x1bPtmux;\x1b\x1b_Ga=t,f=32,t=d,s=1,v=1,i=1,m=0,q=2;/////w==\x1b\x1b\\\x1b\\cells\x1b7\x1b[1;1H\x1bPtmux;\x1b\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1024,q=2\x1b\x1b\\\x1b\\\x1b8";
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
        "\x1bPtmux;\x1b\x1b_Ga=t,f=32,t=d,s=1,v=1,i=1,m=0,q=2;/////w==\x1b\x1b\\\x1b\\cells\x1bPtmux;\x1b\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,U=1,q=2\x1b\x1b\\\x1b\\\x1b7\x1b[38;5;1;58;2;0;0;1m\x1b[1;1H\x1b[49m{}\x1b[39;49;59m\x1b8",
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

fn cell(row: usize, column: usize) -> String {
    let mark = |index: usize| char::from_u32(KITTY_PLACEHOLDER_DIACRITICS[index]).expect("mark");
    format!("{KITTY_PLACEHOLDER}{}{}", mark(row), mark(column))
}

/// A 10x5 screen whose first row is tinted, with a glyph in each `(column, row)` of `glyphs`.
fn backdrop(glyphs: &[(usize, usize)]) -> crate::KittyPlaceholderBackdrop {
    use crate::KittyPlaceholderBackground::{Default, Rgb};
    let mut backgrounds = vec![Default; 50];
    backgrounds[..10].fill(Rgb(1, 2, 3));
    let mut marked = vec![false; 50];
    for (column, row) in glyphs {
        marked[row * 10 + column] = true;
    }
    crate::KittyPlaceholderBackdrop::new(10, backgrounds).with_glyphs(marked)
}

/// A placement three cells wide and one tall on `row`.
fn row_plan(row: i32) -> KittyFramePlan {
    let rect = ClipRect::new(0, row * 16, 24, 16);
    bridge_plan(rect, Some(rect))
}

#[test]
fn a_text_cell_under_a_placeholder_footprint_keeps_its_text() {
    let (text, graphics) = proof();
    let mut bridge = placeholder_bridge(false);
    bridge.set_placeholder_backdrop(Some(backdrop(&[(1, 0)])));
    let (_, frame) =
        bridge.prepare(b"TEXT", &row_plan(0), Some(&text), Some(&graphics)).expect("frame");
    let frame = String::from_utf8(frame.as_bytes().to_vec()).expect("utf8");
    let (_, cells) = frame.split_once("U=1\x1b\\").expect("placement");
    let expected = format!(
        "\x1b7\x1b[38;5;1;58;2;0;0;1m\x1b[1;1H\x1b[48;2;1;2;3m{}\x1b[1;3H{}\x1b[39;49;59m\x1b8\x1b[5n",
        cell(0, 0),
        cell(0, 2),
    );
    assert_eq!(cells, expected);
}

#[test]
fn a_moved_placeholder_placement_leaves_the_screen_content_in_its_old_cells() {
    // Both rows hold a glyph in their middle cell and the text never changes, so the cell diff
    // is empty: only the bridge can put the first row's blanks back.
    let (text, graphics) = proof();
    let mut bridge = placeholder_bridge(false);
    bridge.set_placeholder_backdrop(Some(backdrop(&[(1, 0), (1, 1)])));
    let (mut bridge, _) =
        bridge.prepare(b"", &row_plan(0), Some(&text), Some(&graphics)).expect("first frame");
    bridge.set_placeholder_backdrop(Some(backdrop(&[(1, 0), (1, 1)])));
    let (_, frame) =
        bridge.prepare(b"", &row_plan(1), Some(&text), Some(&graphics)).expect("moved");
    let frame = String::from_utf8(frame.as_bytes().to_vec()).expect("utf8");
    let (_, cells) = frame.split_once("\x1b7").expect("cell writes");
    let expected = format!(
        "\x1b[1;1H\x1b[48;2;1;2;3m \x1b[1;3H \x1b[49m\x1b[38;5;1;58;2;0;0;2m\x1b[2;1H\x1b[49m{}\x1b[2;3H{}\x1b[39;49;59m\x1b8\x1b[5n\x1b_Ga=d,i=1,p=1,d=i\x1b\\",
        cell(0, 0),
        cell(0, 2),
    );
    assert_eq!(cells, expected);
}

#[test]
fn a_removed_placeholder_placement_leaves_the_screen_content_in_its_cells() {
    let (text, graphics) = proof();
    let mut bridge = placeholder_bridge(false);
    bridge.set_placeholder_backdrop(Some(backdrop(&[(1, 0)])));
    let (mut bridge, _) =
        bridge.prepare(b"", &row_plan(0), Some(&text), Some(&graphics)).expect("first frame");
    bridge.set_placeholder_backdrop(Some(backdrop(&[(1, 0)])));
    let hidden = bridge_plan(ClipRect::new(0, 0, 24, 16), None);
    let (bridge, frame) =
        bridge.prepare(b"", &hidden, Some(&text), Some(&graphics)).expect("removed");
    let frame = String::from_utf8(frame.as_bytes().to_vec()).expect("utf8");
    let (_, cells) = frame.split_once("\x1b7").expect("cell writes");
    assert_eq!(
        cells,
        "\x1b[1;1H\x1b[48;2;1;2;3m \x1b[1;3H \x1b[49m\x1b8\x1b_Ga=d,i=1,p=1,d=i\x1b\\\x1b_Ga=d,i=1,d=I\x1b\\"
    );
    let (_, idle) = bridge.prepare(b"", &hidden, Some(&text), Some(&graphics)).expect("idle");
    assert!(idle.as_bytes().is_empty(), "{:?}", idle.as_bytes());
}

const GLYPH: &str = "\x1b[1mT";

/// [`backdrop`] whose glyphs can all be written again, as a bold `T`.
fn written_backdrop(glyphs: &[(usize, usize)]) -> crate::KittyPlaceholderBackdrop {
    let mut writes = String::new();
    let ends = (0..50)
        .map(|index| {
            if glyphs.iter().any(|(column, row)| row * 10 + column == index) {
                writes.push_str(GLYPH);
            }
            u32::try_from(writes.len()).expect("offset")
        })
        .collect();
    backdrop(glyphs).with_glyph_writes(writes, ends)
}

/// The placeholder cells of [`row_plan`] around a glyph in its middle cell.
fn row_cells(row: usize, placement: u32, background: &str) -> String {
    format!(
        "\x1b[38;5;1;58;2;0;0;{placement}m\x1b[{0};1H{background}{1}\x1b[{0};3H{2}\x1b[39;49;59m",
        row + 1,
        cell(0, 0),
        cell(0, 2),
    )
}

fn utf8(frame: &crate::KittyFrameEnvelope) -> String {
    String::from_utf8(frame.as_bytes().to_vec()).expect("utf8")
}

#[test]
fn a_text_cell_over_a_uniform_image_is_written_again_over_the_image_colour() {
    let (text, graphics) = proof();
    let mut bridge = placeholder_bridge(false);
    bridge.set_placeholder_backdrop(Some(written_backdrop(&[(1, 0)])));
    let (mut bridge, frame) =
        bridge.prepare(b"TEXT", &row_plan(0), Some(&text), Some(&graphics)).expect("frame");
    let frame = utf8(&frame);
    let (_, cells) = frame.split_once("U=1\x1b\\").expect("placement");
    // The image is opaque white; the cell's own background is the row's tint.
    let tinted = format!("\x1b[1;2H\x1b[0m\x1b[48;2;255;255;255m{GLYPH}\x1b[0m");
    let placeholders = row_cells(0, 1, "\x1b[48;2;1;2;3m");
    assert_eq!(cells, format!("\x1b7{placeholders}{tinted}\x1b8\x1b[5n"));

    // Nothing wrote the cell, so an idle frame leaves it alone.
    bridge.set_placeholder_backdrop(Some(written_backdrop(&[(1, 0)])));
    let (mut bridge, idle) =
        bridge.prepare(b"TEXT", &row_plan(0), Some(&text), Some(&graphics)).expect("idle");
    assert!(idle.as_bytes().is_empty(), "{:?}", idle.as_bytes());

    // The cell diff may have written the cell with its own background again.
    bridge.set_placeholder_backdrop(Some(written_backdrop(&[(1, 0)])));
    let (_, repaint) =
        bridge.prepare(b"MORE", &row_plan(0), Some(&text), Some(&graphics)).expect("repaint");
    assert_eq!(utf8(&repaint), format!("MORE\x1b7{placeholders}{tinted}\x1b8"));
}

#[test]
fn a_text_cell_keeps_its_background_where_the_image_is_not_one_other_colour() {
    let (text, graphics) = proof();
    // Per case: the two pixels the middle cell shows, and the background the screen gives it.
    let transparent = [255, 255, 255, 0, 255, 255, 255, 0];
    let two_coloured = [255, 255, 255, 255, 0, 0, 0, 255];
    let same_as_cell = [1, 2, 3, 255, 1, 2, 3, 255];
    for pixels in [transparent, two_coloured, same_as_cell] {
        let mut plan = row_plan(0);
        plan.resources[0].width = 6;
        plan.resources[0].rgba =
            [[9, 9, 9, 255, 9, 9, 9, 255], pixels, [9, 9, 9, 255, 9, 9, 9, 255]].concat().into();
        let mut bridge = placeholder_bridge(false);
        bridge.set_placeholder_backdrop(Some(written_backdrop(&[(1, 0)])));
        let (_, frame) =
            bridge.prepare(b"TEXT", &plan, Some(&text), Some(&graphics)).expect("frame");
        let frame = utf8(&frame);
        let (_, cells) = frame.split_once("U=1\x1b\\").expect("placement");
        let placeholders = row_cells(0, 1, "\x1b[48;2;1;2;3m");
        assert_eq!(cells, format!("\x1b7{placeholders}\x1b8\x1b[5n"), "{pixels:?}");
    }
}

#[test]
fn a_text_cell_under_a_scrim_is_written_again_over_its_dimmed_background() {
    let (text, graphics) = proof();
    let mut plan = row_plan(0);
    plan.resources[0].rgba = vec![0, 0, 0, 128].into();
    let mut bridge = placeholder_bridge(false);
    let own = crate::KittyPlaceholderBackground::Rgb(200, 100, 50);
    bridge.set_placeholder_backdrop(Some(
        crate::KittyPlaceholderBackdrop::new(3, vec![own; 3])
            .with_glyphs(vec![false, true, false])
            .with_glyph_writes(GLYPH.to_owned(), {
                let end = u32::try_from(GLYPH.len()).expect("offset");
                vec![0, end, end]
            }),
    ));
    let (_, frame) = bridge.prepare(b"TEXT", &plan, Some(&text), Some(&graphics)).expect("frame");
    let frame = utf8(&frame);
    let dimmed = format!("\x1b[1;2H\x1b[0m\x1b[48;2;100;50;25m{GLYPH}\x1b[0m");
    assert!(frame.contains(&dimmed), "{frame:?}");
}

#[test]
fn a_tinted_text_cell_gets_its_own_background_back_before_the_cells_of_the_frame_that_untints_it() {
    let (text, graphics) = proof();
    let restored = format!("\x1b7\x1b[1;2H\x1b[0m\x1b[48;2;1;2;3m{GLYPH}\x1b[0m\x1b8");
    let tinted = |bridge: &mut KittyFrameBridge| {
        bridge.set_placeholder_backdrop(Some(written_backdrop(&[(1, 0), (1, 1)])));
        let (mut bridge, _) =
            bridge.prepare(b"TEXT", &row_plan(0), Some(&text), Some(&graphics)).expect("tinted");
        bridge.set_placeholder_backdrop(Some(written_backdrop(&[(1, 0), (1, 1)])));
        bridge
    };

    // The placement moves to the next row, whose own background is the terminal's.
    let bridge = tinted(&mut placeholder_bridge(false));
    let (bridge, moved) =
        bridge.prepare(b"MOVE", &row_plan(1), Some(&text), Some(&graphics)).expect("moved");
    let moved = utf8(&moved);
    // The colour is put back ahead of the frame's cells; the old placement goes last.
    let (_, cells) = moved.split_once(&restored).expect("restored colour");
    let (cells, deletes) = cells.split_once("\x1b_Ga=d,").expect("old placement");
    assert_eq!(deletes, "i=1,p=1,d=i\x1b\\");
    let expected = format!(
        "MOVE\x1b_Ga=p,q=1,i=1,p=2,x=0,y=0,w=1,h=1,c=3,r=1,C=1,U=1\x1b\\\x1b7\x1b[1;1H\x1b[48;2;1;2;3m \x1b[1;3H \x1b[49m{}\x1b[2;2H\x1b[0m\x1b[48;2;255;255;255m{GLYPH}\x1b[0m\x1b8\x1b[5n",
        row_cells(1, 2, "\x1b[49m"),
    );
    assert_eq!(cells, expected);
    assert!(bridge.has_state());

    // Every placement is retired.
    let bridge = tinted(&mut placeholder_bridge(false));
    let generation = ProbeGeneration::new(7, "kitty").expect("generation");
    let (bridge, cleanup) =
        bridge.prepare_cleanup_for_generation(b"GONE", usize::MAX, &generation).expect("cleanup");
    assert!(utf8(&cleanup).ends_with(&format!("{restored}GONE")), "{cleanup:?}");
    assert!(!bridge.has_state());

    // A frame that reaches the terminal without its graphics.
    let bridge = tinted(&mut placeholder_bridge(false));
    let (bridge, cells_only) =
        bridge.prepare(b"BARE", &row_plan(0), None, None).expect("cell-only frame");
    assert_eq!(utf8(&cells_only), format!("{restored}BARE"));
    let (_, idle) = bridge.prepare(b"BARE", &row_plan(0), None, None).expect("idle");
    assert!(idle.as_bytes().is_empty(), "{:?}", idle.as_bytes());
}

#[test]
fn a_clipped_picture_keeps_its_whole_virtual_placement_and_shows_the_cells_in_view() {
    let (text, graphics) = proof();
    // Two cells wide, the left one clipped away.
    let plan = bridge_plan(ClipRect::new(0, 0, 16, 16), Some(ClipRect::new(8, 0, 8, 16)));
    let (_, frame) = placeholder_bridge(false)
        .prepare(b"", &plan, Some(&text), Some(&graphics))
        .expect("clipped frame");
    let frame = String::from_utf8(frame.as_bytes().to_vec()).expect("utf8");
    let mark = |index: usize| char::from_u32(KITTY_PLACEHOLDER_DIACRITICS[index]).expect("mark");
    assert!(frame.contains("x=0,y=0,w=1,h=1,c=2,r=1,C=1,U=1"), "{frame:?}");
    assert!(
        frame.contains(&format!("\x1b[1;2H\x1b[49m{KITTY_PLACEHOLDER}{}{}", mark(0), mark(1))),
        "{frame:?}"
    );
}

#[test]
fn only_the_placeholder_cells_the_frame_wrote_are_written_again() {
    let (text, graphics) = proof();
    // Three cells wide and two tall.
    let rect = ClipRect::new(0, 0, 24, 32);
    let plan = bridge_plan(rect, Some(rect));
    let (bridge, _) = placeholder_bridge(false)
        .prepare(b"", &plan, Some(&text), Some(&graphics))
        .expect("first frame");
    // A glyph changed far from the picture, then one in its second row.
    let outside = "\x1b[4;2H\x1b[0mx\x1b]8;;\x1b\\y\x1b[?25h";
    let (bridge, frame) =
        bridge.prepare(outside.as_bytes(), &plan, Some(&text), Some(&graphics)).expect("outside");
    assert_eq!(utf8(&frame), outside);
    let inside = "\x1b[2;2H\x1b[0m ";
    let (_, frame) =
        bridge.prepare(inside.as_bytes(), &plan, Some(&text), Some(&graphics)).expect("inside");
    assert_eq!(
        utf8(&frame),
        format!(
            "{inside}\x1b7\x1b[38;5;1;58;2;0;0;1m\x1b[2;2H\x1b[49m{}\x1b[39;49;59m\x1b8",
            cell(1, 1)
        )
    );
}

#[test]
fn a_picture_that_leaves_shows_the_one_under_it_again() {
    let (text, graphics) = proof();
    let under = row_plan(0);
    let mut both = row_plan(0);
    both.resources.push(KittyFrameResource { id: 2, ..both.resources[0].clone() });
    both.placements.push(KittyFramePlacement {
        id: 2,
        resource_id: 2,
        source_order: 1,
        ..both.placements[0]
    });
    let (bridge, _) =
        placeholder_bridge(false).prepare(b"", &both, Some(&text), Some(&graphics)).expect("both");
    let (_, frame) = bridge.prepare(b"", &under, Some(&text), Some(&graphics)).expect("one left");
    let frame = utf8(&frame);
    assert!(frame.contains(&format!("58;2;0;0;1m\x1b[1;1H\x1b[49m{}", cell(0, 0))), "{frame:?}");
}
