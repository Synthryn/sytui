//! Evaluator state for official Tailwind programs: condition topology and evidence, cached
//! outcomes, theme-scope bookkeeping, diagnostics and the CSS cascade over lowered declarations.
use std::collections::{BTreeMap, BTreeSet};

use sytui_protocol::{HostHandle, NodeId};

use super::limits::Limit;
use crate::{
    ConditionAttributeNamespace, ConditionDiagnostic, ConditionDiagnosticCode, ConditionError,
    ConditionNodeEvidence, ConditionState, ConditionTarget, StyleConditionEngine,
    StyleLocalStateKey, StyleLocalVariantContext, StyleRelationshipMutation, ThemeScopeId,
    style_css::{Diagnostic, LoweredDeclaration, Reason},
};

/// Root-level evidence the host publishes for program conditions; `None` is unknown.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct ProgramEnvironment {
    /// `prefers-color-scheme: dark`.
    pub dark: Option<bool>,
    /// `prefers-reduced-motion: reduce`.
    pub reduced_motion: Option<bool>,
    /// Whether the host can hover (`hover: hover`).
    pub hover_capable: Option<bool>,
    /// Forced colors (`NO_COLOR`-style hosts that strip author palettes); drives
    /// `forced-colors: active`.
    pub forced_colors: Option<bool>,
    /// The contrast preference; drives `prefers-contrast`.
    pub contrast: Option<ContrastPreference>,
}

/// The `prefers-contrast` media feature.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ContrastPreference {
    /// `prefers-contrast: more`.
    More,
    /// `prefers-contrast: less`.
    Less,
    /// `prefers-contrast: no-preference`.
    NoPreference,
}

/// One structured style diagnostic, emitted once per `(program, code)`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleDiagnostic {
    /// Node the program was evaluated on when the diagnostic was first raised.
    pub handle: HostHandle,
    /// Program identity.
    pub program_id: u32,
    /// Candidate class the program came from.
    pub candidate: String,
    /// CSS property (empty for condition diagnostics).
    pub property: String,
    /// Original value text or offending condition subject.
    pub value: String,
    /// Stable machine-readable code.
    pub code: &'static str,
    /// Human-readable explanation.
    pub reason: String,
    /// Suggested remedy.
    pub remedy: String,
}

/// Work counters of the program evaluator, for dependents-only assertions.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct ProgramStyleStats {
    /// Conditions evaluated since the engine was created.
    pub condition_evaluations: u64,
    /// Node style recomputations.
    pub node_restyles: u64,
    /// Restyles that lowered, cascaded and projected their programs; the others took the
    /// result of a node with the same programs and variables.
    pub resolutions: u64,
}

pub(crate) const CODE_NOT_RETAINED: &str = "SYTUI_STYLE_NOT_RETAINED";
const REMEDY_NOT_RETAINED: &str =
    "remove the utility; the retained terminal style has no field for this property yet";

/// Advisory: the declaration is valid CSS that cannot change this node.
pub(crate) const CODE_NO_EFFECT: &str = "SYTUI_STYLE_NO_EFFECT";
const REMEDY_LIMIT: &str = "see docs/limitations.md for what to use instead";
const REMEDY_NO_EFFECT: &str = "add `flex` (or `grid`) to the same element";
/// Properties that only a flex or grid container reads.
pub const FLEX_ONLY_PROPERTIES: [&str; 4] =
    ["flex-direction", "flex-wrap", "row-gap", "column-gap"];

/// Condition outcomes by target. Targets are grouped by node in shared chunks, so a clone shares
/// every outcome and an edit copies only the chunk of the node it touches.
#[derive(Clone, Debug, Default)]
pub struct ConditionOutcomes(sytui_engine_core::ChunkedMap<BTreeMap<ConditionTarget, bool>>);

impl ConditionOutcomes {
    /// The outcome recorded for `target`.
    #[must_use]
    pub fn get(&self, target: &ConditionTarget) -> Option<&bool> {
        self.0.get(&target.node.id())?.get(target)
    }

