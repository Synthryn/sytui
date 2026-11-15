use super::*;
use crate::{DirtyState, LayoutRect, LayoutScroll, LayoutScrollAxes, LayoutSize, NodeKind};
use std::collections::BTreeMap;
use sytui_protocol::{NodeGeneration, NodeId, SessionId};

fn handle(id: u64, generation: u64) -> Result<HostHandle, Box<dyn std::error::Error>> {
    Ok(HostHandle::new(SessionId::new(1)?, NodeId::new(id)?, NodeGeneration::new(generation)?))
}
fn fixture(handles: &[HostHandle]) -> (Vec<LayoutPlacement>, Vec<FocusTarget>, Vec<NodeSnapshot>) {
    let placements = handles
        .iter()
        .enumerate()
        .map(|(source_order, handle)| {
            let rect = LayoutRect { x: 0, y: 0, width: 1, height: 1 };
            LayoutPlacement {
                id: handle.node().get(),
                generation: handle.generation().get(),
                owner_id: None,
                rect,
                content_rect: rect,
                clipped_rect: Some(rect),
                inherited_clip: Some(rect),
                scroll_extent: LayoutSize { width: 1, height: 1 },
                scroll_offset: LayoutScroll::default(),
                scroll_axes: LayoutScrollAxes { columns: false, rows: false },
                visible: true,
                is_overlay: false,
                cell_fallback: false,
                z_index: 0,
                source_order,
            }
        })
        .collect();
    let targets = handles.iter().map(|handle| FocusTarget::new(handle.node().get())).collect();
    let nodes = handles
        .iter()
        .map(|handle| NodeSnapshot {
            handle: *handle,
            kind: NodeKind::View,
            parent: None,
            children: Vec::new(),
            text: None,
            callback: None,
            properties: BTreeMap::new(),
            styles: BTreeMap::new(),
            class_source: String::new(),
            custom_paint: None,
            dirty: DirtyState::default(),
        })
        .collect();
    (placements, targets, nodes)
}
fn scope(id: &str, parent: Option<&str>, nodes: Vec<HostHandle>) -> ModalScope {
    ModalScope {
        id: id.into(),
        parent_id: parent.map(str::to_owned),
        modal: parent.is_some(),
        inert: false,
        nodes,
        invoker: None,
    }
}
fn workspace() -> ModalWorkspace {
    ModalWorkspace::new(
        Vec::with_capacity(4096),
        Vec::with_capacity(4096),
        Vec::with_capacity(4096),
        Vec::with_capacity(4096),
        Vec::with_capacity(4096),
    )
}
fn push(
    policy: &mut ModalFocusPolicy,
    id: &str,
    invoker: Option<ModalInvoker>,
    scene: &ModalFocusScene<'_>,
) -> Result<ModalReturn, ModalPolicyError> {
    policy.transition(ModalOperation::Push { scope_id: id.into(), invoker }, scene)
}

#[test]
fn restores_across_removed_ancestors_and_preserves_push_return()
-> Result<(), Box<dyn std::error::Error>> {
    let a = handle(1, 1)?;
    let b = handle(2, 1)?;
    let c = handle(3, 1)?;
    let (placements, targets, nodes) = fixture(&[a, b, c]);
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)
        .map_err(|error| format!("{error:?}"))?;
    let graph = ModalGraph {
        root_scope_id: "root".into(),
        scopes: vec![
            scope("root", None, vec![a]),
            scope("middle", Some("root"), vec![b]),
            scope("top", Some("middle"), vec![c]),
        ],
    };
    let mut policy =
        ModalFocusPolicy::new(graph, &scene, workspace()).map_err(|error| format!("{error:?}"))?;
    assert_eq!(push(&mut policy, "middle", None, &scene), Ok(ModalReturn::Node(Some(a))));
    assert_eq!(policy.focused_node(), Some(b));
    assert_eq!(
        push(&mut policy, "top", Some(ModalInvoker::None), &scene),
        Ok(ModalReturn::Node(None))
    );
    assert_eq!(policy.focused_node(), Some(c));
    assert_eq!(policy.modal_stack()[1].invoker.provenance, ModalProvenance::ArgumentNull);
    let next =
        ModalGraph { root_scope_id: "root".into(), scopes: vec![scope("root", None, vec![a])] };
    assert_eq!(policy.transition(ModalOperation::Replace(next), &scene), Ok(ModalReturn::Replaced));
    assert_eq!(policy.focused_node(), Some(a));
    assert!(policy.modal_stack().is_empty());
    Ok(())
}

