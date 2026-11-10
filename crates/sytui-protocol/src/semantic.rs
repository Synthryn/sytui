//! Rust-owned semantic role and state policy used by every frontend projection.
//!
//! The accessibility snapshot remains the versioned wire shape.  This module
//! owns the closed role vocabulary and its role-specific state policy; the
//! TypeScript, Python, and Go files generated from
//! `spec/sytui/semantic-contract.json` are projections, not alternate policy
//! implementations.

use alloc::{borrow::ToOwned, collections::BTreeMap, string::String};

use crate::mutation::PropertyValue;

/// Accessibility contract revision represented by the semantic policy.
pub const ACCESSIBILITY_CONTRACT_REVISION: &str = "0.8";

/// State fields shared by semantic projections.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum SemanticStateKey {
    /// Checked state used by checkboxes, radios, and switches.
    Checked,
    /// Whether a semantic control is unavailable for interaction.
    Disabled,
    /// Expanded state used by disclosure and tree controls.
    Expanded,
    /// Selection state used by collection members.
    Selected,
    /// Validation failure state used by editable controls.
    Invalid,
    /// Toggle state used by toggle buttons.
    Pressed,
    /// Read-only state used by editable controls.
    ReadOnly,
    /// Required-value state used by editable controls.
    Required,
    /// Virtual-focus target of a composite widget, published as a node id.
    ActiveDescendant,
    /// Current item within a set, such as the current page.
    Current,
    /// Hierarchical level of a heading, row, tree item or list item.
    Level,
    /// Whether the dialog blocks interaction outside itself.
    Modal,
    /// Whether the collection allows more than one selected item.
    Multiselectable,
    /// Layout axis of a composite widget or separator.
    Orientation,
    /// One-based position of an item within its set.
    PosInSet,
    /// Number of items in the set that contains the item.
    SetSize,
    /// Sort direction of a column header.
    Sort,
}

impl SemanticStateKey {
    /// Every state field in canonical artifact order.
    pub const ALL: [Self; 17] = [
        Self::ActiveDescendant,
        Self::Checked,
        Self::Current,
        Self::Disabled,
        Self::Expanded,
        Self::Invalid,
        Self::Level,
        Self::Modal,
        Self::Multiselectable,
        Self::Orientation,
        Self::PosInSet,
        Self::Pressed,
        Self::ReadOnly,
        Self::Required,
        Self::Selected,
        Self::SetSize,
        Self::Sort,
    ];

    /// Return the stable schema spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Checked => "checked",
            Self::Disabled => "disabled",
            Self::Expanded => "expanded",
            Self::Selected => "selected",
            Self::Invalid => "invalid",
            Self::Pressed => "pressed",
            Self::ReadOnly => "readOnly",
            Self::Required => "required",
            Self::ActiveDescendant => "activeDescendant",
            Self::Current => "current",
            Self::Level => "level",
            Self::Modal => "modal",
            Self::Multiselectable => "multiselectable",
            Self::Orientation => "orientation",
            Self::PosInSet => "posInSet",
            Self::SetSize => "setSize",
            Self::Sort => "sort",
        }
    }
}

/// Whether a role supports one state field.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum SemanticStateSupport {
    /// The field is accepted when a component needs to expose it.
    Optional,
    /// The field is required for the role's canonical state.
    Required,
    /// The field is not part of the role's canonical state.
    Unsupported,
}

impl SemanticStateSupport {
    /// Return the stable schema spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Optional => "optional",
            Self::Required => "required",
            Self::Unsupported => "unsupported",
        }
    }
}

/// Default live-region announcement policy for a semantic role.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum SemanticLive {
    /// Announce the update immediately.
    Assertive,
    /// Do not announce updates by default.
    Off,
    /// Announce the update without interrupting the user.
    Polite,
}

impl SemanticLive {
    /// Return the stable schema spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Assertive => "assertive",
            Self::Off => "off",
            Self::Polite => "polite",
        }
    }
}

