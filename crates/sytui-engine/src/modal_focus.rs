//! Bounded modal restoration over exact native scene identities.

use crate::focus::{
    GeometryFailure, GeometryLookup, MAX_FOCUS_DEPTH, geometry_eligible, validate_owners,
    validate_placement, validate_target,
};
use crate::{FocusGeometryErrorKind, FocusTarget, LayoutPlacement, NodeSnapshot};
use std::mem::size_of;
use sytui_protocol::HostHandle;

const MAX_SCOPES: usize = 256;
const MAX_REFERENCES: usize = 65_536;
const MAX_BYTES: usize = 1_048_576;

/// Policy admission or native geometry failure.
#[derive(Debug, PartialEq, Eq)]
pub enum ModalPolicyError {
    /// Malformed complete graph or retained state.
    InvalidInput,
    /// Aggregate retained and staged policy storage exceeds a bound.
    LimitExceeded,
    /// Native geometry admission failed.
    Geometry {
        /// Native geometry failure classification.
        kind: FocusGeometryErrorKind,
        /// Static actionable text, without error-path allocation.
        message: &'static str,
    },
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{DirtyState, LayoutRect, LayoutScroll, LayoutScrollAxes, LayoutSize, NodeKind};
    use std::collections::BTreeMap;
    use sytui_protocol::{NodeGeneration, NodeId, SessionId};

    fn handle(id: u64, generation: u64) -> Result<HostHandle, Box<dyn std::error::Error>> {
        Ok(HostHandle::new(SessionId::new(1)?, NodeId::new(id)?, NodeGeneration::new(generation)?))
    }
    fn fixture(
        handles: &[HostHandle],
    ) -> (Vec<LayoutPlacement>, Vec<FocusTarget>, Vec<NodeSnapshot>) {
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
        let mut policy = ModalFocusPolicy::new(graph, &scene, workspace())
            .map_err(|error| format!("{error:?}"))?;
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
        assert_eq!(
            policy.transition(ModalOperation::Replace(next), &scene),
            Ok(ModalReturn::Replaced)
        );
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
            assert_eq!(
                push(&mut policy, "modal", argument, &scene),
                Ok(ModalReturn::Node(returned))
            );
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
    fn stale_generation_and_corrupt_graphs_reject_atomically()
    -> Result<(), Box<dyn std::error::Error>> {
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
        assert_eq!(
            policy.transition(ModalOperation::Pop, &scene),
            Err(ModalPolicyError::InvalidInput)
        );
        assert_eq!(policy.graph(), &corrupt);
        assert_eq!(policy.focused_node(), Some(a));
        Ok(())
    }

    #[test]
    fn native_inert_hidden_disabled_and_background_never_win()
    -> Result<(), Box<dyn std::error::Error>> {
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
        let mut policy = ModalFocusPolicy::new(graph, &scene, workspace())
            .map_err(|error| format!("{error:?}"))?;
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
    fn large_authority_is_sorted_without_reordering_fallback()
    -> Result<(), Box<dyn std::error::Error>> {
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
    fn far_end_cross_scope_duplicate_and_mixed_session_reject()
    -> Result<(), Box<dyn std::error::Error>> {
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
        assert_eq!(
            policy.transition(ModalOperation::Replace(next), &scene),
            Ok(ModalReturn::Replaced)
        );
        nodes[8191].handle =
            HostHandle::new(SessionId::new(2)?, NodeId::new(8192)?, NodeGeneration::new(1)?);
        let scene = ModalFocusScene::new(&placements, &targets, &nodes)?;
        assert_eq!(
            policy.transition(ModalOperation::Pop, &scene),
            Err(ModalPolicyError::InvalidInput)
        );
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
        assert_eq!(
            policy.transition(ModalOperation::Replace(next), &scene),
            Ok(ModalReturn::Replaced)
        );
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
            FocusGeometry::candidates(&query)?
                .iter()
                .map(|candidate| candidate.id)
                .collect::<Vec<_>>(),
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
}

impl From<GeometryFailure> for ModalPolicyError {
    fn from(value: GeometryFailure) -> Self {
        Self::Geometry { kind: value.kind, message: value.message }
    }
}

impl std::fmt::Display for ModalPolicyError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidInput => formatter.write_str("invalid-input: repair complete modal graph"),
            Self::LimitExceeded => formatter.write_str("limit-exceeded: reduce modal policy size"),
            Self::Geometry { kind, message } => write!(formatter, "{kind:?}: {message}"),
        }
    }
}
impl std::error::Error for ModalPolicyError {}

/// Authored invoker; absence is represented by `Option` at the call site.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModalInvoker {
    /// Capture current focus.
    Implicit,
    /// Deliberate absence, without implicit capture.
    None,
    /// Preserve exact identity, even when later ineligible.
    Explicit(HostHandle),
}

