//! Three-valued evaluation of one condition against committed evidence.

use crate::ContrastPreference;
use std::collections::BTreeSet;

use sytui_protocol::NodeId;

use super::{
    ConditionAttributeNamespace, ConditionDependency as Dep, ConditionDiagnostic,
    ConditionDiagnosticCode, ConditionState, MAX_CONDITION_VISITS, engine::StyleConditionEngine,
};
use crate::style_css::contract::Condition;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Tri {
    True,
    False,
    Unknown,
}

impl Tri {
    const fn of(value: bool) -> Self {
        if value { Self::True } else { Self::False }
    }
    const fn negate(self) -> Self {
        match self {
            Self::True => Self::False,
            Self::False => Self::True,
            Self::Unknown => Self::Unknown,
        }
    }
}

/// One evaluation: reads committed evidence and records what it read.
pub(super) struct Walk<'e> {
    engine: &'e StyleConditionEngine,
    pub(super) deps: BTreeSet<Dep>,
    pub(super) diagnostics: Vec<ConditionDiagnostic>,
    visits: usize,
    dark: Option<bool>,
}

impl<'e> Walk<'e> {
    pub(super) const fn new(engine: &'e StyleConditionEngine, dark: Option<bool>) -> Self {
        Self { engine, deps: BTreeSet::new(), diagnostics: Vec::new(), visits: 0, dark }
    }

    fn diagnose(&mut self, code: ConditionDiagnosticCode, subject: &str) {
        let diagnostic = ConditionDiagnostic { code, subject: subject.to_owned() };
        if !self.diagnostics.contains(&diagnostic) {
            self.diagnostics.push(diagnostic);
        }
    }

    /// Spend one related-node visit; false once the budget is gone.
    fn visit(&mut self) -> bool {
        if self.visits >= MAX_CONDITION_VISITS {
            self.diagnose(ConditionDiagnosticCode::BudgetExceeded, "");
            return false;
        }
        self.visits += 1;
        true
    }

    pub(super) fn eval(&mut self, subject: NodeId, condition: &Condition<'_>) -> Tri {
        match condition {
            Condition::And(children) => {
                let mut unknown = false;
                for child in children {
                    match self.eval(subject, child) {
                        Tri::False => return Tri::False,
                        Tri::Unknown => unknown = true,
                        Tri::True => {}
                    }
                }
                if unknown { Tri::Unknown } else { Tri::True }
            }
            Condition::Or(children) => {
                let mut unknown = false;
                for child in children {
                    match self.eval(subject, child) {
                        Tri::True => return Tri::True,
                        Tri::Unknown => unknown = true,
                        Tri::False => {}
                    }
                }
                if unknown { Tri::Unknown } else { Tri::False }
            }
            Condition::Not(inner) => self.eval(subject, inner).negate(),
            Condition::State(name) => self.state(subject, name),
            Condition::Attr { namespace, name, op, value } => {
                self.attribute(subject, namespace, name, op, value)
            }
            Condition::Relation { relation, name, inner } => {
                self.relation(subject, relation, name, inner)
            }
            Condition::Media { feature, value } => self.media(feature, *value),
            Condition::Container { name, min_columns, max_columns } => {
                self.container(subject, name, *min_columns, *max_columns)
            }
            Condition::Supports { query } => {
                let query = query.trim();
                self.deps.insert(Dep::Supports(query.to_owned()));
                if let Some(verdict) = self.engine.supports_verdict(query) {
                    Tri::of(verdict)
                } else {
                    self.diagnose(ConditionDiagnosticCode::SupportsUndecided, query);
                    Tri::Unknown
                }
            }
        }
    }

    fn state(&mut self, subject: NodeId, name: &str) -> Tri {
        if let Some(nth) = Nth::parse(name) {
            return self.nth(subject, nth);
        }
        let Some(state) = ConditionState::parse(name) else {
            self.diagnose(ConditionDiagnosticCode::UnsupportedCondition, name);
            return Tri::Unknown;
        };
        if state.is_derived() {
            return self.derived(subject, state);
        }
        self.deps.insert(Dep::Evidence(subject));
        self.deps.insert(Dep::State(subject, state));
        match self.engine.evidence(subject) {
            Some(evidence) => Tri::of(evidence.state(state)),
            None => Tri::Unknown,
        }
    }

    fn derived(&mut self, subject: NodeId, state: ConditionState) -> Tri {
        self.deps.insert(Dep::Ancestry(subject));
        if state == ConditionState::Empty {
            self.deps.insert(Dep::Children(subject));
            return Tri::of(self.engine.children_of(subject).is_empty());
        }
        let Some(parent) = self.engine.parent_of(subject) else {
            // A root has no siblings: first, last and odd (position 1).
            return Tri::of(matches!(
                state,
                ConditionState::First | ConditionState::Last | ConditionState::Odd
            ));
        };
        self.deps.insert(Dep::Children(parent));
        let siblings = self.engine.children_of(parent);
        // As in CSS, only elements count: loose text between them is not a sibling.
        let mut elements =
            siblings.iter().copied().filter(|id| *id == subject || !self.engine.is_text(*id));
        let Some(position) = elements.position(|id| id == subject) else {
            return Tri::Unknown;
        };
        Tri::of(match state {
            ConditionState::First => position == 0,
            ConditionState::Last => elements.next().is_none(),
            ConditionState::Odd => position % 2 == 0,
            _ => position % 2 == 1,
        })
    }