/// Closed role vocabulary shared by the scene and accessibility contracts.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum SemanticRole {
    Application,
    Alert,
    Button,
    Checkbox,
    Chart,
    Cell,
    ColumnHeader,
    Combobox,
    Dialog,
    Document,
    Form,
    Grid,
    Heading,
    Link,
    Listbox,
    List,
    ListItem,
    Log,
    Menu,
    MenuItem,
    Option,
    Progressbar,
    Radio,
    Region,
    Row,
    Separator,
    Status,
    Switch,
    Tab,
    Tablist,
    Tabpanel,
    Textbox,
    Toolbar,
    Tree,
    TreeItem,
    Slider,
    Spinbutton,
    Group,
    Radiogroup,
    Tooltip,
    Meter,
    Searchbox,
    Gridcell,
    MenuItemCheckbox,
    MenuItemRadio,
    AlertDialog,
    Navigation,
}

impl SemanticRole {
    /// Every admitted role in canonical artifact order.
    pub const ALL: [Self; 47] = [
        Self::Application,
        Self::Alert,
        Self::Button,
        Self::Checkbox,
        Self::Chart,
        Self::Cell,
        Self::ColumnHeader,
        Self::Combobox,
        Self::Dialog,
        Self::Document,
        Self::Form,
        Self::Grid,
        Self::Heading,
        Self::Link,
        Self::Listbox,
        Self::List,
        Self::ListItem,
        Self::Log,
        Self::Menu,
        Self::MenuItem,
        Self::Option,
        Self::Progressbar,
        Self::Radio,
        Self::Region,
        Self::Row,
        Self::Separator,
        Self::Status,
        Self::Switch,
        Self::Tab,
        Self::Tablist,
        Self::Tabpanel,
        Self::Textbox,
        Self::Toolbar,
        Self::Tree,
        Self::TreeItem,
        Self::Slider,
        Self::Spinbutton,
        Self::Group,
        Self::Radiogroup,
        Self::Tooltip,
        Self::Meter,
        Self::Searchbox,
        Self::Gridcell,
        Self::MenuItemCheckbox,
        Self::MenuItemRadio,
        Self::AlertDialog,
        Self::Navigation,
    ];

