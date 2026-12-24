//! The embedded terminal: bytes written by a child process into `ChildVtSurface`.
//!
//! Bytes 0 and 1 choose the grid size, byte 2 the chunk size; the rest is child output.
#![no_main]

use libfuzzer_sys::fuzz_target;
use sytui_terminal::{ChildScreenView, ChildVtSurface, ChildVtSurfaceRect, parse_child_vt};

fuzz_target!(|data: &[u8]| {
    if data.len() < 3 {
        return;
    }
    let step = match data[2] & 3 {
        0 => usize::MAX,
        1 => 1,
        2 => 7,
        _ => 64,
    };
    // Every feed returns a copy of the whole grid, so the chunked modes use a small one.
    let (wide, tall) = if step == usize::MAX { (120, 50) } else { (40, 12) };
    let columns = 1 + usize::from(data[0] % wide);
    let rows = 1 + usize::from(data[1] % tall);
    let stream = &data[3..];
    let _ = parse_child_vt(stream);
    let Ok(mut surface) = ChildVtSurface::new(columns, rows) else { return };
    for (index, chunk) in stream.chunks(step.min(stream.len().max(1))).enumerate() {
        if surface.feed(chunk).is_err() {
            break;
        }
        if data[2] & 4 != 0 && index == 2 {
            let _ =
                surface.resize(1 + usize::from(data[1] % wide), 1 + usize::from(data[0] % tall));
        }
    }
    let _ = surface.finish();
    let frame = surface.frame();
    let _ = format!("{frame:?}").len();
    // The projection the session draws from.
    let view = ChildScreenView::of(surface.model());
    assert_eq!(view.lines.len(), frame.rows(), "the view lost or gained rows");
    let _ = surface.copy_region(ChildVtSurfaceRect::new(0, 0, 1, 1));
    surface.cleanup();
});
