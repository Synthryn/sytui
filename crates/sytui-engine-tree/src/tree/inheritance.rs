//! Inherited and subtree-wide retained styles: `color`, `caret-color`, `filter`, text emphasis, the
//! direction and the glyph profile.
//!
//! Every node keeps its resolved foreground (`RetainedNode::resolved_foreground`): its own
//! `foreground` unless that is absent or `inherit`, then its parent's. It also keeps the `filter`
//! chain that paints it (`RetainedNode::resolved_filter`): its own functions followed by every
//! ancestor's, innermost first, as CSS applies a filter to the element's rendering and then to
//! the rendering of the element it sits in. Dirty nodes recompute both from their parent; a
//! change propagates to the descendants that depend on it and dirties them for paint, so an
//! ancestor's `text-white` or `grayscale` reaches descendants without a full-tree walk.
//!
//! Emphasis (`RetainedNode::resolved_emphasis`) is the node's own words joined with its
//! parent's: CSS inherits `font-weight` and `font-style`, and a `text-decoration` paints
//! across every descendant. A retained style names the emphasis that is on, so a descendant
//! adds to what it inherits; `not-italic` and a light weight switch their part off.
use super::{BTreeMap, DirtyFlags, EngineState, NodeGeneration, NodeId, PropertyValue};
use crate::node::{Backdrop, ResolvedType};
use crate::style_css::{MAX_FILTER_FUNCTIONS, chain_text, parse_chain};
use crate::{LayoutTextPolicy, NodeKind};

/// The type styles of a node: each one it authors, else its parent's.
fn compose_type(
    styles: &BTreeMap<String, PropertyValue>,
    parent: Option<&ResolvedType>,
) -> ResolvedType {
    let integer = |key: &str| match styles.get(key) {
        Some(PropertyValue::Integer(value)) => Some(*value),
        _ => None,
    };
    let word = |key: &str| match styles.get(key) {
        Some(PropertyValue::Text(value)) => Some(value.as_str().to_owned()),
        _ => None,
    };
    ResolvedType {
        size: match (integer("fontSize"), integer("fontPx")) {
            (None, None) => parent.and_then(|parent| parent.size),
            (rows, px) => Some((rows.unwrap_or(1), px)),
        },
        weight: integer("fontWeight").or_else(|| parent.and_then(|parent| parent.weight)),
        family: word("fontFamily").or_else(|| parent.and_then(|parent| parent.family.clone())),
        tabular_figures: word("fontVariantNumeric").map_or_else(
            || parent.is_some_and(|parent| parent.tabular_figures),
            |variant| variant == "tabular-nums",
        ),
        align: word("text-align")
            .or_else(|| word("textAlign"))
            .or_else(|| parent.and_then(|parent| parent.align.clone())),
    }
}

fn own_foreground(styles: &BTreeMap<String, PropertyValue>) -> Option<&str> {
    match styles.get("foreground") {
        Some(PropertyValue::Text(value)) if value.as_str() != "inherit" => Some(value.as_str()),
        _ => None,
    }
}

fn own_filter(styles: &BTreeMap<String, PropertyValue>) -> Option<&str> {
    match styles.get("filter") {
        Some(PropertyValue::Text(value)) if !value.as_str().is_empty() => Some(value.as_str()),
        _ => None,
    }
}

/// The node's own `glyphProfile`: `Some(true)` for `ascii`, `Some(false)` for `unicode`.
fn own_ascii(styles: &BTreeMap<String, PropertyValue>) -> Option<bool> {
    match styles.get("glyphProfile") {
        Some(PropertyValue::Text(value)) => Some(value.as_str() == "ascii"),
        _ => None,
    }
}

/// Whether the node's own CSS `direction` is `rtl`; `None` without one.
fn own_rtl(styles: &BTreeMap<String, PropertyValue>) -> Option<bool> {
    match styles.get(crate::WRITING_DIRECTION) {
        Some(PropertyValue::Text(value)) => Some(value.as_str() == "rtl"),
        _ => None,
    }
}