    /// Record `outcome` for `target`, returning the one it replaced.
    pub fn insert(&mut self, target: ConditionTarget, outcome: bool) -> Option<bool> {
        let id = target.node.id();
        if let Some(own) = self.0.get_mut(&id) {
            return own.insert(target, outcome);
        }
        self.0.insert(id, BTreeMap::from([(target, outcome)]));
        None
    }

    /// Forget the outcome of `target`, returning it.
    pub fn remove(&mut self, target: &ConditionTarget) -> Option<bool> {
        let id = target.node.id();
        self.get(target)?;
        let own = self.0.get_mut(&id)?;
        let removed = own.remove(target);
        if own.is_empty() {
            self.0.remove(&id);
        }
        removed
    }

    /// Forget every outcome recorded for `node`.
    pub fn remove_node(&mut self, node: NodeId) {
        self.0.remove(&node);
    }

    /// Forget every outcome.
    pub fn clear(&mut self) {
        self.0.clear();
    }
}

/// What a node last evaluated of the programs its ancestors attach to target it.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct InheritedPrograms {
    /// Program identities whose target-side filter is registered with the condition engine.
    pub filtered: BTreeSet<u32>,
    /// The `(owner, program)` pairs whose declarations applied.
    pub applied: Vec<(NodeId, u32)>,
}

/// `@supports` verdicts of the cell route. Tailwind guards its `in oklab` gradient interpolation,
/// `color-mix()` opacity and browser-specific property fallbacks behind these queries. The cell
/// painters interpolate gradients in sRGB, so that guard is unsupported and the plain fallback
/// applies. The `color-mix()` guard is supported: the fallback bakes the theme colour in at
/// compile time (`color-mix(in srgb, #rrggbb 50%, transparent)`), while the guarded declaration
/// keeps `var(--color-*)` and so tracks the active theme scope.
const NATIVE_SUPPORTS: [(&str, bool); 3] = [
    ("(background-image: linear-gradient(in lab, red, red))", false),
    ("(color: color-mix(in lab, red, red))", true),
    (
        "((-webkit-hyphens: none) and (not (margin-trim: block))) or ((-moz-orient: inline) and (not (color:rgb(from red r g b))))",
        false,
    ),
];

fn native_conditions() -> StyleConditionEngine {
    let mut engine = StyleConditionEngine::new();
    for (query, verdict) in NATIVE_SUPPORTS {
        engine.set_supports(query, Some(verdict));
    }
    engine
}

/// Evaluator state carried by the engine and cloned with each atomic candidate.
#[derive(Clone, Debug)]
pub struct ProgramEval {
    /// Condition engine holding node evidence.
    pub conditions: StyleConditionEngine,
    /// Whether the condition topology must be rebuilt from the retained tree.
    pub topology_stale: bool,
    /// Structural changes applied to the retained tree since the condition topology last
    /// matched it, in order; replaying them keeps the topology current without a rebuild.
    pub topology_log: Vec<StyleRelationshipMutation>,
    /// Whether node evidence matches the retained tree.
    pub evidence_synced: bool,
    /// Evidence last fed for each node.
    pub fed: sytui_engine_core::ChunkedMap<ConditionNodeEvidence>,
    /// Nodes whose own evidence is hovered, active or holds focus, in that order. CSS lifts
    /// these to every ancestor.
    pub state_owners: BTreeMap<NodeId, [bool; 3]>,
    /// The hover, active and focus-within `state_owners` lift to each node, as last fed.
    pub lifted_states: BTreeMap<NodeId, [bool; 3]>,
    /// Terminal environment the conditions evaluate against.
    pub environment: ProgramEnvironment,
    /// Environment and viewport last fed to the condition engine.
    pub environment_fed: Option<(Option<u32>, ProgramEnvironment)>,
    /// Container width in columns for each container node.
    pub container_columns: BTreeMap<NodeId, u32>,
    /// Container width last fed for each container node.
    pub container_fed: BTreeMap<NodeId, u32>,
    /// Nodes whose resolved `container-type` makes them containers, with their names.
    pub css_containers: BTreeMap<NodeId, String>,
    /// Condition outcomes by target.
    pub outcomes: ConditionOutcomes,
    /// Programs evaluated for each node.
    pub evaluated: sytui_engine_core::ChunkedMap<BTreeSet<u32>>,
    /// Owners with attached child/descendant-targeting programs; `true` when any targets all
    /// descendants rather than only children.
    pub targeting: sytui_engine_core::ChunkedMap<bool>,
    /// Per targeted node: the filters evaluated for it and the `(owner, program)` pairs applied.
    pub inherited: sytui_engine_core::ChunkedMap<InheritedPrograms>,
    /// Theme scope last seen for each node.
    pub scope_seen: sytui_engine_core::ChunkedMap<ThemeScopeId>,
    /// Custom properties each node's active programs declare, inherited by its descendants.
    pub custom_properties: sytui_engine_core::ChunkedMap<BTreeMap<String, String>>,
    /// Nodes whose styles have been projected.
    pub projected: sytui_engine_core::ChunkedMap<()>,
    /// Colour and opacity transitions and keyframe animations of the nodes that declare them.
    pub motion: super::ProgramMotion,
    seen: BTreeSet<(u32, String)>,
    /// Programs whose property-level refusals were reported while their conditions were off.
    pub refusals_checked: BTreeSet<u32>,
    /// Diagnostics reported so far.
    pub diagnostics: Vec<StyleDiagnostic>,
    /// Evaluation counters.
    pub stats: ProgramStyleStats,
}

