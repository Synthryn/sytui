//! Large windows on a terminal that takes its images in the output stream.

use super::transfer_limit::noise_from;
use super::*;

const CELL: (u32, u32) = (17, 37);
const CELLS: (u16, u16) = (200, 55);
const WINDOW: (u32, u32) = (CELL.0 * 200, CELL.1 * 55);
/// More than any write may hold: a key pressed behind it waits for all of it.
const LARGEST_WRITE: usize = 64 * 1024;

fn window_proof() -> (TerminalTextGeometryCapabilities, KittyProbeCapabilities) {
    let mut text = TerminalTextGeometryCapabilities::new(7);
    text.observe_cell_dimensions(crate::CellDimensions::new(CELL.0, CELL.1));
    text.observe_window_pixels(crate::WindowPixels::new(WINDOW.0, WINDOW.1));
    assert_eq!(
        text.reconcile_with_size(crate::TerminalSize::new(CELLS.0, CELLS.1)),
        crate::GeometryConfidence::Observed
    );
    let (_, mut graphics) = proof();
    graphics.encoding = crate::GraphicsCapabilityProfile::partial(7);
    graphics.frame_edit = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        7,
        1,
    );
    (text, graphics)
}

/// A flat surface of the size of the window with something like text in the rows of each cell.
fn page(shade: u8, seed: u32) -> Vec<u8> {
    let row = WINDOW.0 as usize * 4;
    let mut rgba = [shade, shade, shade, 255].repeat((WINDOW.0 * WINDOW.1) as usize);
    for line in 0..u32::from(CELLS.1) {
        let text = noise_from(seed + line, 100 * 8);
        for (at, pixels) in text.chunks(400).enumerate() {
            let start = (line * CELL.1) as usize * row + (8 + at) * row + 400;
            rgba[start..start + 400].copy_from_slice(pixels);
        }
    }
    rgba
}

struct Scene(KittyFramePlan);

impl Scene {
    fn new() -> Self {
        let mut plan = bridge_plan(ClipRect::new(0, 0, 8, 16), None);
        plan.resources.clear();
        plan.placements.clear();
        (plan.geometry.columns, plan.geometry.rows) = CELLS;
        (plan.geometry.cell_width, plan.geometry.cell_height) = CELL;
        (plan.geometry.window_width, plan.geometry.window_height) = WINDOW;
        plan.may_wait = true;
        Self(plan)
    }

    /// Put `rgba` in the cells from `(column, row)`, `width` pixels wide. Like the engine's, its
    /// identity `id` is another one wherever its content is.
    fn with(mut self, id: u64, (column, row): (u32, u32), width: u32, rgba: Vec<u8>) -> Self {
        let height = u32::try_from(rgba.len()).expect("small") / 4 / width;
        let left = i32::try_from(column * CELL.0).expect("small");
        let top = i32::try_from(row * CELL.1).expect("small");
        let rect = ClipRect::new(left, top, width, height);
        let order = self.0.placements.len() as u64;
        let resource = KittyFrameResource { id, generation: id, width, height, rgba: rgba.into() };
        self.0.resources.push(resource);
        self.0.placements.push(KittyFramePlacement {
            id: order + 1,
            resource_id: id,
            resource_generation: id,
            destination: rect,
            visible_destination: Some(rect),
            crop: None,
            z_index: i32::try_from(order).expect("small"),
            source_order: order,
            alpha: 255,
            text_layer: crate::PlacementTextLayer::BelowText,
        });
        self
    }

    fn plan(mut self) -> KittyFramePlan {
        self.0.split_oversized_resources(&mut KittyPictureFacts::default());
        self.0
    }
}

struct Terminal {
    bridge: KittyFrameBridge,
    text: TerminalTextGeometryCapabilities,
    graphics: KittyProbeCapabilities,
}

impl Terminal {
    /// A terminal that shows `plan` whole.
    fn showing(plan: &KittyFramePlan) -> Self {
        let (text, graphics) = window_proof();
        let mut terminal = Self { bridge: KittyFrameBridge::new(), text, graphics };
        for _ in 0..40 {
            terminal.write(plan, b"page");
            if terminal.bridge.deferred_placement_count(plan) == 0 {
                terminal.write(plan, b"page");
                return terminal;
            }
        }
        panic!("the page never stands in pictures");
    }

