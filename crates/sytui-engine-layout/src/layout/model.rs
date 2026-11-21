//! Layout input and output model: nodes, style enums, placements, overlays and bounds.

use super::helpers::{
    fingerprint_bool, fingerprint_i32, fingerprint_option_u64, fingerprint_rect, fingerprint_u64,
};
use super::style::{
    LayoutAspectRatio, LayoutAutoMargin, LayoutDisplay, LayoutGrid, LayoutGridArea, LayoutInline,
    LayoutMargin, LayoutPercentBounds, LayoutText,
};
use sytui_protocol::MAX_NESTING_DEPTH;

/// Retained capacity shared with hit geometry: enough for 5,000 four-node rows
/// plus headroom, without tying retained trees to per-batch wire record limits.
pub const MAX_LAYOUT_NODES: usize = crate::MAX_HIT_REGIONS;
/// Maximum total layout nodes admitted by the default adapter, including the
/// synthetic root used when lowering retained roots.
pub const MAX_LAYOUT_TOTAL_NODES: usize = MAX_LAYOUT_NODES.saturating_add(1);
/// Maximum number of nodes accepted by an explicitly sized layout adapter.
///
/// The wire protocol keeps its default batch bound at [`sytui_protocol::MAX_RECORDS`], while
/// native sessions may submit several bounded batches for one larger retained
/// tree. This total includes one synthetic root, so the retained capacity is
/// one lower. Keeping this ceiling separate preserves the default contract
/// without requiring a single oversized wire record.
pub const MAX_LAYOUT_NODE_CAPACITY: usize = MAX_LAYOUT_TOTAL_NODES;
/// Maximum nesting depth admitted by the default layout adapter.
pub const MAX_LAYOUT_DEPTH: usize = MAX_NESTING_DEPTH as usize;
/// Maximum viewport or intrinsic dimension admitted by the default adapter.
pub const MAX_LAYOUT_DIMENSION: u32 = 32_768;
pub(crate) const MAX_PERCENT_BASIS_POINTS: u32 = 100_000;
/// Number of basis points in one hundred percent.
pub const PERCENT_BASIS_POINTS_PER_HUNDRED: u32 = 10_000;
pub(crate) const MAX_FLEX_WEIGHT: u32 = 1_000_000;

/// Direction in which a container lays out its children.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutAxis {
    /// Place children from left to right.
    Row,
    /// Place children from top to bottom.
    #[default]
    Column,
}

/// Main-axis distribution for a layout container.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutJustify {
    /// Pack children at the leading edge.
    #[default]
    Start,
    /// Center the children in the available main-axis space.
    Center,
    /// Pack children at the trailing edge.
    End,
    /// Place equal extra space between children.
    SpaceBetween,
    /// Place equal space around children.
    SpaceAround,
    /// Place equal space between and around children.
    SpaceEvenly,
}

/// Cross-axis alignment for a layout container.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutAlign {
    /// Pack children at the leading edge.
    Start,
    /// Center children in the available cross-axis space.
    Center,
    /// Pack children at the trailing edge.
    End,
    /// Stretch auto-sized children across the cross axis.
    #[default]
    Stretch,
    /// Align measured first-line baselines of child content.
    ///
    /// Children without safe baseline evidence, reversed wrapped cross axes,
    /// and baseline alignment on a column's horizontal cross axis use
    /// cross-start fallback.
    Baseline,
    /// Distribute cross-axis lines with space between them.
    SpaceBetween,
    /// Distribute cross-axis lines with space around them.
    SpaceAround,
    /// Distribute cross-axis lines with space evenly around them.
    SpaceEvenly,
}

/// Overflow policy for a layout node's content box.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutOverflow {
    /// Clip content to the node's content box.
    Clip,
    /// Clip content and establish a contained scroll region without reserving
    /// scrollbar space.
    Hidden,
    /// Allow the compositor to expose a scrollable content region.
    Scroll,
    /// Keep content outside the node's box visible.
    #[default]
    Visible,
}