impl Default for ProgramEval {
    fn default() -> Self {
        Self {
            conditions: native_conditions(),
            topology_stale: true,
            topology_log: Vec::new(),
            evidence_synced: false,
            fed: sytui_engine_core::ChunkedMap::default(),
            state_owners: BTreeMap::new(),
            lifted_states: BTreeMap::new(),
            environment: ProgramEnvironment::default(),
            environment_fed: None,
            container_columns: BTreeMap::new(),
            container_fed: BTreeMap::new(),
            css_containers: BTreeMap::new(),
            outcomes: ConditionOutcomes::default(),
            evaluated: sytui_engine_core::ChunkedMap::default(),
            targeting: sytui_engine_core::ChunkedMap::default(),
            inherited: sytui_engine_core::ChunkedMap::default(),
            scope_seen: sytui_engine_core::ChunkedMap::default(),
            custom_properties: sytui_engine_core::ChunkedMap::default(),
            projected: sytui_engine_core::ChunkedMap::default(),
            motion: super::ProgramMotion::default(),
            seen: BTreeSet::new(),
            refusals_checked: BTreeSet::new(),
            diagnostics: Vec::new(),
            stats: ProgramStyleStats::default(),
        }
    }
}

impl ProgramEval {
    /// Forget everything derived from the previous topology; evidence is fed again.
    pub fn reset_topology(&mut self) {
        self.conditions = native_conditions();
        self.topology_stale = false;
        self.topology_log.clear();
        self.evidence_synced = false;
        self.fed.clear();
        self.state_owners.clear();
        self.lifted_states.clear();
        self.environment_fed = None;
        self.container_fed.clear();
        self.outcomes.clear();
        self.evaluated.clear();
        self.targeting.clear();
        self.inherited.clear();
    }

    /// Forget what was derived for a deleted node, so a node later created under the same id
    /// is fed and evaluated from scratch.
    pub fn forget_node(&mut self, node: NodeId) {
        self.fed.remove(&node);
        self.state_owners.remove(&node);
        self.lifted_states.remove(&node);
        self.evaluated.remove(&node);
        self.outcomes.remove_node(node);
        self.container_fed.remove(&node);
        self.container_columns.remove(&node);
        self.css_containers.remove(&node);
    }

    pub(crate) fn report(&mut self, diagnostic: StyleDiagnostic) {
        if self.seen.insert((diagnostic.program_id, diagnostic.code.to_owned())) {
            self.diagnostics.push(diagnostic);
        }
    }

