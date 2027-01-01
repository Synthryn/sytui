//! Retained node kinds and the owned and borrowed snapshots of a retained node.

use std::collections::BTreeMap;

use sytui_protocol::{CallbackToken, HostHandle, NodeId, PropertyValue};

use crate::{DirtyState, TextAlign};

/// The type of a retained node.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NodeKind {
    /// A root created by [`sytui_protocol::Mutation::CreateRoot`].
    Root,
    /// A container created by [`sytui_protocol::Mutation::CreateView`].
    View,
    /// A text-bearing node created by [`sytui_protocol::Mutation::CreateText`].
    Text,
}

/// An immutable view of one retained node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NodeSnapshot {
    pub(crate) handle: HostHandle,
    pub(crate) kind: NodeKind,
    pub(crate) parent: Option<HostHandle>,
    pub(crate) children: Vec<HostHandle>,
    pub(crate) text: Option<String>,
    pub(crate) callback: Option<CallbackToken>,
    pub(crate) properties: BTreeMap<String, PropertyValue>,
    pub(crate) styles: BTreeMap<String, PropertyValue>,
    pub(crate) class_source: String,
    pub(crate) custom_paint: Option<crate::CustomPaintNode>,
    pub(crate) dirty: DirtyState,
}

impl NodeSnapshot {
    /// Returns the node's generation-checked host handle.
    #[must_use]
    pub const fn handle(&self) -> HostHandle {
        self.handle
    }

    /// Returns the node kind.
    #[must_use]
    pub const fn kind(&self) -> NodeKind {
        self.kind
    }

    /// Returns the parent handle, or `None` for a top-level retained node.
    #[must_use]
    pub const fn parent(&self) -> Option<HostHandle> {
        self.parent
    }

    /// Returns children in deterministic retained order.
    #[must_use]
    pub fn children(&self) -> &[HostHandle] {
        &self.children
    }

    /// Returns the text the node shows.
    #[must_use]
    pub fn text(&self) -> Option<&str> {
        self.text.as_deref()
    }

    /// Returns the optional callback token.
    #[must_use]
    pub const fn callback_token(&self) -> Option<CallbackToken> {
        self.callback
    }

    /// Returns the retained typed host properties in deterministic key order.
    #[must_use]
    pub fn properties(&self) -> &BTreeMap<String, PropertyValue> {
        &self.properties
    }

    /// Returns the retained typed style values in deterministic key order.
    #[must_use]
    pub fn styles(&self) -> &BTreeMap<String, PropertyValue> {
        &self.styles
    }

    /// Returns the authored utility class-list source, when one was retained.
    #[must_use]
    pub fn class_source(&self) -> &str {
        &self.class_source
    }

    /// Returns the retained custom-paint node, when one is attached.
    #[must_use]
    pub fn custom_paint(&self) -> Option<&crate::CustomPaintNode> {
        self.custom_paint.as_ref()
    }

    /// Returns the node's retained invalidation state.
    #[must_use]
    pub const fn dirty(&self) -> DirtyState {
        self.dirty
    }
}

/// Borrowed read-only view of one node in a retained scene traversal.
#[derive(Clone, Copy, Debug)]
pub struct NodeSnapshotRef<'a> {
    handle: HostHandle,
    kind: NodeKind,
    parent: Option<HostHandle>,
    parent_id: Option<NodeId>,
    children: &'a [NodeId],
    callback: Option<CallbackToken>,
    styles: &'a BTreeMap<String, PropertyValue>,
    text: Option<&'a str>,
    properties: &'a BTreeMap<String, PropertyValue>,
    class_source: &'a str,
}

impl<'a> NodeSnapshotRef<'a> {
    pub(crate) fn from_retained(node: &'a RetainedNode, parent: Option<HostHandle>) -> Self {
        Self {
            handle: node.handle,
            kind: node.kind,
            parent,
            parent_id: node.parent,
            children: &node.children,
            callback: node.callback,
            styles: &node.styles,
            text: node.shown_text(),
            properties: &node.properties,
            class_source: &node.class_source,
        }
    }

