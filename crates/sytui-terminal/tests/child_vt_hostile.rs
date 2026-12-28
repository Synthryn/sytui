//! Child output that once aborted the process, found by fuzzing the embedded terminal.
//!
//! Bytes 0 and 1 of an input choose the grid size, byte 2 the chunk size and whether to resize;
//! the rest is child output.
#![expect(
    clippy::expect_used,
    clippy::panic,
    reason = "A replay fails at once when a saved input or its surface is unusable."
)]

use std::fs;
use std::path::Path;

use sytui_terminal::{ChildScreenView, ChildVtSurface, ChildVtSurfaceRect};

fn replay(name: &str, data: &[u8]) {
    let &[width, height, mode, ref stream @ ..] = data else { panic!("{name}: short input") };
    let step = match mode & 3 {
        0 => usize::MAX,
        1 => 1,
        2 => 7,
        _ => 64,
    };
    let (wide, tall) = if step == usize::MAX { (120, 50) } else { (40, 12) };
    let mut surface =
        ChildVtSurface::new(1 + usize::from(width % wide), 1 + usize::from(height % tall))
            .expect("surface");
    for (index, chunk) in stream.chunks(step.min(stream.len().max(1))).enumerate() {
        if surface.feed(chunk).is_err() {
            break;
        }
        if mode & 4 != 0 && index == 2 {
            // A refused resize is as good as an accepted one: only an abort is a failure here.
            drop(surface.resize(1 + usize::from(height % wide), 1 + usize::from(width % tall)));
        }
    }
    drop(surface.finish());
    let frame = surface.frame();
    assert!(frame.cursor().row < frame.rows(), "{name}: cursor left the grid");
    assert_eq!(ChildScreenView::of(surface.model(), 0).lines.len(), frame.rows(), "{name}");
    drop(surface.copy_region(ChildVtSurfaceRect::new(0, 0, 1, 1)));
}

#[test]
fn saved_hostile_inputs_end_nothing() {
    let directory = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/child_vt_hostile");
    let mut replayed = 0;
    for entry in fs::read_dir(directory).expect("fixture directory") {
        let path = entry.expect("fixture").path();
        if path.extension().is_some_and(|extension| extension == "bin") {
            replay(&path.display().to_string(), &fs::read(&path).expect("fixture bytes"));
            replayed += 1;
        }
    }
    assert_eq!(replayed, 11);
}
