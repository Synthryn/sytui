use super::*;
use crate::canonical_style_catalog;

fn node(id: u64) -> RelationshipNode {
    RelationshipNode::new(
        NodeId::new(id).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn program(source: &str) -> StyleRelationshipProgram {
    compile_style_relationship_variant_source(source).expect("relationship program")
}

#[test]
fn compiler_retains_group_peer_order_and_dependencies() {
    let compiled = program("group-hover:bg-red peer-focus:bg-blue bg-green");
    assert_eq!(compiled.variants().len(), 3);
    assert_eq!(compiled.variants()[0].predicates()[0].kind(), StyleRelationshipKind::Group);
    assert_eq!(compiled.variants()[1].predicates()[0].kind(), StyleRelationshipKind::Peer);
    assert_eq!(compiled.dependencies().len(), 2);
    assert!(compiled.dependencies().is_frame_state_only());
}

#[test]
fn evaluation_requires_matching_ancestor_and_preceding_peer_state() {
    let mut index = StyleRelationshipIndex::new();
    let root = node(1);
    let peer = node(2);
    let target = node(3);
    index.create_root(root).expect("root");
    index.create_child(peer, root).expect("peer");
    index.create_child(target, root).expect("target");
    index.set_program(target, program("group-focus:bg-red peer-focus:bg-blue")).expect("program");
    assert_eq!(index.evaluate(target).expect("evaluation").active_tokens(), &[false, false]);
    index.set_state(root, StyleLocalVariantContext::new().with_focus(true)).expect("group");
    index.set_state(peer, StyleLocalVariantContext::new().with_focus(true)).expect("peer");
    assert_eq!(index.evaluate(target).expect("evaluation").active_tokens(), &[true, true]);
}

#[test]
fn state_change_invalidates_only_matching_reverse_dependents() {
    let mut index = StyleRelationshipIndex::new();
    let root = node(1);
    let peer = node(2);
    let target = node(3);
    let unrelated = node(4);
    index.create_root(root).expect("root");
    index.create_child(peer, root).expect("peer");
    index.create_child(target, root).expect("target");
    index.create_child(unrelated, root).expect("unrelated");
    index.set_program(target, program("peer-focus:bg-red")).expect("program");
    let changed =
        index.set_state(peer, StyleLocalVariantContext::new().with_focus(true)).expect("state");
    assert_eq!(changed.targets(), &[target]);
    assert!(!changed.contains(unrelated));
}

#[test]
fn reparenting_removes_stale_peer_dependency_edges() {
    let mut index = StyleRelationshipIndex::new();
    let first_root = node(1);
    let second_root = node(2);
    let source = node(3);
    let target = node(4);
    index.create_root(first_root).expect("first root");
    index.create_root(second_root).expect("second root");
    index.create_child(source, first_root).expect("source");
    index.create_child(target, first_root).expect("target");
    index.set_program(target, program("peer-focus:bg-red")).expect("program");
    index.set_state(source, StyleLocalVariantContext::new().with_focus(true)).expect("state");
    assert_eq!(index.evaluate(target).expect("evaluation").active_tokens(), &[true]);
    index.append(second_root, target).expect("reparent");
    assert!(
        index.dependents(source, Some(StyleRelationshipKind::Peer)).expect("dependents").is_empty()
    );
    assert_eq!(index.evaluate(target).expect("evaluation").active_tokens(), &[false]);
}

#[test]
fn rejected_cycle_depth_and_fanout_mutations_leave_index_unchanged() {
    let limits = StyleRelationshipLimits::new(8, 2, 2, 8).expect("limits");
    let mut index = StyleRelationshipIndex::with_limits(limits).expect("index");
    let root = node(1);
    let one = node(2);
    let two = node(3);
    let three = node(4);
    index.create_root(root).expect("root");
    index.create_child(one, root).expect("one");
    index.create_child(two, one).expect("two");
    assert!(index.create_child(three, two).is_err());
    assert!(index.append(one, root).is_err());
    assert!(index.create_child(node(5), root).is_ok());
    assert!(index.create_child(node(6), root).is_err());
    assert_eq!(index.parent(one).expect("parent"), Some(root));
}

#[test]
fn edge_limit_rejects_program_before_reverse_index_mutation() {
    let mut limits = StyleRelationshipLimits::new(8, 4, 4, 8).expect("limits");
    limits.max_edges = 1;
    let mut index = StyleRelationshipIndex::with_limits(limits).expect("index");
    let root = node(1);
    let first_peer = node(2);
    let second_peer = node(3);
    let target = node(4);
    index.create_root(root).expect("root");
    index.create_child(first_peer, root).expect("first peer");
    index.create_child(second_peer, root).expect("second peer");
    index.create_child(target, root).expect("target");
    let error = index
        .set_program(target, program("peer-focus:bg-red peer-selected:bg-blue"))
        .expect_err("edge bound");
    assert_eq!(error.kind(), StyleRelationshipErrorKind::EdgeLimitExceeded);
    assert!(
        index
            .dependents(first_peer, Some(StyleRelationshipKind::Peer))
            .expect("dependents")
            .is_empty()
    );
    assert_eq!(index.evaluate(target).expect("evaluation").active_tokens(), &[]);
}

#[test]
fn edge_limit_rejects_reparent_before_topology_or_edges_change() {
    let mut limits = StyleRelationshipLimits::new(8, 4, 4, 8).expect("limits");
    limits.max_edges = 1;
    let mut index = StyleRelationshipIndex::with_limits(limits).expect("index");
    let first_root = node(1);
    let second_root = node(2);
    let first_peer = node(3);
    let second_peer = node(4);
    let target = node(5);
    index.create_root(first_root).expect("first root");
    index.create_root(second_root).expect("second root");
    index.create_child(target, first_root).expect("target");
    index.create_child(first_peer, second_root).expect("first peer");
    index.create_child(second_peer, second_root).expect("second peer");
    index.set_program(target, program("peer-focus:bg-red")).expect("program");
    let error = index.append(second_root, target).expect_err("edge bound");
    assert_eq!(error.kind(), StyleRelationshipErrorKind::EdgeLimitExceeded);
    assert_eq!(index.parent(target).expect("parent"), Some(first_root));
    assert_eq!(index.children(second_root).expect("children"), vec![first_peer, second_peer]);
    assert!(
        index
            .dependents(first_peer, Some(StyleRelationshipKind::Peer))
            .expect("dependents")
            .is_empty()
    );
    assert_eq!(index.evaluate(target).expect("evaluation").active_tokens(), &[false]);
}

#[test]
fn source_secondary_index_skips_unrelated_reverse_keys() {
    let mut index = StyleRelationshipIndex::new();
    let root = node(1);
    let source = node(2);
    let target = node(3);
    let unrelated_root = node(4);
    let unrelated_source = node(5);
    let unrelated_target = node(6);
    index.create_root(root).expect("root");
    index.create_child(source, root).expect("source");
    index.create_child(target, root).expect("target");
    index.create_root(unrelated_root).expect("unrelated root");
    index.create_child(unrelated_source, unrelated_root).expect("unrelated source");
    index.create_child(unrelated_target, unrelated_root).expect("unrelated target");
    index.set_program(target, program("peer-focus:bg-red")).expect("target program");
    index
        .set_program(unrelated_target, program("peer-selected:bg-blue"))
        .expect("unrelated program");
    index.reset_visit_stats();
    let changed =
        index.set_state(source, StyleLocalVariantContext::new().with_focus(true)).expect("state");
    assert_eq!(changed.targets(), &[target]);
    assert_eq!(index.visit_stats().reverse_keys(), 1);
    assert_eq!(index.visit_stats().reverse_targets(), 1);
}

#[test]
fn parser_reuses_local_data_state_and_node_generations() {
    let catalog = canonical_style_catalog().expect("catalog");
    let relationship_compiler = StyleRelationshipVariantCompiler::new(catalog);
    let relationship_program = relationship_compiler
        .compile_source(r"group-data-\[state\=open\]:bg-red")
        .expect("data predicate");
    assert_eq!(relationship_program.variants()[0].predicates()[0].data(), Some(("state", "open")));
    let mut index = StyleRelationshipIndex::new();
    let root = node(1);
    index.create_root(root).expect("root");
    let stale = RelationshipNode::new(root.id(), NodeGeneration::new(2).expect("generation"));
    assert_eq!(
        index.set_state(stale, StyleLocalVariantContext::new()).expect_err("stale").kind(),
        StyleRelationshipErrorKind::StaleGeneration
    );
}
