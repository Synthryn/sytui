use super::*;
use crate::{
    GraphicsEncoding, GraphicsResourceId, GraphicsResourceInput, GraphicsResourceKind,
    GraphicsResourceLedger, KittyFormat, TerminalImageResidencyLedger, TerminalPlacementGeometry,
    TerminalPlacementLedger, TerminalPlacementSpec,
};

struct Fixture {
    image: TerminalImageResidency,
    first: TerminalPlacement,
    second: TerminalPlacement,
}

fn fixture() -> Fixture {
    let mut resources = GraphicsResourceLedger::new();
    let key = resources
        .insert(&GraphicsResourceInput::new(
            GraphicsResourceId::new(1).expect("resource id"),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            2,
            2,
            &[7_u8; 16],
        ))
        .expect("resource");
    let mut images = TerminalImageResidencyLedger::new();
    let image = images.upload(key, KittyFormat::Rgba).expect("image");
    let mut placements = TerminalPlacementLedger::new();
    let first = placements
        .create(
            &images,
            TerminalPlacementSpec::new(image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
        )
        .expect("first placement");
    let second = placements
        .create(
            &images,
            TerminalPlacementSpec::new(image, TerminalPlacementGeometry::new(1, 0, 1, 1)),
        )
        .expect("second placement");
    Fixture { image, first, second }
}

fn wire(plan: &KittyDeletePlan) -> Vec<Vec<u8>> {
    plan.commands().map(|command| command.encode().expect("command")).collect()
}

#[test]
fn a_placement_plan_keeps_the_image_data() {
    let plan = KittyDeletePlan::for_placement(fixture().second).expect("plan");
    assert_eq!(wire(&plan), [b"\x1b_Ga=d,i=1,p=2,d=i\x1b\\".as_slice()]);
}

#[test]
fn an_image_plan_orders_placements_before_the_data_free() {
    let fixture = fixture();
    let plan =
        KittyDeletePlan::for_image(fixture.image, [fixture.second, fixture.first]).expect("plan");
    assert_eq!(
        wire(&plan),
        [
            b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\".as_slice(),
            b"\x1b_Ga=d,i=1,p=2,d=i\x1b\\".as_slice(),
            b"\x1b_Ga=d,i=1,d=I\x1b\\".as_slice(),
        ]
    );
}