fn own_emphasis(styles: &BTreeMap<String, PropertyValue>) -> Option<&str> {
    match styles.get("emphasis") {
        Some(PropertyValue::Text(value)) if !value.as_str().is_empty() => Some(value.as_str()),
        _ => None,
    }
}

fn own_caret(styles: &BTreeMap<String, PropertyValue>) -> Option<&str> {
    match styles.get("caret-color") {
        Some(PropertyValue::Text(value)) => Some(value.as_str()),
        _ => None,
    }
}

/// The node's own `caret-shape`; `auto` is the bar.
fn own_caret_shape(styles: &BTreeMap<String, PropertyValue>) -> Option<crate::CursorShape> {
    let Some(PropertyValue::Text(value)) = styles.get("caret-shape") else { return None };
    Some(match value.as_str() {
        "block" => crate::CursorShape::Block,
        "underline" => crate::CursorShape::Underline,
        _ => crate::CursorShape::Bar,
    })
}

/// The link of a node: its own `href` when it has one (an unsafe address links nothing, and
/// stops the parent's link too), otherwise its parent's.
fn resolve_link(properties: &BTreeMap<String, PropertyValue>, parent: Option<u32>) -> u32 {
    match properties.get("href") {
        Some(PropertyValue::Text(value)) => {
            sytui_engine_text::intern_link(value.as_str()).unwrap_or(0)
        }
        _ => parent.unwrap_or(0),
    }
}

/// Whether a node asks for its text at twice the size through the terminal's text sizing.
pub(crate) fn wants_text_scale(properties: &BTreeMap<String, PropertyValue>) -> bool {
    matches!(properties.get("textScale"), Some(PropertyValue::Integer(2)))
}

/// Marks an authored `font-style: normal`; it is not an emphasis itself.
const UPRIGHT: &str = "not-italic";

/// The emphasis of a node: its parent's words, then its own that the parent lacks.
fn compose_emphasis(own: Option<&str>, parent: Option<&str>) -> Option<String> {
    match (own, parent) {
        (None, None) => None,
        (None, Some(only)) => Some(only.to_owned()),
        (Some(own), parent) => {
            let upright = own.split_ascii_whitespace().any(|word| word == UPRIGHT);
            // One line is drawn under the text, in the style the nearest node gave it.
            let underlines = own.split_ascii_whitespace().any(|word| word.starts_with("underline"));
            let mut words: Vec<&str> = parent
                .unwrap_or_default()
                .split_ascii_whitespace()
                .filter(|word| !(upright && *word == "italic"))
                .filter(|word| !(underlines && word.starts_with("underline")))
                .collect();
            for word in own.split_ascii_whitespace().filter(|word| *word != UPRIGHT) {
                if !words.contains(&word) {
                    words.push(word);
                }
            }
            (!words.is_empty()).then(|| words.join(" "))
        }
    }
}

/// The chain of a node: its own functions, then its parent's resolved chain.
fn compose_filter(own: Option<&str>, parent: Option<&str>) -> Option<String> {
    let joined = match (own, parent) {
        (None, None) => return None,
        (Some(only), None) | (None, Some(only)) => only.to_owned(),
        (Some(own), Some(parent)) => format!("{own} {parent}"),
    };
    if joined.matches(')').count() > MAX_FILTER_FUNCTIONS {
        // The outermost ancestors' functions, past the cap, are dropped.
        return Some(chain_text(&parse_chain(&joined)));
    }
    Some(joined)
}