impl LayoutOverflow {
    /// Return whether this policy clips content at the node boundary.
    #[must_use]
    pub const fn clips(self) -> bool {
        !matches!(self, Self::Visible)
    }

    /// Return whether this policy establishes a contained scroll region.
    #[must_use]
    pub const fn contains(self) -> bool {
        matches!(self, Self::Hidden | Self::Scroll)
    }

    /// Return whether this policy reserves a scrollbar gutter.
    #[must_use]
    pub const fn reserves_scrollbar(self) -> bool {
        matches!(self, Self::Scroll)
    }
}

/// Positioning mode for a retained layout node.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutPosition {
    /// Participate in the parent's normal flow.
    #[default]
    Static,
    /// Participate in flow while applying the supplied offsets.
    Relative,
    /// Leave normal flow and resolve offsets against a containing content box.
    Absolute,
    /// Leave normal flow and resolve offsets against the viewport; it does not scroll with
    /// its ancestors (viewport-relative absolute).
    Fixed,
    /// Participate in flow, then stay inside the scrollport of the scroll container that
    /// directly owns it, per its insets.
    Sticky,
}

/// One typed positioning inset.
///
/// `Unset` represents an omitted declaration while `Auto` represents an
/// explicit `auto` value. Both are non-constraining during placement, but are
/// retained separately so mapping and cache keys do not lose authored intent.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutInset {
    /// No declaration was supplied.
    #[default]
    Unset,
    /// An explicit automatic inset.
    Auto,
    /// A fixed number of terminal cells.
    Fixed(u32),
    /// A percentage of the containing content dimension in basis points.
    Percent(u32),
    /// A signed number of terminal cells; negative values pull the box outward.
    Signed(i32),
}

impl LayoutInset {
    /// Construct a fixed-cell inset.
    #[must_use]
    pub const fn fixed(value: u32) -> Self {
        Self::Fixed(value)
    }

    /// Construct a basis-point percentage inset.
    #[must_use]
    pub const fn percent(value: u32) -> Self {
        Self::Percent(value)
    }

    /// Construct an explicit automatic inset.
    #[must_use]
    pub const fn auto() -> Self {
        Self::Auto
    }

    /// Construct an omitted inset.
    #[must_use]
    pub const fn unset() -> Self {
        Self::Unset
    }
}

/// Four-sided typed positioning insets.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct LayoutPositionInsets {
    /// Leading vertical inset.
    pub top: LayoutInset,
    /// Trailing horizontal inset.
    pub right: LayoutInset,
    /// Trailing vertical inset.
    pub bottom: LayoutInset,
    /// Leading horizontal inset.
    pub left: LayoutInset,
}

/// A bounded length accepted by the layout adapter.
///
/// Percent values are expressed in basis points (`10_000` is 100%). Values up
/// to `100_000` remain admissible so authored over-sized tracks are preserved
/// without parsing or evaluating floating-point values at the native boundary.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash, Default)]
pub enum LayoutLength {
    /// A fixed number of terminal cells.
    Fixed(u32),
    /// A percentage of the containing content dimension in basis points.
    Percent(u32),
    /// Size from intrinsic content or the container's default viewport size.
    #[default]
    Auto,
    /// An intrinsic base size that participates in flex distribution.
    Flex {
        /// Positive free-space weight.
        grow: u32,
        /// Negative free-space weight.
        shrink: u32,
    },
}

impl LayoutLength {
    /// Construct a fixed-cell length.
    #[must_use]
    pub const fn fixed(value: u32) -> Self {
        Self::Fixed(value)
    }

    /// Construct a basis-point percentage length.
    #[must_use]
    pub const fn percent(basis_points: u32) -> Self {
        Self::Percent(basis_points)
    }

    /// Construct an intrinsic/automatic length.
    #[must_use]
    pub const fn auto() -> Self {
        Self::Auto
    }

    /// Construct a flex length with explicit grow and shrink weights.
    #[must_use]
    pub const fn flex(grow: u32, shrink: u32) -> Self {
        Self::Flex { grow, shrink }
    }
}

