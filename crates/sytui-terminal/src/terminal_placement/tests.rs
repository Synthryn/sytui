use super::*;
use crate::{
    CropRect, GraphicsEncoding, GraphicsResourceId, GraphicsResourceInput, GraphicsResourceKind,
    GraphicsResourceLedger, PlacementOffset, PlacementSize, TerminalImageResidency,
    TerminalImageResidencyError, TerminalImageResidencyLedger,
};

struct Fixture {
    resources: GraphicsResourceLedger,
    images: TerminalImageResidencyLedger,
    image: TerminalImageResidency,
}

fn fixture() -> Fixture {
    let mut resources = GraphicsResourceLedger::new();
    let bytes = [1_u8; 256];
    let key = resources
        .insert(GraphicsResourceInput::new(
            GraphicsResourceId::new(1).expect("resource id"),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            8,
            8,
            &bytes,
        ))
        .expect("resource");
    let mut images = TerminalImageResidencyLedger::new();
    let image = images.upload(key, crate::KittyFormat::Rgba).expect("image");
    Fixture { resources, images, image }
}

fn second_image(fixture: &mut Fixture) -> TerminalImageResidency {
    let bytes = [2_u8; 256];
    let key = fixture
        .resources
        .insert(GraphicsResourceInput::new(
            GraphicsResourceId::new(2).expect("resource id"),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            8,
            8,
            &bytes,
        ))
        .expect("resource");
    fixture.images.upload(key, crate::KittyFormat::Rgba).expect("image")
}

#[test]
fn create_update_move_and_delete_preserve_identity() {
    let fixture = fixture();
    let mut ledger = TerminalPlacementLedger::new();
    let created = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(1, -2, 3, 4))
                .with_crop(CropRect::new(1, 2, 4, 5))
                .with_z_index(-7),
        )
        .expect("placement");
    let updated = ledger
        .update(
            &fixture.images,
            created,
            TerminalPlacementUpdate::empty()
                .with_position(PlacementOffset::new(5, 6))
                .with_z_index(9),
        )
        .expect("update");
    assert_eq!(updated.id(), created.id());
    assert_eq!(updated.position(), PlacementOffset::new(5, 6));
    assert_eq!(updated.z_index(), 9);
    let moved =
        ledger.move_placement(&fixture.images, updated, PlacementOffset::new(-3, 4)).expect("move");
    assert_eq!(moved.id(), created.id());
    assert_eq!(moved.geometry().size(), PlacementSize::new(3, 4));
    assert_eq!(ledger.delete(moved), Ok(moved));
    assert!(ledger.is_empty(&fixture.images));
}

#[test]
fn multiple_placements_share_image_and_delete_is_independent() {
    let fixture = fixture();
    let mut ledger = TerminalPlacementLedger::new();
    let first = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
        )
        .expect("first");
    let second = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(2, 0, 1, 1)),
        )
        .expect("second");
    assert_ne!(first.id(), second.id());
    assert_eq!(first.image_id(), second.image_id());
    ledger.delete(first).expect("delete");
    assert_eq!(ledger.lookup(&fixture.images, second.id()), Ok(second));
    assert_eq!(fixture.images.lookup(fixture.image.key()), Ok(fixture.image));
}

#[test]
fn reset_fences_old_tokens_and_restarts_ids() {
    let mut fixture = fixture();
    let mut ledger = TerminalPlacementLedger::new();
    let old = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
        )
        .expect("old");
    ledger.reset();
    fixture.images.reset();
    let image = fixture
        .images
        .upload(fixture.image.resource(), crate::KittyFormat::Rgba)
        .expect("current image");
    let current = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
        )
        .expect("current");
    assert_eq!(old.id(), current.id());
    assert_ne!(old.session_generation(), current.session_generation());
    assert!(matches!(ledger.delete(old), Err(TerminalPlacementError::StaleSession { .. })));
    assert_eq!(ledger.lookup(&fixture.images, current.id()), Ok(current));
}

