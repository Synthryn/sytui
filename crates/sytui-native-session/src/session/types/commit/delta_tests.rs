use super::*;
use crate::{
    BindingErrorKind, NativeCommitContextDelta, NativeStyleDataState, NativeTargetBinding,
};

fn context(
    targets: Vec<NativeTargetBinding>,
    styles: Vec<NativeStyleStateEvidence>,
    delta: Option<NativeCommitContextDelta>,
) -> NativeCommitContext {
    NativeCommitContext {
        session_generation: String::from("1"),
        scene_revision: String::from("1"),
        root_epoch: String::from("1"),
        columns: 80,
        rows: 24,
        frame: None,
        target_bindings: Some(targets),
        overlays: None,
        color_depth: None,
        no_color: None,
        profile: None,
        unicode_profile: None,
        capability_snapshot: None,
        style_states: Some(styles),
        selection: None,
        reduced_motion: None,
        contrast: None,
        modes: None,
        full_frame: None,
        recovery_of_transaction: None,
        reveal_focus: None,
        scroll: None,
        dark: None,
        hover_capable: None,
        delta,
    }
}

fn binding(public: u64, native: u64, generation: u64) -> NativeTargetBinding {
    NativeTargetBinding {
        public_node: public.to_string(),
        native_node: native.to_string(),
        generation: generation.to_string(),
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct StyleSpec {
    focus: bool,
    hover: bool,
    data: Option<String>,
}

fn style(node: u64, spec: &StyleSpec) -> NativeStyleStateEvidence {
    NativeStyleStateEvidence {
        node: node.to_string(),
        generation: String::from("1"),
        hover: spec.hover.then_some(true),
        focus: Some(spec.focus),
        focus_visible: None,
        focus_within: None,
        active: None,
        selected: None,
        disabled: None,
        checked: None,
        expanded: None,
        data_states: spec.data.as_ref().map(|value| {
            vec![NativeStyleDataState { key: String::from("state"), value: value.clone() }]
        }),
        aria: None,
        groups: None,
        peers: None,
        container: None,
        dir: None,
    }
}

fn delta(
    serial: u64,
    base: Option<u64>,
    targets: &[u64],
    styles: &[u64],
) -> NativeCommitContextDelta {
    let names = |nodes: &[u64]| Some(nodes.iter().map(u64::to_string).collect::<Vec<_>>());
    NativeCommitContextDelta {
        serial: serial.to_string(),
        base_serial: base.map(|value| value.to_string()),
        removed_target_bindings: names(targets),
        removed_style_states: names(styles),
    }
}

fn sorted(context: &CommitContext) -> (Vec<TargetBinding>, Vec<(u64, StyleLocalVariantContext)>) {
    let mut targets = context.target_bindings.iter().copied().collect::<Vec<_>>();
    targets.sort_by_key(|binding| binding.public_node);
    let styles = context
        .style_states
        .iter()
        .map(|(node, _, state)| (node.get(), state.clone()))
        .collect::<Vec<_>>();
    (targets, styles)
}

/// Deterministic xorshift so a failing sequence replays.
struct Random(u64);

impl Random {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, bound: u64) -> u64 {
        self.next() % bound
    }
}

#[test]
fn random_delta_sequences_merge_to_the_full_context() {
    for seed in 1..=64_u64 {
        let mut random = Random(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut targets = BTreeMap::<u64, (u64, u64)>::new();
        let mut styles = BTreeMap::<u64, StyleSpec>::new();
        let mut base = ContextBase::default();
        let mut previous = None::<(BTreeMap<u64, (u64, u64)>, BTreeMap<u64, StyleSpec>)>;
        for step in 1..=40_u64 {
            for _ in 0..random.below(8) {
                let node = 1 + random.below(48);
                match random.below(4) {
                    0 => {
                        targets.remove(&node);
                    }
                    1 => {
                        targets.insert(node, (node + 100 * random.below(2), 1 + random.below(2)));
                    }
                    2 => {
                        styles.remove(&node);
                    }
                    _ => {
                        let data = (random.below(3) == 0).then(|| format!("v{}", random.below(3)));
                        styles.insert(
                            node,
                            StyleSpec {
                                focus: random.below(2) == 0,
                                hover: random.below(2) == 0,
                                data,
                            },
                        );
                    }
                }
            }
            let full_targets = targets
                .iter()
                .map(|(public, (native, generation))| binding(*public, *native, *generation))
                .collect::<Vec<_>>();
            let full_styles =
                styles.iter().map(|(node, spec)| style(*node, spec)).collect::<Vec<_>>();
            let (expected, _) = CommitContext::from_context(
                context(full_targets.clone(), full_styles.clone(), None),
                &ContextBase::default(),
            )
            .expect("full context");
            let sent = match &previous {
                None => context(full_targets, full_styles, Some(delta(step, None, &[], &[]))),
                Some((old_targets, old_styles)) => {
                    let changed_targets = targets
                        .iter()
                        .filter(|(public, value)| old_targets.get(public) != Some(value))
                        .map(|(public, (native, generation))| {
                            binding(*public, *native, *generation)
                        })
                        .collect();
                    let changed_styles = styles
                        .iter()
                        .filter(|(node, spec)| old_styles.get(node) != Some(spec))
                        .map(|(node, spec)| style(*node, spec))
                        .collect();
                    let gone_targets = old_targets
                        .keys()
                        .filter(|key| !targets.contains_key(key))
                        .copied()
                        .collect::<Vec<_>>();
                    let gone_styles = old_styles
                        .keys()
                        .filter(|key| !styles.contains_key(key))
                        .copied()
                        .collect::<Vec<_>>();
                    context(
                        changed_targets,
                        changed_styles,
                        Some(delta(step, Some(step - 1), &gone_targets, &gone_styles)),
                    )
                }
            };
            let (merged, next) = CommitContext::from_context(sent, &base)
                .unwrap_or_else(|error| panic!("seed {seed} step {step}: {}", error.message()));
            assert_eq!(sorted(&merged), sorted(&expected), "seed {seed} step {step}");
            base = next;
            previous = Some((targets.clone(), styles.clone()));
        }
    }
}

fn chain_base() -> ContextBase {
    let (_, base) = CommitContext::from_context(
        context(
            vec![binding(1, 1, 1), binding(2, 2, 1)],
            vec![style(1, &StyleSpec { focus: true, hover: false, data: None })],
            Some(delta(1, None, &[], &[])),
        ),
        &ContextBase::default(),
    )
    .expect("base context");
    base
}

#[test]
fn an_empty_delta_shares_the_base_lists_and_a_change_does_not() {
    let base = chain_base();
    let (same, _) = CommitContext::from_context(
        context(vec![], vec![], Some(delta(2, Some(1), &[], &[]))),
        &base,
    )
    .expect("empty delta");
    assert!(Arc::ptr_eq(&same.target_bindings, &base.target_bindings));
    assert!(Arc::ptr_eq(&same.style_states, &base.style_states));
    let (changed, _) = CommitContext::from_context(
        context(
            vec![binding(3, 3, 1)],
            vec![style(2, &StyleSpec { focus: false, hover: true, data: None })],
            Some(delta(2, Some(1), &[], &[])),
        ),
        &base,
    )
    .expect("upserting delta");
    assert_eq!(changed.target_bindings.len(), 3);
    assert_eq!(changed.style_states.len(), 2);
    assert_eq!(base.target_bindings.len(), 2, "the base is left as it was");
}

#[test]
fn a_waiting_commit_counts_only_the_evidence_that_is_its_own() {
    let plain = StyleSpec { focus: false, hover: false, data: None };
    let whole = context(
        (1..=4_000).map(|node| binding(node, node, 1)).collect(),
        (1..=4_000).map(|node| style(node, &plain)).collect(),
        Some(delta(1, None, &[], &[])),
    );
    let (all, base) =
        CommitContext::from_context(whole, &ContextBase::default()).expect("whole context");
    let whole_bytes = all.evidence_bytes_beyond(&ContextBase::default());
    assert_eq!(
        whole_bytes,
        all.target_bindings.resident_bytes() + all.style_states.resident_bytes()
    );
    let beyond = |targets, styles| {
        let sent = context(targets, styles, Some(delta(2, Some(1), &[], &[])));
        let (next, _) = CommitContext::from_context(sent, &base).expect("delta");
        next.evidence_bytes_beyond(&base)
    };
    assert_eq!(beyond(vec![], vec![]), 0);
    let hovered = StyleSpec { hover: true, ..plain };
    let one = beyond(vec![binding(9, 9, 2)], vec![style(9, &hovered)]);
    assert!(one > 0 && one * 100 < whole_bytes, "{one} of {whole_bytes} bytes");
}

#[test]
fn deltas_are_rejected_unless_they_extend_the_last_admitted_context() {
    let error = CommitContext::from_context(
        context(vec![], vec![], Some(delta(3, Some(2), &[], &[]))),
        &chain_base(),
    )
    .expect_err("a skipped serial must be refused");
    assert_eq!(error.kind(), BindingErrorKind::InvalidState);
    let (_, unserialised) =
        CommitContext::from_context(context(vec![], vec![], None), &ContextBase::default())
            .expect("self-contained context");
    let error = CommitContext::from_context(
        context(vec![], vec![], Some(delta(2, Some(1), &[], &[]))),
        &unserialised,
    )
    .expect_err("a context without a serial cannot be a base");
    assert_eq!(error.kind(), BindingErrorKind::InvalidState);
}

#[test]
fn invalid_deltas_fail_with_the_full_path_errors() {
    let base = chain_base();
    let rejected = |sent: NativeCommitContext, needle: &str| {
        let error = CommitContext::from_context(sent, &base).expect_err(needle);
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput, "{needle}");
        assert!(error.message().contains(needle), "{needle}: {}", error.message());
    };
    rejected(
        context(vec![binding(3, 2, 1)], vec![], Some(delta(2, Some(1), &[], &[]))),
        "duplicate native nodes",
    );
    rejected(
        context(
            vec![binding(3, 3, 1), binding(3, 4, 1)],
            vec![],
            Some(delta(2, Some(1), &[], &[])),
        ),
        "duplicate public nodes",
    );
    rejected(context(vec![], vec![], Some(delta(2, Some(1), &[9], &[]))), "not in the base");
    rejected(context(vec![], vec![], Some(delta(2, Some(1), &[], &[9]))), "not in the base");
    rejected(
        context(vec![binding(1, 1, 2)], vec![], Some(delta(2, Some(1), &[1], &[]))),
        "both removes and changes",
    );
    rejected(context(vec![], vec![], Some(delta(2, Some(1), &[1, 1], &[]))), "more than once");
    rejected(
        context(vec![], vec![], Some(delta(2, None, &[1], &[]))),
        "require a delta base serial",
    );
}

#[test]
fn merged_sets_obey_the_node_limit() {
    let full = (1..=MAX_TARGET_BINDINGS as u64).map(|node| binding(node, node, 1)).collect();
    let (_, base) = CommitContext::from_context(
        context(full, vec![], Some(delta(1, None, &[], &[]))),
        &ContextBase::default(),
    )
    .expect("a full set at the limit");
    let over = MAX_TARGET_BINDINGS as u64 + 1;
    let error = CommitContext::from_context(
        context(vec![binding(over, over, 1)], vec![], Some(delta(2, Some(1), &[], &[]))),
        &base,
    )
    .expect_err("one entry over the limit");
    assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
    assert!(error.message().contains("exceed"), "{}", error.message());
    CommitContext::from_context(
        context(vec![binding(over, over, 1)], vec![], Some(delta(2, Some(1), &[1], &[]))),
        &base,
    )
    .expect("a removal makes room");
}