/// Four-sided cell insets.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct LayoutInsets {
    /// Leading vertical inset.
    pub top: u32,
    /// Trailing horizontal inset.
    pub right: u32,
    /// Trailing vertical inset.
    pub bottom: u32,
    /// Leading horizontal inset.
    pub left: u32,
}

/// An intrinsic size measured in terminal cells.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct LayoutSize {
    /// Intrinsic width in cells.
    pub width: u32,
    /// Intrinsic height in cells.
    pub height: u32,
}

/// Integer scroll offset applied to a node's children before clipping.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct LayoutScroll {
    /// Horizontal scroll offset in cells.
    pub columns: u32,
    /// Vertical scroll offset in cells.
    pub rows: u32,
}

/// One explicit scroll request for a retained node generation.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct LayoutScrollIntent {
    /// Stable SyTUI-local identity of the scroll owner.
    pub node_id: u64,
    /// Generation paired with `node_id` when the intent was emitted.
    pub generation: u64,
}

/// One visible direct-child anchor emitted by a committed scroll layout.
///
/// The child identity is stable for one retained generation. Row offsets are
/// relative to the child border box and the owner's content viewport.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct LayoutVisibleChildAnchor {
    /// Stable identity of the scroll owner.
    pub owner_id: u64,
    /// Generation paired with the scroll owner identity.
    pub owner_generation: u64,
    /// Stable identity of the visible direct child.
    pub child_id: u64,
    /// Generation paired with the child identity.
    pub child_generation: u64,
    /// First retained child row visible in the owner's viewport.
    pub intra_child_row: u32,
    /// Row within the owner's content viewport occupied by the anchor.
    pub viewport_row: u32,
}

impl LayoutScrollIntent {
    /// Construct a generation-keyed scroll intent.
    #[must_use]
    pub const fn new(node_id: u64, generation: u64) -> Self {
        Self { node_id, generation }
    }
}

/// Axes that accept a scroll offset in one solved placement.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct LayoutScrollAxes {
    /// Whether horizontal scrolling is contained and actionable.
    pub columns: bool,
    /// Whether vertical scrolling is contained and actionable.
    pub rows: bool,
}

/// A bounded layout viewport.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct LayoutViewport {
    /// Available columns.
    pub columns: u32,
    /// Available rows.
    pub rows: u32,
}