#[test]
fn provenance_pop_and_no_target_are_explicit() -> Result<(), Box<dyn std::error::Error>> {
    let a = handle(1, 1)?;
    let b = handle(2, 1)?;
    let (placements, mut targets, nodes) = fixture(&[a, b]);
    targets[0].disabled = true;
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)
        .map_err(|error| format!("{error:?}"))?;
    for (declaration, argument, provenance, returned) in [
        (Some(ModalInvoker::Explicit(a)), None, ModalProvenance::ScopeExplicit, Some(a)),
        (Some(ModalInvoker::None), None, ModalProvenance::ScopeNull, None),
        (None, Some(ModalInvoker::Explicit(a)), ModalProvenance::ArgumentExplicit, Some(a)),
        (None, Some(ModalInvoker::Implicit), ModalProvenance::FocusImplicit, None),
    ] {
        let mut modal = scope("modal", Some("root"), vec![b]);
        modal.invoker = declaration;
        let graph = ModalGraph {
            root_scope_id: "root".into(),
            scopes: vec![scope("root", None, vec![a]), modal],
        };
        let mut policy = ModalFocusPolicy::new(graph, &scene, workspace())
            .map_err(|error| format!("{error:?}"))?;
        assert_eq!(push(&mut policy, "modal", argument, &scene), Ok(ModalReturn::Node(returned)));
        assert_eq!(policy.modal_stack()[0].invoker.provenance, provenance);
        assert_eq!(policy.transition(ModalOperation::Pop, &scene), Ok(ModalReturn::Node(None)));
    }
    let empty =
        ModalGraph { root_scope_id: "root".into(), scopes: vec![scope("root", None, vec![a])] };
    assert_eq!(
        ModalFocusPolicy::new(empty, &scene, workspace())
            .map_err(|error| format!("{error:?}"))?
            .focused_node(),
        None
    );
    Ok(())
}

#[test]
fn stale_generation_and_corrupt_graphs_reject_atomically() -> Result<(), Box<dyn std::error::Error>>
{
    let a = handle(1, 1)?;
    let (placements, targets, nodes) = fixture(&[a]);
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)
        .map_err(|error| format!("{error:?}"))?;
    let graph =
        ModalGraph { root_scope_id: "root".into(), scopes: vec![scope("root", None, vec![a])] };
    let mut policy = ModalFocusPolicy::new(graph.clone(), &scene, workspace())
        .map_err(|error| format!("{error:?}"))?;
    let mut invalid = graph.clone();
    invalid.scopes.push(scope("child", Some("missing"), vec![]));
    let mut cycle = graph.clone();
    cycle.scopes.extend([scope("a", Some("b"), vec![]), scope("b", Some("a"), vec![])]);
    let mut duplicate = graph.clone();
    duplicate.scopes.push(scope("root", None, vec![]));
    let mut stale = graph.clone();
    stale.scopes[0].nodes[0] = handle(1, 2)?;
    for next in [invalid, cycle, duplicate, stale] {
        assert_eq!(
            policy.transition(ModalOperation::Replace(next), &scene),
            Err(ModalPolicyError::InvalidInput)
        );
        assert_eq!(policy.graph(), &graph);
        assert_eq!(policy.focused_node(), Some(a));
    }
    let mut large = graph.clone();
    large.scopes[0].id = String::with_capacity(MAX_BYTES);
    large.scopes[0].id.push_str("root");
    assert_eq!(
        policy.transition(ModalOperation::Replace(large), &scene),
        Err(ModalPolicyError::LimitExceeded)
    );
    assert_eq!(policy.graph(), &graph);
    policy.graph.scopes[0].parent_id = Some("root".into());
    let corrupt = policy.graph.clone();
    assert_eq!(policy.transition(ModalOperation::Pop, &scene), Err(ModalPolicyError::InvalidInput));
    assert_eq!(policy.graph(), &corrupt);
    assert_eq!(policy.focused_node(), Some(a));
    Ok(())
}

