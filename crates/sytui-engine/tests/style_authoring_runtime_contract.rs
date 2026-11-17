#![expect(clippy::expect_used, reason = "Contract fixture setup must fail immediately.")]

use sytui_engine::{
    Engine, EngineError, EngineResult, RichStyleBudget, StyleCacheNodeIdentity, StyleLocalStateKey,
    StyleLocalVariantContext,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, OwnedStyleAuthoring, PropertyValue, SessionId, TransactionId,
};

struct Budget {
    held: usize,
    limit: usize,
}

impl Budget {
    fn new() -> Self {
        Self { held: 0, limit: 4 * 1024 * 1024 }
    }
}

impl RichStyleBudget for Budget {
    fn reserve(&mut self, additional: usize) -> EngineResult<()> {
        let next =
            self.held.checked_add(additional).ok_or_else(|| EngineError::invalid_input("quota"))?;
        if next > self.limit {
            return Err(EngineError::invalid_state("quota"));
        }
        self.held = next;
        Ok(())
    }
    fn release_after_drop(&mut self, bytes: usize) -> EngineResult<()> {
        self.held =
            self.held.checked_sub(bytes).ok_or_else(|| EngineError::internal("underflow"))?;
        Ok(())
    }
}

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn source(id: &str) -> OwnedStyleAuthoring {
    let hex = include_str!("../../sytui-protocol/tests/style_authoring_native_vectors.tsv")
        .lines()
        .find_map(|line| {
            let mut fields = line.split('\t');
            if fields.next()? == id { fields.next() } else { None }
        })
        .expect("named source fixture");
    let bytes = (0..hex.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(&hex[index..index + 2], 16).expect("hex pair"))
        .collect::<Vec<_>>();
    OwnedStyleAuthoring::try_from_bytes(&bytes).expect("original packet")
}

fn theme(id: Option<&str>) -> Mutation {
    Mutation::SetStyleAuthoringTheme {
        session: SessionId::new(1).expect("session"),
        source: id.map(source),
        light: false,
        ascii: false,
    }
}

fn style(id: Option<&str>) -> Mutation {
    Mutation::SetStyleAuthoring { handle: handle(1), source: id.map(source) }
}

fn batch(transaction: u64, mut operations: Vec<Mutation>) -> MutationBatch {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch")
}

fn assert_text(engine: &Engine, name: &str, expected: &str) {
    assert_eq!(
        engine.node_ref(handle(1)).expect("node").styles().get(name),
        Some(&PropertyValue::Text(BoundedText::try_from_str(expected, 128).expect("expected")))
    );
}

fn seeded(id: &str) -> (Engine, Budget) {
    let mut engine = Engine::new();
    let mut budget = Budget::new();
    engine
        .apply_batch_with_rich_budget(
            &batch(
                1,
                vec![
                    Mutation::CreateRoot { handle: handle(1) },
                    theme(Some("red-theme")),
                    style(Some(id)),
                ],
            ),
            &mut budget,
        )
        .expect("source commit");
    assert!(budget.held >= source("red-theme").as_bytes().len() + source(id).as_bytes().len());
    (engine, budget)
}

#[test]
fn original_source_replacement_empty_source_and_removal_retire_distinct_owners() {
    let (mut engine, mut budget) = seeded("red-layout");
    assert_text(&engine, "width", "cells:8");
    assert_text(&engine, "height", "cells:2");
    engine
        .apply_batch_with_rich_budget(&batch(2, vec![style(Some("blue-layout"))]), &mut budget)
        .expect("replace");
    assert_text(&engine, "width", "cells:12");
    assert_text(&engine, "height", "cells:3");
    engine
        .apply_batch_with_rich_budget(&batch(3, vec![style(Some("empty-node"))]), &mut budget)
        .expect("empty source");
    assert!(engine.node_ref(handle(1)).expect("node").styles().is_empty());
    let empty_owned = budget.held;
    assert!(
        engine.apply_batch_with_rich_budget(&batch(4, vec![theme(None)]), &mut budget).is_err()
    );
    assert_eq!(budget.held, empty_owned);
    assert_eq!(engine.last_transaction().expect("accepted").get(), 3);
    engine
        .apply_batch_with_rich_budget(&batch(5, vec![theme(None), style(None)]), &mut budget)
        .expect("remove all original owners in one transaction");
    assert_eq!(budget.held, 0);
    engine
        .apply_batch(&batch(
            6,
            vec![Mutation::SetStyle {
                handle: handle(1),
                name: BoundedText::try_from_str("width", 128).expect("name"),
                value: PropertyValue::Integer(14),
            }],
        ))
        .expect("explicit retained mode after source removal");
    assert_eq!(
        engine.node_ref(handle(1)).expect("node").styles().get("width"),
        Some(&PropertyValue::Integer(14))
    );
}