/// A retained layout node independent of protocol handles or layout crates.
#[expect(
    clippy::struct_excessive_bools,
    reason = "Retained layout flags are independent wire-level booleans."
)]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LayoutNode {
    /// Stable SyTUI-local node identity.
    pub id: u64,
    /// Generation paired with `id` for retained identity reuse.
    pub generation: u64,
    /// Committed text/content revision used by measurement reuse.
    pub content_revision: u64,
    /// Unicode or widget measurement profile revision.
    pub measurement_profile: u64,
    /// Child flow direction.
    pub direction: LayoutAxis,
    /// Positioning mode.
    pub position: LayoutPosition,
    /// Typed positioning insets.
    pub inset: LayoutPositionInsets,
    /// Lay out children from the trailing edge when set.
    pub reverse: bool,
    /// Allow children to form multiple lines when the main axis is full.
    pub wrap: bool,
    /// Place wrapped lines from the trailing cross-axis edge.
    pub wrap_reverse: bool,
    /// Requested width.
    pub width: LayoutLength,
    /// Requested height.
    pub height: LayoutLength,
    /// Preferred box ratio used when exactly one size is automatic.
    pub aspect_ratio: Option<LayoutAspectRatio>,
    /// Explicit flex base size. `Auto` keeps width/height as the base size.
    pub flex_basis: LayoutLength,
    /// Positive free-space weight independent of the base size.
    pub flex_grow: u32,
    /// Negative free-space weight, scaled by the base size like CSS
    /// `flex-shrink`. Defaults to one; zero keeps the item at its base size.
    pub flex_shrink: u32,
    /// Optional minimum width.
    pub min_width: Option<u32>,
    /// Optional maximum width.
    pub max_width: Option<u32>,
    /// Optional minimum height.
    pub min_height: Option<u32>,
    /// Optional maximum height.
    pub max_height: Option<u32>,
    /// Percentage bounds that take the place of the fixed bounds above.
    pub percent_bounds: LayoutPercentBounds,
    /// Outer insets in signed cells; negative values overlap neighbours.
    pub margin: LayoutMargin,
    /// Sides whose margin is `auto` and absorbs free space.
    pub margin_auto: LayoutAutoMargin,
    /// Formatting context for in-flow children.
    pub display: LayoutDisplay,
    /// Whether authored sizes describe the content box instead of the border box.
    pub content_box: bool,
    /// Flex/grid item order; ties keep source order.
    pub order: i32,
    /// Grid container tracks and flow.
    pub grid: LayoutGrid,
    /// Placement of this node when its parent is a grid.
    pub grid_area: LayoutGridArea,
    /// Default inline-axis alignment of grid items.
    pub justify_items: LayoutAlign,
    /// Inline-axis alignment override of this grid item.
    pub justify_self: Option<LayoutAlign>,
    /// Text whose measured height depends on the available width.
    pub text: Option<LayoutText>,
    /// This text's place in a line of consecutive runs laid out as one.
    pub inline: Option<LayoutInline>,
    /// Inner content insets.
    pub padding: LayoutInsets,
    /// Border insets included in the content-box calculation.
    pub border: LayoutInsets,
    /// Main-axis gap between children.
    pub gap: u32,
    /// Cross-axis gap for a row container, or main-axis gap for a column.
    /// Zero falls back to [`Self::gap`]. Retained-style mapping canonicalizes
    /// authored axis values before solving so an explicit zero remains zero.
    pub row_gap: u32,
    /// Main-axis gap for a row container, or cross-axis gap for a column.
    /// Zero falls back to [`Self::gap`]. Retained-style mapping canonicalizes
    /// authored axis values before solving so an explicit zero remains zero.
    pub column_gap: u32,
    /// Main-axis distribution.
    pub justify: LayoutJustify,
    /// Cross-axis alignment.
    pub align: LayoutAlign,
    /// Alignment of wrapped lines in the cross axis.
    pub align_content: LayoutAlign,
    /// Optional per-node cross-axis alignment override.
    pub align_self: Option<LayoutAlign>,
    /// Whether this retained node is admitted as an intrinsically sized overlay source.
    pub overlay: bool,
    /// Display-only out-of-flow child filling its immediate parent's content box.
    pub cell_fallback: bool,
    /// Content overflow policy.
    pub overflow: LayoutOverflow,
    /// Explicit horizontal overflow policy, when a longhand was authored.
    pub overflow_x: Option<LayoutOverflow>,
    /// Explicit vertical overflow policy, when a longhand was authored.
    pub overflow_y: Option<LayoutOverflow>,
    /// Cell width reserved for each scrollable axis' scrollbar gutter.
    ///
    /// The gutter is transposed: horizontal scrolling reserves rows while
    /// vertical scrolling reserves columns. Zero preserves the historical
    /// overlay scrollbar behavior.
    pub scrollbar_width: u32,
    /// Integer scroll offset applied to child geometry.
    pub scroll: LayoutScroll,
    /// Whether a scroll owner left at its end keeps following the end as
    /// content grows. Defaults to `false`: an owner holds its authored offset
    /// unless it opts in.
    pub follow_end: bool,
    /// Optional measured intrinsic size.
    pub intrinsic: Option<LayoutSize>,
    /// Measured first-line baseline from the border-box cross-start edge.
    ///
    /// A value is present only when the measurement source has an explicit,
    /// cell-safe baseline. Text measurement uses the first terminal row as
    /// the baseline for both single-line and multiline text. Non-text and
    /// opaque measurements leave this unset and use cross-start fallback for
    /// baseline alignment.
    pub baseline: Option<u32>,
    /// Children in retained source order; shared so an unchanged subtree is reused by pointer.
    pub children: Vec<std::rc::Rc<LayoutNode>>,
}