#[test]
fn native_inert_hidden_disabled_and_background_never_win() -> Result<(), Box<dyn std::error::Error>>
{
    let handles = [handle(1, 1)?, handle(2, 1)?, handle(3, 1)?, handle(4, 1)?];
    let (mut placements, mut targets, nodes) = fixture(&handles);
    targets[1].inert = true;
    targets[2].disabled = true;
    placements[3].visible = false;
    placements[3].clipped_rect = None;
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)
        .map_err(|error| format!("{error:?}"))?;
    let graph = ModalGraph {
        root_scope_id: "root".into(),
        scopes: vec![
            scope("root", None, vec![handles[0]]),
            scope("modal", Some("root"), handles[1..].to_vec()),
        ],
    };
    let mut policy =
        ModalFocusPolicy::new(graph, &scene, workspace()).map_err(|error| format!("{error:?}"))?;
    assert_eq!(
        push(&mut policy, "modal", Some(ModalInvoker::Explicit(handles[0])), &scene),
        Ok(ModalReturn::Node(Some(handles[0])))
    );
    assert_eq!(policy.focused_node(), None);
    assert_eq!(
        policy.transition(ModalOperation::Pop, &scene),
        Ok(ModalReturn::Node(Some(handles[0])))
    );
    Ok(())
}
#[test]
fn generation_reuse_does_not_restore_stale_capture() -> Result<(), Box<dyn std::error::Error>> {
    let a = handle(1, 1)?;
    let b = handle(2, 1)?;
    let (placements, targets, nodes) = fixture(&[a, b]);
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    let graph = ModalGraph {
        root_scope_id: "root".into(),
        scopes: vec![scope("root", None, vec![a]), scope("modal", Some("root"), vec![b])],
    };
    let mut policy = ModalFocusPolicy::new(graph, &scene, workspace())?;
    assert_eq!(push(&mut policy, "modal", None, &scene), Ok(ModalReturn::Node(Some(a))));
    let reused = handle(1, 2)?;
    let (placements, targets, nodes) = fixture(&[reused, b]);
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    let graph = ModalGraph {
        root_scope_id: "root".into(),
        scopes: vec![scope("root", None, vec![b, reused])],
    };
    assert_eq!(
        policy.transition(ModalOperation::Replace(graph), &scene),
        Ok(ModalReturn::Replaced)
    );
    assert_eq!(policy.focused_node(), Some(b));
    Ok(())
}
#[test]
fn aggregate_scope_reference_and_ascii_bounds() -> Result<(), Box<dyn std::error::Error>> {
    let a = handle(1, 1)?;
    let (placements, targets, nodes) = fixture(&[a]);
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    let base =
        ModalGraph { root_scope_id: "root".into(), scopes: vec![scope("root", None, vec![a])] };
    let mut policy = ModalFocusPolicy::new(base.clone(), &scene, workspace())?;
    for id in ["", "with space", "é", &"x".repeat(129)] {
        let mut graph = base.clone();
        graph.root_scope_id = id.into();
        graph.scopes[0].id = id.into();
        assert_eq!(
            policy.transition(ModalOperation::Replace(graph), &scene),
            Err(ModalPolicyError::InvalidInput)
        );
    }
    let mut graph = base.clone();
    graph.scopes[0].nodes = vec![a; MAX_REFERENCES];
    assert_eq!(
        policy.transition(ModalOperation::Replace(graph), &scene),
        Err(ModalPolicyError::LimitExceeded)
    );
    let mut graph = base;
    for index in 0..128 {
        graph.scopes.push(scope(&format!("scope-{index}"), Some("root"), vec![]));
    }
    let mut policy = ModalFocusPolicy::new(graph.clone(), &scene, workspace())?;
    assert_eq!(
        policy.transition(ModalOperation::Replace(graph), &scene),
        Err(ModalPolicyError::LimitExceeded)
    );
    assert_eq!(policy.graph().scopes.len(), 129);
    Ok(())
}
#[test]
fn capacity_preflight_preserves_workspace_and_published_state()
-> Result<(), Box<dyn std::error::Error>> {
    let a = handle(1, 1)?;
    let (placements, targets, nodes) = fixture(&[a]);
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    let base =
        ModalGraph { root_scope_id: "root".into(), scopes: vec![scope("root", None, vec![a])] };
    let mut policy = ModalFocusPolicy::new(base.clone(), &scene, workspace())?;
    policy.workspace.node_index.push(1234);
    policy.workspace.candidate_graph_index.push(4321);
    let scratch = workspace_snapshot(&policy.workspace);
    let native_handles = (1..=4097).map(|id| handle(id, 1)).collect::<Result<Vec<_>, _>>()?;
    let (large_placements, large_targets, large_nodes) = fixture(&native_handles);
    let large_scene = ModalFocusScene::new(&large_placements, &large_targets, &large_nodes)?;
    assert_eq!(
        policy.transition(ModalOperation::Pop, &large_scene),
        Err(ModalPolicyError::LimitExceeded)
    );
    assert_eq!(workspace_snapshot(&policy.workspace), scratch);
    assert_eq!(policy.graph(), &base);
    assert_eq!(policy.focused_node(), Some(a));
    let mut next = base.clone();
    next.scopes[0].nodes = Vec::with_capacity(MAX_BYTES / size_of::<HostHandle>());
    next.scopes[0].nodes.push(a);
    assert_eq!(
        policy.transition(ModalOperation::Replace(next), &scene),
        Err(ModalPolicyError::LimitExceeded)
    );
    assert_eq!(workspace_snapshot(&policy.workspace), scratch);
    assert_eq!(policy.graph(), &base);
    // Idle spare capacity is owned and charged, even for a tiny graph.
    policy.workspace.target_index = Vec::with_capacity(MAX_BYTES / size_of::<u32>());
    policy.workspace.target_index.push(77);
    let scratch = workspace_snapshot(&policy.workspace);
    assert_eq!(
        policy.transition(ModalOperation::Pop, &scene),
        Err(ModalPolicyError::LimitExceeded)
    );
    assert_eq!(workspace_snapshot(&policy.workspace), scratch);
    assert_eq!(policy.graph(), &base);
    let mut bytes = 0;
    assert_eq!(
        add_capacity::<HostHandle>(&mut bytes, usize::MAX),
        Err(ModalPolicyError::LimitExceeded)
    );
    Ok(())
}