#[test]
fn bounds_are_checked_before_id_allocation() {
    let fixture = fixture();
    let limits = TerminalPlacementLimits::with_bounds(1, 9, 10).expect("limits");
    let mut ledger = TerminalPlacementLedger::with_limits(limits).expect("ledger");
    let first = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
        )
        .expect("first");
    assert_eq!(
        ledger.create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
        ),
        Err(TerminalPlacementError::PlacementLimitExceeded { actual: 2, maximum: 1 })
    );
    ledger.delete(first).expect("delete");
    let reused = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
        )
        .expect("reused");
    assert_eq!(reused.id().get(), 10);
}

#[test]
fn id_exhaustion_is_explicit() {
    let fixture = fixture();
    let limits = TerminalPlacementLimits::with_bounds(2, 1, 1).expect("limits");
    let mut ledger = TerminalPlacementLedger::with_limits(limits).expect("ledger");
    let first = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
        )
        .expect("first");
    assert_eq!(
        ledger.create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(1, 0, 1, 1)),
        ),
        Err(TerminalPlacementError::IdExhausted)
    );
    assert_eq!(ledger.lookup(&fixture.images, first.id()), Ok(first));
}

#[test]
fn invalid_state_does_not_consume_an_id() {
    let fixture = fixture();
    let limits = TerminalPlacementLimits::with_bounds(2, 7, 8).expect("limits");
    let mut ledger = TerminalPlacementLedger::with_limits(limits).expect("ledger");
    assert_eq!(
        ledger.create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(0, 0, 0, 1)),
        ),
        Err(TerminalPlacementError::InvalidGeometry)
    );
    assert_eq!(
        ledger.create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(0, 0, 1, 1))
                .with_crop(CropRect::new(7, 7, 2, 2)),
        ),
        Err(TerminalPlacementError::InvalidCrop)
    );
    let placement = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
        )
        .expect("placement");
    assert_eq!(placement.id().get(), 7);
}

#[test]
fn lost_image_invalidates_existing_placement_on_update() {
    let mut fixture = fixture();
    let mut ledger = TerminalPlacementLedger::new();
    let placement = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
        )
        .expect("placement");
    fixture.images.mark_lost(fixture.image).expect("loss");
    assert_eq!(
        ledger.update(&fixture.images, placement, TerminalPlacementUpdate::empty()),
        Err(TerminalPlacementError::ImageLost { image_id: fixture.image.image_id() })
    );
    assert!(!ledger.contains(&fixture.images, placement.id()));
}

#[test]
fn replaced_image_invalidates_existing_placement_on_update() {
    let mut fixture = fixture();
    let mut ledger = TerminalPlacementLedger::new();
    let placement = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
        )
        .expect("placement");
    let replacement = fixture
        .resources
        .replace(GraphicsResourceInput::new(
            GraphicsResourceId::new(1).expect("resource id"),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            8,
            8,
            &[2_u8; 256],
        ))
        .expect("replacement");
    fixture.images.upload(replacement, crate::KittyFormat::Rgba).expect("replacement image");
    assert!(matches!(
        ledger.update(&fixture.images, placement, TerminalPlacementUpdate::empty()),
        Err(TerminalPlacementError::ImageResidency(
            TerminalImageResidencyError::StaleGeneration { .. }
        ))
    ));
    assert!(!ledger.contains(&fixture.images, placement.id()));
}

#[test]
fn evicted_image_invalidates_existing_placement_on_update() {
    let mut fixture = fixture();
    let mut ledger = TerminalPlacementLedger::new();
    let placement = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
        )
        .expect("placement");
    fixture.images.reset();
    assert!(matches!(
        ledger.update(&fixture.images, placement, TerminalPlacementUpdate::empty()),
        Err(TerminalPlacementError::StaleSession { .. })
    ));
    assert!(!ledger.contains(&fixture.images, placement.id()));
}

