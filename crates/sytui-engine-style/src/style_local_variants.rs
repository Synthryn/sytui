//! Local interaction and `data-*` predicate evidence.
//!
//! This boundary names the predicates whose answer belongs to the committed
//! interaction frame and carries their per-node evidence. Unknown interaction
//! evidence is inactive rather than an implicit match.

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

/// Maximum data attributes retained by one local predicate context.
pub const MAX_STYLE_DATA_STATE_ENTRIES: usize = 32;
/// Maximum UTF-8 bytes in one data predicate key.
pub const MAX_STYLE_DATA_STATE_KEY_BYTES: usize = 64;
/// Maximum UTF-8 bytes in one data predicate value.
pub const MAX_STYLE_DATA_STATE_VALUE_BYTES: usize = 128;

/// Maximum group or peer markers retained by one local predicate context.
pub(crate) const MAX_STYLE_MARKER_ENTRIES: usize = 8;

/// Interaction state keys admitted by the local variant boundary.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleLocalStateKey {
    /// Pointer hover state.
    Hover,
    /// Keyboard or pointer focus state.
    Focus,
    /// Focus reached through a keyboard-visible interaction path.
    FocusVisible,
    /// Whether a descendant currently owns focus.
    FocusWithin,
    /// Pointer/button activation state.
    Active,
    /// Disabled interaction state.
    Disabled,
    /// Selection state.
    Selected,
    /// Check state.
    Checked,
    /// Expansion state.
    Expanded,
}

impl StyleLocalStateKey {
    /// Every local interaction key in stable catalog order.
    pub const ALL: [Self; 9] = [
        Self::Hover,
        Self::Focus,
        Self::FocusVisible,
        Self::FocusWithin,
        Self::Active,
        Self::Disabled,
        Self::Selected,
        Self::Checked,
        Self::Expanded,
    ];

    /// Return the canonical variant spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Hover => "hover",
            Self::Focus => "focus",
            Self::FocusVisible => "focus-visible",
            Self::FocusWithin => "focus-within",
            Self::Active => "active",
            Self::Disabled => "disabled",
            Self::Selected => "selected",
            Self::Checked => "checked",
            Self::Expanded => "expanded",
        }
    }
}

/// A local predicate extracted from one variant prefix.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleLocalVariantPredicate {
    /// A boolean interaction-state predicate.
    State(StyleLocalStateKey),
    /// An exact bounded `data-[key=value]` predicate.
    Data {
        /// Data attribute key.
        key: String,
        /// Required attribute value.
        value: String,
    },
}

impl StyleLocalVariantPredicate {
    /// Return whether this predicate is a data-state predicate.
    #[must_use]
    pub const fn is_data(&self) -> bool {
        matches!(self, Self::Data { .. })
    }

    /// Return the interaction key, when this is a state predicate.
    #[must_use]
    pub const fn state(&self) -> Option<StyleLocalStateKey> {
        match self {
            Self::State(key) => Some(*key),
            Self::Data { .. } => None,
        }
    }

    /// Return the data key and value, when this is a data predicate.
    #[must_use]
    pub fn data(&self) -> Option<(&str, &str)> {
        match self {
            Self::Data { key, value } => Some((key, value)),
            Self::State(_) => None,
        }
    }
}

/// Boolean and data evidence available to local style predicates.
///
/// Fields use `Option<bool>` so a missing frame observation remains distinct
/// from an observed false value. Both are inactive for a predicate, but the
/// distinction lets callers publish only committed evidence.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleLocalVariantContext {
    /// Committed pointer hover evidence.
    pub hover: Option<bool>,
    /// Committed focus evidence.
    pub focus: Option<bool>,
    /// Committed keyboard-visible focus evidence.
    pub focus_visible: Option<bool>,
    /// Committed descendant-focus evidence.
    pub focus_within: Option<bool>,
    /// Committed activation evidence.
    pub active: Option<bool>,
    /// Committed disabled evidence.
    pub disabled: Option<bool>,
    /// Committed selection evidence.
    pub selected: Option<bool>,
    /// Committed checked evidence.
    pub checked: Option<bool>,
    /// Committed expanded evidence.
    pub expanded: Option<bool>,
    /// Whether pointer/mouse capability was observed for this frame.
    pub mouse: Option<bool>,
    data: BTreeMap<String, String>,
    aria: BTreeMap<String, String>,
    groups: BTreeSet<String>,
    peers: BTreeSet<String>,
    container: Option<String>,
    rtl: Option<bool>,
}

