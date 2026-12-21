//! Structural edits keep the condition topology current without restyling the whole tree: only
//! created and moved subtrees restyle, and conditions that read ancestry follow the move.
use sytui_protocol::{Mutation, PropertyValue};

use super::{
    attach,
    eval::{evidence, group_scene, hover_environment, style},
    handle, run,
};
use crate::{Engine, StyleCacheNodeIdentity, StyleLocalVariantContext};

const HOVER_BG_RED: u32 = 18;
const GROUP_HOVER_FLEX: u32 = 19;

fn hovered_group(engine: &mut Engine, hover: bool) {
    let mut group = StyleLocalVariantContext::new();
    group.add_group("").expect("group");
    evidence(engine, &[(2, group.with_hover(hover)), (3, StyleLocalVariantContext::new())]);
    run(engine, vec![]).expect("commit");
}

fn scene_with_group_hover() -> Engine {
    let mut engine = group_scene();
    hover_environment(&mut engine, Some(false));
    run(&mut engine, vec![attach(2, &[HOVER_BG_RED], 0), attach(3, &[GROUP_HOVER_FLEX], 0)])
        .expect("attach");
    hovered_group(&mut engine, true);
    assert_eq!(style(&engine, 3, "display").as_deref(), Some("flex"));
    engine
}

#[test]
fn a_node_moved_out_of_its_group_stops_matching_group_hover() {
    let mut engine = scene_with_group_hover();
    run(&mut engine, vec![Mutation::Append { parent: handle(5), child: handle(3) }])
        .expect("move out");
    assert_eq!(style(&engine, 3, "display").as_deref(), Some("block"));
    run(&mut engine, vec![Mutation::Append { parent: handle(2), child: handle(3) }])
        .expect("move back");
    assert_eq!(style(&engine, 3, "display").as_deref(), Some("flex"));
}

#[test]
fn a_node_created_inside_a_hovered_group_matches_group_hover() {
    let mut engine = scene_with_group_hover();
    run(
        &mut engine,
        vec![
            Mutation::CreateView { handle: handle(6), parent: handle(2) },
            attach(6, &[GROUP_HOVER_FLEX], 0),
        ],
    )
    .expect("create");
    assert_eq!(style(&engine, 6, "display").as_deref(), Some("flex"));
}

#[test]
fn creating_a_node_restyles_only_that_node() {
    let mut engine = scene_with_group_hover();
    let before = engine.program_style_stats();
    run(&mut engine, vec![Mutation::CreateView { handle: handle(6), parent: handle(5) }])
        .expect("create");
    let after = engine.program_style_stats();
    assert!(
        after.node_restyles - before.node_restyles <= 1,
        "restyled {} nodes for one created leaf",
        after.node_restyles - before.node_restyles
    );
}

#[test]
fn deleting_a_node_restyles_none_of_its_siblings() {
    let mut engine = scene_with_group_hover();
    let before = engine.program_style_stats();
    run(&mut engine, vec![Mutation::Delete { handle: handle(5) }]).expect("delete");
    let after = engine.program_style_stats();
    assert_eq!(after.node_restyles - before.node_restyles, 0);
    assert_eq!(style(&engine, 3, "display").as_deref(), Some("flex"));
}

#[test]
fn evidence_reaches_a_node_recreated_under_a_reused_id() {
    let mut engine = scene_with_group_hover();
    let reborn = |generation: u64| {
        sytui_protocol::HostHandle::new(
            sytui_protocol::SessionId::new(1).expect("session"),
            sytui_protocol::NodeId::new(3).expect("node"),
            sytui_protocol::NodeGeneration::new(generation).expect("generation"),
        )
    };
    run(
        &mut engine,
        vec![
            Mutation::Delete { handle: handle(3) },
            Mutation::CreateView { handle: reborn(2), parent: handle(2) },
            Mutation::AttachPrograms {
                handle: reborn(2),
                program_ids: vec![GROUP_HOVER_FLEX],
                theme_scope_id: 0,
            },
        ],
    )
    .expect("recreate");
    let mut group = StyleLocalVariantContext::new();
    group.add_group("").expect("group");
    engine
        .set_style_state_evidence(&[
            (StyleCacheNodeIdentity::new(2, 1), group.with_hover(true)),
            (StyleCacheNodeIdentity::new(3, 2), StyleLocalVariantContext::new()),
        ])
        .expect("evidence");
    run(&mut engine, vec![]).expect("commit");
    let display = engine.node(reborn(2)).expect("node").styles().get("display").cloned();
    assert!(matches!(display, Some(PropertyValue::Text(ref t)) if t.as_str() == "flex"));
}