#[test]
fn observations_remove_all_placements_for_a_lost_image() {
    let mut fixture = fixture();
    let mut ledger = TerminalPlacementLedger::new();
    let first = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
        )
        .expect("first");
    let second = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(1, 0, 1, 1)),
        )
        .expect("second");
    fixture.images.mark_lost(fixture.image).expect("loss");

    assert_eq!(ledger.stats(&fixture.images).placements, 0);
    assert_eq!(ledger.len(&fixture.images), 0);
    assert!(!ledger.contains(&fixture.images, first.id()));
    assert!(ledger.placements(&fixture.images).next().is_none());
    assert!(matches!(
        ledger.lookup(&fixture.images, second.id()),
        Err(TerminalPlacementError::Missing { .. })
    ));

    let replacement = fixture
        .images
        .upload(fixture.image.resource(), crate::KittyFormat::Rgba)
        .expect("replacement image");
    let current = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(replacement, TerminalPlacementGeometry::new(2, 0, 1, 1)),
        )
        .expect("replacement placement");
    assert_eq!(current.id().get(), 3);
}

#[test]
fn observations_keep_unrelated_placements_when_an_image_is_replaced() {
    let mut fixture = fixture();
    let other_image = second_image(&mut fixture);
    let mut ledger = TerminalPlacementLedger::new();
    let first = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
        )
        .expect("first");
    let second = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(1, 0, 1, 1)),
        )
        .expect("second");
    let unrelated = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(other_image, TerminalPlacementGeometry::new(2, 0, 1, 1)),
        )
        .expect("unrelated");
    let replacement = fixture
        .resources
        .replace(GraphicsResourceInput::new(
            GraphicsResourceId::new(1).expect("resource id"),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            8,
            8,
            &[3_u8; 256],
        ))
        .expect("replacement");
    fixture.images.upload(replacement, crate::KittyFormat::Rgba).expect("replacement image");

    assert!(!ledger.contains(&fixture.images, first.id()));
    assert!(!ledger.contains(&fixture.images, second.id()));
    assert_eq!(ledger.len(&fixture.images), 1);
    assert_eq!(ledger.stats(&fixture.images).placements, 1);
    assert_eq!(ledger.lookup(&fixture.images, unrelated.id()), Ok(unrelated));
    let fresh_image = fixture
        .images
        .upload(replacement, crate::KittyFormat::Rgba)
        .expect("reuse replacement image");
    let fresh = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fresh_image, TerminalPlacementGeometry::new(3, 0, 1, 1)),
        )
        .expect("fresh");
    assert_eq!(fresh.id().get(), 4);
}

#[test]
fn reset_observation_invalidates_all_and_allows_fenced_id_reuse() {
    let mut fixture = fixture();
    let mut ledger = TerminalPlacementLedger::new();
    let first = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
        )
        .expect("first");
    let second = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(fixture.image, TerminalPlacementGeometry::new(1, 0, 1, 1)),
        )
        .expect("second");
    fixture.images.reset();
    assert_eq!(ledger.len(&fixture.images), 0);
    assert_eq!(ledger.stats(&fixture.images).placements, 0);
    assert!(ledger.placements(&fixture.images).next().is_none());
    assert!(matches!(
        ledger.lookup(&fixture.images, first.id()),
        Err(TerminalPlacementError::Missing { .. })
    ));

    ledger.reset();
    let image = fixture
        .images
        .upload(fixture.image.resource(), crate::KittyFormat::Rgba)
        .expect("current image");
    let current = ledger
        .create(
            &fixture.images,
            TerminalPlacementSpec::new(image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
        )
        .expect("current");
    assert_eq!(current.id(), first.id());
    assert!(matches!(ledger.delete(second), Err(TerminalPlacementError::StaleSession { .. })));
    assert_eq!(ledger.lookup(&fixture.images, current.id()), Ok(current));
}