    /// Return the stable role spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Application => "application",
            Self::Alert => "alert",
            Self::Button => "button",
            Self::Checkbox => "checkbox",
            Self::Chart => "chart",
            Self::Cell => "cell",
            Self::ColumnHeader => "columnheader",
            Self::Combobox => "combobox",
            Self::Dialog => "dialog",
            Self::Document => "document",
            Self::Form => "form",
            Self::Grid => "grid",
            Self::Heading => "heading",
            Self::Link => "link",
            Self::Listbox => "listbox",
            Self::List => "list",
            Self::ListItem => "listitem",
            Self::Log => "log",
            Self::Menu => "menu",
            Self::MenuItem => "menuitem",
            Self::Option => "option",
            Self::Progressbar => "progressbar",
            Self::Radio => "radio",
            Self::Region => "region",
            Self::Row => "row",
            Self::Separator => "separator",
            Self::Status => "status",
            Self::Switch => "switch",
            Self::Tab => "tab",
            Self::Tablist => "tablist",
            Self::Tabpanel => "tabpanel",
            Self::Textbox => "textbox",
            Self::Toolbar => "toolbar",
            Self::Tree => "tree",
            Self::TreeItem => "treeitem",
            Self::Slider => "slider",
            Self::Spinbutton => "spinbutton",
            Self::Group => "group",
            Self::Radiogroup => "radiogroup",
            Self::Tooltip => "tooltip",
            Self::Meter => "meter",
            Self::Searchbox => "searchbox",
            Self::Gridcell => "gridcell",
            Self::MenuItemCheckbox => "menuitemcheckbox",
            Self::MenuItemRadio => "menuitemradio",
            Self::AlertDialog => "alertdialog",
            Self::Navigation => "navigation",
        }
    }

    /// Parse one admitted role spelling.
    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "application" => Self::Application,
            "alert" => Self::Alert,
            "button" => Self::Button,
            "checkbox" => Self::Checkbox,
            "chart" => Self::Chart,
            "cell" => Self::Cell,
            "columnheader" => Self::ColumnHeader,
            "combobox" => Self::Combobox,
            "dialog" => Self::Dialog,
            "document" => Self::Document,
            "form" => Self::Form,
            "grid" => Self::Grid,
            "heading" => Self::Heading,
            "link" => Self::Link,
            "listbox" => Self::Listbox,
            "list" => Self::List,
            "listitem" => Self::ListItem,
            "log" => Self::Log,
            "menu" => Self::Menu,
            "menuitem" => Self::MenuItem,
            "option" => Self::Option,
            "progressbar" => Self::Progressbar,
            "radio" => Self::Radio,
            "region" => Self::Region,
            "row" => Self::Row,
            "separator" => Self::Separator,
            "status" => Self::Status,
            "switch" => Self::Switch,
            "tab" => Self::Tab,
            "tablist" => Self::Tablist,
            "tabpanel" => Self::Tabpanel,
            "textbox" => Self::Textbox,
            "toolbar" => Self::Toolbar,
            "tree" => Self::Tree,
            "treeitem" => Self::TreeItem,
            "slider" => Self::Slider,
            "spinbutton" => Self::Spinbutton,
            "group" => Self::Group,
            "radiogroup" => Self::Radiogroup,
            "tooltip" => Self::Tooltip,
            "meter" => Self::Meter,
            "searchbox" => Self::Searchbox,
            "gridcell" => Self::Gridcell,
            "menuitemcheckbox" => Self::MenuItemCheckbox,
            "menuitemradio" => Self::MenuItemRadio,
            "alertdialog" => Self::AlertDialog,
            "navigation" => Self::Navigation,
            _ => return None,
        })
    }

    /// Return the canonical role-specific state and live policy.
    #[must_use]
    #[expect(
        clippy::too_many_lines,
        reason = "The closed role policy stays in one exhaustive match so new roles cannot inherit an accidental default."
    )]
    pub const fn policy(self) -> SemanticRolePolicy {
        let unsupported = SemanticStateSupport::Unsupported;
        let optional = SemanticStateSupport::Optional;
        let required = SemanticStateSupport::Required;
        match self {
            Self::Alert => base_policy(self, SemanticLive::Assertive),
            Self::Log | Self::Status => base_policy(self, SemanticLive::Polite),
            Self::Application
            | Self::Chart
            | Self::ColumnHeader
            | Self::Dialog
            | Self::Document
            | Self::Form
            | Self::Grid
            | Self::Heading
            | Self::List
            | Self::Menu
            | Self::Progressbar
            | Self::Region
            | Self::Separator
            | Self::Tablist
            | Self::Tabpanel
            | Self::Toolbar
            | Self::Tree
            | Self::Tooltip
            | Self::Meter
            | Self::AlertDialog
            | Self::Navigation => base_policy(self, SemanticLive::Off),
            Self::Link => state_policy(self, None, unsupported, optional, unsupported, unsupported),
            Self::MenuItemCheckbox | Self::MenuItemRadio => state_policy(
                self,
                Some(SemanticStateKey::Checked),
                required,
                optional,
                unsupported,
                unsupported,
            ),
            Self::Button | Self::MenuItem => {
                state_policy(self, None, unsupported, optional, optional, optional)
            }
            Self::Checkbox | Self::Switch => SemanticRolePolicy::new(
                self,
                Some(SemanticStateKey::Checked),
                required,
                optional,
                unsupported,
                unsupported,
                SemanticLive::Off,
            ),
            Self::Cell | Self::Gridcell => SemanticRolePolicy::new(
                self,
                Some(SemanticStateKey::Selected),
                unsupported,
                optional,
                unsupported,
                optional,
                SemanticLive::Off,
            ),
            Self::Combobox => SemanticRolePolicy::new(
                self,
                None,
                unsupported,
                optional,
                required,
                unsupported,
                SemanticLive::Off,
            ),
            Self::Listbox => SemanticRolePolicy::new(
                self,
                None,
                unsupported,
                optional,
                optional,
                unsupported,
                SemanticLive::Off,
            ),
            Self::ListItem => SemanticRolePolicy::new(
                self,
                Some(SemanticStateKey::Selected),
                unsupported,
                unsupported,
                unsupported,
                optional,
                SemanticLive::Off,
            ),
            Self::Option | Self::Tab => state_policy(
                self,
                Some(SemanticStateKey::Selected),
                unsupported,
                optional,
                unsupported,
                required,
            ),
            Self::Radio => SemanticRolePolicy::new(
                self,
                Some(SemanticStateKey::Checked),
                required,
                optional,
                unsupported,
                optional,
                SemanticLive::Off,
            ),
            Self::Row | Self::TreeItem => state_policy(
                self,
                Some(SemanticStateKey::Selected),
                unsupported,
                optional,
                optional,
                optional,
            ),
            Self::Textbox
            | Self::Searchbox
            | Self::Slider
            | Self::Spinbutton
            | Self::Group
            | Self::Radiogroup => {
                state_policy(self, None, unsupported, optional, unsupported, unsupported)
            }
        }
    }
}