/// Initial `flex-shrink` weight of every layout node.
pub(crate) const DEFAULT_FLEX_SHRINK: u32 = 1;

impl LayoutNode {
    /// Replace the children with `children`, each taking a shared slot.
    pub fn set_children(&mut self, children: impl IntoIterator<Item = Self>) {
        self.children = children.into_iter().map(std::rc::Rc::new).collect();
    }

    /// Mutable access to child `index`; a child shared with another tree is copied first.
    pub fn child_mut(&mut self, index: usize) -> &mut Self {
        std::rc::Rc::make_mut(&mut self.children[index])
    }

    /// Append one child.
    pub fn push_child(&mut self, child: Self) {
        self.children.push(std::rc::Rc::new(child));
    }

    /// Create a node with safe, intrinsic defaults.
    #[must_use]
    pub fn new(id: u64) -> Self {
        Self {
            id,
            generation: 1,
            content_revision: 0,
            measurement_profile: 0,
            direction: LayoutAxis::default(),
            position: LayoutPosition::default(),
            inset: LayoutPositionInsets::default(),
            reverse: false,
            wrap: false,
            wrap_reverse: false,
            width: LayoutLength::default(),
            height: LayoutLength::default(),
            aspect_ratio: None,
            flex_basis: LayoutLength::default(),
            flex_grow: 0,
            flex_shrink: DEFAULT_FLEX_SHRINK,
            min_width: None,
            max_width: None,
            min_height: None,
            max_height: None,
            percent_bounds: LayoutPercentBounds::default(),
            margin: LayoutMargin::default(),
            margin_auto: LayoutAutoMargin::default(),
            display: LayoutDisplay::default(),
            content_box: false,
            order: 0,
            grid: LayoutGrid::default(),
            grid_area: LayoutGridArea::default(),
            justify_items: LayoutAlign::default(),
            justify_self: None,
            text: None,
            inline: None,
            padding: LayoutInsets::default(),
            border: LayoutInsets::default(),
            gap: 0,
            row_gap: 0,
            column_gap: 0,
            justify: LayoutJustify::default(),
            align: LayoutAlign::default(),
            align_content: LayoutAlign::default(),
            align_self: None,
            overlay: false,
            cell_fallback: false,
            overflow: LayoutOverflow::default(),
            overflow_x: None,
            overflow_y: None,
            scrollbar_width: 0,
            scroll: LayoutScroll::default(),
            follow_end: false,
            intrinsic: None,
            baseline: None,
            children: Vec::new(),
        }
    }

    /// Replace the measured first-line baseline.
    #[must_use]
    pub const fn with_baseline(mut self, baseline: u32) -> Self {
        self.baseline = Some(baseline);
        self
    }

    /// Return the authored row gap or the shorthand fallback when it is unset.
    #[must_use]
    pub const fn resolved_row_gap(&self) -> u32 {
        if self.row_gap == 0 { self.gap } else { self.row_gap }
    }

    /// Whether the node takes part in its parent's in-flow layout.
    #[must_use]
    pub(crate) const fn is_in_flow(&self) -> bool {
        !self.overlay
            && !self.cell_fallback
            && !matches!(self.position, LayoutPosition::Absolute | LayoutPosition::Fixed)
            && !matches!(self.display, LayoutDisplay::None)
    }

    /// Whether the node is laid out in the viewport frame instead of its parent: overlay roots
    /// and `position: fixed` boxes, whose containing block is the viewport.
    pub(crate) const fn is_viewport_rooted(&self) -> bool {
        self.overlay || matches!(self.position, LayoutPosition::Fixed)
    }

    /// Return the authored column gap or the shorthand fallback when it is unset.
    #[must_use]
    pub const fn resolved_column_gap(&self) -> u32 {
        if self.column_gap == 0 { self.gap } else { self.column_gap }
    }
}