/// Origin of a captured invoker.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModalProvenance {
    /// Explicit push argument.
    ArgumentExplicit,
    /// Explicit scope invoker.
    ScopeExplicit,
    /// Implicit current focus capture.
    FocusImplicit,
    /// Null push argument.
    ArgumentNull,
    /// Null scope invoker.
    ScopeNull,
}

/// Retained invoker and origin.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ModalCapture {
    /// Generation-bound identity, or deliberate/implicit absence.
    pub node: Option<HostHandle>,
    /// Capture origin.
    pub provenance: ModalProvenance,
}

/// Opaque policy scope; IDs are never interpreted as native node IDs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModalScope {
    /// Printable ASCII identity, 1 through 128 bytes.
    pub id: String,
    /// Parent, absent only for the root.
    pub parent_id: Option<String>,
    /// Whether the scope can be pushed.
    pub modal: bool,
    /// Policy inertness inherited by descendants.
    pub inert: bool,
    /// Nodes in deterministic source order.
    pub nodes: Vec<HostHandle>,
    /// Declaration consulted by an omitted push argument.
    pub invoker: Option<ModalInvoker>,
}

/// Complete candidate graph.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModalGraph {
    /// Sole root identity.
    pub root_scope_id: String,
    /// Complete scope records.
    pub scopes: Vec<ModalScope>,
}

/// Modal entry whose capture survives graph replacement unchanged.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModalEntry {
    /// Pushed scope identity.
    pub scope_id: String,
    /// Capture taken at push.
    pub invoker: ModalCapture,
}

/// Escape registration with optional modal owner.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModalEscape {
    /// Registration identity.
    pub id: String,
    /// Modal owner; unrelated registrations have no owner.
    pub scope_id: Option<String>,
}

/// Synchronous pure-engine operation, independent of transport.
pub enum ModalOperation {
    /// Replace the complete graph.
    Replace(ModalGraph),
    /// Push an existing modal scope.
    Push { scope_id: String, invoker: Option<ModalInvoker> },
    /// Close the top modal scope.
    Pop,
}

/// Legacy return, distinct from newly focused state.
#[derive(Debug, PartialEq, Eq)]
pub enum ModalReturn {
    /// Accepted replacement, including no-op.
    Replaced,
    /// Captured invoker for push; restored focus for pop.
    Node(Option<HostHandle>),
}

/// Borrowed native authority; admission occurs within the aggregate policy preflight.
pub struct ModalFocusScene<'a> {
    placements: &'a [LayoutPlacement],
    targets: &'a [FocusTarget],
    nodes: &'a [NodeSnapshot],
}

impl<'a> ModalFocusScene<'a> {
    /// Describe committed or staged native geometry without allocating indexes.
    ///
    /// # Errors
    /// Rejects arrays exceeding the reference bound. Identity and geometry are
    /// validated by policy admission before any state is published.
    pub fn new(
        placements: &'a [LayoutPlacement],
        targets: &'a [FocusTarget],
        nodes: &'a [NodeSnapshot],
    ) -> Result<Self, ModalPolicyError> {
        if [placements.len(), targets.len(), nodes.len()].into_iter().any(|n| n > MAX_REFERENCES) {
            return Err(ModalPolicyError::LimitExceeded);
        }
        Ok(Self { placements, targets, nodes })
    }
}

/// Capacity-bearing storage provisioned by the native session before admission.
/// Unused capacity is charged; admission and transitions never grow these buffers.
#[derive(Debug, PartialEq, Eq)]
pub struct ModalWorkspace {
    node_index: Vec<u32>,
    placement_index: Vec<u32>,
    target_index: Vec<u32>,
    live_graph_index: Vec<u32>,
    candidate_graph_index: Vec<u32>,
}

impl ModalWorkspace {
    /// Transfer preallocated ordinal buffers, including their actual capacities.
    /// The session must reserve these allocations even while policy work is idle.
    pub const fn new(
        node_index: Vec<u32>,
        placement_index: Vec<u32>,
        target_index: Vec<u32>,
        live_graph_index: Vec<u32>,
        candidate_graph_index: Vec<u32>,
    ) -> Self {
        Self { node_index, placement_index, target_index, live_graph_index, candidate_graph_index }
    }
    fn storage(&self) -> Result<usize, ModalPolicyError> {
        let mut bytes = 0;
        for buffer in [
            &self.node_index,
            &self.placement_index,
            &self.target_index,
            &self.live_graph_index,
            &self.candidate_graph_index,
        ] {
            add_capacity::<u32>(&mut bytes, buffer.capacity())?;
        }
        Ok(bytes)
    }
    fn check_lengths(
        &self,
        scene: &ModalFocusScene<'_>,
        old: usize,
        next: usize,
    ) -> Result<(), ModalPolicyError> {
        for (required, capacity) in [
            (scene.nodes.len(), self.node_index.capacity()),
            (scene.placements.len(), self.placement_index.capacity()),
            (scene.targets.len(), self.target_index.capacity()),
            (old, self.live_graph_index.capacity()),
            (next, self.candidate_graph_index.capacity()),
        ] {
            if required > capacity {
                return Err(ModalPolicyError::LimitExceeded);
            }
        }
        Ok(())
    }
}