fn workspace_snapshot(workspace: &ModalWorkspace) -> Vec<(Vec<u32>, usize)> {
    [
        &workspace.node_index,
        &workspace.placement_index,
        &workspace.target_index,
        &workspace.live_graph_index,
        &workspace.candidate_graph_index,
    ]
    .into_iter()
    .map(|buffer| (buffer.clone(), buffer.capacity()))
    .collect()
}

#[test]
fn old_candidate_spare_capacity_is_aggregate() -> Result<(), Box<dyn std::error::Error>> {
    let a = handle(1, 1)?;
    let (placements, targets, nodes) = fixture(&[a]);
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    let large_graph = || {
        let mut root = scope("root", None, vec![a]);
        root.id = String::with_capacity(600_000);
        root.id.push_str("root");
        ModalGraph { root_scope_id: "root".into(), scopes: vec![root] }
    };
    let mut policy = ModalFocusPolicy::new(large_graph(), &scene, workspace())?;
    let scratch = workspace_snapshot(&policy.workspace);
    assert_eq!(
        policy.transition(ModalOperation::Replace(large_graph()), &scene),
        Err(ModalPolicyError::LimitExceeded)
    );
    assert_eq!(workspace_snapshot(&policy.workspace), scratch);
    assert!(policy.graph.scopes[0].id.capacity() >= 600_000);
    assert_eq!(policy.focused_node(), Some(a));
    Ok(())
}