    fn write(&mut self, plan: &KittyFramePlan, cells: &[u8]) -> Vec<u8> {
        let (next, envelope) = self
            .bridge
            .prepare(cells, plan, Some(&self.text), Some(&self.graphics))
            .expect("frame");
        self.bridge = next;
        let live = self
            .bridge
            .images
            .residencies()
            .map(|image| (image.dimensions().width * image.dimensions().height * 4) as usize)
            .sum::<usize>();
        assert!(live <= self.bridge.resource_budget.quota, "{live} bytes of live images");
        envelope.as_bytes().to_vec()
    }

    /// Send some images `plan` needs, if it waits for them. Returns the bytes.
    fn send_ahead(&mut self, plan: &KittyFramePlan) -> Option<Vec<u8>> {
        assert_eq!(self.bridge.deferred_source_orders(plan), BTreeSet::new(), "no cells");
        match self.bridge.prepare_images_ahead(plan, &self.graphics, usize::MAX).expect("images") {
            KittyImagesAhead::Part(next, envelope) => {
                assert_eq!(self.bridge.placement_tokens, next.placement_tokens, "nothing moves");
                let bytes = envelope.as_bytes().to_vec();
                assert_eq!(count(&bytes, b"a=p,"), 0);
                assert!(count(&bytes, b"a=t,") > 0, "every write brings the frame nearer");
                self.bridge = *next;
                Some(bytes)
            }
            KittyImagesAhead::Ready => None,
            other => panic!("the frame does not wait: {other:?}"),
        }
    }

    /// Send the images of `plan` ahead and then the frame.
    fn show(&mut self, plan: &KittyFramePlan) -> Vec<Vec<u8>> {
        let mut writes = Vec::new();
        while let Some(write) = self.send_ahead(plan) {
            writes.push(write);
        }
        writes.push(self.write(plan, b"next"));
        for write in &writes {
            assert!(write.len() < LARGEST_WRITE, "{} bytes", write.len());
        }
        assert!(self.bridge.placement_tokens.len() >= plan.placements.len());
        writes
    }
}

fn count(bytes: &[u8], needle: &[u8]) -> usize {
    bytes.windows(needle.len()).filter(|window| *window == needle).count()
}

/// The page under the shade of a dialog, and the dialog.
fn dialog(seed: u32, letter: bool) -> KittyFramePlan {
    let mut shaded = page(20, seed);
    if letter {
        let at = (WINDOW.0 * 20 + 2000) as usize * 4;
        shaded[at..at + 40].fill(255);
    }
    Scene::new()
        .with(1, (0, 0), WINDOW.0, page(40, 1))
        .with(if letter { 3 } else { 2 }, (0, 0), WINDOW.0, shaded)
        .with(4, (80, 20), 340, [90, 90, 90, 255].repeat(340 * 370))
        .plan()
}

fn bare_page() -> KittyFramePlan {
    Scene::new().with(1, (0, 0), WINDOW.0, page(40, 1)).plan()
}

#[test]
fn a_dialog_over_a_large_window_appears_whole_and_the_page_stays_until_then() {
    let mut terminal = Terminal::showing(&bare_page());
    let writes = terminal.show(&dialog(100, false));
    assert!(writes.len() > 2, "more than one write may hold: {}", writes.len());
    let writes = terminal.show(&bare_page());
    assert_eq!(writes.len(), 1, "the page is still there when the dialog closes");
    assert_eq!(count(&writes[0], b"a=t,"), 0);
}

#[test]
fn a_letter_typed_while_a_dialog_is_on_its_way_sends_nothing_again() {
    let mut terminal = Terminal::showing(&bare_page());
    let first = dialog(100, false);
    let mut uploads = 0;
    for _ in 0..2 {
        let write = terminal.send_ahead(&first).expect("more than one write holds");
        uploads += count(&write, b"a=t,");
    }

    let typed = dialog(100, true);
    uploads += terminal.show(&typed).iter().map(|write| count(write, b"a=t,")).sum::<usize>();
    assert_eq!(uploads, typed.resources.len() - bare_page().resources.len());
}