fn ordinals(buffer: &mut Vec<u32>, len: usize) -> Result<(), ModalPolicyError> {
    // Capacity and counts are checked before any workspace population.
    buffer.clear();
    for i in 0..len {
        buffer.push(u32::try_from(i).map_err(|_| ModalPolicyError::LimitExceeded)?);
    }
    Ok(())
}

struct SceneView<'a, 'b> {
    scene: &'b ModalFocusScene<'a>,
    nodes: &'b [u32],
    placements: &'b [u32],
    targets: &'b [u32],
    #[cfg(test)]
    comparisons: std::cell::Cell<usize>,
}

impl<'a, 'b> SceneView<'a, 'b> {
    fn admit(
        scene: &'b ModalFocusScene<'a>,
        node_index: &'b mut Vec<u32>,
        placement_index: &'b mut Vec<u32>,
        target_index: &'b mut Vec<u32>,
    ) -> Result<Self, ModalPolicyError> {
        ordinals(node_index, scene.nodes.len())?;
        node_index.sort_unstable_by_key(|i| scene.nodes[*i as usize].handle().node());
        if node_index.windows(2).any(|pair| {
            scene.nodes[pair[0] as usize].handle().node()
                == scene.nodes[pair[1] as usize].handle().node()
        }) {
            return Err(ModalPolicyError::InvalidInput);
        }
        for node in scene.nodes {
            if scene
                .nodes
                .first()
                .is_some_and(|first| first.handle().session() != node.handle().session())
            {
                return Err(ModalPolicyError::InvalidInput);
            }
        }
        ordinals(placement_index, scene.placements.len())?;
        placement_index.sort_unstable_by_key(|i| scene.placements[*i as usize].id);
        ordinals(target_index, scene.targets.len())?;
        target_index.sort_unstable_by_key(|i| scene.targets[*i as usize].id);
        let view = Self {
            scene,
            nodes: node_index,
            placements: placement_index,
            targets: target_index,
            #[cfg(test)]
            comparisons: std::cell::Cell::new(0),
        };
        for node in scene.nodes {
            if node.parent().is_some_and(|parent| !view.present(parent)) {
                return Err(ModalPolicyError::InvalidInput);
            }
        }
        for placement in scene.placements {
            validate_placement(placement)?;
            let native = view.node(placement.id).ok_or(ModalPolicyError::InvalidInput)?;
            if native.handle().generation().get() != placement.generation {
                return Err(ModalPolicyError::InvalidInput);
            }
        }
        if view.placements.windows(2).any(|pair| {
            scene.placements[pair[0] as usize].id == scene.placements[pair[1] as usize].id
        }) {
            return Err(ModalPolicyError::InvalidInput);
        }
        validate_owners(scene.placements, &view)?;
        for target in scene.targets {
            validate_target(target, &view)?;
        }
        if view
            .targets
            .windows(2)
            .any(|pair| scene.targets[pair[0] as usize].id == scene.targets[pair[1] as usize].id)
        {
            return Err(ModalPolicyError::InvalidInput);
        }
        Ok(view)
    }
    fn lookup(&self, index: &[u32], id: u64, key: impl Fn(u32) -> u64) -> Option<usize> {
        index
            .binary_search_by(|ordinal| {
                #[cfg(test)]
                self.comparisons.set(self.comparisons.get() + 1);
                key(*ordinal).cmp(&id)
            })
            .ok()
            .map(|i| index[i] as usize)
    }
    fn node(&self, id: u64) -> Option<&NodeSnapshot> {
        self.lookup(self.nodes, id, |i| self.scene.nodes[i as usize].handle().node().get())
            .map(|i| &self.scene.nodes[i])
    }
    fn present(&self, node: HostHandle) -> bool {
        self.node(node.node().get()).is_some_and(|native| native.handle() == node)
    }
    fn eligible(&self, node: HostHandle) -> Result<bool, ModalPolicyError> {
        if !self.present(node) {
            return Ok(false);
        }
        Ok(geometry_eligible(self, node.node().get())?)
    }
}

impl GeometryLookup for SceneView<'_, '_> {
    fn lookup_placement(&self, id: u64) -> Option<&LayoutPlacement> {
        self.lookup(self.placements, id, |i| self.scene.placements[i as usize].id)
            .map(|i| &self.scene.placements[i])
    }
    fn lookup_target(&self, id: u64) -> Option<&FocusTarget> {
        self.lookup(self.targets, id, |i| self.scene.targets[i as usize].id)
            .map(|i| &self.scene.targets[i])
    }
}