impl StyleLocalVariantContext {
    /// Construct a context with all evidence unknown.
    #[must_use]
    pub const fn new() -> Self {
        Self {
            hover: None,
            focus: None,
            focus_visible: None,
            focus_within: None,
            active: None,
            disabled: None,
            selected: None,
            checked: None,
            expanded: None,
            mouse: None,
            data: BTreeMap::new(),
            aria: BTreeMap::new(),
            groups: BTreeSet::new(),
            peers: BTreeSet::new(),
            container: None,
            rtl: None,
        }
    }

    /// Set one state key, including `None` to withdraw its evidence.
    pub fn set_state(&mut self, key: StyleLocalStateKey, value: Option<bool>) {
        *self.state_mut(key) = value;
    }

    /// Set one state key to an observed value.
    #[must_use]
    pub fn with_state(mut self, key: StyleLocalStateKey, value: bool) -> Self {
        self.set_state(key, Some(value));
        self
    }

    /// Set hover evidence.
    #[must_use]
    pub fn with_hover(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::Hover, value)
    }

    /// Set focus evidence.
    #[must_use]
    pub fn with_focus(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::Focus, value)
    }

    /// Set keyboard-visible focus evidence.
    #[must_use]
    pub fn with_focus_visible(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::FocusVisible, value)
    }

    /// Set descendant-focus evidence.
    #[must_use]
    pub fn with_focus_within(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::FocusWithin, value)
    }

    /// Set activation evidence.
    #[must_use]
    pub fn with_active(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::Active, value)
    }

    /// Set disabled evidence.
    #[must_use]
    pub fn with_disabled(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::Disabled, value)
    }

    /// Set selection evidence.
    #[must_use]
    pub fn with_selected(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::Selected, value)
    }

    /// Set checked evidence.
    #[must_use]
    pub fn with_checked(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::Checked, value)
    }

    /// Set expanded evidence.
    #[must_use]
    pub fn with_expanded(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::Expanded, value)
    }

    /// Set pointer/mouse capability evidence.
    #[must_use]
    pub fn with_mouse(mut self, value: bool) -> Self {
        self.mouse = Some(value);
        self
    }

    /// Return state evidence for one key.
    #[must_use]
    pub const fn state(&self, key: StyleLocalStateKey) -> Option<bool> {
        match key {
            StyleLocalStateKey::Hover => self.hover,
            StyleLocalStateKey::Focus => self.focus,
            StyleLocalStateKey::FocusVisible => self.focus_visible,
            StyleLocalStateKey::FocusWithin => self.focus_within,
            StyleLocalStateKey::Active => self.active,
            StyleLocalStateKey::Disabled => self.disabled,
            StyleLocalStateKey::Selected => self.selected,
            StyleLocalStateKey::Checked => self.checked,
            StyleLocalStateKey::Expanded => self.expanded,
        }
    }

    /// Add or replace one bounded data-state value.
    ///
    /// # Errors
    ///
    /// Returns an error when the key/value or context entry count exceeds its
    /// bound. Existing keys may be replaced without consuming another entry.
    pub fn set_data_state(
        &mut self,
        key: impl Into<String>,
        value: impl Into<String>,
    ) -> Result<(), StyleLocalVariantError> {
        let key = key.into();
        let value = value.into();
        validate_data_component(&key, MAX_STYLE_DATA_STATE_KEY_BYTES, "data-state key")?;
        validate_data_component(&value, MAX_STYLE_DATA_STATE_VALUE_BYTES, "data-state value")?;
        if self.data.len() >= MAX_STYLE_DATA_STATE_ENTRIES && !self.data.contains_key(&key) {
            return Err(StyleLocalVariantError::limit("data-state entry limit exceeded"));
        }
        self.data.insert(key, value);
        Ok(())
    }

    /// Add a data-state value while building a context.
    ///
    /// # Errors
    ///
    /// Returns the same bound or validation error as [`Self::set_data_state`].
    pub fn with_data_state(
        mut self,
        key: impl Into<String>,
        value: impl Into<String>,
    ) -> Result<Self, StyleLocalVariantError> {
        self.set_data_state(key, value)?;
        Ok(self)
    }

    /// Return the observed data-state value for a key.
    pub fn data_state(&self, key: &str) -> Option<&str> {
        self.data.get(key).map(String::as_str)
    }

    /// Return data-state evidence in deterministic key order.
    #[must_use]
    pub fn data_states(&self) -> &BTreeMap<String, String> {
        &self.data
    }

    /// Return the number of observed data-state entries.
    #[must_use]
    pub fn data_state_len(&self) -> usize {
        self.data.len()
    }

    /// Add or replace one bounded `aria-*` attribute (name without its prefix).
    ///
    /// # Errors
    ///
    /// Returns an error when the name/value or the entry count exceeds its bound.
    pub fn set_aria(
        &mut self,
        key: impl Into<String>,
        value: impl Into<String>,
    ) -> Result<(), StyleLocalVariantError> {
        let (key, value) = (key.into(), value.into());
        validate_data_component(&key, MAX_STYLE_DATA_STATE_KEY_BYTES, "aria key")?;
        validate_data_component(&value, MAX_STYLE_DATA_STATE_VALUE_BYTES, "aria value")?;
        if self.aria.len() >= MAX_STYLE_DATA_STATE_ENTRIES && !self.aria.contains_key(&key) {
            return Err(StyleLocalVariantError::limit("aria entry limit exceeded"));
        }
        self.aria.insert(key, value);
        Ok(())
    }

    /// Return observed `aria-*` attributes in deterministic key order.
    #[must_use]
    pub fn aria(&self) -> &BTreeMap<String, String> {
        &self.aria
    }

    /// Mark the node as a `group` marker (empty name is the bare `group`).
    ///
    /// # Errors
    ///
    /// Returns an error when the name or marker count exceeds its bound.
    pub fn add_group(&mut self, name: impl Into<String>) -> Result<(), StyleLocalVariantError> {
        Self::add_marker(&mut self.groups, name.into(), "group")
    }

    /// Mark the node as a `peer` marker (empty name is the bare `peer`).
    ///
    /// # Errors
    ///
    /// Returns an error when the name or marker count exceeds its bound.
    pub fn add_peer(&mut self, name: impl Into<String>) -> Result<(), StyleLocalVariantError> {
        Self::add_marker(&mut self.peers, name.into(), "peer")
    }

    fn add_marker(
        set: &mut BTreeSet<String>,
        name: String,
        label: &str,
    ) -> Result<(), StyleLocalVariantError> {
        if !name.is_empty() {
            validate_data_component(&name, MAX_STYLE_DATA_STATE_KEY_BYTES, "marker key")?;
        }
        if set.len() >= MAX_STYLE_MARKER_ENTRIES && !set.contains(&name) {
            return Err(StyleLocalVariantError::limit(format!("{label} marker limit exceeded")));
        }
        set.insert(name);
        Ok(())
    }

    /// Group markers in deterministic order.
    #[must_use]
    pub fn groups(&self) -> &BTreeSet<String> {
        &self.groups
    }

    /// Peer markers in deterministic order.
    #[must_use]
    pub fn peers(&self) -> &BTreeSet<String> {
        &self.peers
    }

    /// Mark (or unmark with `None`) the node as a query container; an empty name is unnamed.
    ///
    /// # Errors
    ///
    /// Returns an error when the name exceeds its bound.
    pub fn set_container(&mut self, name: Option<String>) -> Result<(), StyleLocalVariantError> {
        if let Some(name) = name.as_ref().filter(|name| !name.is_empty()) {
            validate_data_component(name, MAX_STYLE_DATA_STATE_KEY_BYTES, "container key")?;
        }
        self.container = name;
        Ok(())
    }

    /// Publish the node's own `dir` attribute: `true` for `rtl`, `false` for `ltr`.
    pub fn set_rtl(&mut self, rtl: Option<bool>) {
        self.rtl = rtl;
    }

    /// The node's own `dir` attribute (`true` is `rtl`), when it carries one.
    #[must_use]
    pub const fn rtl(&self) -> Option<bool> {
        self.rtl
    }

    /// The query-container marker name, when the node is a container.
    #[must_use]
    pub fn container(&self) -> Option<&str> {
        self.container.as_deref()
    }

    fn state_mut(&mut self, key: StyleLocalStateKey) -> &mut Option<bool> {
        match key {
            StyleLocalStateKey::Hover => &mut self.hover,
            StyleLocalStateKey::Focus => &mut self.focus,
            StyleLocalStateKey::FocusVisible => &mut self.focus_visible,
            StyleLocalStateKey::FocusWithin => &mut self.focus_within,
            StyleLocalStateKey::Active => &mut self.active,
            StyleLocalStateKey::Disabled => &mut self.disabled,
            StyleLocalStateKey::Selected => &mut self.selected,
            StyleLocalStateKey::Checked => &mut self.checked,
            StyleLocalStateKey::Expanded => &mut self.expanded,
        }
    }
}