/// Return the first text-valued property among names in precedence order.
///
/// Non-text values do not block a later alias. Callers that parse the returned
/// text must keep the result as-is: a malformed primary text value takes
/// precedence over a valid alias.
#[must_use]
pub fn semantic_property_text(
    properties: &BTreeMap<String, PropertyValue>,
    names: &[&str],
) -> Option<String> {
    names.iter().find_map(|name| match properties.get(*name) {
        Some(PropertyValue::Text(value)) => Some(value.as_str().to_owned()),
        _ => None,
    })
}

/// Return whether a property is explicitly set to `true`.
#[must_use]
pub fn semantic_property_bool(properties: &BTreeMap<String, PropertyValue>, name: &str) -> bool {
    matches!(properties.get(name), Some(PropertyValue::Bool(true)))
}

/// Return a typed boolean property, preserving an explicit `false`.
#[must_use]
pub fn semantic_property_optional_bool(
    properties: &BTreeMap<String, PropertyValue>,
    name: &str,
) -> Option<bool> {
    match properties.get(name) {
        Some(PropertyValue::Bool(value)) => Some(*value),
        _ => None,
    }
}

/// Parse the first text-valued semantic role from primary and alias names.
///
/// Text precedence is resolved before parsing. Therefore a malformed primary
/// text value returns `None` instead of falling through to a valid alias;
/// non-text primary values still allow the alias to be considered.
#[must_use]
pub fn semantic_role(properties: &BTreeMap<String, PropertyValue>) -> Option<SemanticRole> {
    semantic_property_text(properties, &["semanticRole", "role"])
        .as_deref()
        .and_then(SemanticRole::parse)
}

const fn base_policy(role: SemanticRole, default_live: SemanticLive) -> SemanticRolePolicy {
    SemanticRolePolicy::new(
        role,
        None,
        SemanticStateSupport::Unsupported,
        SemanticStateSupport::Unsupported,
        SemanticStateSupport::Unsupported,
        SemanticStateSupport::Unsupported,
        default_live,
    )
}

const fn state_policy(
    role: SemanticRole,
    primary_state: Option<SemanticStateKey>,
    checked: SemanticStateSupport,
    disabled: SemanticStateSupport,
    expanded: SemanticStateSupport,
    selected: SemanticStateSupport,
) -> SemanticRolePolicy {
    SemanticRolePolicy::new(
        role,
        primary_state,
        checked,
        disabled,
        expanded,
        selected,
        SemanticLive::Off,
    )
}

/// Canonical policy for one semantic role.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SemanticRolePolicy {
    role: SemanticRole,
    primary_state: Option<SemanticStateKey>,
    checked: SemanticStateSupport,
    disabled: SemanticStateSupport,
    expanded: SemanticStateSupport,
    selected: SemanticStateSupport,
    default_live: SemanticLive,
}

impl SemanticRolePolicy {
    const fn new(
        role: SemanticRole,
        primary_state: Option<SemanticStateKey>,
        checked: SemanticStateSupport,
        disabled: SemanticStateSupport,
        expanded: SemanticStateSupport,
        selected: SemanticStateSupport,
        default_live: SemanticLive,
    ) -> Self {
        Self { role, primary_state, checked, disabled, expanded, selected, default_live }
    }