#[derive(Clone, Copy)]
struct ScopeTable {
    ids: [usize; MAX_SCOPES],
    offsets: [usize; MAX_SCOPES + 1],
    parents: [Option<usize>; MAX_SCOPES],
}
impl ScopeTable {
    fn build(graph: &ModalGraph) -> Result<Self, ModalPolicyError> {
        valid_id(&graph.root_scope_id)?;
        let mut table = Self {
            ids: [0; MAX_SCOPES],
            offsets: [0; MAX_SCOPES + 1],
            parents: [None; MAX_SCOPES],
        };
        for (i, scope) in graph.scopes.iter().enumerate() {
            valid_id(&scope.id)?;
            table.ids[i] = i;
            table.offsets[i + 1] = table.offsets[i]
                .checked_add(scope.nodes.len())
                .ok_or(ModalPolicyError::LimitExceeded)?;
        }
        table.ids[..graph.scopes.len()]
            .sort_unstable_by(|a, b| graph.scopes[*a].id.cmp(&graph.scopes[*b].id));
        if table.ids[..graph.scopes.len()]
            .windows(2)
            .any(|pair| graph.scopes[pair[0]].id == graph.scopes[pair[1]].id)
        {
            return Err(ModalPolicyError::InvalidInput);
        }
        let root =
            table.scope(graph, &graph.root_scope_id).ok_or(ModalPolicyError::InvalidInput)?;
        for (i, scope) in graph.scopes.iter().enumerate() {
            table.parents[i] = match scope.parent_id.as_deref() {
                Some(parent) => {
                    valid_id(parent)?;
                    Some(table.scope(graph, parent).ok_or(ModalPolicyError::InvalidInput)?)
                }
                None if i == root => None,
                None => return Err(ModalPolicyError::InvalidInput),
            };
        }
        if table.parents[root].is_some() {
            return Err(ModalPolicyError::InvalidInput);
        }
        for i in 0..graph.scopes.len() {
            if !table.descendant(i, root) {
                return Err(ModalPolicyError::InvalidInput);
            }
        }
        Ok(table)
    }
    fn scope(&self, graph: &ModalGraph, id: &str) -> Option<usize> {
        self.ids[..graph.scopes.len()]
            .binary_search_by(|i| graph.scopes[*i].id.as_str().cmp(id))
            .ok()
            .map(|i| self.ids[i])
    }
    fn descendant(&self, scope: usize, ancestor: usize) -> bool {
        let mut current = Some(scope);
        for _ in 0..MAX_SCOPES {
            let Some(id) = current else { return false };
            if id == ancestor {
                return true;
            }
            current = self.parents[id];
        }
        false
    }
    fn node(&self, graph: &ModalGraph, ordinal: u32) -> (usize, HostHandle) {
        let ordinal = ordinal as usize;
        let scope =
            self.offsets[..=graph.scopes.len()].partition_point(|offset| *offset <= ordinal) - 1;
        (scope, graph.scopes[scope].nodes[ordinal - self.offsets[scope]])
    }
    fn permission(&self, graph: &ModalGraph, active: usize) -> [bool; MAX_SCOPES] {
        let mut allowed = [false; MAX_SCOPES];
        for (i, flag) in allowed[..graph.scopes.len()].iter_mut().enumerate() {
            if !self.descendant(i, active) {
                continue;
            }
            let mut current = Some(i);
            let mut below_active = true;
            *flag = true;
            while let Some(id) = current {
                below_active &= id != active;
                let scope = &graph.scopes[id];
                if scope.inert || scope.modal && below_active {
                    *flag = false;
                    break;
                }
                current = self.parents[id];
            }
        }
        allowed
    }
}