/// The flow policy of a node: each inherited property it does not author comes from its parent,
/// and one it does author wins even when it is the default, as `normal-case` does.
/// `truncate` and `line-clamp` stay with the node that authors them, except that a text child
/// with no flow style of its own is the line they act on, so it takes its parent's.
fn compose_flow(
    kind: NodeKind,
    styles: &BTreeMap<String, PropertyValue>,
    own: LayoutTextPolicy,
    parent: Option<LayoutTextPolicy>,
) -> LayoutTextPolicy {
    fn pick<T>(styles: &BTreeMap<String, PropertyValue>, key: &str, own: T, parent: T) -> T {
        if styles.contains_key(key) { own } else { parent }
    }
    let Some(parent) = parent else { return own };
    let bare = kind == NodeKind::Text && own == LayoutTextPolicy::default();
    LayoutTextPolicy {
        white_space: pick(styles, "white-space", own.white_space, parent.white_space),
        wrap: pick(styles, "text-wrap", own.wrap, parent.wrap),
        overflow_wrap: pick(styles, "overflow-wrap", own.overflow_wrap, parent.overflow_wrap),
        word_break: pick(styles, "word-break", own.word_break, parent.word_break),
        transform: pick(styles, "text-transform", own.transform, parent.transform),
        truncate: if bare { parent.truncate } else { own.truncate },
        line_clamp: if bare { parent.line_clamp } else { own.line_clamp },
        inline: false,
    }
}

impl EngineState {
    /// Whether `id` runs from right to left where it says so itself, by its CSS `direction` or its
    /// `dir`.
    fn stated_rtl(&self, id: NodeId) -> Option<bool> {
        let styled = self.nodes.get(&id).and_then(|node| own_rtl(&node.styles));
        styled.or_else(|| self.style_evidence.rtl(id))
    }

    /// Whether `id` runs from right to left before its own CSS `direction`: by its `dir`, else as
    /// its parent does.
    pub(super) fn rtl_before_styles(&self, id: NodeId) -> bool {
        if !self.style_evidence.mirrors() {
            return false;
        }
        if let Some(rtl) = self.style_evidence.rtl(id) {
            return rtl;
        }
        let mut next = self.nodes.get(&id).and_then(|node| node.parent);
        while let Some(id) = next {
            if let Some(rtl) = self.stated_rtl(id) {
                return rtl;
            }
            next = self.nodes.get(&id).and_then(|node| node.parent);
        }
        false
    }

    /// Whether the node or one of its ancestors asks for `textScale` 2.
    pub(super) fn scale_requested_above(&self, id: NodeId) -> bool {
        let mut next = Some(id);
        while let Some(current) = next.and_then(|id| self.nodes.get(&id)) {
            if wants_text_scale(&current.properties) {
                return true;
            }
            next = current.parent;
        }
        false
    }

    /// Recompute what translucent text mixes with after the reported background changed. Cached
    /// frames are the caller's to drop; no layout depends on it.
    pub(super) fn refresh_backdrops(&mut self) {
        let mut reached = BTreeMap::new();
        for root in &self.roots {
            if let Some(node) = self.nodes.get(root) {
                let key = (node.handle.node(), node.handle.generation());
                reached.insert(key, DirtyFlags::NONE);
            }
        }
        self.refresh_resolved_inheritance(&mut reached);
    }