    /// Return the role represented by this policy.
    #[must_use]
    pub const fn role(self) -> SemanticRole {
        self.role
    }

    /// Return the role's primary state field, if it has one.
    #[must_use]
    pub const fn primary_state(self) -> Option<SemanticStateKey> {
        self.primary_state
    }

    /// Return support for the checked state field.
    #[must_use]
    pub const fn checked(self) -> SemanticStateSupport {
        self.checked
    }

    /// Return support for the disabled state field.
    #[must_use]
    pub const fn disabled(self) -> SemanticStateSupport {
        self.disabled
    }

    /// Return support for the expanded state field.
    #[must_use]
    pub const fn expanded(self) -> SemanticStateSupport {
        self.expanded
    }

    /// Return support for the selected state field.
    #[must_use]
    pub const fn selected(self) -> SemanticStateSupport {
        self.selected
    }

    /// Return the default live-region policy.
    #[must_use]
    pub const fn default_live(self) -> SemanticLive {
        self.default_live
    }

    /// Return support for a state field.
    #[must_use]
    pub const fn state(self, key: SemanticStateKey) -> SemanticStateSupport {
        match key {
            SemanticStateKey::Checked => self.checked,
            SemanticStateKey::Disabled => self.disabled,
            SemanticStateKey::Expanded => self.expanded,
            SemanticStateKey::Selected => self.selected,
            SemanticStateKey::Invalid
            | SemanticStateKey::Pressed
            | SemanticStateKey::ReadOnly
            | SemanticStateKey::Required
            | SemanticStateKey::ActiveDescendant
            | SemanticStateKey::Current
            | SemanticStateKey::Level
            | SemanticStateKey::Modal
            | SemanticStateKey::Multiselectable
            | SemanticStateKey::Orientation
            | SemanticStateKey::PosInSet
            | SemanticStateKey::SetSize
            | SemanticStateKey::Sort => extended_support(self.role, key),
        }
    }
}