    /// Returns the node kind.
    #[must_use]
    pub const fn kind(self) -> NodeKind {
        self.kind
    }
    /// Returns the parent handle, if the node has a parent.
    #[must_use]
    pub const fn parent(self) -> Option<HostHandle> {
        self.parent
    }
    /// Returns the parent node identifier, if the node has a parent. Unlike [`Self::parent`]
    /// it is known for every view, including those [`Engine::visit_nodes`] hands out.
    #[must_use]
    pub const fn parent_id(self) -> Option<NodeId> {
        self.parent_id
    }
    /// Returns the child node identifiers in order.
    #[must_use]
    pub const fn children_ids(self) -> &'a [NodeId] {
        self.children
    }
    /// Returns the callback token, if one is registered.
    #[must_use]
    pub const fn callback_token(self) -> Option<CallbackToken> {
        self.callback
    }
    /// Returns the retained style properties.
    #[must_use]
    pub const fn styles(self) -> &'a BTreeMap<String, PropertyValue> {
        self.styles
    }

    /// Returns the generation-checked host handle.
    #[must_use]
    pub const fn handle(self) -> HostHandle {
        self.handle
    }

    /// Returns the retained text, when present.
    #[must_use]
    pub const fn text(self) -> Option<&'a str> {
        self.text
    }

    /// Returns retained typed host properties without cloning them.
    #[must_use]
    pub const fn properties(self) -> &'a BTreeMap<String, PropertyValue> {
        self.properties
    }

    /// Returns the retained authored utility class source without cloning it.
    #[must_use]
    pub const fn class_source(self) -> &'a str {
        self.class_source
    }
}

/// The type styles a node's text is drawn with: its own, else its parent's, as CSS inherits
/// `font-size`, `font-weight`, `font-family` and `text-align`.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(crate) struct ResolvedType {
    /// `fontSize` (rows) and `fontPx` (CSS pixels), always from the same node.
    pub(crate) size: Option<(i64, Option<i64>)>,
    pub(crate) weight: Option<i64>,
    pub(crate) family: Option<String>,
    /// `font-variant-numeric: tabular-nums`: every digit takes the same width.
    pub(crate) tabular_figures: bool,
    pub(crate) align: Option<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct RetainedNode {
    pub(crate) handle: HostHandle,
    pub(crate) kind: NodeKind,
    pub(crate) parent: Option<NodeId>,
    pub(crate) children: Vec<NodeId>,
    pub(crate) text: Option<String>,
    /// What a masked field shows in place of `text`, which stays the clear text.
    pub(crate) mask: Option<String>,
    pub(crate) callback: Option<CallbackToken>,
    pub(crate) properties: BTreeMap<String, PropertyValue>,
    pub(crate) styles: BTreeMap<String, PropertyValue>,
    pub(crate) custom_paint: Option<crate::CustomPaintNode>,
    pub(crate) class_styles: BTreeMap<String, PropertyValue>,
    pub(crate) class_source: String,
    pub(crate) inline_styles: BTreeMap<String, PropertyValue>,
    #[cfg(feature = "unsent-mutations")]
    pub(crate) authoring: Option<Box<crate::StyleAuthoringNode>>,
    /// CSS `color` after inheritance: the node's own `foreground` unless it is absent or
    /// `inherit`, then the parent's. Maintained by the tree whenever styles or topology change.
    pub(crate) resolved_foreground: Option<String>,
    /// What a translucent text color of this node mixes with; `None` where that is unknown.
    /// Maintained with `resolved_foreground`.
    pub(crate) resolved_backdrop: Option<Backdrop>,
    /// CSS `filter` chain that paints this node: its own functions, then each ancestor's (a
    /// filter applies to the element and all its descendants). `None` when no ancestor-or-self
    /// filters. Maintained with `resolved_foreground`.
    pub(crate) resolved_filter: Option<String>,
    /// Text emphasis after inheritance: the node's own `emphasis` words joined with every
    /// ancestor's, as CSS inherits weight and style and propagates decorations. Maintained
    /// with `resolved_foreground`.
    pub(crate) resolved_emphasis: Option<String>,
    /// Interned OSC 8 target (see `intern_link`) of the nearest `href` at or above this node;
    /// zero when none, or when that `href` is not a safe address. Maintained with
    /// `resolved_foreground`.
    pub(crate) resolved_link: u32,
    /// Whether the terminal draws this node's text at twice the size: its `textScale` is 2 and
    /// the engine's text sizing is on. Maintained with `resolved_link`.
    pub(crate) resolved_text_scale: bool,
    /// The text-flow policy this node's own text draws and measures with: `white-space`,
    /// `text-wrap`, `overflow-wrap`, `word-break` and `text-transform` inherited from the
    /// ancestors, `truncate` and `line-clamp` from the node itself (a bare text child takes its
    /// parent's). Maintained with `resolved_foreground`.
    pub(crate) resolved_flow: crate::LayoutTextPolicy,
    /// Whether the node draws with the `ascii` glyph profile: its own `glyphProfile`, else its
    /// parent's. Maintained with `resolved_foreground`.
    pub(crate) resolved_ascii: bool,
    /// Whether the node's direction is right to left: its own CSS `direction`, else its own `dir`,
    /// else its parent's. Maintained with `resolved_foreground`.
    pub(crate) resolved_rtl: bool,
    /// Font size, weight, family and alignment after inheritance. Maintained with
    /// `resolved_foreground`.
    pub(crate) resolved_type: ResolvedType,
    /// CSS `caret-color` after inheritance: the node's own, else the parent's. Maintained with
    /// `resolved_foreground`.
    pub(crate) resolved_caret: Option<String>,
    /// CSS `caret-shape` after inheritance.
    pub(crate) resolved_caret_shape: crate::CursorShape,
    pub(crate) dirty: DirtyState,
}