struct GraphView<'a> {
    graph: &'a ModalGraph,
    table: &'a ScopeTable,
    index: &'a [u32],
}
impl<'a> GraphView<'a> {
    fn admit(
        graph: &'a ModalGraph,
        table: &'a ScopeTable,
        index: &'a mut Vec<u32>,
        scene: Option<&SceneView<'_, '_>>,
    ) -> Result<Self, ModalPolicyError> {
        ordinals(index, table.offsets[graph.scopes.len()])?;
        index.sort_unstable_by_key(|i| table.node(graph, *i).1.node());
        if index
            .windows(2)
            .any(|pair| table.node(graph, pair[0]).1.node() == table.node(graph, pair[1]).1.node())
        {
            return Err(ModalPolicyError::InvalidInput);
        }
        if let Some(scene) = scene {
            for scope in &graph.scopes {
                if let Some(ModalInvoker::Explicit(node)) = scope.invoker {
                    if !scene.present(node) {
                        return Err(ModalPolicyError::InvalidInput);
                    }
                }
                for node in &scope.nodes {
                    if !scene.present(*node)
                        || scene.lookup_placement(node.node().get()).is_none()
                        || scene.lookup_target(node.node().get()).is_none()
                    {
                        return Err(ModalPolicyError::InvalidInput);
                    }
                }
            }
        }
        Ok(Self { graph, table, index })
    }
    fn containing_scope(&self, node: HostHandle) -> Option<usize> {
        self.index
            .binary_search_by_key(&node.node(), |i| self.table.node(self.graph, *i).1.node())
            .ok()
            .and_then(|i| {
                let (scope, handle) = self.table.node(self.graph, self.index[i]);
                (handle == node).then_some(scope)
            })
    }
    fn eligible(
        &self,
        node: HostHandle,
        allowed: &[bool; MAX_SCOPES],
        scene: &SceneView<'_, '_>,
    ) -> Result<bool, ModalPolicyError> {
        if !self.containing_scope(node).is_some_and(|scope| allowed[scope]) {
            return Ok(false);
        }
        scene.eligible(node)
    }
    fn first_eligible(
        &self,
        allowed: &[bool; MAX_SCOPES],
        scene: &SceneView<'_, '_>,
    ) -> Result<Option<HostHandle>, ModalPolicyError> {
        for (i, scope) in self.graph.scopes.iter().enumerate() {
            if !allowed[i] {
                continue;
            }
            for node in &scope.nodes {
                if scene.eligible(*node)? {
                    return Ok(Some(*node));
                }
            }
        }
        Ok(None)
    }
}

struct TransitionPlan {
    keep: [bool; MAX_SCOPES],
    capture: ModalCapture,
    allowed: [bool; MAX_SCOPES],
    active: usize,
    focused: Option<HostHandle>,
}

/// Rust-owned state; fallible preparation never changes published policy state.
#[derive(Debug, PartialEq, Eq)]
pub struct ModalFocusPolicy {
    graph: ModalGraph,
    stack: [ModalEntry; MAX_SCOPES],
    stack_len: usize,
    active_scope: usize,
    focused_node: Option<HostHandle>,
    selected_nodes: Vec<HostHandle>,
    escapes: Vec<ModalEscape>,
    workspace: ModalWorkspace,
}

impl ModalFocusPolicy {
    /// Create a policy using native-session-provisioned storage.
    ///
    /// # Errors
    /// Rejects malformed graphs, stale identities, insufficient workspace, or
    /// aggregate bounds before publishing state.
    pub fn new(
        graph: ModalGraph,
        scene: &ModalFocusScene<'_>,
        workspace: ModalWorkspace,
    ) -> Result<Self, ModalPolicyError> {
        let mut policy = Self {
            graph,
            stack: std::array::from_fn(|_| ModalEntry {
                scope_id: String::new(),
                invoker: ModalCapture { node: None, provenance: ModalProvenance::FocusImplicit },
            }),
            stack_len: 0,
            active_scope: 0,
            focused_node: None,
            selected_nodes: Vec::new(),
            escapes: Vec::new(),
            workspace,
        };
        policy.preflight(None, scene, None)?;
        let table = ScopeTable::build(&policy.graph)?;
        let scene = SceneView::admit(
            scene,
            &mut policy.workspace.node_index,
            &mut policy.workspace.placement_index,
            &mut policy.workspace.target_index,
        )?;
        let graph = GraphView::admit(
            &policy.graph,
            &table,
            &mut policy.workspace.live_graph_index,
            Some(&scene),
        )?;
        let active = table
            .scope(&policy.graph, &policy.graph.root_scope_id)
            .ok_or(ModalPolicyError::InvalidInput)?;
        let allowed = table.permission(&policy.graph, active);
        policy.focused_node = graph.first_eligible(&allowed, &scene)?;
        policy.active_scope = active;
        Ok(policy)
    }
    /// Complete current graph.
    pub fn graph(&self) -> &ModalGraph {
        &self.graph
    }
    /// Captures in ancestor-ordered stack order.
    pub fn modal_stack(&self) -> &[ModalEntry] {
        &self.stack[..self.stack_len]
    }
    /// Active opaque scope.
    pub fn active_scope_id(&self) -> &str {
        &self.graph.scopes[self.active_scope].id
    }
    /// Actual current focus, not legacy push return.
    pub const fn focused_node(&self) -> Option<HostHandle> {
        self.focused_node
    }
    /// Generation-filtered selected nodes.
    pub fn selected_nodes(&self) -> &[HostHandle] {
        &self.selected_nodes
    }
    /// Surviving escape registrations.
    pub fn escapes(&self) -> &[ModalEscape] {
        &self.escapes
    }