/// Geometry supplied for an explicit rectangle or a retained subtree projection.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LayoutOverlayGeometry {
    /// Independent authored geometry with optional owner clipping.
    Rectangle {
        /// Overlay rectangle in layout coordinates.
        rect: LayoutRect,
        /// Whether the rectangle is clipped to the owner's bounds.
        clip_to_owner: bool,
    },
    /// Final origin of a retained overlay root; descendant geometry remains native-owned.
    Retained {
        /// Identifier of the retained overlay root node.
        root_id: u64,
        /// Horizontal origin of the root.
        x: i32,
        /// Vertical origin of the root.
        y: i32,
    },
}

/// A bounded viewport-independent overlay placement.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LayoutOverlay {
    /// Stable overlay identity, distinct from all node identities.
    pub id: u64,
    /// Retained node providing paint and semantic identity.
    pub owner_id: u64,
    /// Authored rectangle or retained-root projection.
    pub geometry: LayoutOverlayGeometry,
    /// Paint ordering value supplied by the owner.
    pub z_index: i32,
}

impl LayoutOverlay {
    /// Construct an independent rectangle overlay, admitted during layout.
    #[must_use]
    pub const fn rectangle(
        id: u64,
        owner_id: u64,
        rect: LayoutRect,
        z_index: i32,
        clip_to_owner: bool,
    ) -> Self {
        Self {
            id,
            owner_id,
            geometry: LayoutOverlayGeometry::Rectangle { rect, clip_to_owner },
            z_index,
        }
    }

    /// Project a retained owner relative to its root's final viewport origin.
    #[must_use]
    pub const fn retained(
        id: u64,
        owner_id: u64,
        root_id: u64,
        x: i32,
        y: i32,
        z_index: i32,
    ) -> Self {
        Self { id, owner_id, geometry: LayoutOverlayGeometry::Retained { root_id, x, y }, z_index }
    }

    /// Return the retained root for native projection commands.
    #[must_use]
    pub const fn retained_root_id(&self) -> Option<u64> {
        match self.geometry {
            LayoutOverlayGeometry::Rectangle { .. } => None,
            LayoutOverlayGeometry::Retained { root_id, .. } => Some(root_id),
        }
    }
}

/// A named viewport condition evaluated during a solve.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LayoutCondition {
    /// Stable condition name included in the result in source order.
    pub name: String,
    /// Inclusive minimum viewport width.
    pub min_columns: Option<u32>,
    /// Inclusive maximum viewport width.
    pub max_columns: Option<u32>,
    /// Inclusive minimum viewport height.
    pub min_rows: Option<u32>,
    /// Inclusive maximum viewport height.
    pub max_rows: Option<u32>,
}

/// A request passed to [`crate::LayoutAdapter::solve`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LayoutRequest {
    /// Available viewport.
    pub viewport: LayoutViewport,
    /// Root of the layout tree.
    pub root: LayoutNode,
    /// Named responsive conditions evaluated against the viewport.
    pub conditions: Vec<LayoutCondition>,
    /// Explicit overlays placed after the retained tree.
    pub overlays: Vec<LayoutOverlay>,
}

impl LayoutRequest {
    /// Construct a request without responsive conditions or overlays.
    #[must_use]
    pub fn new(viewport: LayoutViewport, root: LayoutNode) -> Self {
        Self { viewport, root, conditions: Vec::new(), overlays: Vec::new() }
    }
}

/// An integer rectangle in terminal-cell coordinates.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct LayoutRect {
    /// Horizontal origin.
    pub x: i32,
    /// Vertical origin.
    pub y: i32,
    /// Width in cells.
    pub width: u32,
    /// Height in cells.
    pub height: u32,
}

