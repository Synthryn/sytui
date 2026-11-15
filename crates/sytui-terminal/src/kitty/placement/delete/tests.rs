use super::*;
use crate::testing::{FakeTerminalIo, FakeTerminalPlatform};
use crate::{
    GraphicsEncoding, GraphicsResourceId, GraphicsResourceInput, GraphicsResourceKind,
    GraphicsResourceLedger, KittyFormat, TerminalPlacementGeometry, TerminalPlacementSpec,
};

struct Fixture {
    resources: GraphicsResourceLedger,
    images: TerminalImageResidencyLedger,
    placements: TerminalPlacementLedger,
    image: TerminalImageResidency,
    first: TerminalPlacement,
    second: TerminalPlacement,
}

fn fixture() -> Fixture {
    let mut resources = GraphicsResourceLedger::new();
    let bytes = [7_u8; 16];
    let key = resources
        .insert(GraphicsResourceInput::new(
            GraphicsResourceId::new(1).expect("resource id"),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            2,
            2,
            &bytes,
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
    Fixture { resources, images, placements, image, first, second }
}

#[test]
fn owned_selectors_encode_exact_wire_fields() {
    let image = KittyImageId::new(9).expect("image id");
    let placement = KittyPlacementId::new(4).expect("placement id");
    let cases = [
        (KittyDeleteRequest::image(image), b"\x1b_Ga=d,i=9,d=i\x1b\\".as_slice()),
        (
            KittyDeleteRequest::placement(image, placement),
            b"\x1b_Ga=d,i=9,p=4,d=i\x1b\\".as_slice(),
        ),
        (KittyDeleteRequest::free_image(image), b"\x1b_Ga=d,i=9,d=I\x1b\\".as_slice()),
    ];
    for (request, expected) in cases {
        assert_eq!(request.encode(), Ok(expected.to_vec()));
    }
}

#[test]
fn selector_requirements_fail_closed() {
    assert!(matches!(
        KittyDeleteRequest::new(KittyDeleteTarget::Image).encode(),
        Err(KittyDeleteError::MissingField { field: KittyDeleteField::ImageId, .. })
    ));
    assert!(matches!(
        KittyDeleteRequest::new(KittyDeleteTarget::FreeImage).encode(),
        Err(KittyDeleteError::MissingField { field: KittyDeleteField::ImageId, .. })
    ));
}

#[test]
fn placement_delete_keeps_image_and_immutable_content() {
    let mut fixture = fixture();
    let key = fixture.image.resource();
    let bytes_before = fixture.resources.bytes(key).expect("resource bytes").to_vec();
    let mut plan = KittyDeletePlan::for_placement(fixture.first).expect("delete plan");
    assert_eq!(plan.commands().count(), 1);
    assert!(plan.acknowledge_current(&mut fixture.images, &mut fixture.placements).is_ok());
    assert!(!fixture.placements.contains(&fixture.images, fixture.first.id()));
    assert_eq!(fixture.images.lookup(fixture.image.key()), Ok(fixture.image));
    assert_eq!(fixture.resources.bytes(key), Ok(bytes_before.as_slice()));
}

#[test]
fn image_cleanup_orders_placements_before_data_free_and_is_repeatable() {
    let mut fixture = fixture();
    let placements = [fixture.second, fixture.first];
    let mut plan = KittyDeletePlan::for_image(fixture.image, placements).expect("delete plan");
    let expected = [
        b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\".as_slice(),
        b"\x1b_Ga=d,i=1,p=2,d=i\x1b\\".as_slice(),
        b"\x1b_Ga=d,i=1,d=I\x1b\\".as_slice(),
    ];
    assert_eq!(
        plan.commands().map(|command| command.encode().expect("command")).collect::<Vec<_>>(),
        expected
    );
    assert_eq!(plan.acknowledge_all(&mut fixture.images, &mut fixture.placements), 3);
    assert!(plan.is_complete());
    assert!(fixture.placements.is_empty(&fixture.images));
    assert!(fixture.images.lookup(fixture.image.key()).expect("image").is_lost());

    let mut retry = KittyDeletePlan::for_image(fixture.image, placements).expect("retry plan");
    assert_eq!(retry.acknowledge_all(&mut fixture.images, &mut fixture.placements), 3);
    assert!(retry.is_complete());
}

#[test]
fn replacement_plan_fences_old_placements_and_preserves_new_generation() {
    let mut fixture = fixture();
    let replacement = fixture
        .resources
        .replace(GraphicsResourceInput::new(
            GraphicsResourceId::new(1).expect("resource id"),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            2,
            2,
            &[8_u8; 16],
        ))
        .expect("replacement");
    let mut plan =
        KittyDeletePlan::for_replacement(&fixture.images, &mut fixture.placements, replacement)
            .expect("replacement plan");
    let new_image = fixture.images.upload(replacement, KittyFormat::Rgba).expect("new image");
    assert_ne!(new_image.image_id(), fixture.image.image_id());
    assert_eq!(plan.acknowledge_all(&mut fixture.images, &mut fixture.placements), 3);
    assert!(!fixture.placements.contains(&fixture.images, fixture.first.id()));
    assert_eq!(fixture.images.lookup(new_image.key()), Ok(new_image));
}

#[test]
fn stale_plan_cannot_delete_ids_reused_after_a_session_reset() {
    let mut fixture = fixture();
    let mut plan = KittyDeletePlan::for_image(fixture.image, [fixture.first]).expect("plan");
    fixture.images.reset();
    fixture.placements.reset();
    let current_image =
        fixture.images.upload(fixture.image.resource(), KittyFormat::Rgba).expect("current image");
    let current = fixture
        .placements
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(current_image, TerminalPlacementGeometry::new(2, 0, 1, 1)),
        )
        .expect("current placement");

    assert!(matches!(
        plan.acknowledge_current(&mut fixture.images, &mut fixture.placements),
        Err(KittyDeleteError::StaleSession { .. })
    ));
    assert_eq!(fixture.placements.lookup(&fixture.images, current.id()), Ok(current));
    assert_eq!(fixture.images.lookup(current_image.key()), Ok(current_image));
}

#[test]
fn interrupted_cleanup_keeps_step_pending_until_a_complete_frame_writes() {
    let mut fixture = fixture();
    let mut plan = KittyDeletePlan::for_image(fixture.image, [fixture.first, fixture.second])
        .expect("delete plan");
    let first_len = plan.current().map_or(0, |command| command.encode().expect("command").len());
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(first_len / 2, crate::TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open_headless(io, platform).expect("headless session");

    assert!(
        plan.write_current(&mut session, &mut fixture.images, &mut fixture.placements).is_err()
    );
    assert_eq!(plan.remaining(), 3);
    assert!(fixture.placements.contains(&fixture.images, fixture.first.id()));
    assert!(plan.write_pending(&mut session, &mut fixture.images, &mut fixture.placements).is_ok());
    assert!(plan.is_complete());
    assert!(fixture.placements.is_empty(&fixture.images));
}

impl KittyDeletePlan {
    fn acknowledge_all(
        &mut self,
        images: &mut TerminalImageResidencyLedger,
        placements: &mut TerminalPlacementLedger,
    ) -> usize {
        let mut count = 0;
        while self.acknowledge_current(images, placements).unwrap_or(false) {
            count += 1;
        }
        count
    }
}