    /// Report a lowering refusal for a candidate class once per program and code.
    pub fn report_lowering(&mut self, handle: HostHandle, candidate: &str, diagnostic: Diagnostic) {
        // A refused property the limitations page lists reports under that page's id.
        let known = matches!(diagnostic.reason, Reason::UnsupportedProperty | Reason::RouteLimited)
            .then(|| super::limits::for_property(&diagnostic.property))
            .flatten();
        if let Some(limit) = known {
            self.report_limit(
                handle,
                candidate,
                diagnostic.program_id,
                &diagnostic.property,
                limit,
            );
            return;
        }
        self.report(StyleDiagnostic {
            handle,
            program_id: diagnostic.program_id,
            candidate: candidate.to_owned(),
            property: diagnostic.property,
            value: diagnostic.value,
            code: diagnostic.reason.code(),
            reason: diagnostic.detail,
            remedy: diagnostic.remedy.to_owned(),
        });
    }

    /// A declaration a documented limitation (`docs/limitations.md`) keeps from changing the
    /// output on some route. A dropped one reports under the code of its kind (so strict mode
    /// refuses it); a kept one is advice under the limitation's own id.
    pub fn report_limit(
        &mut self,
        handle: HostHandle,
        candidate: &str,
        program_id: u32,
        property: &str,
        limit: &Limit,
    ) {
        self.report(StyleDiagnostic {
            handle,
            program_id,
            candidate: candidate.to_owned(),
            property: property.to_owned(),
            value: String::new(),
            code: if limit.dropped { CODE_NOT_RETAINED } else { limit.id },
            reason: limit.describe(),
            remedy: REMEDY_LIMIT.to_owned(),
        });
    }

    /// Report a declaration that has no retained terminal style field.
    pub fn report_unretained(
        &mut self,
        handle: HostHandle,
        candidate: &str,
        program_id: u32,
        property: &str,
        value: String,
    ) {
        self.report(StyleDiagnostic {
            handle,
            program_id,
            candidate: candidate.to_owned(),
            property: property.to_owned(),
            value,
            code: CODE_NOT_RETAINED,
            reason: format!("`{property}` has no retained terminal style field"),
            remedy: REMEDY_NOT_RETAINED.to_owned(),
        });
    }

    /// Report a declaration that has no effect on a block container.
    pub fn report_no_effect(
        &mut self,
        handle: HostHandle,
        candidate: &str,
        program_id: u32,
        property: &str,
    ) {
        self.report(StyleDiagnostic {
            handle,
            program_id,
            candidate: candidate.to_owned(),
            property: property.to_owned(),
            value: String::new(),
            code: CODE_NO_EFFECT,
            reason: format!("`{property}` does nothing on a block container"),
            remedy: REMEDY_NO_EFFECT.to_owned(),
        });
    }

    /// Report an unsupported or malformed condition.
    pub fn report_condition(
        &mut self,
        handle: HostHandle,
        candidate: &str,
        program_id: u32,
        diagnostic: ConditionDiagnostic,
    ) {
        let (code, remedy) = match diagnostic.code {
            ConditionDiagnosticCode::UnsupportedCondition => (
                "SYTUI_CONDITION_UNSUPPORTED",
                "remove the variant; the terminal host does not implement this condition",
            ),
            ConditionDiagnosticCode::InvalidMediaValue => (
                "SYTUI_CONDITION_INVALID_MEDIA_VALUE",
                "compare boolean media features with 0 or 1",
            ),
            ConditionDiagnosticCode::SupportsUndecided => (
                "SYTUI_CONDITION_SUPPORTS_UNDECIDED",
                "publish a verdict for the @supports query or remove it",
            ),
            ConditionDiagnosticCode::BudgetExceeded => (
                "SYTUI_CONDITION_BUDGET_EXCEEDED",
                "simplify the condition to fit the evaluation budget",
            ),
            ConditionDiagnosticCode::ContainerLoopSuppressed => (
                "SYTUI_CONDITION_CONTAINER_LOOP",
                "avoid container sizes that depend on their own query results",
            ),
        };
        self.report(StyleDiagnostic {
            handle,
            program_id,
            candidate: candidate.to_owned(),
            property: String::new(),
            value: diagnostic.subject,
            code,
            reason: match diagnostic.code {
                ConditionDiagnosticCode::SupportsUndecided => {
                    "no verdict is published for this @supports query, so the variant does not apply"
                        .to_owned()
                }
                _ => format!("condition could not be decided: {code}"),
            },
            remedy: remedy.to_owned(),
        });
    }
}