#[test]
fn large_authority_is_sorted_without_reordering_fallback() -> Result<(), Box<dyn std::error::Error>>
{
    let handles = (1..=20_000).rev().map(|id| handle(id, 1)).collect::<Result<Vec<_>, _>>()?;
    let (mut placements, mut targets, mut nodes) = fixture(&handles);
    let make_workspace = || {
        ModalWorkspace::new(
            Vec::with_capacity(handles.len()),
            Vec::with_capacity(handles.len()),
            Vec::with_capacity(handles.len()),
            Vec::with_capacity(3),
            Vec::with_capacity(3),
        )
    };
    let graph = ModalGraph {
        root_scope_id: "root".into(),
        scopes: vec![scope("root", None, vec![handles[0], handles[1], handles[19_999]])],
    };
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    let policy = ModalFocusPolicy::new(graph.clone(), &scene, make_workspace())?;
    assert_eq!(policy.focused_node(), Some(handles[0]));
    // Duplicates at the far end must reject rather than require prefix scans.
    nodes[19_999].handle = nodes[19_998].handle;
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    assert!(matches!(
        ModalFocusPolicy::new(graph.clone(), &scene, make_workspace()),
        Err(ModalPolicyError::InvalidInput)
    ));
    nodes[19_999].handle = handles[19_999];
    placements[19_999].generation = 2;
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    assert!(matches!(
        ModalFocusPolicy::new(graph.clone(), &scene, make_workspace()),
        Err(ModalPolicyError::InvalidInput)
    ));
    placements[19_999].generation = 1;
    targets[19_999].id = targets[19_998].id;
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    assert!(matches!(
        ModalFocusPolicy::new(graph, &scene, make_workspace()),
        Err(ModalPolicyError::InvalidInput | ModalPolicyError::Geometry { .. })
    ));
    Ok(())
}

#[test]
fn aggregate_authority_reference_bound_precedes_scratch_population()
-> Result<(), Box<dyn std::error::Error>> {
    let a = handle(1, 1)?;
    let (placements, targets, nodes) = fixture(&[a]);
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    let graph =
        ModalGraph { root_scope_id: "root".into(), scopes: vec![scope("root", None, vec![])] };
    let mut policy = ModalFocusPolicy::new(graph.clone(), &scene, workspace())?;
    let scratch = workspace_snapshot(&policy.workspace);
    let handles = (1..=MAX_REFERENCES)
        .map(|id| handle(u64::try_from(id)?, 1))
        .collect::<Result<Vec<_>, Box<dyn std::error::Error>>>()?;
    let (placements, targets, nodes) = fixture(&handles);
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    assert_eq!(
        policy.transition(ModalOperation::Pop, &scene),
        Err(ModalPolicyError::LimitExceeded)
    );
    assert_eq!(workspace_snapshot(&policy.workspace), scratch);
    assert_eq!(policy.graph(), &graph);
    Ok(())
}

