//! Native evaluation of the official Tailwind condition AST.
//!
//! The evaluator reads only committed evidence (per-node state/attribute/marker
//! records, committed container content columns and the viewport/preference
//! environment). Evaluation is three-valued: absent evidence is *unknown* and
//! unknown never activates a program, including under `not`. Every evaluation
//! records exactly the evidence it read, so an evidence change re-evaluates only
//! its dependents.

mod engine;
mod evaluate;

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

use sytui_protocol::NodeId;

pub use engine::{ConditionInvalidation, ConditionOutcome, ConditionTarget, StyleConditionEngine};

/// Maximum aria or data entries on one node.
pub const MAX_CONDITION_ATTRIBUTES: usize = crate::MAX_STYLE_DATA_STATE_ENTRIES;
/// Maximum UTF-8 bytes in an attribute name or marker name.
pub const MAX_CONDITION_NAME_BYTES: usize = crate::MAX_STYLE_DATA_STATE_KEY_BYTES;
/// Maximum UTF-8 bytes in an attribute value.
pub const MAX_CONDITION_VALUE_BYTES: usize = crate::MAX_STYLE_DATA_STATE_VALUE_BYTES;
/// Maximum group, peer or container markers of each kind on one node.
pub const MAX_CONDITION_MARKERS: usize = 8;
/// Maximum condition nodes the evaluator admits (the contract limit).
pub const MAX_CONDITION_TREE_NODES: usize = crate::style_css::contract::MAX_CONDITION_NODES;
/// Maximum condition depth the evaluator admits (root is 1).
pub const MAX_CONDITION_TREE_DEPTH: usize = crate::style_css::contract::MAX_CONDITION_DEPTH;
/// Maximum related-node visits spent by one evaluation.
pub const MAX_CONDITION_VISITS: usize = 4096;
/// Container evidence updates accepted per node in one frame before the
/// container is frozen at its last committed value.
pub const MAX_CONTAINER_UPDATES_PER_FRAME: u8 = 4;

/// Contract `state` conditions.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum ConditionState {
    /// Pointer hover.
    Hover,
    /// Focus owned by this node (pointer or keyboard).
    Focus,
    /// Focus reached by a keyboard-visible path; distinct from [`Self::Focus`].
    FocusVisible,
    /// This node or a descendant owns focus.
    FocusWithin,
    /// Activation.
    Active,
    /// The node is disabled.
    Disabled,
    /// The node is selected.
    Selected,
    /// The node is checked.
    Checked,
    /// The node is expanded.
    Expanded,
    /// Visited link.
    Visited,
    /// Required form field.
    Required,
    /// Invalid form field.
    Invalid,
    /// Form field that passed validation.
    Valid,
    /// Form field that does not require a value.
    Optional,
    /// Invalid as the user sees it: the host publishes displayed validation, not realtime.
    UserInvalid,
    /// Valid as the user sees it.
    UserValid,
    /// No children (derived from topology).
    Empty,
    /// No preceding sibling (derived).
    First,
    /// No following sibling (derived).
    Last,
    /// Odd 1-based sibling position (derived).
    Odd,
    /// Even 1-based sibling position (derived).
    Even,
}

impl ConditionState {
    /// Parse the contract spelling.
    #[must_use]
    pub fn parse(name: &str) -> Option<Self> {
        Some(match name {
            "hover" => Self::Hover,
            "focus" => Self::Focus,
            "focus-visible" => Self::FocusVisible,
            "focus-within" => Self::FocusWithin,
            "active" => Self::Active,
            "disabled" => Self::Disabled,
            "selected" => Self::Selected,
            "checked" => Self::Checked,
            "expanded" => Self::Expanded,
            "visited" => Self::Visited,
            "required" => Self::Required,
            "invalid" => Self::Invalid,
            "valid" => Self::Valid,
            "optional" => Self::Optional,
            "user-invalid" => Self::UserInvalid,
            "user-valid" => Self::UserValid,
            "empty" => Self::Empty,
            "first" => Self::First,
            "last" => Self::Last,
            "odd" => Self::Odd,
            "even" => Self::Even,
            _ => return None,
        })
    }