    /// Apply a transition after all fallible checks pass.
    ///
    /// # Errors
    /// Rejects corrupt old/new graphs, stale candidate nodes, invalid pushes,
    /// geometry failures, or aggregate limits without publication. Bound failures
    /// also leave workspace contents and capacities unchanged.
    pub fn transition(
        &mut self,
        operation: ModalOperation,
        scene: &ModalFocusScene<'_>,
    ) -> Result<ModalReturn, ModalPolicyError> {
        let candidate = match &operation {
            ModalOperation::Replace(graph) => Some(graph),
            _ => None,
        };
        self.preflight(candidate, scene, Some(&operation))?;
        let old_table = ScopeTable::build(&self.graph)?;
        let graph = candidate.unwrap_or(&self.graph);
        let next_table = ScopeTable::build(graph)?;
        let scene = SceneView::admit(
            scene,
            &mut self.workspace.node_index,
            &mut self.workspace.placement_index,
            &mut self.workspace.target_index,
        )?;
        GraphView::admit(&self.graph, &old_table, &mut self.workspace.live_graph_index, None)?;
        let next = GraphView::admit(
            graph,
            &next_table,
            &mut self.workspace.candidate_graph_index,
            Some(&scene),
        )?;
        validate_entries(&self.graph, &old_table, &self.stack[..self.stack_len])?;
        if self.active_scope >= self.graph.scopes.len() {
            return Err(ModalPolicyError::InvalidInput);
        }
        for escape in &self.escapes {
            valid_id(&escape.id)?;
            if let Some(id) = &escape.scope_id {
                valid_id(id)?;
            }
        }
        let mut plan = TransitionPlan {
            keep: [false; MAX_SCOPES],
            capture: ModalCapture { node: None, provenance: ModalProvenance::FocusImplicit },
            allowed: [false; MAX_SCOPES],
            active: 0,
            focused: None,
        };
        let mut previous = None;
        for (i, entry) in self.stack[..self.stack_len].iter().enumerate() {
            let scope = next_table.scope(graph, &entry.scope_id);
            let keep = match operation {
                ModalOperation::Replace(_) => scope.is_some_and(|id| graph.scopes[id].modal),
                ModalOperation::Pop => i + 1 < self.stack_len,
                ModalOperation::Push { .. } => true,
            };
            if keep {
                let id = scope.ok_or(ModalPolicyError::InvalidInput)?;
                if previous.is_some_and(|parent| !next_table.descendant(id, parent)) {
                    return Err(ModalPolicyError::InvalidInput);
                }
                previous = Some(id);
                plan.keep[i] = true;
            }
        }
        let prior_active = next_table.scope(graph, &self.graph.scopes[self.active_scope].id);
        let root =
            next_table.scope(graph, &graph.root_scope_id).ok_or(ModalPolicyError::InvalidInput)?;
        plan.active = previous.unwrap_or_else(|| {
            if matches!(operation, ModalOperation::Pop) {
                root
            } else {
                prior_active.unwrap_or(root)
            }
        });
        if let ModalOperation::Push { scope_id, invoker } = &operation {
            valid_id(scope_id)?;
            let id = next_table.scope(graph, scope_id).ok_or(ModalPolicyError::InvalidInput)?;
            let scope = &graph.scopes[id];
            if !scope.modal
                || self.stack[..self.stack_len].iter().any(|entry| entry.scope_id == *scope_id)
                || !next_table.descendant(id, plan.active)
            {
                return Err(ModalPolicyError::InvalidInput);
            }
            plan.capture =
                capture(invoker.or(scope.invoker), invoker.is_some(), self.focused_node, &scene)?;
            plan.active = id;
        }
        plan.allowed = next_table.permission(graph, plan.active);
        if let Some(node) = self.focused_node {
            if next.eligible(node, &plan.allowed, &scene)? {
                plan.focused = Some(node);
            }
        }
        if plan.focused.is_none() && self.stack_len > 0 && !plan.keep[self.stack_len - 1] {
            let top = &self.stack[self.stack_len - 1];
            let mut current = old_table.scope(&self.graph, &top.scope_id);
            while let Some(id) = current {
                if let Some(node) = self.stack[..self.stack_len]
                    .iter()
                    .find(|entry| entry.scope_id == self.graph.scopes[id].id)
                    .and_then(|entry| entry.invoker.node)
                {
                    if next.eligible(node, &plan.allowed, &scene)? {
                        plan.focused = Some(node);
                        break;
                    }
                }
                current = old_table.parents[id];
            }
        }
        if plan.focused.is_none() {
            plan.focused = next.first_eligible(&plan.allowed, &scene)?;
        }
        let result = match &operation {
            ModalOperation::Replace(_) => ModalReturn::Replaced,
            ModalOperation::Push { .. } => ModalReturn::Node(plan.capture.node),
            ModalOperation::Pop => ModalReturn::Node(plan.focused),
        };
        // All fallible work is complete; only moves, bounded compaction and lookups remain.
        self.selected_nodes
            .retain(|node| next.containing_scope(*node).is_some() && scene.present(*node));
        self.escapes.retain(|escape| {
            escape.scope_id.as_deref().is_none_or(|id| {
                next_table.scope(graph, id).is_some()
                    && !self.stack[..self.stack_len]
                        .iter()
                        .enumerate()
                        .any(|(i, entry)| entry.scope_id == id && !plan.keep[i])
            })
        });
        let mut len = 0;
        for i in 0..self.stack_len {
            if plan.keep[i] {
                if i != len {
                    self.stack.swap(i, len);
                }
                len += 1;
            }
        }
        for entry in &mut self.stack[len..self.stack_len] {
            entry.scope_id = String::new();
            entry.invoker.node = None;
        }
        self.stack_len = len;
        if let ModalOperation::Push { scope_id, .. } = operation {
            self.stack[len] = ModalEntry { scope_id, invoker: plan.capture };
            self.stack_len += 1;
        } else if let ModalOperation::Replace(graph) = operation {
            self.graph = graph;
        }
        std::mem::swap(
            &mut self.workspace.live_graph_index,
            &mut self.workspace.candidate_graph_index,
        );
        self.workspace.candidate_graph_index.clear();
        self.active_scope = plan.active;
        self.focused_node = plan.focused;
        Ok(result)
    }