#[test]
fn full_ineligible_fallback_has_logarithmic_native_lookup_work()
-> Result<(), Box<dyn std::error::Error>> {
    let handles = (1..=8192).rev().map(|id| handle(id, 1)).collect::<Result<Vec<_>, _>>()?;
    let (placements, mut targets, nodes) = fixture(&handles);
    for target in &mut targets {
        target.disabled = true;
    }
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    let graph =
        ModalGraph { root_scope_id: "root".into(), scopes: vec![scope("root", None, handles)] };
    let workspace = ModalWorkspace::new(
        Vec::with_capacity(8192),
        Vec::with_capacity(8192),
        Vec::with_capacity(8192),
        Vec::with_capacity(8192),
        Vec::with_capacity(8192),
    );
    let policy = ModalFocusPolicy::new(graph, &scene, workspace)?;
    assert_eq!(policy.focused_node(), None);
    let ModalFocusPolicy { graph, mut workspace, .. } = policy;
    let view = SceneView::admit(
        &scene,
        &mut workspace.node_index,
        &mut workspace.placement_index,
        &mut workspace.target_index,
    )?;
    let table = ScopeTable::build(&graph)?;
    let graph_view =
        GraphView::admit(&graph, &table, &mut workspace.live_graph_index, Some(&view))?;
    let allowed = table.permission(&graph, 0);
    view.comparisons.set(0);
    assert_eq!(graph_view.first_eligible(&allowed, &view), Ok(None));
    // Three actual binary searches per disabled node, not graph-prefix scans.
    assert!(view.comparisons.get() >= 8192);
    assert!(view.comparisons.get() <= 3 * 8192 * 15);
    Ok(())
}

#[test]
fn far_end_cross_scope_duplicate_and_mixed_session_reject() -> Result<(), Box<dyn std::error::Error>>
{
    let handles = (1..=8192).map(|id| handle(id, 1)).collect::<Result<Vec<_>, _>>()?;
    let (placements, targets, mut nodes) = fixture(&handles);
    let graph = ModalGraph {
        root_scope_id: "root".into(),
        scopes: vec![scope("root", None, vec![handles[0]])],
    };
    let make_workspace = || {
        ModalWorkspace::new(
            Vec::with_capacity(8192),
            Vec::with_capacity(8192),
            Vec::with_capacity(8192),
            Vec::with_capacity(8192),
            Vec::with_capacity(8192),
        )
    };
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    let mut policy = ModalFocusPolicy::new(graph, &scene, make_workspace())?;
    let mut next = ModalGraph {
        root_scope_id: "root".into(),
        scopes: vec![
            scope("root", None, handles[..8191].to_vec()),
            scope("child", Some("root"), vec![handles[8190]]),
        ],
    };
    assert_eq!(
        policy.transition(ModalOperation::Replace(next.clone()), &scene),
        Err(ModalPolicyError::InvalidInput)
    );
    next.scopes[1].nodes[0] = handles[8191];
    assert_eq!(policy.transition(ModalOperation::Replace(next), &scene), Ok(ModalReturn::Replaced));
    nodes[8191].handle =
        HostHandle::new(SessionId::new(2)?, NodeId::new(8192)?, NodeGeneration::new(1)?);
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    assert_eq!(policy.transition(ModalOperation::Pop, &scene), Err(ModalPolicyError::InvalidInput));
    Ok(())
}

#[test]
fn selected_and_escape_filtering_preserves_exact_generation_and_unrelated_entries()
-> Result<(), Box<dyn std::error::Error>> {
    let a = handle(1, 1)?;
    let b = handle(2, 1)?;
    let c = handle(3, 1)?;
    let (placements, targets, nodes) = fixture(&[a, b, c]);
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    let graph = ModalGraph {
        root_scope_id: "root".into(),
        scopes: vec![scope("root", None, vec![a, b]), scope("modal", Some("root"), vec![c])],
    };
    let mut policy = ModalFocusPolicy::new(graph, &scene, workspace())?;
    push(&mut policy, "modal", None, &scene)?;
    policy.selected_nodes = vec![a, b, c];
    policy.escapes = vec![
        ModalEscape { id: "root-escape".into(), scope_id: Some("root".into()) },
        ModalEscape { id: "modal-escape".into(), scope_id: Some("modal".into()) },
        ModalEscape { id: "unrelated".into(), scope_id: None },
    ];
    let reused = handle(1, 2)?;
    let (placements, targets, nodes) = fixture(&[reused, b]);
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    let next = ModalGraph {
        root_scope_id: "root".into(),
        scopes: vec![scope("root", None, vec![b, reused])],
    };
    assert_eq!(policy.transition(ModalOperation::Replace(next), &scene), Ok(ModalReturn::Replaced));
    assert_eq!(policy.focused_node(), Some(b));
    assert_eq!(policy.selected_nodes(), &[b]);
    assert_eq!(
        policy.escapes().iter().map(|escape| escape.id.as_str()).collect::<Vec<_>>(),
        vec!["root-escape", "unrelated"]
    );
    Ok(())
}