const fn condition_state(key: StyleLocalStateKey) -> ConditionState {
    match key {
        StyleLocalStateKey::Hover => ConditionState::Hover,
        StyleLocalStateKey::Focus => ConditionState::Focus,
        StyleLocalStateKey::FocusVisible => ConditionState::FocusVisible,
        StyleLocalStateKey::FocusWithin => ConditionState::FocusWithin,
        StyleLocalStateKey::Active => ConditionState::Active,
        StyleLocalStateKey::Disabled => ConditionState::Disabled,
        StyleLocalStateKey::Selected => ConditionState::Selected,
        StyleLocalStateKey::Checked => ConditionState::Checked,
        StyleLocalStateKey::Expanded => ConditionState::Expanded,
    }
}

/// Form-validity states an `aria-invalid` / `aria-required` entry publishes. The host forwards the
/// displayed validation result, so the `user-*` states follow the same entry as `invalid`/`valid`.
fn validity_states(name: &str, value: &str) -> &'static [ConditionState] {
    match (name, value) {
        ("invalid", "false") => &[ConditionState::Valid, ConditionState::UserValid],
        ("invalid", _) => &[ConditionState::Invalid, ConditionState::UserInvalid],
        ("required" | "html-required", "true") => &[ConditionState::Required],
        ("required" | "html-required", "false") => &[ConditionState::Optional],
        _ => &[],
    }
}

/// Committed evidence of one node as the condition engine stores it.
///
/// # Errors
///
/// Returns [`ConditionError`] when the evidence exceeds a condition bound.
pub fn condition_evidence(
    context: &StyleLocalVariantContext,
) -> Result<ConditionNodeEvidence, ConditionError> {
    let mut evidence = ConditionNodeEvidence::new();
    for key in StyleLocalStateKey::ALL {
        if context.state(key) == Some(true) {
            evidence.set_state(condition_state(key), true)?;
        }
    }
    for (name, value) in context.aria() {
        evidence.set_attribute(ConditionAttributeNamespace::Aria, name, value)?;
        for state in validity_states(name, value) {
            evidence.set_state(*state, true)?;
        }
    }
    for (name, value) in context.data_states() {
        evidence.set_attribute(ConditionAttributeNamespace::Data, name, value)?;
    }
    for group in context.groups() {
        evidence.add_group(group)?;
    }
    for peer in context.peers() {
        evidence.add_peer(peer)?;
    }
    if let Some(name) = context.container() {
        evidence.add_container(name)?;
    }
    evidence.set_rtl(context.rtl());
    Ok(evidence)
}

/// CSS cascade order of a lowered declaration, ascending priority: `!important`, then layer
/// (important inverts layer order), specificity, rule order, candidate group and position.
#[must_use]
pub fn cascade_rank(
    declaration: &LoweredDeclaration,
    group: usize,
) -> (bool, bool, bool, [u32; 3], u32, usize, u32) {
    let layered = !declaration.css_layer.is_empty();
    let layer_rank = if declaration.important { layered } else { !layered };
    (
        declaration.important,
        declaration.inline,
        layer_rank,
        declaration.specificity,
        declaration.rule_order,
        group,
        declaration.order,
    )
}

#[cfg(test)]
mod tests {
    use sytui_protocol::{NodeGeneration, SessionId};

    use super::*;

    #[test]
    fn an_undecided_supports_query_is_explained_in_a_sentence() {
        let session = SessionId::new(1).expect("session id");
        let node = NodeId::new(1).expect("node id");
        let generation = NodeGeneration::new(1).expect("generation");
        let mut eval = ProgramEval::default();
        eval.report_condition(
            HostHandle::new(session, node, generation),
            "supports-[display:grid]:underline",
            1,
            ConditionDiagnostic {
                code: ConditionDiagnosticCode::SupportsUndecided,
                subject: "(display: grid)".to_owned(),
            },
        );

        assert_eq!(
            eval.diagnostics[0].reason,
            "no verdict is published for this @supports query, so the variant does not apply"
        );
    }
}