    fn preflight(
        &self,
        candidate: Option<&ModalGraph>,
        scene: &ModalFocusScene<'_>,
        operation: Option<&ModalOperation>,
    ) -> Result<(), ModalPolicyError> {
        if self.stack_len > MAX_SCOPES
            || candidate.is_some_and(|graph| graph.scopes.len() > MAX_SCOPES)
            || self.graph.scopes.len() > MAX_SCOPES
            || [scene.nodes.len(), scene.placements.len(), scene.targets.len()]
                .into_iter()
                .any(|n| n > MAX_REFERENCES)
            || matches!(operation, Some(ModalOperation::Push { .. }))
                && self.stack_len == MAX_SCOPES
        {
            return Err(ModalPolicyError::LimitExceeded);
        }
        let (graph_bytes, mut refs, old_nodes) = self.graph.storage()?;
        let mut bytes = size_of::<Self>();
        // Includes simultaneously resident old/new scope tables, decision plan,
        // geometry ancestry, and bounded scalar/reference preparation frames.
        add(
            &mut bytes,
            3 * size_of::<ScopeTable>()
                + 2 * size_of::<TransitionPlan>()
                + 2 * MAX_FOCUS_DEPTH * size_of::<u64>()
                + 2 * size_of::<ModalOperation>()
                + size_of::<SceneView<'_, '_>>()
                + 2 * size_of::<GraphView<'_>>()
                + 2 * MAX_SCOPES * size_of::<bool>(),
        )?;
        add(&mut bytes, graph_bytes)?;
        let mut scopes = self.graph.scopes.len();
        let next_nodes = if let Some(graph) = candidate {
            let (b, r, n) = graph.storage()?;
            add(&mut bytes, b)?;
            add(&mut refs, r)?;
            add(&mut scopes, graph.scopes.len())?;
            n
        } else {
            old_nodes
        };
        add(&mut bytes, self.workspace.storage()?)?;
        add_capacity::<HostHandle>(&mut bytes, self.selected_nodes.capacity())?;
        add_capacity::<ModalEscape>(&mut bytes, self.escapes.capacity())?;
        add(&mut refs, self.selected_nodes.len())?;
        for entry in &self.stack {
            add(&mut bytes, entry.scope_id.capacity())?;
        }
        for entry in &self.stack[..self.stack_len] {
            add(&mut refs, 1 + usize::from(entry.invoker.node.is_some()))?;
        }
        for escape in &self.escapes {
            add(&mut bytes, escape.id.capacity())?;
            add(&mut refs, 1)?;
            if let Some(id) = &escape.scope_id {
                add(&mut bytes, id.capacity())?;
                add(&mut refs, 1)?;
            }
        }
        add(&mut refs, 1 + usize::from(self.focused_node.is_some()))?;
        if let Some(ModalOperation::Push { scope_id, invoker }) = operation {
            add(&mut bytes, scope_id.capacity())?;
            add(
                &mut refs,
                2 + usize::from(matches!(invoker, Some(ModalInvoker::Explicit(_))))
                    + usize::from(self.focused_node.is_some()),
            )?;
        }
        for n in [
            scene.nodes.len().max(self.workspace.node_index.len()),
            scene.placements.len().max(self.workspace.placement_index.len()),
            scene.targets.len().max(self.workspace.target_index.len()),
            old_nodes.max(self.workspace.live_graph_index.len()),
            (if operation.is_some() { next_nodes } else { 0 })
                .max(self.workspace.candidate_graph_index.len()),
        ] {
            add(&mut refs, n)?;
        }
        // The staged capture and winner are additional identity occurrences.
        add(&mut refs, if operation.is_some() { 2 } else { 1 })?;
        add_scope_references(&mut refs, &self.graph)?;
        if operation.is_some() {
            add_scope_references(&mut refs, candidate.unwrap_or(&self.graph))?;
        }
        if bytes > MAX_BYTES || refs > MAX_REFERENCES || scopes > MAX_SCOPES {
            return Err(ModalPolicyError::LimitExceeded);
        }
        self.workspace.check_lengths(scene, old_nodes, next_nodes)
    }
}