#[test]
fn shared_geometry_keeps_public_error_precedence_and_numeric_modal_behavior()
-> Result<(), Box<dyn std::error::Error>> {
    use crate::{FocusDirection, FocusGeometry, FocusQuery};
    let a = handle(1, 1)?;
    let b = handle(2, 1)?;
    let (mut placements, mut targets, _) = fixture(&[a, b]);
    placements[1].rect.x = 2;
    placements[1].content_rect.x = 2;
    placements[1].clipped_rect = Some(placements[1].rect);
    targets[0].modal_scope = Some(1);
    targets[1].modal_scope = Some(1);
    let mut query = FocusQuery::new(&placements, &targets, 1, FocusDirection::Right);
    query.modal_scope = Some(1);
    assert_eq!(
        FocusGeometry::candidates(&query)?.iter().map(|candidate| candidate.id).collect::<Vec<_>>(),
        vec![2]
    );
    query.modal_scope = None;
    let result = FocusGeometry::candidates(&query);
    assert!(
        matches!(result, Err(ref error) if error.message() == "focus source is outside the active modal scope")
    );
    // Placement duplication precedes malformed target metadata, as before.
    placements.push(placements[0]);
    targets[1].owner_id = Some(99);
    let query = FocusQuery::new(&placements, &targets, 1, FocusDirection::Right);
    assert!(
        matches!(FocusGeometry::candidates(&query), Err(ref error) if error.message() == "layout placements contain duplicate IDs")
    );
    placements.pop();
    placements[1].owner_id = Some(99);
    let query = FocusQuery::new(&placements, &targets, 1, FocusDirection::Right);
    assert!(
        matches!(FocusGeometry::candidates(&query), Err(ref error) if error.message() == "layout placement owner does not name a placement")
    );
    placements[1].owner_id = None;
    targets[1].id = 1;
    let query = FocusQuery::new(&placements, &targets, 1, FocusDirection::Right);
    assert!(
        matches!(FocusGeometry::candidates(&query), Err(ref error) if error.message() == "focus target owner does not name a layout placement")
    );
    Ok(())
}

#[test]
fn native_and_policy_ancestor_inertness_and_unpushed_modal_block_fallback()
-> Result<(), Box<dyn std::error::Error>> {
    let handles = [handle(1, 1)?, handle(2, 1)?, handle(3, 1)?, handle(4, 1)?];
    let (mut placements, mut targets, nodes) = fixture(&handles);
    placements[1].owner_id = Some(1);
    targets[0].focusable = false;
    targets[0].inert = true;
    let mut inert = scope("inert", Some("root"), vec![]);
    inert.inert = true;
    inert.modal = false;
    let mut child = scope("child", Some("inert"), vec![handles[2]]);
    child.modal = false;
    let graph = ModalGraph {
        root_scope_id: "root".into(),
        scopes: vec![
            scope("root", None, vec![handles[0], handles[1]]),
            inert,
            child,
            scope("modal", Some("root"), vec![handles[3]]),
        ],
    };
    let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
    let mut policy = ModalFocusPolicy::new(graph, &scene, workspace())?;
    assert_eq!(policy.focused_node(), None);
    assert_eq!(push(&mut policy, "modal", None, &scene), Ok(ModalReturn::Node(None)));
    assert_eq!(policy.focused_node(), Some(handles[3]));
    assert_eq!(policy.transition(ModalOperation::Pop, &scene), Ok(ModalReturn::Node(None)));
    Ok(())
}