/// Support for the optional state fields added at accessibility 0.7 and 0.8. They are
/// accepted wherever ARIA defines the matching attribute and never required.
#[expect(
    clippy::too_many_lines,
    reason = "Each optional field lists its admitted roles in one exhaustive match."
)]
const fn extended_support(role: SemanticRole, key: SemanticStateKey) -> SemanticStateSupport {
    let supported = match key {
        SemanticStateKey::Pressed => matches!(role, SemanticRole::Button),
        SemanticStateKey::Invalid => matches!(
            role,
            SemanticRole::Checkbox
                | SemanticRole::Combobox
                | SemanticRole::Gridcell
                | SemanticRole::Group
                | SemanticRole::Listbox
                | SemanticRole::Radiogroup
                | SemanticRole::Searchbox
                | SemanticRole::Slider
                | SemanticRole::Spinbutton
                | SemanticRole::Switch
                | SemanticRole::Textbox
        ),
        SemanticStateKey::ReadOnly => matches!(
            role,
            SemanticRole::Checkbox
                | SemanticRole::Combobox
                | SemanticRole::Grid
                | SemanticRole::Gridcell
                | SemanticRole::Listbox
                | SemanticRole::Radiogroup
                | SemanticRole::Searchbox
                | SemanticRole::Slider
                | SemanticRole::Spinbutton
                | SemanticRole::Switch
                | SemanticRole::Textbox
        ),
        SemanticStateKey::Required => matches!(
            role,
            SemanticRole::Checkbox
                | SemanticRole::Combobox
                | SemanticRole::Listbox
                | SemanticRole::Radiogroup
                | SemanticRole::Searchbox
                | SemanticRole::Spinbutton
                | SemanticRole::Switch
                | SemanticRole::Textbox
        ),
        SemanticStateKey::ActiveDescendant => matches!(
            role,
            SemanticRole::Application
                | SemanticRole::Combobox
                | SemanticRole::Grid
                | SemanticRole::Group
                | SemanticRole::Listbox
                | SemanticRole::Menu
                | SemanticRole::Radiogroup
                | SemanticRole::Row
                | SemanticRole::Searchbox
                | SemanticRole::Spinbutton
                | SemanticRole::Tablist
                | SemanticRole::Textbox
                | SemanticRole::Toolbar
                | SemanticRole::Tree
        ),
        SemanticStateKey::Current => matches!(
            role,
            SemanticRole::Button
                | SemanticRole::Cell
                | SemanticRole::Gridcell
                | SemanticRole::Link
                | SemanticRole::ListItem
                | SemanticRole::MenuItem
                | SemanticRole::MenuItemCheckbox
                | SemanticRole::MenuItemRadio
                | SemanticRole::Option
                | SemanticRole::Row
                | SemanticRole::Tab
                | SemanticRole::TreeItem
        ),
        SemanticStateKey::Level => matches!(
            role,
            SemanticRole::Heading
                | SemanticRole::ListItem
                | SemanticRole::Row
                | SemanticRole::TreeItem
        ),
        SemanticStateKey::Modal => matches!(role, SemanticRole::Dialog | SemanticRole::AlertDialog),
        SemanticStateKey::Multiselectable => matches!(
            role,
            SemanticRole::Listbox | SemanticRole::Grid | SemanticRole::Tablist | SemanticRole::Tree
        ),
        SemanticStateKey::Orientation => matches!(
            role,
            SemanticRole::Listbox
                | SemanticRole::Menu
                | SemanticRole::Radiogroup
                | SemanticRole::Separator
                | SemanticRole::Slider
                | SemanticRole::Tablist
                | SemanticRole::Toolbar
                | SemanticRole::Tree
        ),
        SemanticStateKey::PosInSet | SemanticStateKey::SetSize => matches!(
            role,
            SemanticRole::ListItem
                | SemanticRole::MenuItem
                | SemanticRole::MenuItemCheckbox
                | SemanticRole::MenuItemRadio
                | SemanticRole::Option
                | SemanticRole::Radio
                | SemanticRole::Row
                | SemanticRole::Tab
                | SemanticRole::TreeItem
        ),
        SemanticStateKey::Sort => matches!(role, SemanticRole::ColumnHeader),
        SemanticStateKey::Checked
        | SemanticStateKey::Disabled
        | SemanticStateKey::Expanded
        | SemanticStateKey::Selected => false,
    };
    if supported { SemanticStateSupport::Optional } else { SemanticStateSupport::Unsupported }
}

#[cfg(test)]
mod tests {
    use alloc::collections::BTreeMap;

    use super::*;

    fn text(value: &str) -> crate::BoundedText {
        crate::BoundedText::try_from_str(value, crate::MAX_TEXT_BYTES).expect("text")
    }

    fn property_map(entries: &[(&str, PropertyValue)]) -> BTreeMap<String, PropertyValue> {
        entries.iter().map(|(name, value)| (String::from(*name), value.clone())).collect()
    }

    #[test]
    fn role_vocabulary_round_trips() {
        for role in SemanticRole::ALL {
            assert_eq!(SemanticRole::parse(role.as_str()), Some(role));
            assert_eq!(role.policy().role(), role);
        }
    }

    #[test]
    fn canonical_control_policies_are_distinct() {
        assert_eq!(
            SemanticRole::Checkbox.policy().primary_state(),
            Some(SemanticStateKey::Checked)
        );
        assert_eq!(SemanticRole::Option.policy().primary_state(), Some(SemanticStateKey::Selected));
        assert_eq!(SemanticRole::Combobox.policy().expanded(), SemanticStateSupport::Required);
        assert_eq!(SemanticRole::Alert.policy().default_live(), SemanticLive::Assertive);
        assert_eq!(SemanticRole::Status.policy().default_live(), SemanticLive::Polite);
    }

