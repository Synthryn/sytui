use super::Engine;
use crate::{StyleCacheNodeIdentity, StyleLocalStateKey, StyleLocalVariantContext};

fn hovered(id: u64, generation: u64) -> (StyleCacheNodeIdentity, StyleLocalVariantContext) {
    (
        StyleCacheNodeIdentity::new(id, generation),
        StyleLocalVariantContext::new().with_state(StyleLocalStateKey::Hover, true),
    )
}

fn evidence_changed(
    engine: &mut Engine,
    evidence: &[(StyleCacheNodeIdentity, StyleLocalVariantContext)],
) -> bool {
    engine.state.style_state_changed = false;
    engine.set_style_state_evidence(evidence).expect("evidence");
    engine.state.style_state_changed
}

#[test]
fn style_evidence_reports_a_change_only_when_the_set_differs() {
    let mut engine = Engine::new();
    let first = [hovered(2, 1), hovered(3, 1)];
    assert!(evidence_changed(&mut engine, &first), "new evidence is a change");
    assert!(!evidence_changed(&mut engine, &first), "the same evidence is not");
    assert!(evidence_changed(&mut engine, &[hovered(2, 1)]), "a dropped node is a change");
    assert!(evidence_changed(&mut engine, &[hovered(2, 2)]), "a new generation is a change");
    assert!(evidence_changed(&mut engine, &[]), "no evidence withdraws it");
    assert_eq!(engine.state.style_state_evidence.len(), 0);
}

#[test]
fn rejected_style_evidence_leaves_the_retained_evidence_alone() {
    let mut engine = Engine::new();
    engine.set_style_state_evidence(&[hovered(2, 1)]).expect("evidence");
    // The second entry repeats a node: nothing of the batch may land, not even the first entry.
    assert!(engine.set_style_state_evidence(&[hovered(5, 1), hovered(5, 1)]).is_err());
    assert!(engine.set_style_state_evidence(&[hovered(5, 1), hovered(0, 1)]).is_err());
    assert_eq!(engine.state.style_state_evidence.len(), 1);
    assert!(
        engine
            .state
            .style_state_evidence
            .get(&sytui_protocol::NodeId::new(2).expect("id"))
            .is_some()
    );
}