/// Stable classification for local evidence admission failures.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[non_exhaustive]
pub enum StyleLocalVariantErrorKind {
    /// A context collection or component exceeded its bound.
    LimitExceeded,
}

/// Error returned when local evidence cannot be admitted.
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum StyleLocalVariantError {
    /// A local bound was exceeded.
    LimitExceeded(String),
}

impl StyleLocalVariantError {
    /// Return the stable error classification.
    #[must_use]
    pub const fn kind(&self) -> StyleLocalVariantErrorKind {
        match self {
            Self::LimitExceeded(_) => StyleLocalVariantErrorKind::LimitExceeded,
        }
    }

    fn limit(detail: impl Into<String>) -> Self {
        Self::LimitExceeded(detail.into())
    }
}

impl fmt::Display for StyleLocalVariantError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::LimitExceeded(detail) => f.write_str(detail),
        }
    }
}

impl std::error::Error for StyleLocalVariantError {}

fn validate_data_component(
    value: &str,
    max_bytes: usize,
    label: &str,
) -> Result<(), StyleLocalVariantError> {
    if value.is_empty() {
        return Err(StyleLocalVariantError::limit(format!("{label} must not be empty")));
    }
    if value.len() > max_bytes {
        return Err(StyleLocalVariantError::limit(format!("{label} exceeds its byte limit")));
    }
    if value.chars().any(char::is_control) {
        return Err(StyleLocalVariantError::limit(format!("{label} contains a control character")));
    }
    if label.contains("key")
        && !value.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(StyleLocalVariantError::limit(format!("{label} is not an ASCII identifier")));
    }
    if label.contains("value") && value.bytes().any(|byte| byte.is_ascii_whitespace()) {
        return Err(StyleLocalVariantError::limit(format!("{label} must not contain whitespace")));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_state_evidence_is_bounded() {
        let context =
            StyleLocalVariantContext::new().with_data_state("k", "v").expect("data state");
        assert_eq!(context.data_state_len(), 1);
        let too_long = StyleLocalVariantContext::new()
            .with_data_state("k", "x".repeat(MAX_STYLE_DATA_STATE_VALUE_BYTES + 1));
        assert_eq!(too_long.expect_err("bound").kind(), StyleLocalVariantErrorKind::LimitExceeded);
        let too_long_key = StyleLocalVariantContext::new()
            .with_data_state("k".repeat(MAX_STYLE_DATA_STATE_KEY_BYTES + 1), "v");
        assert_eq!(
            too_long_key.expect_err("bound").kind(),
            StyleLocalVariantErrorKind::LimitExceeded
        );
        let mut bounded = StyleLocalVariantContext::new();
        for index in 0..MAX_STYLE_DATA_STATE_ENTRIES {
            bounded.set_data_state(format!("k{index}"), "v").expect("entry");
        }
        assert_eq!(
            bounded.set_data_state("overflow", "v").expect_err("entry bound").kind(),
            StyleLocalVariantErrorKind::LimitExceeded
        );
    }
}