#[test]
fn theme_contents_and_native_state_withdrawal_recompute_original_sources() {
    let (mut engine, mut budget) = seeded("semantic-colour");
    assert_text(&engine, "foreground", "red");
    engine
        .apply_batch_with_rich_budget(&batch(2, vec![theme(Some("blue-theme"))]), &mut budget)
        .expect("same theme id with changed content");
    assert_text(&engine, "foreground", "blue");
    engine
        .apply_batch_with_rich_budget(&batch(3, vec![style(Some("negative-focus"))]), &mut budget)
        .expect("negative predicate");
    assert_text(&engine, "width", "cells:8");
    for (transaction, state, width) in
        [(4, Some(false), "cells:12"), (5, Some(true), "cells:8"), (6, None, "cells:8")]
    {
        let evidence = state.map(|value| {
            (
                StyleCacheNodeIdentity::new(1, 1),
                StyleLocalVariantContext::new().with_state(StyleLocalStateKey::Focus, value),
            )
        });
        engine
            .set_style_state_evidence_with_rich_budget(evidence.as_slice(), &mut budget)
            .expect("native evidence");
        engine
            .apply_batch_with_rich_budget(&batch(transaction, vec![]), &mut budget)
            .expect("state commit");
        assert_text(&engine, "width", width);
    }
    engine
        .apply_batch_with_rich_budget(
            &batch(7, vec![Mutation::Delete { handle: handle(1) }, theme(None)]),
            &mut budget,
        )
        .expect("delete source tree and theme");
    assert!(engine.is_empty());
    assert_eq!(budget.held, 0);
}

#[test]
fn semantic_identity_and_quota_refusals_preserve_the_accepted_source_tree() {
    let (mut engine, mut budget) = seeded("red-layout");
    let held = budget.held;
    let foreign = HostHandle::new(
        SessionId::new(2).expect("foreign"),
        NodeId::new(1).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    );
    let stale = HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(1).expect("node"),
        NodeGeneration::new(2).expect("stale"),
    );
    for operations in [
        vec![style(Some("invalid-utility"))],
        vec![Mutation::SetStyleAuthoring { handle: foreign, source: Some(source("blue-layout")) }],
        vec![Mutation::SetStyleAuthoring { handle: stale, source: Some(source("blue-layout")) }],
        vec![Mutation::SetStyleAuthoringTheme {
            session: SessionId::new(2).expect("foreign"),
            source: Some(source("blue-theme")),
            light: false,
            ascii: false,
        }],
        vec![Mutation::SetStyle {
            handle: handle(1),
            name: BoundedText::try_from_str("width", 128).expect("name"),
            value: PropertyValue::Integer(99),
        }],
    ] {
        assert!(engine.apply_batch_with_rich_budget(&batch(2, operations), &mut budget).is_err());
        assert_text(&engine, "width", "cells:8");
        assert_eq!(engine.last_transaction().expect("accepted").get(), 1);
        assert_eq!(budget.held, held);
    }
    budget.limit = held;
    engine.try_clone_rich(&mut budget).unwrap_err();
    assert!(
        engine
            .apply_batch_with_rich_budget(&batch(2, vec![style(Some("blue-layout"))]), &mut budget)
            .is_err()
    );
    assert!(engine.apply_batch(&batch(2, vec![])).is_err());
    assert_eq!(budget.held, held);
    assert_text(&engine, "width", "cells:8");
    let bytes = engine.rich_style_resident_bytes().expect("owned charge");
    drop(engine);
    budget.release_after_drop(bytes).expect("retirement");
    assert_eq!(budget.held, 0);
}