/// What lies behind the text of a node.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Backdrop {
    /// The nearest opaque background at or above the node.
    Fill(crate::CompactColor),
    /// The background the terminal reported, with the translucent ones between it and the text.
    Terminal([u8; 3]),
}

impl RetainedNode {
    pub(crate) fn new(handle: HostHandle, kind: NodeKind, text: Option<String>) -> Self {
        Self {
            handle,
            kind,
            parent: None,
            children: Vec::new(),
            text,
            mask: None,
            callback: None,
            properties: BTreeMap::new(),
            styles: BTreeMap::new(),
            class_styles: BTreeMap::new(),
            class_source: String::new(),
            inline_styles: BTreeMap::new(),
            #[cfg(feature = "unsent-mutations")]
            authoring: None,
            custom_paint: None,
            resolved_foreground: None,
            resolved_caret: None,
            resolved_caret_shape: crate::CursorShape::Bar,
            resolved_backdrop: None,
            resolved_filter: None,
            resolved_emphasis: None,
            resolved_link: 0,
            resolved_text_scale: false,
            resolved_flow: crate::LayoutTextPolicy::default(),
            resolved_ascii: false,
            resolved_rtl: false,
            resolved_type: ResolvedType::default(),
            dirty: DirtyState::default(),
        }
    }
}

/// The character a masked field draws for each grapheme of its value.
pub(crate) const MASK_GLYPH: &str = "\u{2022}";

impl RetainedNode {
    /// The side the lines of this node's text are on, where [`TextAlign::Start`] is the left one.
    pub(crate) fn text_side(&self) -> TextAlign {
        match (self.resolved_type.align.as_deref(), self.resolved_rtl) {
            (Some("center"), _) => TextAlign::Center,
            (Some("left"), _) | (Some("end"), true) => TextAlign::Start,
            (Some("right"), _) | (Some("end"), false) | (_, true) => {
                // Focused or not, so the text stays where it is when the caret comes.
                if self.properties.contains_key("inputFocused") {
                    TextAlign::EndBeforeCaret
                } else {
                    TextAlign::End
                }
            }
            (_, false) => TextAlign::Start,
        }
    }

    /// The text this node displays: its own, or bullets for a masked field.
    pub(crate) fn shown_text(&self) -> Option<&str> {
        self.mask.as_deref().or(self.text.as_deref())
    }

    /// Rebuild the mask after the text or the properties changed.
    pub(crate) fn remask(&mut self) {
        let masked = self.masked_value().is_some();
        self.mask = self.text.as_deref().filter(|_| masked).map(masked_text);
    }

    /// The clear value of a field with `inputMask` set. An empty field is not masked: it shows
    /// its placeholder.
    pub(crate) fn masked_value(&self) -> Option<&str> {
        match (self.properties.get("inputMask"), self.properties.get("value")) {
            (Some(PropertyValue::Bool(true)), Some(PropertyValue::Text(value)))
                if !value.as_str().is_empty() =>
            {
                Some(value.as_str())
            }
            _ => None,
        }
    }

    /// Where byte `offset` of the masked value falls in the text shown.
    pub(crate) fn masked_offset(value: &str, offset: usize) -> usize {
        let clear = &value[..value.floor_char_boundary(offset)];
        sytui_engine_text::grapheme_count(clear) * MASK_GLYPH.len()
    }
}

fn masked_text(text: &str) -> String {
    MASK_GLYPH.repeat(sytui_engine_text::grapheme_count(text))
}