/// Placement of one admitted node.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct LayoutPlacement {
    /// Node identity supplied by the request.
    pub id: u64,
    /// Generation paired with the node identity in the retained tree.
    pub generation: u64,
    /// Owning node identity, or `None` for the layout root.
    pub owner_id: Option<u64>,
    /// Border-box rectangle.
    pub rect: LayoutRect,
    /// Effective content-box rectangle after padding, border, and scrollbar
    /// gutter reservation.
    pub content_rect: LayoutRect,
    /// Rectangle after inherited viewport and overflow clipping.
    pub clipped_rect: Option<LayoutRect>,
    /// Clip inherited from the viewport and ancestor overflow; effects that
    /// extend past the rectangle, such as shadows, may paint inside it.
    pub inherited_clip: Option<LayoutRect>,
    /// Full scrollable content extent in the content rectangle's cell coordinate space.
    pub scroll_extent: LayoutSize,
    /// Effective integer scroll offset after clamping to the content extent.
    pub scroll_offset: LayoutScroll,
    /// Axes whose scroll ranges are enabled by the solved overflow policy.
    pub scroll_axes: LayoutScrollAxes,
    /// Whether the clipped rectangle contains at least one cell.
    pub visible: bool,
    /// Whether this placement came from the explicit overlay list.
    pub is_overlay: bool,
    /// Display-only cell fallback root; descendants inherit its input exclusion.
    pub cell_fallback: bool,
    /// For a run of a line laid out as one, where its text starts from its box's left edge, in
    /// 64ths of a cell (negative: before it); `None` for any other text.
    pub text_lead: Option<i32>,
    /// Overlay paint ordering value, or zero for retained nodes.
    pub z_index: i32,
    /// Stable traversal order in the result.
    pub source_order: usize,
}

impl LayoutPlacement {
    /// Return the retained node identity used to paint this placement.
    ///
    /// Explicit overlays have a synthetic placement identity, so their owner
    /// is the source node admitted by the layout contract. Retained node
    /// placements paint from their own identity.
    #[must_use]
    pub const fn paint_source_id(self) -> Option<u64> {
        if self.is_overlay { self.owner_id } else { Some(self.id) }
    }
}

/// Result of one deterministic layout solve.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LayoutResult {
    /// The admitted viewport.
    pub viewport: LayoutViewport,
    /// Placements in preorder/source order.
    pub placements: Vec<LayoutPlacement>,
    /// Responsive conditions matching the admitted viewport.
    pub active_conditions: Vec<String>,
}

impl LayoutResult {
    /// Return a deterministic hash of all solved placement geometry.
    ///
    /// Conditions are intentionally excluded; callers can compare this value
    /// when validating partial geometry against an independent full solve.
    #[must_use]
    pub fn geometry_hash(&self) -> u64 {
        let mut hash = 14_695_981_039_346_656_037_u64;
        fingerprint_u64(&mut hash, u64::from(self.viewport.columns));
        fingerprint_u64(&mut hash, u64::from(self.viewport.rows));
        fingerprint_u64(&mut hash, u64::try_from(self.placements.len()).unwrap_or(u64::MAX));
        for placement in &self.placements {
            fingerprint_u64(&mut hash, placement.id);
            fingerprint_u64(&mut hash, placement.generation);
            fingerprint_option_u64(&mut hash, placement.owner_id);
            fingerprint_rect(&mut hash, placement.rect);
            fingerprint_rect(&mut hash, placement.content_rect);
            match placement.clipped_rect {
                Some(rect) => {
                    fingerprint_u64(&mut hash, 1);
                    fingerprint_rect(&mut hash, rect);
                }
                None => fingerprint_u64(&mut hash, 0),
            }
            fingerprint_u64(&mut hash, u64::from(placement.scroll_extent.width));
            fingerprint_u64(&mut hash, u64::from(placement.scroll_extent.height));
            fingerprint_u64(&mut hash, u64::from(placement.scroll_offset.columns));
            fingerprint_u64(&mut hash, u64::from(placement.scroll_offset.rows));
            fingerprint_bool(&mut hash, placement.scroll_axes.columns);
            fingerprint_bool(&mut hash, placement.scroll_axes.rows);
            fingerprint_bool(&mut hash, placement.visible);
            fingerprint_bool(&mut hash, placement.is_overlay);
            fingerprint_bool(&mut hash, placement.cell_fallback);
            fingerprint_i32(&mut hash, placement.text_lead.unwrap_or(i32::MIN));
            fingerprint_i32(&mut hash, placement.z_index);
            fingerprint_u64(&mut hash, u64::try_from(placement.source_order).unwrap_or(u64::MAX));
        }
        hash
    }
}