    /// Whether the state is computed from topology instead of published.
    #[must_use]
    pub const fn is_derived(self) -> bool {
        matches!(self, Self::Empty | Self::First | Self::Last | Self::Odd | Self::Even)
    }

    const fn bit(self) -> u32 {
        1 << (self as u32)
    }
}

/// Attribute namespaces of the contract `attr` condition.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum ConditionAttributeNamespace {
    /// Accessibility attributes (`aria-*`).
    Aria,
    /// Data attributes (`data-*`).
    Data,
}

/// Stable failure codes for evidence and engine operations.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum ConditionError {
    /// A bound was exceeded.
    Limit,
    /// An input was malformed.
    Invalid,
    /// A node handle's generation is not the indexed generation.
    Stale,
    /// A node is not indexed.
    Missing,
    /// A topology-derived state cannot be published.
    DerivedState,
    /// The condition tree exceeds the contract node or depth limits.
    ConditionTooLarge,
    /// The relationship topology rejected a mutation.
    Topology,
}

impl ConditionError {
    /// Stable machine-readable code.
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::Limit => "style_condition.limit",
            Self::Invalid => "style_condition.invalid",
            Self::Stale => "style_condition.stale",
            Self::Missing => "style_condition.missing",
            Self::DerivedState => "style_condition.derived_state",
            Self::ConditionTooLarge => "style_condition.too_large",
            Self::Topology => "style_condition.topology",
        }
    }
}

impl fmt::Display for ConditionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

impl std::error::Error for ConditionError {}

/// Diagnostic codes for conditions that could not be decided.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[non_exhaustive]
pub enum ConditionDiagnosticCode {
    /// A state, namespace, operator, relation or media feature is not part of the contract.
    UnsupportedCondition,
    /// A boolean media feature was compared with a value other than 0 or 1.
    InvalidMediaValue,
    /// Native lowering has not decided this `@supports` query.
    SupportsUndecided,
    /// The visit budget ended the evaluation.
    BudgetExceeded,
    /// A container exceeded its per-frame update budget and was frozen.
    ContainerLoopSuppressed,
}

/// One evaluator diagnostic; the condition it describes is inactive.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConditionDiagnostic {
    /// Stable code.
    pub code: ConditionDiagnosticCode,
    /// Offending feature, state or query text, bounded by the source.
    pub subject: String,
}

/// Committed evidence for one node.
///
/// A node with no committed record has *unknown* states and attributes. Once a
/// record is committed, unpublished states are false and absent attributes are
/// absent. Structural states are derived from topology and cannot be set.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ConditionNodeEvidence {
    states: u32,
    aria: BTreeMap<String, String>,
    data: BTreeMap<String, String>,
    groups: BTreeSet<String>,
    peers: BTreeSet<String>,
    containers: Option<BTreeSet<String>>,
    rtl: Option<bool>,
}

fn check_name(name: &str) -> Result<(), ConditionError> {
    if name.len() > MAX_CONDITION_NAME_BYTES {
        return Err(ConditionError::Limit);
    }
    if name.contains('\0') {
        return Err(ConditionError::Invalid);
    }
    Ok(())
}

fn insert_marker(set: &mut BTreeSet<String>, name: &str) -> Result<(), ConditionError> {
    check_name(name)?;
    if set.len() >= MAX_CONDITION_MARKERS && !set.contains(name) {
        return Err(ConditionError::Limit);
    }
    set.insert(name.to_owned());
    Ok(())
}

impl ConditionNodeEvidence {
    /// Empty known evidence: every published state false, no attributes or markers.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Publish one non-derived state.
    ///
    /// # Errors
    /// [`ConditionError::DerivedState`] for topology-derived states.
    pub fn set_state(&mut self, state: ConditionState, value: bool) -> Result<(), ConditionError> {
        if state.is_derived() {
            return Err(ConditionError::DerivedState);
        }
        if value {
            self.states |= state.bit();
        } else {
            self.states &= !state.bit();
        }
        Ok(())
    }

