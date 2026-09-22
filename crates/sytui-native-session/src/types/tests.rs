use super::{NativeGeometryWitness, NativeInteractionGeometry};

#[test]
fn geometry_witness_requires_matching_commit_and_viewport() {
    let geometry = NativeInteractionGeometry {
        geometry_hash: String::from("hash"),
        witness: NativeGeometryWitness {
            transaction: String::from("1"),
            session_generation: String::from("2"),
            scene_revision: String::from("3"),
            root_epoch: String::from("4"),
            columns: 80,
            rows: 24,
        },
        active_conditions: Vec::new(),
        placements: Vec::new(),
        hit_regions: Vec::new(),
    };

    assert!(geometry.witness_matches(1, 2, 3, 4, 80, 24));
    assert!(!geometry.witness_matches(5, 2, 3, 4, 80, 24));
    assert!(!geometry.witness_matches(1, 5, 3, 4, 80, 24));
    assert!(!geometry.witness_matches(1, 2, 5, 4, 80, 24));
    assert!(!geometry.witness_matches(1, 2, 3, 5, 80, 24));
    assert!(!geometry.witness_matches(1, 2, 3, 4, 81, 24));
    assert!(!geometry.witness_matches(1, 2, 3, 4, 80, 25));
}