fn capture(
    chosen: Option<ModalInvoker>,
    argument: bool,
    focused: Option<HostHandle>,
    scene: &SceneView<'_, '_>,
) -> Result<ModalCapture, ModalPolicyError> {
    Ok(match chosen {
        Some(ModalInvoker::Explicit(node)) => {
            if !scene.present(node) {
                return Err(ModalPolicyError::InvalidInput);
            }
            ModalCapture {
                node: Some(node),
                provenance: if argument {
                    ModalProvenance::ArgumentExplicit
                } else {
                    ModalProvenance::ScopeExplicit
                },
            }
        }
        Some(ModalInvoker::None) => ModalCapture {
            node: None,
            provenance: if argument {
                ModalProvenance::ArgumentNull
            } else {
                ModalProvenance::ScopeNull
            },
        },
        _ => ModalCapture { node: focused, provenance: ModalProvenance::FocusImplicit },
    })
}

fn validate_entries(
    graph: &ModalGraph,
    table: &ScopeTable,
    entries: &[ModalEntry],
) -> Result<(), ModalPolicyError> {
    let mut seen = [false; MAX_SCOPES];
    let mut previous = None;
    for entry in entries {
        valid_id(&entry.scope_id)?;
        let id = table.scope(graph, &entry.scope_id).ok_or(ModalPolicyError::InvalidInput)?;
        if !graph.scopes[id].modal
            || seen[id]
            || previous.is_some_and(|parent| !table.descendant(id, parent))
        {
            return Err(ModalPolicyError::InvalidInput);
        }
        if matches!(
            entry.invoker.provenance,
            ModalProvenance::ArgumentExplicit | ModalProvenance::ScopeExplicit
        ) && entry.invoker.node.is_none()
            || matches!(
                entry.invoker.provenance,
                ModalProvenance::ArgumentNull | ModalProvenance::ScopeNull
            ) && entry.invoker.node.is_some()
        {
            return Err(ModalPolicyError::InvalidInput);
        }
        seen[id] = true;
        previous = Some(id);
    }
    Ok(())
}

impl ModalGraph {
    fn storage(&self) -> Result<(usize, usize, usize), ModalPolicyError> {
        let mut bytes = self.root_scope_id.capacity();
        add_capacity::<ModalScope>(&mut bytes, self.scopes.capacity())?;
        let mut refs = 1;
        let mut nodes = 0;
        for scope in &self.scopes {
            add(&mut bytes, scope.id.capacity())?;
            if let Some(parent) = &scope.parent_id {
                add(&mut bytes, parent.capacity())?;
                add(&mut refs, 1)?;
            }
            add_capacity::<HostHandle>(&mut bytes, scope.nodes.capacity())?;
            add(&mut nodes, scope.nodes.len())?;
            add(&mut refs, scope.nodes.len())?;
            add(
                &mut refs,
                1 + usize::from(matches!(scope.invoker, Some(ModalInvoker::Explicit(_)))),
            )?;
        }
        if refs > MAX_REFERENCES {
            return Err(ModalPolicyError::LimitExceeded);
        }
        Ok((bytes, refs, nodes))
    }
}
fn add(total: &mut usize, value: usize) -> Result<(), ModalPolicyError> {
    *total = total.checked_add(value).ok_or(ModalPolicyError::LimitExceeded)?;
    Ok(())
}
fn add_capacity<T>(total: &mut usize, capacity: usize) -> Result<(), ModalPolicyError> {
    add(total, capacity.checked_mul(size_of::<T>()).ok_or(ModalPolicyError::LimitExceeded)?)
}
fn valid_id(id: &str) -> Result<(), ModalPolicyError> {
    if id.is_empty() || id.len() > 128 || !id.bytes().all(|byte| (0x21..=0x7e).contains(&byte)) {
        return Err(ModalPolicyError::InvalidInput);
    }
    Ok(())
}

fn add_scope_references(refs: &mut usize, graph: &ModalGraph) -> Result<(), ModalPolicyError> {
    add(refs, graph.scopes.len())?;
    add(refs, graph.scopes.iter().filter(|scope| scope.parent_id.is_some()).count())
}