    /// Whether the subject's place among its element siblings is `step * n + offset` for some
    /// `n >= 0`.
    fn nth(&mut self, subject: NodeId, nth: Nth) -> Tri {
        self.deps.insert(Dep::Ancestry(subject));
        // A root is its own only sibling.
        let Some(parent) = self.engine.parent_of(subject) else {
            return Tri::of(nth.holds(1));
        };
        self.deps.insert(Dep::Children(parent));
        let siblings = self.engine.children_of(parent);
        let mut elements =
            siblings.iter().copied().filter(|id| *id == subject || !self.engine.is_text(*id));
        let Some(position) = elements.position(|id| id == subject) else {
            return Tri::Unknown;
        };
        let index = if nth.from_end { elements.count() } else { position };
        Tri::of(i64::try_from(index).is_ok_and(|index| nth.holds(index + 1)))
    }

    fn attribute(
        &mut self,
        subject: NodeId,
        namespace: &str,
        name: &str,
        op: &str,
        value: &str,
    ) -> Tri {
        if namespace == "html" && name == "dir" && op == "equal" {
            return self.direction(subject, value);
        }
        let namespace = match namespace {
            "aria" => ConditionAttributeNamespace::Aria,
            "data" => ConditionAttributeNamespace::Data,
            _ => {
                self.diagnose(ConditionDiagnosticCode::UnsupportedCondition, namespace);
                return Tri::Unknown;
            }
        };
        if !matches!(op, "present" | "equal" | "includes" | "prefix" | "suffix" | "substring") {
            self.diagnose(ConditionDiagnosticCode::UnsupportedCondition, op);
            return Tri::Unknown;
        }
        self.deps.insert(Dep::Evidence(subject));
        self.deps.insert(Dep::Attribute(subject, namespace, name.to_owned()));
        let Some(evidence) = self.engine.evidence(subject) else { return Tri::Unknown };
        let Some(actual) = evidence.attribute(namespace).get(name) else { return Tri::False };
        Tri::of(match op {
            "present" => true,
            "equal" => actual == value,
            // As in CSS, an empty value matches no part of an attribute.
            _ if value.is_empty() => false,
            "prefix" => actual.starts_with(value),
            "suffix" => actual.ends_with(value),
            "substring" => actual.contains(value),
            _ => actual.split_ascii_whitespace().any(|token| token == value),
        })
    }

    fn media(&mut self, feature: &str, value: u32) -> Tri {
        if let (true, Some(dark), true) = (feature == "dark", self.dark, value <= 1) {
            return Tri::of(dark == (value == 1));
        }
        let env = self.engine.environment();
        let (dep, known) = match feature {
            "min-columns" => {
                self.deps.insert(Dep::Columns);
                return env.columns.map_or(Tri::Unknown, |columns| Tri::of(columns >= value));
            }
            "max-columns" => {
                self.deps.insert(Dep::Columns);
                return env.columns.map_or(Tri::Unknown, |columns| Tri::of(columns < value));
            }
            // No host signal is the CSS default: no preference.
            "prefers-reduced-motion" => (Dep::ReducedMotion, env.reduced_motion.or(Some(false))),
            "dark" => (Dep::Dark, env.dark),
            // A terminal user agent is never printed and never has a coarse (touch) pointer.
            "print" | "pointer-coarse" => (Dep::Environment, Some(false)),
            // Mouse reporting on is a fine, hovering pointer; off is no pointer at all.
            "hover" | "pointer-fine" => (Dep::HoverCapable, env.hover_capable),
            "pointer-none" => (Dep::HoverCapable, env.hover_capable.map(|capable| !capable)),
            "grid" => (Dep::Grid, env.grid),
            "orientation-portrait" => (Dep::Orientation, env.portrait),
            "forced-colors" => (Dep::ForcedColors, env.forced_colors),
            "prefers-contrast-more" => {
                (Dep::Contrast, env.contrast.map(|value| value == ContrastPreference::More))
            }
            "prefers-contrast-less" => {
                (Dep::Contrast, env.contrast.map(|value| value == ContrastPreference::Less))
            }
            _ => {
                self.diagnose(ConditionDiagnosticCode::UnsupportedCondition, feature);
                return Tri::Unknown;
            }
        };
        if value > 1 {
            self.diagnose(ConditionDiagnosticCode::InvalidMediaValue, feature);
            return Tri::Unknown;
        }
        self.deps.insert(dep);
        known.map_or(Tri::Unknown, |actual| Tri::of(actual == (value == 1)))
    }