    #[test]
    fn widget_roles_carry_their_documented_state_policy() {
        for role in [
            SemanticRole::Slider,
            SemanticRole::Spinbutton,
            SemanticRole::Group,
            SemanticRole::Radiogroup,
            SemanticRole::Searchbox,
        ] {
            assert_eq!(role.policy().disabled(), SemanticStateSupport::Optional);
            assert_eq!(role.policy().checked(), SemanticStateSupport::Unsupported);
        }
        for role in [SemanticRole::Tooltip, SemanticRole::Meter] {
            assert_eq!(role.policy().disabled(), SemanticStateSupport::Unsupported);
        }
        assert_eq!(
            SemanticRole::Gridcell.policy().primary_state(),
            Some(SemanticStateKey::Selected)
        );
        assert_eq!(SemanticRole::Gridcell.policy().selected(), SemanticStateSupport::Optional);
    }

    #[test]
    fn accessibility_0_8_roles_and_fields_follow_aria() {
        for role in [SemanticRole::MenuItemCheckbox, SemanticRole::MenuItemRadio] {
            let policy = role.policy();
            assert_eq!(policy.primary_state(), Some(SemanticStateKey::Checked));
            assert_eq!(policy.checked(), SemanticStateSupport::Required);
            assert_eq!(policy.state(SemanticStateKey::PosInSet), SemanticStateSupport::Optional);
        }
        assert_eq!(SemanticRole::Link.policy().disabled(), SemanticStateSupport::Optional);
        assert_eq!(
            SemanticRole::AlertDialog.policy().state(SemanticStateKey::Modal),
            SemanticStateSupport::Optional
        );
        assert_eq!(
            SemanticRole::Navigation.policy().state(SemanticStateKey::Modal),
            SemanticStateSupport::Unsupported
        );
        assert_eq!(
            SemanticRole::Combobox.policy().state(SemanticStateKey::ActiveDescendant),
            SemanticStateSupport::Optional
        );
        assert_eq!(
            SemanticRole::ColumnHeader.policy().state(SemanticStateKey::Sort),
            SemanticStateSupport::Optional
        );
        assert_eq!(
            SemanticRole::Button.policy().state(SemanticStateKey::Sort),
            SemanticStateSupport::Unsupported
        );
    }

    #[test]
    fn semantic_properties_preserve_alias_and_boolean_precedence() {
        let properties = property_map(&[
            ("semanticRole", PropertyValue::Text(text("not-a-role"))),
            ("role", PropertyValue::Text(text("button"))),
            ("semanticChecked", PropertyValue::Bool(false)),
            ("semanticSensitive", PropertyValue::Bool(true)),
        ]);

        assert_eq!(
            semantic_property_text(&properties, &["semanticRole", "role"]),
            Some(String::from("not-a-role"))
        );
        assert_eq!(semantic_role(&properties), None);
        assert!(!semantic_property_bool(&properties, "semanticChecked"));
        assert_eq!(semantic_property_optional_bool(&properties, "semanticChecked"), Some(false));
        assert!(semantic_property_bool(&properties, "semanticSensitive"));
        assert_eq!(semantic_property_optional_bool(&properties, "missing"), None);

        let absent = BTreeMap::new();
        assert_eq!(semantic_property_text(&absent, &["semanticRole", "role"]), None);
        assert_eq!(semantic_role(&absent), None);
        assert!(!semantic_property_bool(&absent, "semanticSensitive"));
    }

    #[test]
    fn semantic_role_skips_non_text_primary_but_not_malformed_text() {
        let properties = property_map(&[
            ("semanticRole", PropertyValue::Bool(true)),
            ("role", PropertyValue::Text(text("button"))),
        ]);
        assert_eq!(semantic_role(&properties), Some(SemanticRole::Button));

        let properties = property_map(&[
            ("semanticRole", PropertyValue::Text(text("malformed"))),
            ("role", PropertyValue::Text(text("button"))),
        ]);
        assert_eq!(semantic_role(&properties), None);
    }

    #[test]
    fn semantic_role_accepts_every_closed_role() {
        for role in SemanticRole::ALL {
            let properties =
                property_map(&[("semanticRole", PropertyValue::Text(text(role.as_str())))]);
            assert_eq!(semantic_role(&properties), Some(role));
        }
    }
}
