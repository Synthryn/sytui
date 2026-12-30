//! What a terminal shows after the graphics commands of each frame.

use std::collections::BTreeMap;

use sytui_engine::{GraphicsFramePlan, GraphicsFrameResource, PaintRect, PaintResourceRef};

use super::{
    KittyQueryId, KittyTransferFrame, KittyTransferPayload, TransferLimits, TransferMedia,
};

const CELL: (i32, i32) = (8, 16);

/// The part of an image that is drawn, and the one-based cell it is drawn at.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Shown {
    resource: PaintResourceRef,
    /// Row, then column.
    cursor: (i32, i32),
    /// Left, top, width and height within the image.
    source: (i32, i32, i32, i32),
}

/// The images a terminal holds by image id, and its placements by placement id with their z-index.
#[derive(Default)]
pub(super) struct ShownPictures {
    images: BTreeMap<i32, PaintResourceRef>,
    placements: BTreeMap<i32, (i32, Shown)>,
}

impl ShownPictures {
    /// Takes the commands of one frame, whose uploads must be the pixels of `plan`.
    pub(super) fn draw(&mut self, commands: &[Vec<u8>], plan: &GraphicsFramePlan) {
        for command in commands {
            let text = std::str::from_utf8(command).expect("ASCII command");
            let (cursor, control) = text.split_once("\x1b_G").expect("graphics command");
            let control = control.split([';', '\x1b']).next().expect("control data");
            let fields: BTreeMap<&str, &str> =
                control.split(',').filter_map(|field| field.split_once('=')).collect();
            let number = |name| fields[name].parse::<i32>().expect("number");
            // Kitty takes a source offset that is left out as zero.
            let offset = |name| if fields.contains_key(name) { number(name) } else { 0 };
            let image = number("i");
            match (fields["a"], fields.get("d").copied()) {
                ("t", _) => {
                    let sent = plan
                        .resources()
                        .iter()
                        .find(|resource| upload(resource, image) == [command.as_slice()])
                        .expect("an upload holds a picture of the plan");
                    assert_eq!(self.images.insert(image, sent.resource()), None, "a new image id");
                }
                ("p", _) => {
                    let (row, column) = cursor
                        .strip_prefix("\x1b[")
                        .and_then(|cursor| cursor.strip_suffix('H'))
                        .and_then(|cursor| cursor.split_once(';'))
                        .expect("a placement follows its cursor position");
                    let shown = Shown {
                        resource: self.images[&image],
                        cursor: (row.parse().expect("row"), column.parse().expect("column")),
                        source: (offset("x"), offset("y"), number("w"), number("h")),
                    };
                    self.placements.insert(number("p"), (number("z"), shown));
                }
                ("d", Some("i")) => {
                    self.placements.remove(&number("p")).expect("a placement on the screen");
                }
                ("d", Some("I")) => {
                    let freed = self.images.remove(&image).expect("an image the terminal holds");
                    assert!(
                        self.placements.values().all(|(_, shown)| shown.resource != freed),
                        "an image is freed after its placements"
                    );
                }
                _ => panic!("unexpected graphics command {control}"),
            }
        }
    }

    /// The screen shows the pictures of `plan`, those that overlap in its order, and no other image
    /// is held.
    pub(super) fn assert_shows(&self, plan: &GraphicsFramePlan) {
        let mut planned: Vec<_> = plan
            .placements()
            .iter()
            .filter_map(|placement| Some((placement, placement.visible_destination()?)))
            .collect();
        planned.sort_by_key(|(placement, _)| placement.z_index());
        let planned: Vec<_> = planned
            .into_iter()
            .map(|(placement, visible)| {
                let whole = placement.destination();
                let size = |length: u32| i32::try_from(length).expect("length");
                let shown = Shown {
                    resource: placement.resource(),
                    cursor: (visible.y / CELL.1 + 1, visible.x / CELL.0 + 1),
                    source: (
                        visible.x - whole.x,
                        visible.y - whole.y,
                        size(visible.width),
                        size(visible.height),
                    ),
                };
                (shown, visible)
            })
            .collect();
        assert_eq!(self.placements.len(), planned.len(), "{:?} for {planned:?}", self.placements);
        let level = |picture: &Shown| {
            let mut placed = self.placements.values();
            let (z, _) = placed.find(|(_, shown)| shown == picture).expect("a planned picture");
            *z
        };
        for (index, (over, bounds)) in planned.iter().enumerate() {
            let top = level(over);
            for (under, _) in planned[..index].iter().filter(|(_, below)| overlap(*bounds, *below))
            {
                assert!(level(under) < top, "{over:?} over {under:?}");
            }
        }
        let mut held: Vec<_> = self.images.values().copied().collect();
        let mut resources: Vec<_> =
            plan.resources().iter().map(GraphicsFrameResource::resource).collect();
        held.sort();
        resources.sort();
        assert_eq!(held, resources, "the terminal holds the images of the plan alone");
    }
}

fn overlap(a: PaintRect, b: PaintRect) -> bool {
    let apart = |(start, length): (i32, u32), (other, other_length): (i32, u32)| {
        start.saturating_add_unsigned(length) <= other
            || other.saturating_add_unsigned(other_length) <= start
    };
    !apart((a.x, a.width), (b.x, b.width)) && !apart((a.y, a.height), (b.y, b.height))
}

/// The commands that send `resource` as `image`.
fn upload(resource: &GraphicsFrameResource, image: i32) -> Vec<Vec<u8>> {
    let payload = KittyTransferPayload::rgba(resource.width(), resource.height(), resource.rgba())
        .and_then(|payload| payload.compress())
        .expect("transfer payload");
    let id = KittyQueryId::new(u32::try_from(image).expect("positive id")).expect("image id");
    KittyTransferFrame::new(&payload, TransferLimits::default_for(TransferMedia::Chunked))
        .expect("transfer frame")
        .with_image_id(id)
        .expect("image transfer")
        .chunks()
        .map(ToOwned::to_owned)
        .collect()
}