#[test]
fn a_letter_in_a_surface_as_large_as_the_window_is_one_small_write() {
    let mut terminal = Terminal::showing(&bare_page());
    terminal.show(&dialog(100, false));
    let writes = terminal.show(&dialog(100, true));
    assert_eq!(writes.len(), 1);
    assert_eq!(count(&writes[0], b"a=t,"), 0);
    assert!(writes[0].len() < 8 * 1024, "{} bytes", writes[0].len());
}

#[test]
fn a_photograph_does_not_keep_the_rest_of_the_page_waiting() {
    let mut terminal = Terminal::showing(&bare_page());
    let plan = Scene::new()
        .with(1, (0, 0), WINDOW.0, page(40, 1))
        .with(7, (40, 10), 680, noise_from(9, 680 * 740))
        .with(8, (2, 2), 34, [200, 0, 0, 255].repeat(34 * 37))
        .plan();
    assert_eq!(terminal.bridge.deferred_source_orders(&plan), BTreeSet::new());
    assert!(terminal.send_ahead(&plan).is_none(), "what is not the photograph is shown");
    terminal.write(&plan, b"next");
    let parts = plan.placements.iter().filter(|placement| placement.engine_source_order() == 1);
    let missing = plan.placements.len() - parts.count();
    assert_eq!(terminal.bridge.placement_tokens.len(), missing);

    let mut owed = terminal.bridge.owed_images();
    while owed > 0 {
        terminal.write(&plan, b"");
        assert!(terminal.bridge.owed_images() < owed, "every write brings it nearer");
        owed = terminal.bridge.owed_images();
    }
    assert_eq!(terminal.bridge.placement_tokens.len(), plan.placements.len());
}

#[test]
fn a_window_that_is_new_with_every_frame_is_sent_in_small_writes() {
    let mut terminal = Terminal::showing(&bare_page());
    terminal.graphics.frame_edit.state = CapabilityEvidence::Unsupported;
    for frame in 0_u32..3 {
        let plan = Scene::new()
            .with(u64::from(frame) + 10, (0, 0), WINDOW.0, page(50, frame * 1000 + 100))
            .plan();
        let writes = terminal.show(&plan).len();
        assert!((2..10).contains(&writes), "{writes} writes");
    }
}

/// A list of lines over the page, scrolled down by `offset` of them, and a spinner beside it.
fn list(offset: u32, turn: u32) -> Scene {
    (0..50).fold(
        Scene::new().with(1, (0, 0), WINDOW.0, page(40, 1)).with(
            u64::from(900 + turn),
            (190, 0),
            17,
            [u8::try_from(turn).expect("small"), 0, 0, 255].repeat(17 * 37),
        ),
        |scene, row| {
            let line = offset + row;
            scene.with(u64::from(100 + line), (2, row + 2), 680, noise_from(line + 7, 680 * 2))
        },
    )
}

#[test]
fn a_list_that_scrolls_moves_with_every_frame_and_is_whole_soon_after() {
    let mut terminal = Terminal::showing(&list(0, 0).plan());
    let mut plan = list(0, 0).plan();
    for step in 1..6 {
        plan = list(step * 20, 0).plan();
        let waits = terminal.bridge.prepare_images_ahead(&plan, &terminal.graphics, usize::MAX);
        assert!(matches!(waits, Ok(KittyImagesAhead::NotAwaited)), "step {step} is shown at once");
        let shown = terminal.bridge.placement_tokens.clone();
        terminal.write(&plan, b"step");
        assert_ne!(terminal.bridge.placement_tokens, shown);
    }
    let mut writes = 0;
    while terminal.bridge.deferred_placement_count(&plan) > 0 {
        terminal.write(&plan, b"");
        writes += 1;
    }
    assert!(writes < 6, "cells stayed for {writes} writes");
}

#[test]
fn a_dialog_waits_for_its_pictures_while_a_spinner_turns_under_it() {
    let dialog = |turn| {
        list(0, turn)
            .with(4000, (0, 0), WINDOW.0, page(20, 5000))
            .with(4001, (80, 20), 340, [90, 90, 90, 255].repeat(340 * 370))
            .plan()
    };
    let mut terminal = Terminal::showing(&list(0, 0).plan());
    for turn in 1..=2 {
        assert!(terminal.send_ahead(&dialog(turn)).is_some(), "turn {turn}");
    }
    terminal.show(&dialog(2));
}