    /// Recompute the resolved foreground, filter chain and emphasis of every node in `pending_dirty` and
    /// of the descendants a change reaches.
    pub(super) fn refresh_resolved_inheritance(
        &mut self,
        pending_dirty: &mut BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
    ) {
        let mut stack: Vec<NodeId> = pending_dirty.keys().map(|(id, _)| *id).collect();
        while let Some(id) = stack.pop() {
            let Some(node) = self.nodes.get(&id) else { continue };
            let parent = node.parent.and_then(|parent| self.nodes.get(&parent));
            let foreground = own_foreground(&node.styles)
                .map(str::to_owned)
                .or_else(|| parent.and_then(|parent| parent.resolved_foreground.clone()));
            let caret = own_caret(&node.styles)
                .map(str::to_owned)
                .or_else(|| parent.and_then(|parent| parent.resolved_caret.clone()));
            let caret_shape = own_caret_shape(&node.styles).unwrap_or_else(|| {
                parent.map_or(crate::CursorShape::Bar, |parent| parent.resolved_caret_shape)
            });
            let behind = match parent {
                Some(parent) => parent.resolved_backdrop,
                None => self.default_colors[1].map(Backdrop::Terminal),
            };
            let backdrop = crate::node_compact::backdrop_for_node(node, behind);
            let filter = compose_filter(
                own_filter(&node.styles),
                parent.and_then(|parent| parent.resolved_filter.as_deref()),
            );
            let lighter = matches!(node.styles.get("fontWeight"), Some(PropertyValue::Integer(weight)) if *weight < 600);
            let inherited =
                parent.and_then(|parent| parent.resolved_emphasis.as_deref()).map(|words| {
                    let kept =
                        words.split_ascii_whitespace().filter(|word| !(lighter && *word == "bold"));
                    kept.collect::<Vec<_>>().join(" ")
                });
            let emphasis = compose_emphasis(
                own_emphasis(&node.styles),
                inherited.as_deref().filter(|words| !words.is_empty()),
            );
            let ascii = own_ascii(&node.styles)
                .unwrap_or_else(|| parent.is_some_and(|parent| parent.resolved_ascii));
            let rtl = self.style_evidence.mirrors()
                && self
                    .stated_rtl(id)
                    .unwrap_or_else(|| parent.is_some_and(|parent| parent.resolved_rtl));
            let link = resolve_link(&node.properties, parent.map(|parent| parent.resolved_link));
            let text_scale = self.text_sizing == super::TextSizing::On
                && (wants_text_scale(&node.properties)
                    || parent.is_some_and(|parent| parent.resolved_text_scale));
            // A style the layout mapping refuses is reported there; here it inherits nothing.
            let flow = compose_flow(
                node.kind,
                &node.styles,
                crate::layout_mapping::text_policy(&node.styles).unwrap_or_default(),
                parent.map(|parent| parent.resolved_flow),
            );
            let resolved_type =
                compose_type(&node.styles, parent.map(|parent| &parent.resolved_type));
            if node.resolved_type == resolved_type
                && node.resolved_foreground == foreground
                && node.resolved_caret == caret
                && node.resolved_caret_shape == caret_shape
                && node.resolved_backdrop == backdrop
                && node.resolved_filter == filter
                && node.resolved_emphasis == emphasis
                && node.resolved_link == link
                && node.resolved_text_scale == text_scale
                && node.resolved_flow == flow
                && node.resolved_ascii == ascii
                && node.resolved_rtl == rtl
            {
                continue;
            }
            let key = (node.handle.node(), node.handle.generation());
            // A different flow policy re-wraps the text it reaches, so layout runs again too.
            // The marker of a cut line takes part in its layout.
            let flags = if node.resolved_flow == flow
                && node.resolved_ascii == ascii
                && node.resolved_rtl == rtl
                && node.resolved_text_scale == text_scale
                && node.resolved_type == resolved_type
            {
                DirtyFlags::PAINT
            } else {
                DirtyFlags::PAINT | DirtyFlags::LAYOUT | DirtyFlags::TEXT
            };
            let children = node.children.clone();
            if let Some(node) = self.node_mut(id) {
                node.resolved_foreground = foreground;
                node.resolved_caret = caret;
                node.resolved_caret_shape = caret_shape;
                node.resolved_backdrop = backdrop;
                node.resolved_filter = filter;
                node.resolved_emphasis = emphasis;
                node.resolved_link = link;
                node.resolved_text_scale = text_scale;
                node.resolved_flow = flow;
                node.resolved_ascii = ascii;
                node.resolved_rtl = rtl;
                node.resolved_type = resolved_type;
            }
            *pending_dirty.entry(key).or_insert(DirtyFlags::NONE) |= flags;
            stack.extend(children);
        }
    }
}