    /// `:dir(value)`: the nearest `dir` attribute at or above the subject, `ltr` when none.
    fn direction(&mut self, subject: NodeId, value: &str) -> Tri {
        let mut rtl = false;
        let mut current = Some(subject);
        self.deps.insert(Dep::Ancestry(subject));
        while let Some(id) = current {
            if !self.visit() {
                return Tri::Unknown;
            }
            self.deps.insert(Dep::Evidence(id));
            self.deps.insert(Dep::Marker(id));
            if let Some(own) = self.engine.evidence(id).and_then(|evidence| evidence.rtl) {
                rtl = own;
                break;
            }
            current = self.engine.parent_of(id);
        }
        Tri::of(rtl == (value == "rtl"))
    }

    fn relation(
        &mut self,
        subject: NodeId,
        relation: &str,
        name: &str,
        inner: &Condition<'_>,
    ) -> Tri {
        // `group`/`peer` only consider nodes carrying the marker; the others take any relative.
        let (candidates, marker) = match relation {
            "group" | "ancestor" => {
                self.deps.insert(Dep::Ancestry(subject));
                (self.ancestors(subject), (relation == "group").then_some(true))
            }
            "peer" => {
                let Some(parent) = self.engine.parent_of(subject) else { return Tri::False };
                self.deps.insert(Dep::Ancestry(subject));
                self.deps.insert(Dep::Children(parent));
                let siblings = self.engine.children_of(parent);
                let end = siblings.iter().position(|id| *id == subject).unwrap_or(0);
                (siblings[..end].to_vec(), Some(false))
            }
            "child" => {
                self.deps.insert(Dep::Children(subject));
                (self.engine.children_of(subject), None)
            }
            "descendant" => (self.descendants(subject), None),
            _ => {
                self.diagnose(ConditionDiagnosticCode::UnsupportedCondition, relation);
                return Tri::Unknown;
            }
        };
        let mut unknown = false;
        for candidate in candidates {
            if !self.visit() {
                return Tri::Unknown;
            }
            if let Some(group) = marker {
                self.deps.insert(Dep::Marker(candidate));
                let carries = self.engine.evidence(candidate).is_some_and(|evidence| {
                    if group {
                        evidence.groups.contains(name)
                    } else {
                        evidence.peers.contains(name)
                    }
                });
                if !carries {
                    continue;
                }
            }
            match self.eval(candidate, inner) {
                Tri::True => return Tri::True,
                Tri::Unknown => unknown = true,
                Tri::False => {}
            }
        }
        if unknown { Tri::Unknown } else { Tri::False }
    }

    fn container(&mut self, subject: NodeId, name: &str, min: u32, max: u32) -> Tri {
        self.deps.insert(Dep::Ancestry(subject));
        // A node never queries itself: loops need a strictly outer container.
        for ancestor in self.ancestors(subject) {
            if !self.visit() {
                return Tri::Unknown;
            }
            self.deps.insert(Dep::Marker(ancestor));
            let matches = self.engine.evidence(ancestor).is_some_and(|evidence| {
                evidence
                    .containers
                    .as_ref()
                    .is_some_and(|names| name.is_empty() || names.contains(name))
            });
            if !matches {
                continue;
            }
            self.deps.insert(Dep::ContainerColumns(ancestor));
            return self.engine.container_columns(ancestor).map_or(Tri::Unknown, |columns| {
                Tri::of(columns >= min && (max == u32::MAX || columns < max))
            });
        }
        Tri::Unknown
    }

    /// Proper ancestors, nearest first, bounded by the visit budget.
    fn ancestors(&mut self, subject: NodeId) -> Vec<NodeId> {
        let mut chain = Vec::new();
        let mut current = self.engine.parent_of(subject);
        while let Some(id) = current {
            if !self.visit() {
                break;
            }
            chain.push(id);
            current = self.engine.parent_of(id);
        }
        chain
    }

    /// Proper descendants in pre-order, bounded by the visit budget.
    fn descendants(&mut self, subject: NodeId) -> Vec<NodeId> {
        let mut found = Vec::new();
        let mut stack = vec![subject];
        while let Some(node) = stack.pop() {
            if !self.visit() {
                break;
            }
            self.deps.insert(Dep::Children(node));
            let children = self.engine.children_of(node);
            found.extend(children.iter().copied());
            stack.extend(children.into_iter().rev());
        }
        found
    }
}

/// The contract spelling `nth(A,B)` / `nth-last(A,B)` of `:nth-child(An+B)` and its last form.
#[derive(Clone, Copy)]
struct Nth {
    step: i64,
    offset: i64,
    from_end: bool,
}

impl Nth {
    fn parse(name: &str) -> Option<Self> {
        let (from_end, args) = match name.strip_prefix("nth-last(") {
            Some(args) => (true, args),
            None => (false, name.strip_prefix("nth(")?),
        };
        let (step, offset) = args.strip_suffix(')')?.split_once(',')?;
        Some(Self { step: step.parse().ok()?, offset: offset.parse().ok()?, from_end })
    }

    /// `position` counts from 1.
    const fn holds(self, position: i64) -> bool {
        let distance = position.saturating_sub(self.offset);
        if self.step == 0 {
            return distance == 0;
        }
        distance % self.step == 0 && distance / self.step >= 0
    }
}