    /// Publish an aria or data attribute (name without its prefix).
    ///
    /// # Errors
    /// [`ConditionError::Limit`] or [`ConditionError::Invalid`] outside the bounds.
    pub fn set_attribute(
        &mut self,
        namespace: ConditionAttributeNamespace,
        name: &str,
        value: &str,
    ) -> Result<(), ConditionError> {
        check_name(name)?;
        if value.len() > MAX_CONDITION_VALUE_BYTES {
            return Err(ConditionError::Limit);
        }
        if value.contains('\0') {
            return Err(ConditionError::Invalid);
        }
        let map = match namespace {
            ConditionAttributeNamespace::Aria => &mut self.aria,
            ConditionAttributeNamespace::Data => &mut self.data,
        };
        if map.len() >= MAX_CONDITION_ATTRIBUTES && !map.contains_key(name) {
            return Err(ConditionError::Limit);
        }
        map.insert(name.to_owned(), value.to_owned());
        Ok(())
    }

    /// Mark the node as a `group` (empty name is the unnamed group).
    ///
    /// # Errors
    /// Bound violations.
    pub fn add_group(&mut self, name: &str) -> Result<(), ConditionError> {
        insert_marker(&mut self.groups, name)
    }

    /// Mark the node as a `peer` (empty name is the unnamed peer).
    ///
    /// # Errors
    /// Bound violations.
    pub fn add_peer(&mut self, name: &str) -> Result<(), ConditionError> {
        insert_marker(&mut self.peers, name)
    }

    /// Mark the node as a query container. An empty name is an unnamed
    /// container; a named container answers unnamed queries as well.
    ///
    /// # Errors
    /// Bound violations.
    pub fn add_container(&mut self, name: &str) -> Result<(), ConditionError> {
        let names = self.containers.get_or_insert_with(BTreeSet::new);
        if name.is_empty() {
            return Ok(());
        }
        insert_marker(names, name)
    }

    /// Publish the node's own `dir` attribute: `true` for `rtl`, `false` for `ltr`.
    pub fn set_rtl(&mut self, rtl: Option<bool>) {
        self.rtl = rtl;
    }

    /// Return whether a state flag is set.
    #[must_use]
    pub fn state(&self, state: ConditionState) -> bool {
        self.states & state.bit() != 0
    }

    pub(super) fn attribute(
        &self,
        namespace: ConditionAttributeNamespace,
    ) -> &BTreeMap<String, String> {
        match namespace {
            ConditionAttributeNamespace::Aria => &self.aria,
            ConditionAttributeNamespace::Data => &self.data,
        }
    }
}

/// Evidence that one evaluation read; the unit of invalidation.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub(super) enum ConditionDependency {
    /// Presence of a committed evidence record.
    Evidence(NodeId),
    /// One published state bit.
    State(NodeId, ConditionState),
    /// One attribute entry.
    Attribute(NodeId, ConditionAttributeNamespace, String),
    /// Group, peer and container marker sets.
    Marker(NodeId),
    /// The ordered child list of a node.
    Children(NodeId),
    /// The parent chain above a node.
    Ancestry(NodeId),
    /// Committed container content columns.
    ContainerColumns(NodeId),
    /// Viewport columns.
    Columns,
    /// A constant of the terminal user agent; nothing invalidates it.
    Environment,
    /// Reduced-motion preference.
    ReducedMotion,
    /// Dark color scheme.
    Dark,
    /// Hover capability.
    HoverCapable,
    /// Viewport orientation.
    Orientation,
    /// Whether frames are drawn on the character grid.
    Grid,
    /// High-contrast / forced-colors preference.
    ForcedColors,
    Contrast,
    /// Native `@supports` verdict for one query.
    Supports(String),
}

impl ConditionDependency {
    /// The node the item belongs to; `None` for the viewport and the environment.
    const fn node(&self) -> Option<NodeId> {
        match self {
            Self::Evidence(node)
            | Self::State(node, _)
            | Self::Attribute(node, _, _)
            | Self::Marker(node)
            | Self::Children(node)
            | Self::Ancestry(node)
            | Self::ContainerColumns(node) => Some(*node),
            Self::Columns
            | Self::Environment
            | Self::ReducedMotion
            | Self::Dark
            | Self::HoverCapable
            | Self::Orientation
            | Self::Grid
            | Self::ForcedColors
            | Self::Contrast
            | Self::Supports(_) => None,
        }
    }
}
