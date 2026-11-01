use super::Engine;
use crate::{
    StyleCacheContext, StyleCacheNodeIdentity, StyleLocalStateKey, StyleLocalVariantContext,
    StyleRelationshipKind,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration, NodeId,
    SessionId, TransactionId,
};

fn handle(id: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(id).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

#[test]
fn relationship_evidence_requires_observations_and_withdraws_without_false_defaults() {
    let mut engine = Engine::new().with_style_cache_context(
        StyleCacheContext::new()
            .with_relationship_variant_state(
                StyleRelationshipKind::Group,
                StyleLocalStateKey::Focus,
                true,
            )
            .with_relationship_variant_state(
                StyleRelationshipKind::Peer,
                StyleLocalStateKey::Focus,
                true,
            ),
    );
    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::CreateRoot { handle: handle(1) },
                    Mutation::CreateView { handle: handle(2), parent: handle(1) },
                    Mutation::CreateView { handle: handle(4), parent: handle(2) },
                    Mutation::CreateView { handle: handle(3), parent: handle(2) },
                    Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
                ],
            )
            .expect("batch"),
        )
        .expect("tree");
    for (observations, group, peer) in [
        (vec![], None, None),
        (vec![(1, false), (4, false)], None, Some(false)),
        (vec![(1, false), (2, false), (4, false)], Some(false), Some(false)),
        (vec![(1, true), (4, true)], Some(true), Some(true)),
        (vec![], None, None),
    ] {
        let evidence = observations
            .into_iter()
            .map(|(id, value)| {
                (
                    StyleCacheNodeIdentity::new(id, 1),
                    StyleLocalVariantContext::new().with_state(StyleLocalStateKey::Focus, value),
                )
            })
            .collect::<Vec<_>>();
        engine.set_style_state_evidence(&evidence).expect("observations");
        let context = engine.state.style_context_for_node(handle(3).node()).expect("node context");
        assert_eq!(
            context.relationship_state_evidence(
                StyleRelationshipKind::Group,
                StyleLocalStateKey::Focus
            ),
            group
        );
        assert_eq!(
            context.relationship_state_evidence(
                StyleRelationshipKind::Peer,
                StyleLocalStateKey::Focus
            ),
            peer
        );
    }
}
