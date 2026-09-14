//! Exact, bounded layout adapter used by the retained engine.
//!
//! The foundational dependency review rejected a general-purpose layout
//! runtime for this boundary. Such runtimes commonly use floating-point
//! values, allocate according to an implicit global tree, and expose their
//! own node handles. Those properties do not satisfy SyTUI's injected limits,
//! deterministic cell rounding, or opaque runtime handles.
//!
//! This module is the deliberately small owned adapter selected in its place.
//! It keeps the input and output model SyTUI-native, performs the contract
//! with checked rational arithmetic, and keeps retained-style lowering in a
//! separate module.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};

use sytui_protocol::{MAX_NESTING_DEPTH, MAX_RECORDS};

/// Maximum number of retained layout nodes admitted by the default adapter.
pub const MAX_LAYOUT_NODES: usize = MAX_RECORDS as usize;
/// Maximum total layout nodes admitted by the default adapter, including the
/// synthetic root used when lowering retained roots.
pub(crate) const MAX_LAYOUT_TOTAL_NODES: usize = MAX_LAYOUT_NODES.saturating_add(1);
/// Maximum number of nodes accepted by an explicitly sized layout adapter.
///
/// The wire protocol keeps its default batch bound at [`MAX_RECORDS`], while
/// native sessions may submit several bounded batches for one larger retained
/// tree. This total includes one synthetic root, so the retained capacity is
/// one lower. Keeping this ceiling separate preserves the default contract
/// without requiring a single oversized wire record.
pub(crate) const MAX_LAYOUT_NODE_CAPACITY: usize = 65_536 + 1;
/// Maximum nesting depth admitted by the default layout adapter.
pub const MAX_LAYOUT_DEPTH: usize = MAX_NESTING_DEPTH as usize;
/// Maximum viewport or intrinsic dimension admitted by the default adapter.
pub const MAX_LAYOUT_DIMENSION: u32 = 32_768;
const MAX_PERCENT_BASIS_POINTS: u32 = 100_000;
/// Number of basis points in one hundred percent.
pub const PERCENT_BASIS_POINTS_PER_HUNDRED: u32 = 10_000;
const MAX_FLEX_WEIGHT: u32 = 1_000_000;
const MAX_RATIONAL_COMPONENT: i128 = 1_000_000_000_000_000_000;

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
}

impl LayoutInset {
    /// Construct a fixed-cell inset.
    pub const fn fixed(value: u32) -> Self {
        Self::Fixed(value)
    }

    /// Construct a basis-point percentage inset.
    pub const fn percent(value: u32) -> Self {
        Self::Percent(value)
    }

    /// Construct an explicit automatic inset.
    pub const fn auto() -> Self {
        Self::Auto
    }

    /// Construct an omitted inset.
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
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutLength {
    /// A fixed number of terminal cells.
    Fixed(u32),
    /// A percentage of the containing content dimension in basis points.
    Percent(u32),
    /// Size from intrinsic content or the container's default viewport size.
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
    pub const fn fixed(value: u32) -> Self {
        Self::Fixed(value)
    }

    /// Construct a basis-point percentage length.
    pub const fn percent(basis_points: u32) -> Self {
        Self::Percent(basis_points)
    }

    /// Construct an intrinsic/automatic length.
    pub const fn auto() -> Self {
        Self::Auto
    }

    /// Construct a flex length with explicit grow and shrink weights.
    pub const fn flex(grow: u32, shrink: u32) -> Self {
        Self::Flex { grow, shrink }
    }
}

impl Default for LayoutLength {
    fn default() -> Self {
        Self::Auto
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
    /// Compatibility spelling for callers using the canonical flex property name.
    pub flex_wrap: bool,
    /// Place wrapped lines from the trailing cross-axis edge.
    pub wrap_reverse: bool,
    /// Requested width.
    pub width: LayoutLength,
    /// Requested height.
    pub height: LayoutLength,
    /// Explicit flex base size. `Auto` keeps width/height as the base size.
    pub flex_basis: LayoutLength,
    /// Positive free-space weight independent of the base size.
    pub flex_grow: u32,
    /// Negative free-space weight independent of the base size.
    pub flex_shrink: u32,
    /// Optional minimum width.
    pub min_width: Option<u32>,
    /// Optional maximum width.
    pub max_width: Option<u32>,
    /// Optional minimum height.
    pub min_height: Option<u32>,
    /// Optional maximum height.
    pub max_height: Option<u32>,
    /// Outer insets.
    pub margin: LayoutInsets,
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
    /// Children in retained source order.
    pub children: Vec<LayoutNode>,
}

impl LayoutNode {
    /// Create a node with safe, intrinsic defaults.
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
            flex_wrap: false,
            wrap_reverse: false,
            width: LayoutLength::default(),
            height: LayoutLength::default(),
            flex_basis: LayoutLength::default(),
            flex_grow: 0,
            flex_shrink: 0,
            min_width: None,
            max_width: None,
            min_height: None,
            max_height: None,
            margin: LayoutInsets::default(),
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
            overflow: LayoutOverflow::default(),
            overflow_x: None,
            overflow_y: None,
            scrollbar_width: 0,
            scroll: LayoutScroll::default(),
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

    /// Return the authored column gap or the shorthand fallback when it is unset.
    #[must_use]
    pub const fn resolved_column_gap(&self) -> u32 {
        if self.column_gap == 0 { self.gap } else { self.column_gap }
    }
}

/// A bounded viewport-independent overlay placement.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LayoutOverlay {
    /// Stable overlay identity, distinct from all node identities.
    pub id: u64,
    /// Node whose clip and source ownership apply to the overlay.
    pub owner_id: u64,
    /// Horizontal origin in terminal cells.
    pub x: i32,
    /// Vertical origin in terminal cells.
    pub y: i32,
    /// Overlay width in terminal cells.
    pub width: u32,
    /// Overlay height in terminal cells.
    pub height: u32,
    /// Paint ordering value supplied by the owner.
    pub z_index: i32,
    /// Clip the overlay to the owner's visible rectangle when set.
    pub clip_to_owner: bool,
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

/// A request passed to [`LayoutAdapter::solve`].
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
            fingerprint_i32(&mut hash, placement.z_index);
            fingerprint_u64(&mut hash, u64::try_from(placement.source_order).unwrap_or(u64::MAX));
        }
        hash
    }
}

/// Cumulative work counters for native layout solves.
///
/// The counters are intentionally expressed in admitted layout nodes rather
/// than allocations or runtime-specific objects. This keeps incremental work
/// observable without exposing the implementation used to store a retained
/// result.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct LayoutWorkStats {
    /// Number of solve requests accepted by a cache.
    pub solves: usize,
    /// Number of requests that recomputed every admitted retained placement.
    pub full_solves: usize,
    /// Number of requests that reused at least one retained subtree.
    pub partial_solves: usize,
    /// Number of requests returned directly without traversing placements.
    pub no_op_solves: usize,
    /// Number of placements visited while computing geometry.
    pub visited_nodes: usize,
    /// Number of placements emitted by a fresh geometry computation.
    pub solved_nodes: usize,
    /// Number of placements copied from the previous retained result.
    pub reused_nodes: usize,
    /// Number of layout nodes visited while admitting and validating solve requests.
    pub validated_nodes: usize,
    /// Number of layout nodes copied into retained request snapshots.
    pub snapshot_nodes: usize,
    /// Number of placement entries copied for cached or returned results.
    pub result_copy_nodes: usize,
    /// Number of layout nodes lowered from the retained engine tree.
    pub mapped_nodes: usize,
}

impl LayoutWorkStats {
    fn record(&mut self, work: SolveWork) {
        self.solves = self.solves.saturating_add(1);
        self.visited_nodes = self.visited_nodes.saturating_add(work.visited_nodes);
        self.solved_nodes = self.solved_nodes.saturating_add(work.solved_nodes);
        self.reused_nodes = self.reused_nodes.saturating_add(work.reused_nodes);
        self.validated_nodes = self.validated_nodes.saturating_add(work.validated_nodes);
        self.snapshot_nodes = self.snapshot_nodes.saturating_add(work.snapshot_nodes);
        self.result_copy_nodes = self.result_copy_nodes.saturating_add(work.result_copy_nodes);
        if work.reused_nodes == 0 {
            self.full_solves = self.full_solves.saturating_add(1);
        } else {
            self.partial_solves = self.partial_solves.saturating_add(1);
        }
    }
}

/// Retained result state used by the incremental layout entry point.
///
/// The cache owns the previous request and result so an engine can update it
/// atomically with its retained tree. A failed solve leaves both untouched.
#[derive(Clone, Debug, Default)]
pub struct LayoutCache {
    snapshot: Option<LayoutSnapshot>,
    stats: LayoutWorkStats,
}

impl LayoutCache {
    /// Construct an empty retained layout cache.
    pub fn new() -> Self {
        Self::default()
    }

    /// Return cumulative work counters since creation or reset.
    pub const fn stats(&self) -> LayoutWorkStats {
        self.stats
    }

    /// Return whether one prior layout result is available for reuse.
    pub const fn has_result(&self) -> bool {
        self.snapshot.is_some()
    }

    pub(crate) fn result_for_columns(&self, columns: u16) -> Option<LayoutResult> {
        self.snapshot
            .as_ref()
            .filter(|snapshot| snapshot.result.viewport.columns == u32::from(columns))
            .map(|snapshot| snapshot.result.clone())
    }

    /// Remove the retained result while retaining cumulative counters.
    pub fn clear(&mut self) {
        self.snapshot = None;
    }

    pub(crate) fn no_op_result_for_viewport(
        &mut self,
        viewport: LayoutViewport,
    ) -> Option<LayoutResult> {
        let result = self
            .snapshot
            .as_ref()
            .filter(|snapshot| {
                snapshot.request.viewport == viewport && snapshot.request.overlays.is_empty()
            })
            .map(|snapshot| snapshot.result.clone())?;
        self.stats.solves = self.stats.solves.saturating_add(1);
        self.stats.no_op_solves = self.stats.no_op_solves.saturating_add(1);
        self.stats.result_copy_nodes =
            self.stats.result_copy_nodes.saturating_add(result.placements.len());
        Some(result)
    }

    fn no_op_result_for_request(
        &mut self,
        request: &LayoutRequest,
        validated_nodes: usize,
    ) -> Option<LayoutResult> {
        let result = self
            .snapshot
            .as_ref()
            .filter(|snapshot| snapshot.request == *request)
            .map(|snapshot| snapshot.result.clone())?;
        self.stats.solves = self.stats.solves.saturating_add(1);
        self.stats.no_op_solves = self.stats.no_op_solves.saturating_add(1);
        self.stats.validated_nodes = self.stats.validated_nodes.saturating_add(validated_nodes);
        self.stats.result_copy_nodes =
            self.stats.result_copy_nodes.saturating_add(result.placements.len());
        Some(result)
    }

    pub(crate) fn record_mapped_nodes(&mut self, mapped_nodes: usize) {
        self.stats.mapped_nodes = self.stats.mapped_nodes.saturating_add(mapped_nodes);
    }
}

#[derive(Clone, Debug)]
struct LayoutSnapshot {
    request: LayoutRequest,
    result: LayoutResult,
    fingerprints: BTreeMap<(u64, u64), u64>,
    node_paths: BTreeMap<(u64, u64), Vec<usize>>,
    placement_ranges: BTreeMap<u64, (usize, usize)>,
    inherited_clips: BTreeMap<u64, Option<LayoutRect>>,
    containing_blocks: BTreeMap<u64, Option<NodeBox>>,
}

/// Limits injected into one adapter instance.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct LayoutLimits {
    /// Maximum admitted nodes.
    pub max_nodes: usize,
    /// Maximum admitted depth.
    pub max_depth: usize,
    /// Maximum dimension or input inset.
    pub max_dimension: u32,
}

impl LayoutLimits {
    /// Construct limits after checking that each budget is non-zero and
    /// cannot exceed the protocol-independent adapter bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when a budget is zero or exceeds its supported bound.
    pub fn new(
        max_nodes: usize,
        max_depth: usize,
        max_dimension: u32,
    ) -> Result<Self, LayoutError> {
        let limits = Self { max_nodes, max_depth, max_dimension };
        limits.validate()?;
        Ok(limits)
    }

    /// Validate an injected limit set before it is used by a solve.
    ///
    /// # Errors
    ///
    /// Returns an error when a budget is zero or exceeds its supported bound.
    pub fn validate(self) -> Result<(), LayoutError> {
        if self.max_nodes == 0 {
            return Err(LayoutError::invalid("layout node limit must be non-zero"));
        }
        if self.max_nodes > MAX_LAYOUT_NODE_CAPACITY {
            return Err(LayoutError::limit(
                "layout node limit",
                self.max_nodes,
                MAX_LAYOUT_NODE_CAPACITY,
            ));
        }
        if self.max_depth == 0 {
            return Err(LayoutError::invalid("layout depth limit must be non-zero"));
        }
        if self.max_depth > MAX_LAYOUT_DEPTH {
            return Err(LayoutError::limit("layout depth limit", self.max_depth, MAX_LAYOUT_DEPTH));
        }
        if self.max_dimension == 0 {
            return Err(LayoutError::invalid("layout dimension limit must be non-zero"));
        }
        if self.max_dimension > MAX_LAYOUT_DIMENSION {
            return Err(LayoutError::limit(
                "layout dimension limit",
                usize::try_from(self.max_dimension).unwrap_or(usize::MAX),
                usize::try_from(MAX_LAYOUT_DIMENSION).unwrap_or(usize::MAX),
            ));
        }
        Ok(())
    }
}

impl Default for LayoutLimits {
    fn default() -> Self {
        Self {
            max_nodes: MAX_LAYOUT_NODES,
            max_depth: MAX_LAYOUT_DEPTH,
            max_dimension: MAX_LAYOUT_DIMENSION,
        }
    }
}

/// Classification for layout-admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LayoutErrorKind {
    /// The request violates the value contract.
    InvalidInput,
    /// The request exceeds an injected budget.
    LimitExceeded,
    /// Checked rational arithmetic could not represent an intermediate.
    ArithmeticOverflow,
}

/// Error returned by the layout admission or solve boundary.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LayoutError {
    kind: LayoutErrorKind,
    message: String,
}

impl LayoutError {
    fn invalid(message: impl Into<String>) -> Self {
        Self { kind: LayoutErrorKind::InvalidInput, message: message.into() }
    }

    fn invalid_owned(message: impl Into<String>) -> Self {
        Self { kind: LayoutErrorKind::InvalidInput, message: message.into() }
    }

    fn limit(label: &str, actual: usize, maximum: usize) -> Self {
        Self {
            kind: LayoutErrorKind::LimitExceeded,
            message: format!("{label} {actual} exceeds maximum {maximum}"),
        }
    }

    fn overflow() -> Self {
        Self {
            kind: LayoutErrorKind::ArithmeticOverflow,
            message: String::from("layout arithmetic exceeded the checked rational bound"),
        }
    }

    pub(crate) fn mapped(kind: LayoutErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    /// Returns the failure classification.
    pub const fn kind(&self) -> LayoutErrorKind {
        self.kind
    }

    /// Returns the actionable failure text.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl std::fmt::Display for LayoutError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for LayoutError {}

/// Maximum number of retained intrinsic results admitted by one cache.
pub const MAX_INTRINSIC_ENTRIES: usize = MAX_LAYOUT_NODES;
/// Maximum weighted resident cost admitted by one intrinsic cache.
pub const MAX_INTRINSIC_WEIGHT: usize = MAX_LAYOUT_NODES.saturating_mul(8);
/// Maximum intrinsic visits admitted by one solve.
pub const MAX_INTRINSIC_VISITS: usize = MAX_LAYOUT_NODES.saturating_mul(8);
/// Maximum recursive intrinsic depth admitted by one solve.
pub const MAX_INTRINSIC_DEPTH: usize = MAX_LAYOUT_DEPTH;

/// Budgets controlling retained intrinsic measurement reuse.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct IntrinsicMeasurementLimits {
    /// Maximum number of cached intrinsic results.
    pub max_entries: usize,
    /// Maximum weighted resident cost of cached results.
    pub max_weight: usize,
    /// Maximum intrinsic tree visits in one solve.
    pub max_visits: usize,
    /// Maximum recursive intrinsic depth in one solve.
    pub max_depth: usize,
}

impl IntrinsicMeasurementLimits {
    /// Construct and validate bounded intrinsic measurement budgets.
    ///
    /// # Errors
    ///
    /// Returns an error when a budget is zero or exceeds its supported bound.
    pub fn new(
        max_entries: usize,
        max_weight: usize,
        max_visits: usize,
        max_depth: usize,
    ) -> Result<Self, LayoutError> {
        let limits = Self { max_entries, max_weight, max_visits, max_depth };
        limits.validate()?;
        Ok(limits)
    }

    /// Validate injected intrinsic measurement budgets.
    ///
    /// # Errors
    ///
    /// Returns an error when a budget is zero or exceeds its supported bound.
    pub fn validate(self) -> Result<(), LayoutError> {
        if self.max_entries == 0 {
            return Err(LayoutError::invalid("intrinsic cache entry limit must be non-zero"));
        }
        if self.max_entries > MAX_INTRINSIC_ENTRIES {
            return Err(LayoutError::limit(
                "intrinsic cache entry limit",
                self.max_entries,
                MAX_INTRINSIC_ENTRIES,
            ));
        }
        if self.max_weight == 0 {
            return Err(LayoutError::invalid("intrinsic cache weight limit must be non-zero"));
        }
        if self.max_weight > MAX_INTRINSIC_WEIGHT {
            return Err(LayoutError::limit(
                "intrinsic cache weight limit",
                self.max_weight,
                MAX_INTRINSIC_WEIGHT,
            ));
        }
        if self.max_visits == 0 {
            return Err(LayoutError::invalid("intrinsic visit limit must be non-zero"));
        }
        if self.max_visits > MAX_INTRINSIC_VISITS {
            return Err(LayoutError::limit(
                "intrinsic visit limit",
                self.max_visits,
                MAX_INTRINSIC_VISITS,
            ));
        }
        if self.max_depth == 0 {
            return Err(LayoutError::invalid("intrinsic depth limit must be non-zero"));
        }
        if self.max_depth > MAX_INTRINSIC_DEPTH {
            return Err(LayoutError::limit(
                "intrinsic depth limit",
                self.max_depth,
                MAX_INTRINSIC_DEPTH,
            ));
        }
        Ok(())
    }
}

impl Default for IntrinsicMeasurementLimits {
    fn default() -> Self {
        Self {
            max_entries: MAX_INTRINSIC_ENTRIES,
            max_weight: MAX_INTRINSIC_WEIGHT,
            max_visits: MAX_INTRINSIC_VISITS,
            max_depth: MAX_INTRINSIC_DEPTH,
        }
    }
}

/// Observable counters for bounded intrinsic measurement reuse.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct IntrinsicMeasurementStats {
    /// Number of resident cache entries.
    pub entries: usize,
    /// Current weighted resident cost.
    pub weight: usize,
    /// Number of cache hits since creation or reset.
    pub hits: usize,
    /// Number of cache misses since creation or reset.
    pub misses: usize,
    /// Number of deterministic evictions since creation or reset.
    pub evictions: usize,
    /// Number of intrinsic visits across solves.
    pub visits: usize,
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
struct IntrinsicConstraints {
    width: Rat,
    height: Rat,
}

#[expect(
    clippy::struct_excessive_bools,
    reason = "The cache key mirrors independent retained layout flags."
)]
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
struct IntrinsicStyleKey {
    direction: LayoutAxis,
    position: LayoutPosition,
    inset: LayoutPositionInsets,
    reverse: bool,
    wrap: bool,
    flex_wrap: bool,
    wrap_reverse: bool,
    width: LayoutLength,
    height: LayoutLength,
    flex_basis: LayoutLength,
    flex_grow: u32,
    flex_shrink: u32,
    min_width: Option<u32>,
    max_width: Option<u32>,
    min_height: Option<u32>,
    max_height: Option<u32>,
    margin: LayoutInsets,
    padding: LayoutInsets,
    border: LayoutInsets,
    gap: u32,
    row_gap: u32,
    column_gap: u32,
    justify: LayoutJustify,
    align: LayoutAlign,
    align_content: LayoutAlign,
    align_self: Option<LayoutAlign>,
    overflow: LayoutOverflow,
    overflow_x: Option<LayoutOverflow>,
    overflow_y: Option<LayoutOverflow>,
    scrollbar_width: u32,
    scroll: LayoutScroll,
    intrinsic: Option<LayoutSize>,
    baseline: Option<u32>,
}

impl IntrinsicStyleKey {
    fn from_node(node: &LayoutNode) -> Self {
        Self {
            direction: node.direction,
            position: node.position,
            inset: node.inset,
            reverse: node.reverse,
            wrap: node.wrap,
            flex_wrap: node.flex_wrap,
            wrap_reverse: node.wrap_reverse,
            width: node.width,
            height: node.height,
            flex_basis: node.flex_basis,
            flex_grow: node.flex_grow,
            flex_shrink: node.flex_shrink,
            min_width: node.min_width,
            max_width: node.max_width,
            min_height: node.min_height,
            max_height: node.max_height,
            margin: node.margin,
            padding: node.padding,
            border: node.border,
            gap: node.gap,
            row_gap: node.row_gap,
            column_gap: node.column_gap,
            justify: node.justify,
            align: node.align,
            align_content: node.align_content,
            align_self: node.align_self,
            overflow: node.overflow,
            overflow_x: node.overflow_x,
            overflow_y: node.overflow_y,
            scrollbar_width: node.scrollbar_width,
            scroll: node.scroll,
            intrinsic: node.intrinsic,
            baseline: node.baseline,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
struct IntrinsicMeasurementKey {
    node_id: u64,
    generation: u64,
    constraints: IntrinsicConstraints,
    style: IntrinsicStyleKey,
    content_revision: u64,
    profile: u64,
    subtree_fingerprint: u64,
}

impl IntrinsicMeasurementKey {
    fn from_node(
        node: &LayoutNode,
        constraints: IntrinsicConstraints,
        subtree_fingerprint: u64,
    ) -> Self {
        Self {
            node_id: node.id,
            generation: node.generation,
            constraints,
            style: IntrinsicStyleKey::from_node(node),
            content_revision: node.content_revision,
            profile: node.measurement_profile,
            subtree_fingerprint,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
struct IntrinsicBaseKey {
    node_id: u64,
    generation: u64,
    constraints: IntrinsicConstraints,
    style: IntrinsicStyleKey,
    content_revision: u64,
    profile: u64,
    subtree_fingerprint: u64,
}

impl IntrinsicBaseKey {
    fn from_node(
        node: &LayoutNode,
        constraints: IntrinsicConstraints,
        subtree_fingerprint: u64,
    ) -> Self {
        Self {
            node_id: node.id,
            generation: node.generation,
            constraints,
            style: IntrinsicStyleKey::from_node(node),
            content_revision: node.content_revision,
            profile: node.measurement_profile,
            subtree_fingerprint,
        }
    }
}

#[derive(Clone, Copy, Debug)]
struct IntrinsicCacheEntry {
    value: LayoutSize,
    weight: usize,
    last_used: u64,
}

/// A bounded deterministic cache for native intrinsic measurements.
#[derive(Clone, Debug)]
pub struct IntrinsicMeasurementCache {
    limits: IntrinsicMeasurementLimits,
    entries: BTreeMap<IntrinsicMeasurementKey, IntrinsicCacheEntry>,
    // Keep the common non-evicting path map-only; materialize the index on the first bound hit.
    eviction_order: Option<BTreeSet<(u64, IntrinsicMeasurementKey)>>,
    weight: usize,
    tick: u64,
    hits: usize,
    misses: usize,
    evictions: usize,
    visits: usize,
}

impl IntrinsicMeasurementCache {
    /// Construct an empty cache with default protocol-aligned budgets.
    pub fn new() -> Self {
        Self {
            limits: IntrinsicMeasurementLimits::default(),
            entries: BTreeMap::new(),
            eviction_order: None,
            weight: 0,
            tick: 0,
            hits: 0,
            misses: 0,
            evictions: 0,
            visits: 0,
        }
    }

    /// Construct an empty cache with injected budgets.
    ///
    /// # Errors
    ///
    /// Returns an error when `limits` contains an unsupported budget.
    pub fn with_limits(limits: IntrinsicMeasurementLimits) -> Result<Self, LayoutError> {
        limits.validate()?;
        Ok(Self::unvalidated(limits))
    }

    pub(crate) fn unvalidated(limits: IntrinsicMeasurementLimits) -> Self {
        Self {
            limits,
            entries: BTreeMap::new(),
            eviction_order: None,
            weight: 0,
            tick: 0,
            hits: 0,
            misses: 0,
            evictions: 0,
            visits: 0,
        }
    }

    /// Return the budgets enforced by this cache.
    pub const fn limits(&self) -> IntrinsicMeasurementLimits {
        self.limits
    }

    /// Return current resident size and cumulative counters.
    pub fn stats(&self) -> IntrinsicMeasurementStats {
        IntrinsicMeasurementStats {
            entries: self.entries.len(),
            weight: self.weight,
            hits: self.hits,
            misses: self.misses,
            evictions: self.evictions,
            visits: self.visits,
        }
    }

    /// Remove every cached result while retaining cumulative counters.
    pub fn clear(&mut self) {
        self.entries.clear();
        self.eviction_order = None;
        self.weight = 0;
    }

    /// Invalidate every generation of one stable node identity.
    pub fn invalidate_identity(&mut self, node_id: u64) {
        self.retain_keys(|key| key.node_id != node_id);
    }

    /// Invalidate one generation-checked node identity.
    pub fn invalidate_node(&mut self, node_id: u64, generation: u64) {
        self.retain_keys(|key| key.node_id != node_id || key.generation != generation);
    }

    fn retain_keys(&mut self, keep: impl Fn(&IntrinsicMeasurementKey) -> bool) {
        if self.eviction_order.is_none() {
            let mut removed_weight = 0_usize;
            self.entries.retain(|key, entry| {
                if keep(key) {
                    true
                } else {
                    removed_weight = removed_weight.saturating_add(entry.weight);
                    false
                }
            });
            self.weight = self.weight.saturating_sub(removed_weight);
            return;
        }
        let Some(mut eviction_order) = self.eviction_order.take() else { return };
        let mut removed_weight = 0_usize;
        self.entries.retain(|key, entry| {
            if keep(key) {
                true
            } else {
                eviction_order.remove(&(entry.last_used, *key));
                removed_weight = removed_weight.saturating_add(entry.weight);
                false
            }
        });
        self.eviction_order = Some(eviction_order);
        self.weight = self.weight.saturating_sub(removed_weight);
    }

    fn remove_entry(&mut self, key: &IntrinsicMeasurementKey) -> Option<IntrinsicCacheEntry> {
        let entry = self.entries.remove(key)?;
        if let Some(eviction_order) = self.eviction_order.as_mut() {
            eviction_order.remove(&(entry.last_used, *key));
        }
        self.weight = self.weight.saturating_sub(entry.weight);
        Some(entry)
    }

    fn ensure_eviction_order(&mut self) {
        if self.eviction_order.is_none() {
            self.eviction_order =
                Some(self.entries.iter().map(|(key, entry)| (entry.last_used, *key)).collect());
        }
    }

    fn record_visit(&mut self) {
        self.visits = self.visits.saturating_add(1);
    }

    fn get(&mut self, key: &IntrinsicMeasurementKey) -> Option<LayoutSize> {
        let next_tick = self.tick.saturating_add(1);
        self.tick = next_tick;
        let Some(entry) = self.entries.get(key).copied() else {
            self.misses = self.misses.saturating_add(1);
            return None;
        };
        if let Some(eviction_order) = self.eviction_order.as_mut() {
            eviction_order.remove(&(entry.last_used, *key));
            if let Some(entry) = self.entries.get_mut(key) {
                entry.last_used = next_tick;
            }
            eviction_order.insert((next_tick, *key));
        } else if let Some(entry) = self.entries.get_mut(key) {
            entry.last_used = next_tick;
        }
        self.hits = self.hits.saturating_add(1);
        Some(entry.value)
    }

    fn insert(&mut self, key: &IntrinsicMeasurementKey, value: LayoutSize, weight: usize) {
        let weight = weight.max(1);
        if weight > self.limits.max_weight {
            return;
        }
        self.remove_entry(key);
        while self.entries.len() >= self.limits.max_entries
            || self.weight.saturating_add(weight) > self.limits.max_weight
        {
            self.ensure_eviction_order();
            let Some((_, oldest_key)) =
                self.eviction_order.as_ref().and_then(|order| order.iter().next().copied())
            else {
                break;
            };
            self.remove_entry(&oldest_key);
            self.evictions = self.evictions.saturating_add(1);
        }
        let last_used = self.tick.saturating_add(1);
        self.tick = last_used;
        self.entries.insert(*key, IntrinsicCacheEntry { value, weight, last_used });
        if let Some(eviction_order) = self.eviction_order.as_mut() {
            eviction_order.insert((last_used, *key));
        }
        self.weight = self.weight.saturating_add(weight);
    }
}

impl Default for IntrinsicMeasurementCache {
    fn default() -> Self {
        Self::new()
    }
}

/// The owned exact layout seam selected for the native engine.
#[derive(Clone, Debug)]
pub struct LayoutAdapter {
    limits: LayoutLimits,
    measurement_limits: IntrinsicMeasurementLimits,
    measurement_cache: RefCell<IntrinsicMeasurementCache>,
}

impl LayoutAdapter {
    /// Construct an adapter with the default protocol-aligned bounds.
    pub fn new() -> Self {
        Self {
            limits: LayoutLimits {
                max_nodes: MAX_LAYOUT_NODES,
                max_depth: MAX_LAYOUT_DEPTH,
                max_dimension: MAX_LAYOUT_DIMENSION,
            },
            measurement_limits: IntrinsicMeasurementLimits::default(),
            measurement_cache: RefCell::new(IntrinsicMeasurementCache::unvalidated(
                IntrinsicMeasurementLimits::default(),
            )),
        }
    }

    /// Construct an adapter with injected bounds.
    pub fn with_limits(limits: LayoutLimits) -> Self {
        Self {
            limits,
            measurement_limits: IntrinsicMeasurementLimits::default(),
            measurement_cache: RefCell::new(IntrinsicMeasurementCache::unvalidated(
                IntrinsicMeasurementLimits::default(),
            )),
        }
    }

    /// Construct an adapter with injected intrinsic measurement budgets.
    pub fn with_measurement_limits(measurement_limits: IntrinsicMeasurementLimits) -> Self {
        Self {
            limits: LayoutLimits::default(),
            measurement_limits,
            measurement_cache: RefCell::new(IntrinsicMeasurementCache::unvalidated(
                measurement_limits,
            )),
        }
    }

    /// Construct an adapter with injected layout and intrinsic budgets.
    pub fn with_limits_and_measurement_limits(
        limits: LayoutLimits,
        measurement_limits: IntrinsicMeasurementLimits,
    ) -> Self {
        Self {
            limits,
            measurement_limits,
            measurement_cache: RefCell::new(IntrinsicMeasurementCache::unvalidated(
                measurement_limits,
            )),
        }
    }

    /// Return the budgets used for the next solve.
    pub const fn limits(&self) -> LayoutLimits {
        self.limits
    }

    /// Return the intrinsic budgets used for the next solve.
    pub const fn measurement_limits(&self) -> IntrinsicMeasurementLimits {
        self.measurement_limits
    }

    /// Return intrinsic cache counters for this adapter.
    pub fn measurement_stats(&self) -> IntrinsicMeasurementStats {
        self.measurement_cache.borrow().stats()
    }

    /// Clear retained intrinsic results without changing configured budgets.
    pub fn clear_measurement_cache(&self) {
        self.measurement_cache.borrow_mut().clear();
    }

    /// Validate and solve one bounded request.
    ///
    /// # Errors
    ///
    /// Returns an error when the request violates layout limits or cannot be solved.
    pub fn solve(&self, request: &LayoutRequest) -> Result<LayoutResult, LayoutError> {
        let mut cache = self.measurement_cache.borrow_mut();
        self.solve_with_cache(request, &mut cache)
    }

    /// Incrementally solve one request against a retained layout result.
    ///
    /// `dirty_ids` contains stable node identities whose geometry or intrinsic
    /// inputs changed. Ancestors may be included by the retained invalidation
    /// layer; the adapter still checks subtree fingerprints before reusing a
    /// placement, so an incomplete hint fails closed to fresh geometry rather
    /// than returning stale coordinates.
    ///
    /// # Errors
    ///
    /// Returns an error when the request or retained cache state cannot be solved.
    pub fn solve_incremental(
        &self,
        request: &LayoutRequest,
        layout_cache: &mut LayoutCache,
        dirty_ids: &[u64],
    ) -> Result<LayoutResult, LayoutError> {
        let mut measurement_cache = self.measurement_cache.borrow_mut();
        self.solve_incremental_with_cache(request, layout_cache, dirty_ids, &mut measurement_cache)
    }

    /// Alias emphasizing that only invalidated retained work is recomputed.
    ///
    /// # Errors
    ///
    /// Returns an error when the request or retained cache state cannot be solved.
    pub fn solve_partial(
        &self,
        request: &LayoutRequest,
        layout_cache: &mut LayoutCache,
        dirty_ids: &[u64],
    ) -> Result<LayoutResult, LayoutError> {
        self.solve_incremental(request, layout_cache, dirty_ids)
    }

    /// Validate and solve one request using caller-owned retained cache state.
    pub(crate) fn solve_with_cache(
        &self,
        request: &LayoutRequest,
        cache: &mut IntrinsicMeasurementCache,
    ) -> Result<LayoutResult, LayoutError> {
        self.solve_internal(request, cache, None, &BTreeSet::new(), false)
            .map(|output| output.result)
    }

    pub(crate) fn solve_incremental_with_cache(
        &self,
        request: &LayoutRequest,
        layout_cache: &mut LayoutCache,
        dirty_ids: &[u64],
        measurement_cache: &mut IntrinsicMeasurementCache,
    ) -> Result<LayoutResult, LayoutError> {
        let (dirty_ids, validated_nodes) = self.validate_dirty_ids(request, dirty_ids)?;
        if dirty_ids.is_empty() {
            if let Some(result) = layout_cache.no_op_result_for_request(request, validated_nodes) {
                return Ok(result);
            }
        }

        let previous = layout_cache.snapshot.as_ref();
        let allow_reuse =
            previous.is_some_and(|snapshot| snapshot.request.viewport == request.viewport);
        let mut measurement_candidate = measurement_cache.clone();
        let mut output = self.solve_internal(
            request,
            &mut measurement_candidate,
            previous,
            &dirty_ids,
            allow_reuse,
        )?;
        output.work.validated_nodes = output.work.validated_nodes.saturating_add(validated_nodes);
        output.work.snapshot_nodes = validated_nodes;
        output.work.result_copy_nodes = output.result.placements.len();
        let snapshot = LayoutSnapshot {
            request: request.clone(),
            result: output.result.clone(),
            fingerprints: output.fingerprints,
            node_paths: build_node_paths(&request.root)?,
            placement_ranges: build_placement_ranges(&request.root, &output.result.placements)?,
            inherited_clips: output.inherited_clips,
            containing_blocks: output.containing_blocks,
        };
        *measurement_cache = measurement_candidate;
        layout_cache.snapshot = Some(snapshot);
        layout_cache.stats.record(output.work);
        Ok(output.result)
    }

    fn validate_dirty_ids(
        &self,
        request: &LayoutRequest,
        dirty_ids: &[u64],
    ) -> Result<(BTreeSet<u64>, usize), LayoutError> {
        self.limits.validate()?;

        let mut admitted_ids = BTreeSet::new();
        let mut stack = vec![(&request.root, 0_usize)];
        let mut admitted_nodes = 0_usize;
        while let Some((node, depth)) = stack.pop() {
            if depth >= self.limits.max_depth {
                return Err(LayoutError::limit(
                    "layout depth",
                    depth.saturating_add(1),
                    self.limits.max_depth,
                ));
            }
            admitted_nodes = admitted_nodes.checked_add(1).ok_or_else(LayoutError::overflow)?;
            if admitted_nodes > self.limits.max_nodes {
                return Err(LayoutError::limit(
                    "layout node count",
                    admitted_nodes,
                    self.limits.max_nodes,
                ));
            }
            if node.id == 0 {
                return Err(LayoutError::invalid("layout node IDs must be non-zero"));
            }
            if node.generation == 0 {
                return Err(LayoutError::invalid("layout node generations must be non-zero"));
            }
            if !admitted_ids.insert(node.id) {
                return Err(LayoutError::invalid_owned(format!(
                    "layout node ID {} is duplicated",
                    node.id
                )));
            }

            let child_depth = depth.saturating_add(1);
            if !node.children.is_empty() && child_depth >= self.limits.max_depth {
                return Err(LayoutError::limit(
                    "layout depth",
                    child_depth.saturating_add(1),
                    self.limits.max_depth,
                ));
            }
            let remaining_nodes = self.limits.max_nodes.saturating_sub(admitted_nodes);
            if node.children.len() > remaining_nodes {
                return Err(LayoutError::limit(
                    "layout node count",
                    admitted_nodes.saturating_add(node.children.len()),
                    self.limits.max_nodes,
                ));
            }
            for child in node.children.iter().rev() {
                stack.push((child, child_depth));
            }
        }

        if dirty_ids.len() > self.limits.max_nodes {
            return Err(LayoutError::limit(
                "layout dirty ID count",
                dirty_ids.len(),
                self.limits.max_nodes,
            ));
        }
        let mut ids = BTreeSet::new();
        for id in dirty_ids {
            if *id == 0 {
                return Err(LayoutError::invalid("layout dirty IDs must be non-zero"));
            }
            if !admitted_ids.contains(id) {
                return Err(LayoutError::invalid_owned(format!(
                    "layout dirty ID {id} is not present in the request"
                )));
            }
            if !ids.insert(*id) {
                return Err(LayoutError::invalid_owned(format!(
                    "layout dirty ID {id} is duplicated"
                )));
            }
        }
        Ok((ids, admitted_nodes))
    }

    fn solve_internal(
        &self,
        request: &LayoutRequest,
        cache: &mut IntrinsicMeasurementCache,
        previous: Option<&LayoutSnapshot>,
        dirty_ids: &BTreeSet<u64>,
        allow_reuse: bool,
    ) -> Result<SolveOutput, LayoutError> {
        self.limits.validate()?;
        cache.limits.validate()?;
        let mut context = SolveContext::new(
            self.limits,
            cache,
            request.viewport,
            previous,
            dirty_ids,
            allow_reuse,
        )?;
        context.validate_node(&request.root, 0)?;
        context.validate_conditions(&request.conditions)?;
        context.validate_overlays(&request.overlays)?;
        let intrinsic = context.intrinsic_size(
            &request.root,
            IntrinsicConstraints {
                width: Rat::integer(request.viewport.columns),
                height: Rat::integer(request.viewport.rows),
            },
            0,
        )?;
        let width = SolveContext::root_dimension(
            request.root.width,
            request.viewport.columns,
            intrinsic.width,
            request.root.min_width,
            request.root.max_width,
        )?;
        let height = SolveContext::root_dimension(
            request.root.height,
            request.viewport.rows,
            intrinsic.height,
            request.root.min_height,
            request.root.max_height,
        )?;
        let viewport_clip = Some(LayoutRect {
            x: 0,
            y: 0,
            width: request.viewport.columns,
            height: request.viewport.rows,
        });
        context.place_or_reuse(
            &request.root,
            NodeBox { x: Rat::zero(), y: Rat::zero(), width, height },
            NodePlacement { owner_id: None, inherited_clip: viewport_clip, containing_block: None },
        )?;
        context.place_overlays(&request.overlays, viewport_clip)?;
        let active_conditions = request
            .conditions
            .iter()
            .filter(|condition| condition.matches(request.viewport))
            .map(|condition| condition.name.clone())
            .collect();
        let result = LayoutResult {
            viewport: request.viewport,
            placements: context.placements,
            active_conditions,
        };
        Ok(SolveOutput {
            result,
            work: context.work,
            fingerprints: context.subtree_fingerprints,
            inherited_clips: context.inherited_clips,
            containing_blocks: context.containing_blocks,
        })
    }
}

impl Default for LayoutAdapter {
    fn default() -> Self {
        Self::new()
    }
}

impl LayoutCondition {
    fn matches(&self, viewport: LayoutViewport) -> bool {
        self.min_columns.is_none_or(|minimum| viewport.columns >= minimum)
            && self.max_columns.is_none_or(|maximum| viewport.columns <= maximum)
            && self.min_rows.is_none_or(|minimum| viewport.rows >= minimum)
            && self.max_rows.is_none_or(|maximum| viewport.rows <= maximum)
    }
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
struct Rat {
    numerator: i128,
    denominator: i128,
}

impl Rat {
    const fn zero() -> Self {
        Self { numerator: 0, denominator: 1 }
    }

    fn integer(value: u32) -> Self {
        Self { numerator: i128::from(value), denominator: 1 }
    }

    fn from_i128(numerator: i128, denominator: i128) -> Result<Self, LayoutError> {
        if denominator == 0 {
            return Err(LayoutError::invalid("layout rational denominator must be non-zero"));
        }
        let mut numerator = numerator;
        let mut denominator = denominator;
        if denominator < 0 {
            numerator = numerator.checked_neg().ok_or_else(LayoutError::overflow)?;
            denominator = denominator.checked_neg().ok_or_else(LayoutError::overflow)?;
        }
        let divisor = gcd(numerator, denominator)?;
        let numerator = numerator / divisor;
        let denominator = denominator / divisor;
        let magnitude = numerator.checked_abs().ok_or_else(LayoutError::overflow)?;
        if magnitude > MAX_RATIONAL_COMPONENT || denominator > MAX_RATIONAL_COMPONENT {
            return Err(LayoutError::overflow());
        }
        Ok(Self { numerator, denominator })
    }

    fn add(self, other: Self) -> Result<Self, LayoutError> {
        let left =
            self.numerator.checked_mul(other.denominator).ok_or_else(LayoutError::overflow)?;
        let right =
            other.numerator.checked_mul(self.denominator).ok_or_else(LayoutError::overflow)?;
        let numerator = left.checked_add(right).ok_or_else(LayoutError::overflow)?;
        let denominator =
            self.denominator.checked_mul(other.denominator).ok_or_else(LayoutError::overflow)?;
        Self::from_i128(numerator, denominator)
    }

    fn subtract(self, other: Self) -> Result<Self, LayoutError> {
        let numerator = other.numerator.checked_neg().ok_or_else(LayoutError::overflow)?;
        self.add(Self { numerator, denominator: other.denominator })
    }

    fn multiply(self, other: Self) -> Result<Self, LayoutError> {
        let numerator =
            self.numerator.checked_mul(other.numerator).ok_or_else(LayoutError::overflow)?;
        let denominator =
            self.denominator.checked_mul(other.denominator).ok_or_else(LayoutError::overflow)?;
        Self::from_i128(numerator, denominator)
    }

    fn divide(self, other: Self) -> Result<Self, LayoutError> {
        if other.numerator == 0 {
            return Err(LayoutError::invalid("layout division by zero"));
        }
        let numerator =
            self.numerator.checked_mul(other.denominator).ok_or_else(LayoutError::overflow)?;
        let denominator =
            self.denominator.checked_mul(other.numerator).ok_or_else(LayoutError::overflow)?;
        Self::from_i128(numerator, denominator)
    }

    fn compare(self, other: Self) -> std::cmp::Ordering {
        let left_sign = self.numerator.signum();
        let right_sign = other.numerator.signum();
        if left_sign != right_sign {
            return left_sign.cmp(&right_sign);
        }
        let left = self.numerator.unsigned_abs() * other.denominator.unsigned_abs();
        let right = other.numerator.unsigned_abs() * self.denominator.unsigned_abs();
        if left_sign.is_negative() { right.cmp(&left) } else { left.cmp(&right) }
    }

    fn maximum(self, other: Self) -> Self {
        if self.compare(other).is_ge() { self } else { other }
    }

    fn minimum(self, other: Self) -> Self {
        if self.compare(other).is_le() { self } else { other }
    }

    fn is_positive(self) -> bool {
        self.numerator > 0
    }

    fn is_negative(self) -> bool {
        self.numerator < 0
    }

    fn is_zero(self) -> bool {
        self.numerator == 0
    }
}

fn gcd(left: i128, right: i128) -> Result<i128, LayoutError> {
    let mut a = left.checked_abs().ok_or_else(LayoutError::overflow)?;
    let mut b = right.checked_abs().ok_or_else(LayoutError::overflow)?;
    while b != 0 {
        let remainder = a % b;
        a = b;
        b = remainder;
    }
    Ok(if a == 0 { 1 } else { a })
}

#[expect(
    clippy::struct_field_names,
    reason = "Internal counters intentionally share the admitted node unit."
)]
#[derive(Clone, Copy, Debug, Default)]
struct SolveWork {
    visited_nodes: usize,
    solved_nodes: usize,
    reused_nodes: usize,
    validated_nodes: usize,
    snapshot_nodes: usize,
    result_copy_nodes: usize,
}

struct SolveOutput {
    result: LayoutResult,
    work: SolveWork,
    fingerprints: BTreeMap<(u64, u64), u64>,
    inherited_clips: BTreeMap<u64, Option<LayoutRect>>,
    containing_blocks: BTreeMap<u64, Option<NodeBox>>,
}

#[derive(Clone, Copy)]
struct NodeGeometry {
    rect: LayoutRect,
    content_rect: LayoutRect,
    clipped_rect: Option<LayoutRect>,
    content_x: Rat,
    content_y: Rat,
    content_width: Rat,
    content_height: Rat,
}

fn build_placement_ranges(
    node: &LayoutNode,
    placements: &[LayoutPlacement],
) -> Result<BTreeMap<u64, (usize, usize)>, LayoutError> {
    fn visit(
        node: &LayoutNode,
        placements: &[LayoutPlacement],
        cursor: &mut usize,
        ranges: &mut BTreeMap<u64, (usize, usize)>,
    ) -> Result<(), LayoutError> {
        let start = *cursor;
        let placement = placements
            .get(*cursor)
            .ok_or_else(|| LayoutError::invalid("layout placement range is incomplete"))?;
        if placement.id != node.id || placement.is_overlay {
            return Err(LayoutError::invalid("layout placement order is not retained preorder"));
        }
        *cursor = (*cursor).saturating_add(1);
        for child in &node.children {
            visit(child, placements, cursor, ranges)?;
        }
        ranges.insert(node.id, (start, *cursor));
        Ok(())
    }

    let mut cursor = 0;
    let mut ranges = BTreeMap::new();
    visit(node, placements, &mut cursor, &mut ranges)?;
    Ok(ranges)
}

fn build_node_paths(node: &LayoutNode) -> Result<BTreeMap<(u64, u64), Vec<usize>>, LayoutError> {
    fn visit(
        node: &LayoutNode,
        path: &mut Vec<usize>,
        paths: &mut BTreeMap<(u64, u64), Vec<usize>>,
    ) -> Result<(), LayoutError> {
        let key = (node.id, node.generation);
        if paths.insert(key, path.clone()).is_some() {
            return Err(LayoutError::invalid("layout node path identity is duplicated"));
        }
        for (index, child) in node.children.iter().enumerate() {
            path.push(index);
            visit(child, path, paths)?;
            path.pop();
        }
        Ok(())
    }

    let mut paths = BTreeMap::new();
    visit(node, &mut Vec::new(), &mut paths)?;
    Ok(paths)
}

fn node_at_path<'node>(root: &'node LayoutNode, path: &[usize]) -> Option<&'node LayoutNode> {
    path.iter().try_fold(root, |node, index| node.children.get(*index))
}

struct SolveContext<'cache, 'previous> {
    limits: LayoutLimits,
    measurement_cache: &'cache mut IntrinsicMeasurementCache,
    previous: Option<&'previous LayoutSnapshot>,
    dirty_ids: &'previous BTreeSet<u64>,
    allow_reuse: bool,
    measurement_visits: usize,
    base_measurements: BTreeMap<IntrinsicBaseKey, SizeRat>,
    subtree_fingerprints: BTreeMap<(u64, u64), u64>,
    subtree_counts: BTreeMap<(u64, u64), usize>,
    subtree_dirty: BTreeMap<(u64, u64), bool>,
    inherited_clips: BTreeMap<u64, Option<LayoutRect>>,
    containing_blocks: BTreeMap<u64, Option<NodeBox>>,
    seen: BTreeSet<u64>,
    node_count: usize,
    placements: Vec<LayoutPlacement>,
    work: SolveWork,
}

impl<'cache, 'previous> SolveContext<'cache, 'previous> {
    fn new(
        limits: LayoutLimits,
        measurement_cache: &'cache mut IntrinsicMeasurementCache,
        viewport: LayoutViewport,
        previous: Option<&'previous LayoutSnapshot>,
        dirty_ids: &'previous BTreeSet<u64>,
        allow_reuse: bool,
    ) -> Result<Self, LayoutError> {
        if viewport.columns > limits.max_dimension {
            return Err(LayoutError::limit(
                "viewport columns",
                usize::try_from(viewport.columns).unwrap_or(usize::MAX),
                usize::try_from(limits.max_dimension).unwrap_or(usize::MAX),
            ));
        }
        if viewport.rows > limits.max_dimension {
            return Err(LayoutError::limit(
                "viewport rows",
                usize::try_from(viewport.rows).unwrap_or(usize::MAX),
                usize::try_from(limits.max_dimension).unwrap_or(usize::MAX),
            ));
        }
        Ok(Self {
            limits,
            measurement_cache,
            previous,
            dirty_ids,
            allow_reuse,
            measurement_visits: 0,
            base_measurements: BTreeMap::new(),
            subtree_fingerprints: BTreeMap::new(),
            subtree_counts: BTreeMap::new(),
            subtree_dirty: BTreeMap::new(),
            inherited_clips: BTreeMap::new(),
            containing_blocks: BTreeMap::new(),
            seen: BTreeSet::new(),
            node_count: 0,
            placements: Vec::new(),
            work: SolveWork::default(),
        })
    }

    fn validate_node(&mut self, node: &LayoutNode, depth: usize) -> Result<(), LayoutError> {
        if depth >= self.limits.max_depth {
            return Err(LayoutError::limit("layout depth", depth + 1, self.limits.max_depth));
        }
        if node.id == 0 {
            return Err(LayoutError::invalid("layout node IDs must be non-zero"));
        }
        if node.generation == 0 {
            return Err(LayoutError::invalid("layout node generations must be non-zero"));
        }
        if !self.seen.insert(node.id) {
            return Err(LayoutError::invalid_owned(format!(
                "layout node ID {} is duplicated",
                node.id
            )));
        }
        self.node_count = self.node_count.checked_add(1).ok_or_else(LayoutError::overflow)?;
        if self.node_count > self.limits.max_nodes {
            return Err(LayoutError::limit(
                "layout node count",
                self.node_count,
                self.limits.max_nodes,
            ));
        }
        self.work.validated_nodes = self.work.validated_nodes.saturating_add(1);
        self.validate_length(node.width)?;
        self.validate_length(node.height)?;
        self.validate_length(node.flex_basis)?;
        self.validate_position_insets(node.inset)?;
        if matches!(node.flex_basis, LayoutLength::Flex { .. }) {
            return Err(LayoutError::invalid(
                "explicit flex basis cannot carry grow or shrink weights",
            ));
        }
        Self::validate_flex_weight(node.flex_grow, "flex grow weight")?;
        Self::validate_flex_weight(node.flex_shrink, "flex shrink weight")?;
        self.validate_bounds(node.min_width, node.max_width, "width")?;
        self.validate_bounds(node.min_height, node.max_height, "height")?;
        self.validate_insets(node.margin)?;
        self.validate_insets(node.padding)?;
        self.validate_insets(node.border)?;
        self.validate_dimension(node.gap, "layout gap")?;
        self.validate_dimension(node.row_gap, "row gap")?;
        self.validate_dimension(node.column_gap, "column gap")?;
        self.validate_dimension(node.scrollbar_width, "scrollbar width")?;
        self.validate_dimension(node.scroll.columns, "horizontal scroll offset")?;
        self.validate_dimension(node.scroll.rows, "vertical scroll offset")?;
        if let Some(intrinsic) = node.intrinsic {
            self.validate_dimension(intrinsic.width, "intrinsic width")?;
            self.validate_dimension(intrinsic.height, "intrinsic height")?;
        }
        if let Some(baseline) = node.baseline {
            self.validate_dimension(baseline, "baseline metric")?;
        }
        for child in &node.children {
            self.validate_node(child, depth + 1)?;
        }
        let fingerprint = self.subtree_fingerprint(node)?;
        let key = (node.id, node.generation);
        let child_count = node.children.iter().try_fold(0_usize, |count, child| {
            let child_key = (child.id, child.generation);
            let child_count = self
                .subtree_counts
                .get(&child_key)
                .copied()
                .ok_or_else(|| LayoutError::invalid("layout subtree count is missing"))?;
            count.checked_add(child_count).ok_or_else(LayoutError::overflow)
        })?;
        let subtree_count = child_count.checked_add(1).ok_or_else(LayoutError::overflow)?;
        let subtree_dirty = self.dirty_ids.contains(&node.id)
            || node.children.iter().any(|child| {
                self.subtree_dirty.get(&(child.id, child.generation)).copied().unwrap_or(true)
            });
        self.subtree_fingerprints.insert(key, fingerprint);
        self.subtree_counts.insert(key, subtree_count);
        self.subtree_dirty.insert(key, subtree_dirty);
        Ok(())
    }

    fn subtree_fingerprint(&self, node: &LayoutNode) -> Result<u64, LayoutError> {
        let mut hash = 14_695_981_039_346_656_037_u64;
        fingerprint_u64(&mut hash, node.id);
        fingerprint_u64(&mut hash, node.generation);
        fingerprint_u64(&mut hash, node.content_revision);
        fingerprint_u64(&mut hash, node.measurement_profile);
        fingerprint_layout_axis(&mut hash, node.direction);
        fingerprint_layout_position(&mut hash, node.position);
        fingerprint_position_insets(&mut hash, node.inset);
        fingerprint_bool(&mut hash, node.reverse);
        fingerprint_bool(&mut hash, node.wrap);
        fingerprint_bool(&mut hash, node.flex_wrap);
        fingerprint_bool(&mut hash, node.wrap_reverse);
        fingerprint_layout_length(&mut hash, node.width);
        fingerprint_layout_length(&mut hash, node.height);
        fingerprint_layout_length(&mut hash, node.flex_basis);
        fingerprint_u64(&mut hash, u64::from(node.flex_grow));
        fingerprint_u64(&mut hash, u64::from(node.flex_shrink));
        fingerprint_option_u32(&mut hash, node.min_width);
        fingerprint_option_u32(&mut hash, node.max_width);
        fingerprint_option_u32(&mut hash, node.min_height);
        fingerprint_option_u32(&mut hash, node.max_height);
        fingerprint_insets(&mut hash, node.margin);
        fingerprint_insets(&mut hash, node.padding);
        fingerprint_insets(&mut hash, node.border);
        fingerprint_u64(&mut hash, u64::from(node.gap));
        fingerprint_u64(&mut hash, u64::from(node.row_gap));
        fingerprint_u64(&mut hash, u64::from(node.column_gap));
        fingerprint_layout_justify(&mut hash, node.justify);
        fingerprint_layout_align(&mut hash, node.align);
        fingerprint_layout_align(&mut hash, node.align_content);
        fingerprint_option_layout_align(&mut hash, node.align_self);
        fingerprint_bool(&mut hash, node.overlay);
        fingerprint_layout_overflow(&mut hash, node.overflow);
        fingerprint_option_layout_overflow(&mut hash, node.overflow_x);
        fingerprint_option_layout_overflow(&mut hash, node.overflow_y);
        fingerprint_u64(&mut hash, u64::from(node.scrollbar_width));
        fingerprint_u64(&mut hash, u64::from(node.scroll.columns));
        fingerprint_u64(&mut hash, u64::from(node.scroll.rows));
        match node.intrinsic {
            Some(size) => {
                fingerprint_u64(&mut hash, 1);
                fingerprint_u64(&mut hash, u64::from(size.width));
                fingerprint_u64(&mut hash, u64::from(size.height));
            }
            None => fingerprint_u64(&mut hash, 0),
        }
        fingerprint_option_u32(&mut hash, node.baseline);
        fingerprint_u64(
            &mut hash,
            u64::try_from(node.children.len()).map_err(|_| LayoutError::overflow())?,
        );
        for child in &node.children {
            let child_fingerprint = self
                .subtree_fingerprints
                .get(&(child.id, child.generation))
                .copied()
                .ok_or_else(|| LayoutError::invalid("layout subtree fingerprint is missing"))?;
            fingerprint_u64(&mut hash, child_fingerprint);
        }
        Ok(hash)
    }

    fn validate_conditions(&self, conditions: &[LayoutCondition]) -> Result<(), LayoutError> {
        let mut names = BTreeSet::new();
        for condition in conditions {
            if condition.name.is_empty() || condition.name.len() > 64 {
                return Err(LayoutError::invalid(
                    "layout condition names must contain 1..=64 bytes",
                ));
            }
            if !names.insert(condition.name.as_str()) {
                return Err(LayoutError::invalid_owned(format!(
                    "layout condition {:?} is duplicated",
                    condition.name
                )));
            }
            self.validate_optional_bound(condition.min_columns, "condition minimum columns")?;
            self.validate_optional_bound(condition.max_columns, "condition maximum columns")?;
            self.validate_optional_bound(condition.min_rows, "condition minimum rows")?;
            self.validate_optional_bound(condition.max_rows, "condition maximum rows")?;
            if let (Some(minimum), Some(maximum)) = (condition.min_columns, condition.max_columns) {
                if minimum > maximum {
                    return Err(LayoutError::invalid(
                        "condition minimum columns cannot exceed maximum columns",
                    ));
                }
            }
            if let (Some(minimum), Some(maximum)) = (condition.min_rows, condition.max_rows) {
                if minimum > maximum {
                    return Err(LayoutError::invalid(
                        "condition minimum rows cannot exceed maximum rows",
                    ));
                }
            }
        }
        Ok(())
    }

    fn validate_optional_bound(&self, value: Option<u32>, label: &str) -> Result<(), LayoutError> {
        if let Some(value) = value {
            self.validate_dimension(value, label)?;
        }
        Ok(())
    }

    fn validate_overlays(&self, overlays: &[LayoutOverlay]) -> Result<(), LayoutError> {
        if overlays.len() > self.limits.max_nodes {
            return Err(LayoutError::limit(
                "layout overlay count",
                overlays.len(),
                self.limits.max_nodes,
            ));
        }
        let mut overlay_ids = BTreeSet::new();
        for overlay in overlays {
            if overlay.id == 0 || self.seen.contains(&overlay.id) {
                return Err(LayoutError::invalid_owned(format!(
                    "overlay ID {} must be non-zero and distinct from nodes",
                    overlay.id
                )));
            }
            if !overlay_ids.insert(overlay.id) {
                return Err(LayoutError::invalid_owned(format!(
                    "overlay ID {} is duplicated",
                    overlay.id
                )));
            }
            if !self.seen.contains(&overlay.owner_id) {
                return Err(LayoutError::invalid_owned(format!(
                    "overlay owner {} does not exist",
                    overlay.owner_id
                )));
            }
            self.validate_dimension(overlay.width, "overlay width")?;
            self.validate_dimension(overlay.height, "overlay height")?;
        }
        Ok(())
    }

    fn validate_length(&self, length: LayoutLength) -> Result<(), LayoutError> {
        match length {
            LayoutLength::Fixed(value) => self.validate_dimension(value, "fixed layout length"),
            LayoutLength::Percent(value) if value <= MAX_PERCENT_BASIS_POINTS => Ok(()),
            LayoutLength::Percent(_) => {
                Err(LayoutError::invalid("layout percentage exceeds 1000%"))
            }
            LayoutLength::Auto => Ok(()),
            LayoutLength::Flex { grow, shrink }
                if grow <= MAX_FLEX_WEIGHT && shrink <= MAX_FLEX_WEIGHT =>
            {
                Ok(())
            }
            LayoutLength::Flex { .. } => Err(LayoutError::invalid("flex weight exceeds the bound")),
        }
    }

    fn validate_flex_weight(value: u32, label: &str) -> Result<(), LayoutError> {
        if value > MAX_FLEX_WEIGHT {
            return Err(LayoutError::invalid_owned(format!(
                "{label} exceeds the bound of {MAX_FLEX_WEIGHT}"
            )));
        }
        Ok(())
    }

    fn validate_bounds(
        &self,
        minimum: Option<u32>,
        maximum: Option<u32>,
        axis: &str,
    ) -> Result<(), LayoutError> {
        if let Some(value) = minimum {
            self.validate_dimension(value, "minimum dimension")?;
        }
        if let Some(value) = maximum {
            self.validate_dimension(value, "maximum dimension")?;
        }
        if let (Some(minimum), Some(maximum)) = (minimum, maximum) {
            if minimum > maximum {
                return Err(LayoutError::invalid_owned(format!(
                    "minimum {axis} cannot exceed maximum {axis}"
                )));
            }
        }
        Ok(())
    }

    fn validate_insets(&self, insets: LayoutInsets) -> Result<(), LayoutError> {
        for value in [insets.top, insets.right, insets.bottom, insets.left] {
            self.validate_dimension(value, "layout inset")?;
        }
        Ok(())
    }

    fn validate_position_insets(&self, insets: LayoutPositionInsets) -> Result<(), LayoutError> {
        for value in [insets.top, insets.right, insets.bottom, insets.left] {
            match value {
                LayoutInset::Fixed(value) => self.validate_dimension(value, "position inset")?,
                LayoutInset::Percent(value) if value <= MAX_PERCENT_BASIS_POINTS => {}
                LayoutInset::Percent(_) => {
                    return Err(LayoutError::invalid("position inset percentage exceeds 1000%"));
                }
                LayoutInset::Auto | LayoutInset::Unset => {}
            }
        }
        Ok(())
    }

    fn validate_dimension(&self, value: u32, label: &str) -> Result<(), LayoutError> {
        if value > self.limits.max_dimension {
            return Err(LayoutError::limit(
                label,
                usize::try_from(value).unwrap_or(usize::MAX),
                usize::try_from(self.limits.max_dimension).unwrap_or(usize::MAX),
            ));
        }
        Ok(())
    }

    #[expect(
        clippy::too_many_lines,
        reason = "Intrinsic sizing keeps the bounded cache and recursion policy in one path."
    )]
    fn intrinsic_size(
        &mut self,
        node: &LayoutNode,
        constraints: IntrinsicConstraints,
        depth: usize,
    ) -> Result<SizeRat, LayoutError> {
        if depth >= self.measurement_cache.limits().max_depth {
            return Err(LayoutError::limit(
                "intrinsic measurement depth",
                depth + 1,
                self.measurement_cache.limits().max_depth,
            ));
        }
        self.measurement_visits = self.measurement_visits.saturating_add(1);
        self.measurement_cache.record_visit();
        if self.measurement_visits > self.measurement_cache.limits().max_visits {
            return Err(LayoutError::limit(
                "intrinsic measurement visits",
                self.measurement_visits,
                self.measurement_cache.limits().max_visits,
            ));
        }
        let subtree_fingerprint = self
            .subtree_fingerprints
            .get(&(node.id, node.generation))
            .copied()
            .ok_or_else(|| LayoutError::invalid("layout subtree fingerprint is missing"))?;
        let key = IntrinsicMeasurementKey::from_node(node, constraints, subtree_fingerprint);
        if let Some(cached) = self.measurement_cache.get(&key) {
            return Ok(SizeRat {
                width: Rat::integer(cached.width),
                height: Rat::integer(cached.height),
            });
        }
        let base_key = IntrinsicBaseKey::from_node(node, constraints, subtree_fingerprint);
        if let Some(base) = self.base_measurements.get(&base_key).copied() {
            self.measurement_cache.insert(
                &key,
                Self::cache_value(base)?,
                node.children.len().saturating_add(1),
            );
            return Ok(base);
        }
        let measured = if let Some(intrinsic) = node.intrinsic {
            SizeRat { width: Rat::integer(intrinsic.width), height: Rat::integer(intrinsic.height) }
        } else if node.children.is_empty() {
            SizeRat { width: Rat::zero(), height: Rat::zero() }
        } else if node_is_wrapped(node) {
            self.intrinsic_wrap_size(node, constraints, depth)?
        } else {
            let mut width = Rat::zero();
            let mut height = Rat::zero();
            let mut cross_extent = CrossExtent::default();
            let main_gap = Rat::integer(main_gap(node, node.direction));
            for (index, child) in node
                .children
                .iter()
                .filter(|child| child.position != LayoutPosition::Absolute)
                .enumerate()
            {
                let child_size = self.intrinsic_size(child, constraints, depth + 1)?;
                let child_width = child_size
                    .width
                    .add(Rat::integer(child.margin.left))?
                    .add(Rat::integer(child.margin.right))?;
                let child_height = child_size
                    .height
                    .add(Rat::integer(child.margin.top))?
                    .add(Rat::integer(child.margin.bottom))?;
                match node.direction {
                    LayoutAxis::Row => {
                        width = width.add(child_width)?;
                        let align = effective_cross_align(node, child, child.height);
                        let baseline = if align == LayoutAlign::Baseline {
                            baseline_metric(child)?
                        } else {
                            None
                        };
                        cross_extent.include(
                            LayoutAxis::Row,
                            child_size.height,
                            child.margin.top,
                            child.margin.bottom,
                            align,
                            baseline,
                        )?;
                    }
                    LayoutAxis::Column => {
                        width = width.maximum(child_width);
                        height = height.add(child_height)?;
                    }
                }
                if index > 0 {
                    match node.direction {
                        LayoutAxis::Row => width = width.add(main_gap)?,
                        LayoutAxis::Column => height = height.add(main_gap)?,
                    }
                }
            }
            if node.direction == LayoutAxis::Row {
                height = cross_extent.finish(LayoutAxis::Row)?;
            }
            SizeRat { width, height }
        };
        let horizontal = node
            .padding
            .left
            .checked_add(node.padding.right)
            .and_then(|value| value.checked_add(node.border.left))
            .and_then(|value| value.checked_add(node.border.right))
            .ok_or_else(LayoutError::overflow)?;
        let vertical = node
            .padding
            .top
            .checked_add(node.padding.bottom)
            .and_then(|value| value.checked_add(node.border.top))
            .and_then(|value| value.checked_add(node.border.bottom))
            .ok_or_else(LayoutError::overflow)?;
        let result = SizeRat {
            width: measured.width.add(Rat::integer(horizontal))?,
            height: measured.height.add(Rat::integer(vertical))?,
        };
        self.base_measurements.insert(base_key, result);
        self.measurement_cache.insert(
            &key,
            Self::cache_value(result)?,
            node.children.len().saturating_add(1),
        );
        Ok(result)
    }

    fn intrinsic_wrap_size(
        &mut self,
        node: &LayoutNode,
        constraints: IntrinsicConstraints,
        depth: usize,
    ) -> Result<SizeRat, LayoutError> {
        let main_available = match node.direction {
            LayoutAxis::Row => constraints.width,
            LayoutAxis::Column => constraints.height,
        };
        let cross_available = match node.direction {
            LayoutAxis::Row => constraints.height,
            LayoutAxis::Column => constraints.width,
        };
        let main_gap = Rat::integer(main_gap(node, node.direction));
        let cross_gap = Rat::integer(cross_gap(node, node.direction));
        let mut lines: Vec<(Rat, Rat)> = Vec::new();
        let mut line_main = Rat::zero();
        let mut line_cross = CrossExtent::default();
        let mut line_items = 0_usize;
        for child in node.children.iter().filter(|child| child.position != LayoutPosition::Absolute)
        {
            let child_size = self.intrinsic_size(child, constraints, depth + 1)?;
            let (child_main, child_cross, main_length, cross_length, minimum, maximum) =
                match node.direction {
                    LayoutAxis::Row => (
                        child_size.width,
                        child_size.height,
                        child.width,
                        child.height,
                        child.min_width,
                        child.max_width,
                    ),
                    LayoutAxis::Column => (
                        child_size.height,
                        child_size.width,
                        child.height,
                        child.width,
                        child.min_height,
                        child.max_height,
                    ),
                };
            let basis_length =
                if child.flex_basis == LayoutLength::Auto { main_length } else { child.flex_basis };
            let basis = Self::resolve_length(basis_length, main_available, child_main)?.size;
            let main = clamp(basis, Some(minimum.unwrap_or(0)), maximum);
            let cross = if cross_length == LayoutLength::Auto {
                child_cross
            } else {
                Self::resolve_length(cross_length, cross_available, child_cross)?.size
            };
            let (main_before, main_after) =
                main_margins_oriented(child.margin, node.direction, false);
            let (cross_before, cross_after) = cross_margins(child.margin, node.direction);
            let outer_main = main.add(Rat::integer(main_before))?.add(Rat::integer(main_after))?;
            let candidate = if line_items == 0 {
                outer_main
            } else {
                line_main.add(main_gap)?.add(outer_main)?
            };
            if line_items > 0
                && main_available.is_positive()
                && candidate.compare(main_available).is_gt()
            {
                lines.push((line_main, line_cross.finish(node.direction)?));
                line_main = outer_main;
                line_cross = CrossExtent::default();
                line_items = 0;
            } else {
                line_main = candidate;
            }
            let align = effective_cross_align(node, child, cross_length);
            let baseline = if !node.wrap_reverse && align == LayoutAlign::Baseline {
                baseline_metric(child)?
            } else {
                None
            };
            line_cross.include(
                node.direction,
                cross,
                cross_before,
                cross_after,
                align,
                baseline,
            )?;
            line_items = line_items.saturating_add(1);
        }
        if line_items > 0 {
            lines.push((line_main, line_cross.finish(node.direction)?));
        }
        let mut main_extent = Rat::zero();
        let mut cross_extent = Rat::zero();
        for (index, (line_main, line_cross)) in lines.into_iter().enumerate() {
            main_extent = main_extent.maximum(line_main);
            cross_extent = cross_extent.add(line_cross)?;
            if index > 0 {
                cross_extent = cross_extent.add(cross_gap)?;
            }
        }
        Ok(match node.direction {
            LayoutAxis::Row => SizeRat { width: main_extent, height: cross_extent },
            LayoutAxis::Column => SizeRat { width: cross_extent, height: main_extent },
        })
    }

    fn cache_value(size: SizeRat) -> Result<LayoutSize, LayoutError> {
        Ok(LayoutSize {
            width: u32::try_from(quantize(size.width)?).map_err(|_| LayoutError::overflow())?,
            height: u32::try_from(quantize(size.height)?).map_err(|_| LayoutError::overflow())?,
        })
    }

    fn root_dimension(
        length: LayoutLength,
        viewport: u32,
        intrinsic: Rat,
        minimum: Option<u32>,
        maximum: Option<u32>,
    ) -> Result<Rat, LayoutError> {
        let value = match length {
            LayoutLength::Auto => Rat::integer(viewport),
            _ => Self::resolve_length(length, Rat::integer(viewport), intrinsic)?.size,
        };
        Ok(clamp(value, minimum, maximum))
    }

    fn resolve_length(
        length: LayoutLength,
        available: Rat,
        intrinsic: Rat,
    ) -> Result<ResolvedLength, LayoutError> {
        match length {
            LayoutLength::Fixed(value) => Ok(ResolvedLength {
                size: Rat::integer(value),
                grow: Rat::zero(),
                shrink: Rat::zero(),
            }),
            LayoutLength::Percent(value) => Ok(ResolvedLength {
                size: available.multiply(Rat::from_i128(
                    i128::from(value),
                    i128::from(PERCENT_BASIS_POINTS_PER_HUNDRED),
                )?)?,
                grow: Rat::zero(),
                shrink: Rat::zero(),
            }),
            LayoutLength::Auto => {
                Ok(ResolvedLength { size: intrinsic, grow: Rat::zero(), shrink: Rat::zero() })
            }
            LayoutLength::Flex { grow, shrink } => Ok(ResolvedLength {
                size: intrinsic,
                grow: Rat::integer(grow),
                shrink: Rat::integer(shrink),
            }),
        }
    }

    fn place_or_reuse(
        &mut self,
        node: &LayoutNode,
        node_box: NodeBox,
        placement: NodePlacement,
    ) -> Result<(), LayoutError> {
        if self.try_reuse(node, node_box, placement)? {
            return Ok(());
        }
        self.place_node(node, node_box, placement)
    }

    fn try_reuse(
        &mut self,
        node: &LayoutNode,
        node_box: NodeBox,
        placement: NodePlacement,
    ) -> Result<bool, LayoutError> {
        if !self.allow_reuse {
            return Ok(false);
        }
        let Some(previous) = self.previous else {
            return Ok(false);
        };
        let key = (node.id, node.generation);
        if self.subtree_dirty.get(&key).copied().unwrap_or(true) {
            return Ok(false);
        }
        let Some(path) = previous.node_paths.get(&key) else {
            return Ok(false);
        };
        let Some(previous_node) = node_at_path(&previous.request.root, path) else {
            return Ok(false);
        };
        if previous_node != node {
            return Ok(false);
        }
        let Some(fingerprint) = self.subtree_fingerprints.get(&key).copied() else {
            return Ok(false);
        };
        if previous.fingerprints.get(&key).copied() != Some(fingerprint) {
            return Ok(false);
        }
        let geometry = Self::node_geometry(node, node_box, placement.inherited_clip)?;
        let Some((start, end)) = previous.placement_ranges.get(&node.id).copied() else {
            return Ok(false);
        };
        let expected_count = self.subtree_counts.get(&key).copied().unwrap_or(0);
        if end.saturating_sub(start) != expected_count {
            return Ok(false);
        }
        let Some(previous_placement) = previous.result.placements.get(start).copied() else {
            return Ok(false);
        };
        if previous_placement.id != node.id
            || previous_placement.owner_id != placement.owner_id
            || previous_placement.rect != geometry.rect
            || previous_placement.content_rect != geometry.content_rect
            || previous_placement.clipped_rect != geometry.clipped_rect
            || previous_placement.visible != is_visible(geometry.clipped_rect)
            || previous.inherited_clips.get(&node.id).copied() != Some(placement.inherited_clip)
            || previous.containing_blocks.get(&node.id).copied() != Some(placement.containing_block)
        {
            return Ok(false);
        }
        let Some(previous_placements) = previous.result.placements.get(start..end) else {
            return Ok(false);
        };
        for old in previous_placements {
            let mut copied = *old;
            copied.source_order = self.placements.len();
            self.placements.push(copied);
            let inherited_clip = previous
                .inherited_clips
                .get(&old.id)
                .copied()
                .ok_or_else(|| LayoutError::invalid("layout inherited clip is missing"))?;
            self.inherited_clips.insert(old.id, inherited_clip);
            let containing_block = previous
                .containing_blocks
                .get(&old.id)
                .copied()
                .ok_or_else(|| LayoutError::invalid("layout containing block is missing"))?;
            self.containing_blocks.insert(old.id, containing_block);
        }
        self.work.reused_nodes = self.work.reused_nodes.saturating_add(expected_count);
        Ok(true)
    }

    fn node_geometry(
        node: &LayoutNode,
        node_box: NodeBox,
        inherited_clip: Option<LayoutRect>,
    ) -> Result<NodeGeometry, LayoutError> {
        let NodeBox { x, y, width, height } = node_box;
        let rect = Self::quantize_rect(x, y, width, height)?;
        let (scrollbar_columns, scrollbar_rows) = scrollbar_gutters(node);
        let horizontal = node
            .border
            .left
            .checked_add(node.padding.left)
            .and_then(|value| value.checked_add(node.border.right))
            .and_then(|value| value.checked_add(node.padding.right))
            .ok_or_else(LayoutError::overflow)?;
        let vertical = node
            .border
            .top
            .checked_add(node.padding.top)
            .and_then(|value| value.checked_add(node.border.bottom))
            .and_then(|value| value.checked_add(node.padding.bottom))
            .ok_or_else(LayoutError::overflow)?;
        let content_x =
            x.add(Rat::integer(node.border.left))?.add(Rat::integer(node.padding.left))?;
        let content_y =
            y.add(Rat::integer(node.border.top))?.add(Rat::integer(node.padding.top))?;
        let content_width =
            width.subtract(Rat::integer(horizontal))?.subtract(Rat::integer(scrollbar_columns))?;
        let content_height =
            height.subtract(Rat::integer(vertical))?.subtract(Rat::integer(scrollbar_rows))?;
        let content_width = if content_width.is_negative() { Rat::zero() } else { content_width };
        let content_height =
            if content_height.is_negative() { Rat::zero() } else { content_height };
        let content_rect =
            Self::quantize_rect(content_x, content_y, content_width, content_height)?;
        let clipped_rect = intersect(inherited_clip, rect);
        Ok(NodeGeometry {
            rect,
            content_rect,
            clipped_rect,
            content_x,
            content_y,
            content_width,
            content_height,
        })
    }

    fn place_node(
        &mut self,
        node: &LayoutNode,
        node_box: NodeBox,
        placement: NodePlacement,
    ) -> Result<(), LayoutError> {
        self.work.visited_nodes = self.work.visited_nodes.saturating_add(1);
        self.work.solved_nodes = self.work.solved_nodes.saturating_add(1);
        let NodePlacement { owner_id, inherited_clip, containing_block } = placement;
        self.inherited_clips.insert(node.id, inherited_clip);
        self.containing_blocks.insert(node.id, containing_block);
        let geometry = Self::node_geometry(node, node_box, inherited_clip)?;
        let source_order = self.placements.len();
        let placement_index = source_order;
        self.placements.push(LayoutPlacement {
            id: node.id,
            generation: node.generation,
            owner_id,
            rect: geometry.rect,
            content_rect: geometry.content_rect,
            clipped_rect: geometry.clipped_rect,
            scroll_extent: LayoutSize::default(),
            scroll_offset: LayoutScroll::default(),
            scroll_axes: scroll_axes(node),
            visible: is_visible(geometry.clipped_rect),
            is_overlay: false,
            z_index: 0,
            source_order,
        });
        let axes = overflow_axes(node);
        let child_clip = clip_for_axes(
            inherited_clip,
            geometry.content_rect,
            axes,
            scrollbar_gutters(node) != (0, 0),
        );
        let own_containing_block = NodeBox {
            x: geometry.content_x,
            y: geometry.content_y,
            width: geometry.content_width,
            height: geometry.content_height,
        };
        let absolute_containing_block = if node.position == LayoutPosition::Static {
            containing_block.unwrap_or(own_containing_block)
        } else {
            own_containing_block
        };
        let scroll_geometry = self.place_children(
            node,
            geometry.content_x,
            geometry.content_y,
            geometry.content_width,
            geometry.content_height,
            child_clip,
            absolute_containing_block,
        )?;
        let placement = self
            .placements
            .get_mut(placement_index)
            .ok_or_else(|| LayoutError::invalid("layout placement disappeared during solve"))?;
        placement.scroll_extent = scroll_geometry.projected_extent(geometry.content_rect)?;
        placement.scroll_offset = scroll_geometry.offset;
        Ok(())
    }

    #[expect(
        clippy::too_many_arguments,
        clippy::too_many_lines,
        reason = "Placement keeps the bounded flow, scroll, clipping, and containing-block inputs together."
    )]
    fn place_children(
        &mut self,
        node: &LayoutNode,
        origin_x: Rat,
        origin_y: Rat,
        available_width: Rat,
        available_height: Rat,
        child_clip: Option<LayoutRect>,
        absolute_containing_block: NodeBox,
    ) -> Result<ScrollGeometry, LayoutError> {
        if node.children.is_empty() {
            return ScrollGeometry::new(
                available_width,
                available_height,
                node.scroll,
                scroll_axes(node),
            );
        }
        let main_available = match node.direction {
            LayoutAxis::Row => available_width,
            LayoutAxis::Column => available_height,
        };
        let cross_available = match node.direction {
            LayoutAxis::Row => available_height,
            LayoutAxis::Column => available_width,
        };
        let mut tracks = self.build_tracks(node, main_available, cross_available)?;
        let gap = Rat::integer(main_gap(node, node.direction));
        if node_is_wrapped(node) {
            return self.place_wrapped_children(
                node,
                origin_x,
                origin_y,
                available_width,
                available_height,
                main_available,
                cross_available,
                child_clip,
                tracks,
                absolute_containing_block,
            );
        }
        let margins = tracks.iter().try_fold(Rat::zero(), |sum, track| {
            sum.add(Rat::integer(track.main_before))?.add(Rat::integer(track.main_after))
        })?;
        let gaps = if tracks.len() > 1 {
            gap.multiply(Rat::integer(
                u32::try_from(tracks.len() - 1).map_err(|_| LayoutError::overflow())?,
            ))?
        } else {
            Rat::zero()
        };
        distribute_flex(&mut tracks, main_available.subtract(margins)?.subtract(gaps)?)?;
        let baseline_target = baseline_target(node.direction, &tracks, false)?;
        let used = track_sum(&tracks)?.add(margins)?.add(gaps)?;
        let free = main_available.subtract(used)?.maximum(Rat::zero());
        let (leading, between) = justify_distribution(node.justify, free, tracks.len())?;
        let child_count = tracks.len();
        let mut plans = BTreeMap::new();
        let mut bounds = ScrollBounds::new(available_width, available_height);
        let mut cursor = leading;
        for (index, track) in tracks.into_iter().enumerate() {
            let placement = ChildPlacement {
                node,
                origin_x,
                origin_y,
                cross_origin: match node.direction {
                    LayoutAxis::Row => origin_y,
                    LayoutAxis::Column => origin_x,
                },
                cross_available,
                main_available,
                cross_reverse: false,
                baseline_target,
                reverse: node.reverse,
                cursor,
                gap,
                between,
                has_next: index + 1 < child_count,
            };
            let (next_cursor, child_box) = Self::plan_track(&placement, &track)?;
            let child_box =
                Self::relative_node_box(track.child, child_box, available_width, available_height)?;
            bounds.include(&child_box, origin_x, origin_y, &track, node.direction)?;
            plans.insert(track.child.id, child_box);
            cursor = next_cursor;
        }
        for child in &node.children {
            if child.position == LayoutPosition::Absolute {
                let child_box = self.absolute_node_box(child, absolute_containing_block)?;
                bounds.include_absolute(&child_box, origin_x, origin_y)?;
                plans.insert(child.id, child_box);
            }
        }
        let scroll_geometry =
            bounds.geometry(node.scroll, available_width, available_height, scroll_axes(node))?;
        let child_containing_block = NodeBox {
            x: absolute_containing_block
                .x
                .subtract(Rat::from_i128(scroll_geometry.leading_x, 1)?)?
                .subtract(Rat::integer(scroll_geometry.offset.columns))?,
            y: absolute_containing_block
                .y
                .subtract(Rat::from_i128(scroll_geometry.leading_y, 1)?)?
                .subtract(Rat::integer(scroll_geometry.offset.rows))?,
            ..absolute_containing_block
        };
        for child in &node.children {
            let Some(node_box) = plans.get(&child.id).copied() else { continue };
            let child_x = node_box
                .x
                .subtract(Rat::from_i128(scroll_geometry.leading_x, 1)?)?
                .subtract(Rat::integer(scroll_geometry.offset.columns))?;
            let child_y = node_box
                .y
                .subtract(Rat::from_i128(scroll_geometry.leading_y, 1)?)?
                .subtract(Rat::integer(scroll_geometry.offset.rows))?;
            self.place_or_reuse(
                child,
                NodeBox { x: child_x, y: child_y, width: node_box.width, height: node_box.height },
                NodePlacement {
                    owner_id: Some(node.id),
                    inherited_clip: child_clip,
                    containing_block: Some(child_containing_block),
                },
            )?;
        }
        Ok(scroll_geometry)
    }

    #[expect(
        clippy::too_many_arguments,
        clippy::too_many_lines,
        reason = "Wrapped placement receives one immutable solve context and its bounded geometry inputs."
    )]
    fn place_wrapped_children(
        &mut self,
        node: &LayoutNode,
        origin_x: Rat,
        origin_y: Rat,
        available_width: Rat,
        available_height: Rat,
        main_available: Rat,
        cross_available: Rat,
        child_clip: Option<LayoutRect>,
        tracks: Vec<Track<'_>>,
        absolute_containing_block: NodeBox,
    ) -> Result<ScrollGeometry, LayoutError> {
        let main_gap = Rat::integer(main_gap(node, node.direction));
        let cross_gap = Rat::integer(cross_gap(node, node.direction));
        let mut lines: Vec<Vec<Track<'_>>> = Vec::new();
        let mut line = Vec::new();
        let mut line_used = Rat::zero();
        for track in tracks {
            let outer = Rat::integer(track.main_before)
                .add(track.main)?
                .add(Rat::integer(track.main_after))?;
            let candidate =
                if line.is_empty() { outer } else { line_used.add(main_gap)?.add(outer)? };
            if !line.is_empty()
                && main_available.is_positive()
                && candidate.compare(main_available).is_gt()
            {
                lines.push(line);
                line = Vec::new();
                line_used = Rat::zero();
            }
            line_used =
                if line.is_empty() { outer } else { line_used.add(main_gap)?.add(outer)? };
            line.push(track);
        }
        if !line.is_empty() {
            lines.push(line);
        }

        let mut line_cross_sizes = Vec::with_capacity(lines.len());
        for line in &mut lines {
            let margins = line.iter().try_fold(Rat::zero(), |sum, track| {
                sum.add(Rat::integer(track.main_before))?.add(Rat::integer(track.main_after))
            })?;
            let gaps = gap_total(main_gap, line.len())?;
            distribute_flex(line, main_available.subtract(margins)?.subtract(gaps)?)?;
            let mut cross_extent = CrossExtent::default();
            for track in line.iter() {
                cross_extent.include(
                    node.direction,
                    track.cross,
                    track.cross_before,
                    track.cross_after,
                    track.align,
                    if node.wrap_reverse { None } else { track.baseline },
                )?;
            }
            line_cross_sizes.push(cross_extent.finish(node.direction)?);
        }

        let line_gaps = gap_total(cross_gap, line_cross_sizes.len())?;
        let line_total = line_cross_sizes.iter().try_fold(line_gaps, |sum, size| sum.add(*size))?;
        let free_cross = cross_available.subtract(line_total)?.maximum(Rat::zero());
        let (leading_cross, between_cross, stretch_cross) =
            align_content_distribution(node.align_content, free_cross, line_cross_sizes.len())?;
        if stretch_cross.is_positive() {
            for size in &mut line_cross_sizes {
                *size = size.add(stretch_cross)?;
            }
        }

        let mut plans = BTreeMap::new();
        let mut bounds = ScrollBounds::new(available_width, available_height);
        let mut cross_cursor = if node.wrap_reverse {
            cross_available.subtract(leading_cross)?
        } else {
            leading_cross
        };
        let line_gap = cross_gap.add(between_cross)?;
        for (line, line_cross) in lines.into_iter().zip(line_cross_sizes) {
            let cross_origin = if node.wrap_reverse {
                cross_cursor = cross_cursor.subtract(line_cross)?;
                cross_cursor
            } else {
                cross_cursor
            };
            let line_main = line.iter().try_fold(Rat::zero(), |sum, track| {
                sum.add(Rat::integer(track.main_before))?
                    .add(track.main)?
                    .add(Rat::integer(track.main_after))
            })?;
            let fixed_main_gaps = gap_total(main_gap, line.len())?;
            let free_main =
                main_available.subtract(line_main)?.subtract(fixed_main_gaps)?.maximum(Rat::zero());
            let (leading_main, between_main) =
                justify_distribution(node.justify, free_main, line.len())?;
            let mut cursor = leading_main;
            let line_len = line.len();
            let baseline_target = baseline_target(node.direction, &line, node.wrap_reverse)?;
            for (index, mut track) in line.into_iter().enumerate() {
                if track.cross_auto && track.align == LayoutAlign::Stretch {
                    let stretched = line_cross
                        .subtract(Rat::integer(track.cross_before))?
                        .subtract(Rat::integer(track.cross_after))?
                        .maximum(Rat::zero());
                    let (minimum, maximum) = match node.direction {
                        LayoutAxis::Row => (track.child.min_height, track.child.max_height),
                        LayoutAxis::Column => (track.child.min_width, track.child.max_width),
                    };
                    track.cross = clamp(stretched, minimum, maximum);
                }
                let placement = ChildPlacement {
                    node,
                    origin_x,
                    origin_y,
                    cross_origin,
                    cross_available: line_cross,
                    main_available,
                    cross_reverse: node.wrap_reverse,
                    baseline_target,
                    reverse: node.reverse,
                    cursor,
                    gap: main_gap,
                    between: between_main,
                    has_next: index + 1 < line_len,
                };
                let (next_cursor, child_box) = Self::plan_track(&placement, &track)?;
                let child_box = Self::relative_node_box(
                    track.child,
                    child_box,
                    available_width,
                    available_height,
                )?;
                bounds.include(&child_box, origin_x, origin_y, &track, node.direction)?;
                plans.insert(track.child.id, child_box);
                cursor = next_cursor;
            }
            if node.wrap_reverse {
                cross_cursor = cross_cursor.subtract(line_gap)?;
            } else {
                cross_cursor = cross_cursor.add(line_cross)?.add(line_gap)?;
            }
        }

        for child in &node.children {
            if child.position == LayoutPosition::Absolute {
                let child_box = self.absolute_node_box(child, absolute_containing_block)?;
                bounds.include_absolute(&child_box, origin_x, origin_y)?;
                plans.insert(child.id, child_box);
            }
        }
        let scroll_geometry =
            bounds.geometry(node.scroll, available_width, available_height, scroll_axes(node))?;
        let child_containing_block = NodeBox {
            x: absolute_containing_block
                .x
                .subtract(Rat::from_i128(scroll_geometry.leading_x, 1)?)?
                .subtract(Rat::integer(scroll_geometry.offset.columns))?,
            y: absolute_containing_block
                .y
                .subtract(Rat::from_i128(scroll_geometry.leading_y, 1)?)?
                .subtract(Rat::integer(scroll_geometry.offset.rows))?,
            ..absolute_containing_block
        };
        for child in &node.children {
            let Some(node_box) = plans.get(&child.id).copied() else { continue };
            let child_x = node_box
                .x
                .subtract(Rat::from_i128(scroll_geometry.leading_x, 1)?)?
                .subtract(Rat::integer(scroll_geometry.offset.columns))?;
            let child_y = node_box
                .y
                .subtract(Rat::from_i128(scroll_geometry.leading_y, 1)?)?
                .subtract(Rat::integer(scroll_geometry.offset.rows))?;
            self.place_or_reuse(
                child,
                NodeBox { x: child_x, y: child_y, width: node_box.width, height: node_box.height },
                NodePlacement {
                    owner_id: Some(node.id),
                    inherited_clip: child_clip,
                    containing_block: Some(child_containing_block),
                },
            )?;
        }
        Ok(scroll_geometry)
    }

    fn build_tracks<'node>(
        &mut self,
        node: &'node LayoutNode,
        main_available: Rat,
        cross_available: Rat,
    ) -> Result<Vec<Track<'node>>, LayoutError> {
        let mut tracks = Vec::with_capacity(node.children.len());
        for child in node.children.iter().filter(|child| child.position != LayoutPosition::Absolute)
        {
            let constraints = match node.direction {
                LayoutAxis::Row => {
                    IntrinsicConstraints { width: main_available, height: cross_available }
                }
                LayoutAxis::Column => {
                    IntrinsicConstraints { width: cross_available, height: main_available }
                }
            };
            let intrinsic = self.intrinsic_size(child, constraints, 0)?;
            let (main_intrinsic, cross_intrinsic, main_length, cross_length, minimum, maximum) =
                match node.direction {
                    LayoutAxis::Row => (
                        intrinsic.width,
                        intrinsic.height,
                        child.width,
                        child.height,
                        child.min_width,
                        child.max_width,
                    ),
                    LayoutAxis::Column => (
                        intrinsic.height,
                        intrinsic.width,
                        child.height,
                        child.width,
                        child.min_height,
                        child.max_height,
                    ),
                };
            let legacy_flex = match main_length {
                LayoutLength::Flex { grow, shrink } => (grow, shrink),
                _ => (0, 0),
            };
            let basis_length = if child.flex_basis == LayoutLength::Auto
                && !matches!(main_length, LayoutLength::Flex { .. })
            {
                main_length
            } else if child.flex_basis != LayoutLength::Auto {
                child.flex_basis
            } else {
                LayoutLength::Auto
            };
            let resolved = Self::resolve_length(basis_length, main_available, main_intrinsic)?;
            let (main_before, main_after) =
                main_margins_oriented(child.margin, node.direction, node.reverse);
            let (cross_before, cross_after) = cross_margins(child.margin, node.direction);
            let available_cross = cross_available
                .subtract(Rat::integer(cross_before))?
                .subtract(Rat::integer(cross_after))?
                .maximum(Rat::zero());
            let align = effective_cross_align(node, child, cross_length);
            let cross_auto = node_is_wrapped(node) && cross_length == LayoutLength::Auto;
            let cross = if cross_auto {
                let (minimum, maximum) = match node.direction {
                    LayoutAxis::Row => (child.min_height, child.max_height),
                    LayoutAxis::Column => (child.min_width, child.max_width),
                };
                clamp(cross_intrinsic, minimum, maximum)
            } else {
                Self::resolve_cross(
                    child,
                    cross_length,
                    available_cross,
                    cross_intrinsic,
                    align,
                    node.direction,
                )?
            };
            let baseline = baseline_metric(child)?;
            tracks.push(Track {
                child,
                main: clamp(resolved.size, Some(minimum.unwrap_or(0)), maximum),
                cross,
                basis: resolved.size,
                grow: if child.flex_grow == 0 {
                    resolved.grow.maximum(Rat::integer(legacy_flex.0))
                } else {
                    Rat::integer(child.flex_grow)
                },
                shrink: if child.flex_shrink == 0 {
                    resolved.shrink.maximum(Rat::integer(legacy_flex.1))
                } else {
                    Rat::integer(child.flex_shrink)
                },
                main_minimum: minimum.unwrap_or(0),
                main_maximum: maximum,
                main_before,
                main_after,
                cross_before,
                cross_after,
                cross_auto,
                align,
                baseline,
            });
        }
        Ok(tracks)
    }

    fn relative_node_box(
        node: &LayoutNode,
        node_box: NodeBox,
        available_width: Rat,
        available_height: Rat,
    ) -> Result<NodeBox, LayoutError> {
        if node.position != LayoutPosition::Relative {
            return Ok(node_box);
        }
        let horizontal = Self::relative_offset(node.inset.left, node.inset.right, available_width)?;
        let vertical = Self::relative_offset(node.inset.top, node.inset.bottom, available_height)?;
        Ok(NodeBox { x: node_box.x.add(horizontal)?, y: node_box.y.add(vertical)?, ..node_box })
    }

    fn relative_offset(
        leading: LayoutInset,
        trailing: LayoutInset,
        basis: Rat,
    ) -> Result<Rat, LayoutError> {
        if let Some(value) = Self::resolve_inset(leading, basis)? {
            return Ok(value);
        }
        if let Some(value) = Self::resolve_inset(trailing, basis)? {
            return Rat::zero().subtract(value);
        }
        Ok(Rat::zero())
    }

    fn absolute_node_box(
        &mut self,
        node: &LayoutNode,
        containing_block: NodeBox,
    ) -> Result<NodeBox, LayoutError> {
        let intrinsic = self.intrinsic_size(
            node,
            IntrinsicConstraints { width: containing_block.width, height: containing_block.height },
            0,
        )?;
        let (x, width) = Self::resolve_position_axis(
            node.inset.left,
            node.inset.right,
            node.width,
            containing_block.width,
            intrinsic.width,
            node.min_width,
            node.max_width,
        )?;
        let (y, height) = Self::resolve_position_axis(
            node.inset.top,
            node.inset.bottom,
            node.height,
            containing_block.height,
            intrinsic.height,
            node.min_height,
            node.max_height,
        )?;
        Ok(NodeBox { x: containing_block.x.add(x)?, y: containing_block.y.add(y)?, width, height })
    }

    fn resolve_position_axis(
        leading: LayoutInset,
        trailing: LayoutInset,
        length: LayoutLength,
        basis: Rat,
        intrinsic: Rat,
        minimum: Option<u32>,
        maximum: Option<u32>,
    ) -> Result<(Rat, Rat), LayoutError> {
        let leading = Self::resolve_inset(leading, basis)?;
        let trailing = Self::resolve_inset(trailing, basis)?;
        let size =
            if matches!(length, LayoutLength::Auto) && leading.is_some() && trailing.is_some() {
                basis
                    .subtract(leading.unwrap_or_else(Rat::zero))?
                    .subtract(trailing.unwrap_or_else(Rat::zero))?
                    .maximum(Rat::zero())
            } else {
                Self::resolve_length(length, basis, intrinsic)?.size
            };
        let size = clamp(size.maximum(Rat::zero()), minimum, maximum);
        let offset = if let Some(leading) = leading {
            leading
        } else if let Some(trailing) = trailing {
            basis.subtract(trailing)?.subtract(size)?
        } else {
            Rat::zero()
        };
        Ok((offset, size))
    }

    fn resolve_inset(inset: LayoutInset, basis: Rat) -> Result<Option<Rat>, LayoutError> {
        match inset {
            LayoutInset::Unset | LayoutInset::Auto => Ok(None),
            LayoutInset::Fixed(value) => Ok(Some(Rat::integer(value))),
            LayoutInset::Percent(value) => Ok(Some(basis.multiply(Rat::from_i128(
                i128::from(value),
                i128::from(PERCENT_BASIS_POINTS_PER_HUNDRED),
            )?)?)),
        }
    }

    fn plan_track(
        placement: &ChildPlacement<'_>,
        track: &Track<'_>,
    ) -> Result<(Rat, NodeBox), LayoutError> {
        let ChildPlacement {
            node,
            origin_x,
            origin_y,
            cross_origin,
            cross_available,
            main_available,
            cross_reverse,
            baseline_target,
            reverse,
            mut cursor,
            gap,
            between,
            has_next,
        } = *placement;
        cursor = cursor.add(Rat::integer(track.main_before))?;
        let cross_free = cross_available
            .subtract(Rat::integer(track.cross_before))?
            .subtract(Rat::integer(track.cross_after))?
            .subtract(track.cross)?
            .maximum(Rat::zero());
        let cross_offset = match track.align {
            LayoutAlign::Center => cross_free.divide(Rat::integer(2))?,
            LayoutAlign::End => cross_free,
            LayoutAlign::Baseline if node.direction == LayoutAxis::Row => {
                baseline_target.zip(track.baseline).map_or(Rat::zero(), |(target, baseline)| {
                    target
                        .subtract(Rat::integer(track.cross_before))
                        .and_then(|target| target.subtract(baseline))
                        .map_or(Rat::zero(), |offset| offset.maximum(Rat::zero()))
                })
            }
            _ => Rat::zero(),
        };
        let cross_position = cross_offset.add(Rat::integer(track.cross_before))?;
        let cross_position = if cross_reverse {
            cross_available.subtract(cross_position)?.subtract(track.cross)?
        } else {
            cross_position
        };
        let logical_end = cursor.add(track.main)?;
        let main_origin = match node.direction {
            LayoutAxis::Row => origin_x,
            LayoutAxis::Column => origin_y,
        };
        let (main_start, main_end) = if reverse {
            (
                main_origin.add(main_available.subtract(logical_end)?)?,
                main_origin.add(main_available.subtract(cursor)?)?,
            )
        } else {
            (main_origin.add(cursor)?, main_origin.add(logical_end)?)
        };
        let (child_x, child_y, child_width, child_height) = match node.direction {
            LayoutAxis::Row => (
                main_start,
                cross_origin.add(cross_position)?,
                main_end.subtract(main_start)?,
                track.cross,
            ),
            LayoutAxis::Column => (
                cross_origin.add(cross_position)?,
                main_start,
                track.cross,
                main_end.subtract(main_start)?,
            ),
        };
        cursor = cursor.add(Rat::integer(track.main_after))?.add(track.main)?;
        if has_next {
            cursor = cursor.add(gap)?.add(between)?;
        }
        Ok((cursor, NodeBox { x: child_x, y: child_y, width: child_width, height: child_height }))
    }

    fn resolve_cross(
        child: &LayoutNode,
        length: LayoutLength,
        available: Rat,
        intrinsic: Rat,
        align: LayoutAlign,
        axis: LayoutAxis,
    ) -> Result<Rat, LayoutError> {
        let resolved = Self::resolve_length(length, available, intrinsic)?;
        let size = if length == LayoutLength::Auto && align == LayoutAlign::Stretch {
            available
        } else {
            resolved.size
        };
        let (minimum, maximum) = match axis {
            LayoutAxis::Row => (child.min_height, child.max_height),
            LayoutAxis::Column => (child.min_width, child.max_width),
        };
        Ok(clamp(size, minimum, maximum))
    }

    fn quantize_rect(x: Rat, y: Rat, width: Rat, height: Rat) -> Result<LayoutRect, LayoutError> {
        if width.is_negative() || height.is_negative() {
            return Err(LayoutError::invalid(
                "layout coordinates and dimensions must be non-negative",
            ));
        }
        let x_start = quantize(x)?;
        let y_start = quantize(y)?;
        let x_end = quantize(x.add(width)?)?;
        let y_end = quantize(y.add(height)?)?;
        let width = u32::try_from(x_end.checked_sub(x_start).ok_or_else(LayoutError::overflow)?)
            .map_err(|_| LayoutError::overflow())?;
        let height = u32::try_from(y_end.checked_sub(y_start).ok_or_else(LayoutError::overflow)?)
            .map_err(|_| LayoutError::overflow())?;
        Ok(LayoutRect {
            x: i32::try_from(x_start).map_err(|_| LayoutError::overflow())?,
            y: i32::try_from(y_start).map_err(|_| LayoutError::overflow())?,
            width,
            height,
        })
    }

    fn place_overlays(
        &mut self,
        overlays: &[LayoutOverlay],
        viewport_clip: Option<LayoutRect>,
    ) -> Result<(), LayoutError> {
        for overlay in overlays {
            let rect = LayoutRect {
                x: overlay.x,
                y: overlay.y,
                width: overlay.width,
                height: overlay.height,
            };
            let owner = self
                .placements
                .iter()
                .find(|placement| placement.id == overlay.owner_id && !placement.is_overlay)
                .ok_or_else(|| {
                    LayoutError::invalid_owned(format!(
                        "overlay owner {} does not exist",
                        overlay.owner_id
                    ))
                })?;
            let owner_clip = if overlay.clip_to_owner {
                owner.clipped_rect.and_then(|rect| intersect(viewport_clip, rect))
            } else {
                viewport_clip
            };
            let clipped_rect = intersect(owner_clip, rect);
            let source_order = self.placements.len();
            self.placements.push(LayoutPlacement {
                id: overlay.id,
                generation: 1,
                owner_id: Some(overlay.owner_id),
                rect,
                content_rect: rect,
                clipped_rect,
                scroll_extent: LayoutSize { width: rect.width, height: rect.height },
                scroll_offset: LayoutScroll::default(),
                scroll_axes: LayoutScrollAxes::default(),
                visible: is_visible(clipped_rect),
                is_overlay: true,
                z_index: overlay.z_index,
                source_order,
            });
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug)]
struct SizeRat {
    width: Rat,
    height: Rat,
}

#[derive(Clone, Copy, Debug)]
struct ResolvedLength {
    size: Rat,
    grow: Rat,
    shrink: Rat,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct NodeBox {
    x: Rat,
    y: Rat,
    width: Rat,
    height: Rat,
}

#[derive(Clone, Copy)]
struct NodePlacement {
    owner_id: Option<u64>,
    inherited_clip: Option<LayoutRect>,
    containing_block: Option<NodeBox>,
}

#[derive(Clone, Copy)]
struct ScrollBounds {
    min_x: Rat,
    max_x: Rat,
    min_y: Rat,
    max_y: Rat,
}

#[derive(Clone, Copy)]
struct ScrollGeometry {
    viewport: LayoutSize,
    extent: LayoutSize,
    offset: LayoutScroll,
    leading_x: i128,
    leading_y: i128,
}

impl ScrollBounds {
    fn new(available_width: Rat, available_height: Rat) -> Self {
        Self {
            min_x: Rat::zero(),
            max_x: available_width,
            min_y: Rat::zero(),
            max_y: available_height,
        }
    }

    fn include(
        &mut self,
        child_box: &NodeBox,
        origin_x: Rat,
        origin_y: Rat,
        track: &Track<'_>,
        axis: LayoutAxis,
    ) -> Result<(), LayoutError> {
        let child_left = child_box.x.subtract(origin_x)?;
        let child_top = child_box.y.subtract(origin_y)?;
        let child_right = child_left.add(child_box.width)?;
        let child_bottom = child_top.add(child_box.height)?;
        let start_x = match axis {
            LayoutAxis::Row => child_left.subtract(Rat::integer(track.main_before))?,
            LayoutAxis::Column => child_left.subtract(Rat::integer(track.cross_before))?,
        };
        let end_x = match axis {
            LayoutAxis::Row => child_right.add(Rat::integer(track.main_after))?,
            LayoutAxis::Column => child_right.add(Rat::integer(track.cross_after))?,
        };
        let start_y = match axis {
            LayoutAxis::Row => child_top.subtract(Rat::integer(track.cross_before))?,
            LayoutAxis::Column => child_top.subtract(Rat::integer(track.main_before))?,
        };
        let end_y = match axis {
            LayoutAxis::Row => child_bottom.add(Rat::integer(track.cross_after))?,
            LayoutAxis::Column => child_bottom.add(Rat::integer(track.main_after))?,
        };
        self.min_x = self.min_x.minimum(start_x);
        self.max_x = self.max_x.maximum(end_x);
        self.min_y = self.min_y.minimum(start_y);
        self.max_y = self.max_y.maximum(end_y);
        Ok(())
    }

    fn include_absolute(
        &mut self,
        child_box: &NodeBox,
        origin_x: Rat,
        origin_y: Rat,
    ) -> Result<(), LayoutError> {
        let left = child_box.x.subtract(origin_x)?;
        let top = child_box.y.subtract(origin_y)?;
        let right = left.add(child_box.width)?;
        let bottom = top.add(child_box.height)?;
        self.min_x = self.min_x.minimum(left);
        self.max_x = self.max_x.maximum(right);
        self.min_y = self.min_y.minimum(top);
        self.max_y = self.max_y.maximum(bottom);
        Ok(())
    }

    fn geometry(
        self,
        requested: LayoutScroll,
        available_width: Rat,
        available_height: Rat,
        axes: LayoutScrollAxes,
    ) -> Result<ScrollGeometry, LayoutError> {
        let min_x = quantize(self.min_x)?;
        let max_x = quantize(self.max_x)?;
        let min_y = quantize(self.min_y)?;
        let max_y = quantize(self.max_y)?;
        let viewport_width = quantize(available_width)?;
        let viewport_height = quantize(available_height)?;
        let width_span = max_x.checked_sub(min_x).ok_or_else(LayoutError::overflow)?;
        let height_span = max_y.checked_sub(min_y).ok_or_else(LayoutError::overflow)?;
        let extent_width = width_span.max(viewport_width);
        let extent_height = height_span.max(viewport_height);
        let max_columns =
            extent_width.checked_sub(viewport_width).ok_or_else(LayoutError::overflow)?;
        let max_rows =
            extent_height.checked_sub(viewport_height).ok_or_else(LayoutError::overflow)?;
        let viewport = LayoutSize {
            width: u32::try_from(viewport_width).map_err(|_| LayoutError::overflow())?,
            height: u32::try_from(viewport_height).map_err(|_| LayoutError::overflow())?,
        };
        let extent = LayoutSize {
            width: u32::try_from(extent_width).map_err(|_| LayoutError::overflow())?,
            height: u32::try_from(extent_height).map_err(|_| LayoutError::overflow())?,
        };
        Ok(ScrollGeometry {
            viewport,
            extent,
            offset: LayoutScroll {
                columns: if axes.columns {
                    requested
                        .columns
                        .min(u32::try_from(max_columns).map_err(|_| LayoutError::overflow())?)
                } else {
                    0
                },
                rows: if axes.rows {
                    requested
                        .rows
                        .min(u32::try_from(max_rows).map_err(|_| LayoutError::overflow())?)
                } else {
                    0
                },
            },
            leading_x: min_x,
            leading_y: min_y,
        })
    }
}

impl ScrollGeometry {
    fn projected_extent(self, content_rect: LayoutRect) -> Result<LayoutSize, LayoutError> {
        // Global edge rounding can differ by one cell from the locally quantized viewport.
        let scroll_width =
            self.extent.width.checked_sub(self.viewport.width).ok_or_else(LayoutError::overflow)?;
        let scroll_height = self
            .extent
            .height
            .checked_sub(self.viewport.height)
            .ok_or_else(LayoutError::overflow)?;
        Ok(LayoutSize {
            width: content_rect
                .width
                .checked_add(scroll_width)
                .ok_or_else(LayoutError::overflow)?,
            height: content_rect
                .height
                .checked_add(scroll_height)
                .ok_or_else(LayoutError::overflow)?,
        })
    }

    fn new(
        available_width: Rat,
        available_height: Rat,
        requested: LayoutScroll,
        axes: LayoutScrollAxes,
    ) -> Result<Self, LayoutError> {
        ScrollBounds::new(available_width, available_height).geometry(
            requested,
            available_width,
            available_height,
            axes,
        )
    }
}

#[derive(Clone, Copy)]
struct Track<'a> {
    child: &'a LayoutNode,
    main: Rat,
    basis: Rat,
    cross: Rat,
    grow: Rat,
    shrink: Rat,
    main_minimum: u32,
    main_maximum: Option<u32>,
    main_before: u32,
    main_after: u32,
    cross_before: u32,
    cross_after: u32,
    cross_auto: bool,
    align: LayoutAlign,
    baseline: Option<Rat>,
}

#[derive(Clone, Copy)]
struct CrossExtent {
    // Baseline rows use max ascent plus max descent rather than the largest
    // individual border-box height.
    ordinary: Rat,
    max_ascent: Option<Rat>,
    max_descent: Option<Rat>,
}

impl Default for CrossExtent {
    fn default() -> Self {
        Self { ordinary: Rat::zero(), max_ascent: None, max_descent: None }
    }
}

impl CrossExtent {
    fn include(
        &mut self,
        axis: LayoutAxis,
        size: Rat,
        before: u32,
        after: u32,
        align: LayoutAlign,
        baseline: Option<Rat>,
    ) -> Result<(), LayoutError> {
        let before = Rat::integer(before);
        let after = Rat::integer(after);
        self.ordinary = self.ordinary.maximum(size.add(before)?.add(after)?);
        if axis == LayoutAxis::Row && align == LayoutAlign::Baseline {
            if let Some(baseline) = baseline {
                let ascent = before.add(baseline)?;
                let descent = size.add(after)?.subtract(baseline)?.maximum(Rat::zero());
                self.max_ascent =
                    Some(self.max_ascent.map_or(ascent, |current| current.maximum(ascent)));
                self.max_descent =
                    Some(self.max_descent.map_or(descent, |current| current.maximum(descent)));
            }
        }
        Ok(())
    }

    fn finish(self, axis: LayoutAxis) -> Result<Rat, LayoutError> {
        if axis != LayoutAxis::Row {
            return Ok(self.ordinary);
        }
        let baseline_group = match self.max_ascent.zip(self.max_descent) {
            Some((ascent, descent)) => ascent.add(descent)?,
            None => Rat::zero(),
        };
        Ok(self.ordinary.maximum(baseline_group))
    }
}

#[derive(Clone, Copy)]
struct ChildPlacement<'a> {
    node: &'a LayoutNode,
    origin_x: Rat,
    origin_y: Rat,
    cross_origin: Rat,
    cross_available: Rat,
    main_available: Rat,
    cross_reverse: bool,
    baseline_target: Option<Rat>,
    reverse: bool,
    cursor: Rat,
    gap: Rat,
    between: Rat,
    has_next: bool,
}

fn fingerprint_u64(hash: &mut u64, value: u64) {
    for byte in value.to_le_bytes() {
        *hash ^= u64::from(byte);
        *hash = hash.wrapping_mul(1_099_511_628_211);
    }
}

fn fingerprint_bool(hash: &mut u64, value: bool) {
    fingerprint_u64(hash, u64::from(value));
}

fn fingerprint_option_u64(hash: &mut u64, value: Option<u64>) {
    match value {
        Some(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_u64(hash, value);
        }
        None => fingerprint_u64(hash, 0),
    }
}

fn fingerprint_rect(hash: &mut u64, rect: LayoutRect) {
    fingerprint_i32(hash, rect.x);
    fingerprint_i32(hash, rect.y);
    fingerprint_u64(hash, u64::from(rect.width));
    fingerprint_u64(hash, u64::from(rect.height));
}

fn fingerprint_i32(hash: &mut u64, value: i32) {
    fingerprint_u64(hash, u64::from_ne_bytes(i64::from(value).to_ne_bytes()));
}

fn fingerprint_option_u32(hash: &mut u64, value: Option<u32>) {
    match value {
        Some(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_u64(hash, u64::from(value));
        }
        None => fingerprint_u64(hash, 0),
    }
}

fn fingerprint_option_layout_align(hash: &mut u64, value: Option<LayoutAlign>) {
    match value {
        Some(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_layout_align(hash, value);
        }
        None => fingerprint_u64(hash, 0),
    }
}

fn fingerprint_insets(hash: &mut u64, insets: LayoutInsets) {
    fingerprint_u64(hash, u64::from(insets.top));
    fingerprint_u64(hash, u64::from(insets.right));
    fingerprint_u64(hash, u64::from(insets.bottom));
    fingerprint_u64(hash, u64::from(insets.left));
}

fn fingerprint_layout_axis(hash: &mut u64, axis: LayoutAxis) {
    fingerprint_u64(
        hash,
        match axis {
            LayoutAxis::Row => 0,
            LayoutAxis::Column => 1,
        },
    );
}

fn fingerprint_layout_position(hash: &mut u64, position: LayoutPosition) {
    fingerprint_u64(
        hash,
        match position {
            LayoutPosition::Static => 0,
            LayoutPosition::Relative => 1,
            LayoutPosition::Absolute => 2,
        },
    );
}

fn fingerprint_position_insets(hash: &mut u64, insets: LayoutPositionInsets) {
    for inset in [insets.top, insets.right, insets.bottom, insets.left] {
        match inset {
            LayoutInset::Unset => fingerprint_u64(hash, 0),
            LayoutInset::Auto => fingerprint_u64(hash, 1),
            LayoutInset::Fixed(value) => {
                fingerprint_u64(hash, 2);
                fingerprint_u64(hash, u64::from(value));
            }
            LayoutInset::Percent(value) => {
                fingerprint_u64(hash, 3);
                fingerprint_u64(hash, u64::from(value));
            }
        }
    }
}

fn fingerprint_layout_justify(hash: &mut u64, justify: LayoutJustify) {
    fingerprint_u64(
        hash,
        match justify {
            LayoutJustify::Start => 0,
            LayoutJustify::Center => 1,
            LayoutJustify::End => 2,
            LayoutJustify::SpaceBetween => 3,
            LayoutJustify::SpaceAround => 4,
            LayoutJustify::SpaceEvenly => 5,
        },
    );
}

fn fingerprint_layout_align(hash: &mut u64, align: LayoutAlign) {
    fingerprint_u64(
        hash,
        match align {
            LayoutAlign::Start => 0,
            LayoutAlign::Center => 1,
            LayoutAlign::End => 2,
            LayoutAlign::Stretch => 3,
            LayoutAlign::Baseline => 4,
            LayoutAlign::SpaceBetween => 5,
            LayoutAlign::SpaceAround => 6,
            LayoutAlign::SpaceEvenly => 7,
        },
    );
}

fn fingerprint_layout_overflow(hash: &mut u64, overflow: LayoutOverflow) {
    fingerprint_u64(
        hash,
        match overflow {
            LayoutOverflow::Clip => 0,
            LayoutOverflow::Scroll => 1,
            LayoutOverflow::Visible => 2,
            LayoutOverflow::Hidden => 3,
        },
    );
}

fn fingerprint_option_layout_overflow(hash: &mut u64, overflow: Option<LayoutOverflow>) {
    match overflow {
        Some(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_layout_overflow(hash, value);
        }
        None => fingerprint_u64(hash, 0),
    }
}

fn fingerprint_layout_length(hash: &mut u64, length: LayoutLength) {
    match length {
        LayoutLength::Fixed(value) => {
            fingerprint_u64(hash, 0);
            fingerprint_u64(hash, u64::from(value));
        }
        LayoutLength::Percent(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_u64(hash, u64::from(value));
        }
        LayoutLength::Auto => fingerprint_u64(hash, 2),
        LayoutLength::Flex { grow, shrink } => {
            fingerprint_u64(hash, 3);
            fingerprint_u64(hash, u64::from(grow));
            fingerprint_u64(hash, u64::from(shrink));
        }
    }
}

fn clamp(value: Rat, minimum: Option<u32>, maximum: Option<u32>) -> Rat {
    let value = minimum.map_or(value, |minimum| value.maximum(Rat::integer(minimum)));
    maximum.map_or(value, |maximum| value.minimum(Rat::integer(maximum)))
}

fn main_margins(insets: LayoutInsets, axis: LayoutAxis) -> (u32, u32) {
    match axis {
        LayoutAxis::Row => (insets.left, insets.right),
        LayoutAxis::Column => (insets.top, insets.bottom),
    }
}

fn main_margins_oriented(insets: LayoutInsets, axis: LayoutAxis, reverse: bool) -> (u32, u32) {
    let (before, after) = main_margins(insets, axis);
    if reverse { (after, before) } else { (before, after) }
}

fn main_gap(node: &LayoutNode, axis: LayoutAxis) -> u32 {
    match axis {
        LayoutAxis::Row => node.resolved_column_gap(),
        LayoutAxis::Column => node.resolved_row_gap(),
    }
}

fn node_is_wrapped(node: &LayoutNode) -> bool {
    node.wrap || node.flex_wrap
}

fn effective_cross_align(
    parent: &LayoutNode,
    child: &LayoutNode,
    cross_length: LayoutLength,
) -> LayoutAlign {
    if child.overlay && cross_length == LayoutLength::Auto {
        LayoutAlign::Start
    } else {
        child.align_self.unwrap_or(parent.align)
    }
}

fn overflow_axes(node: &LayoutNode) -> (LayoutOverflow, LayoutOverflow) {
    (node.overflow_x.unwrap_or(node.overflow), node.overflow_y.unwrap_or(node.overflow))
}

fn scroll_axes(node: &LayoutNode) -> LayoutScrollAxes {
    let (horizontal, vertical) = overflow_axes(node);
    let legacy_clip = node.overflow == LayoutOverflow::Clip
        && node.overflow_x.is_none()
        && node.overflow_y.is_none();
    LayoutScrollAxes {
        columns: horizontal.contains() || (legacy_clip && horizontal == LayoutOverflow::Clip),
        rows: vertical.contains() || (legacy_clip && vertical == LayoutOverflow::Clip),
    }
}

fn scrollbar_gutters(node: &LayoutNode) -> (u32, u32) {
    let (horizontal, vertical) = overflow_axes(node);
    (
        if vertical.reserves_scrollbar() { node.scrollbar_width } else { 0 },
        if horizontal.reserves_scrollbar() { node.scrollbar_width } else { 0 },
    )
}

fn clip_for_axes(
    inherited: Option<LayoutRect>,
    content: LayoutRect,
    (horizontal, vertical): (LayoutOverflow, LayoutOverflow),
    reserve_gutter: bool,
) -> Option<LayoutRect> {
    let inherited = inherited?;
    let horizontal = if !reserve_gutter && !horizontal.clips() {
        inherited
    } else {
        intersect(
            Some(inherited),
            LayoutRect {
                x: content.x,
                y: inherited.y,
                width: content.width,
                height: inherited.height,
            },
        )?
    };
    if !reserve_gutter && !vertical.clips() {
        Some(horizontal)
    } else {
        intersect(
            Some(horizontal),
            LayoutRect {
                x: horizontal.x,
                y: content.y,
                width: horizontal.width,
                height: content.height,
            },
        )
    }
}

fn cross_gap(node: &LayoutNode, axis: LayoutAxis) -> u32 {
    match axis {
        LayoutAxis::Row => node.resolved_row_gap(),
        LayoutAxis::Column => node.resolved_column_gap(),
    }
}

fn cross_margins(insets: LayoutInsets, axis: LayoutAxis) -> (u32, u32) {
    match axis {
        LayoutAxis::Row => (insets.top, insets.bottom),
        LayoutAxis::Column => (insets.left, insets.right),
    }
}

/// Return a safe first-line baseline for one flex item.
///
/// Direct measurements are authoritative. A non-wrapped container can safely
/// expose the baseline group of its in-flow children; wrapped containers and
/// non-text leaves intentionally return no evidence because this adapter does
/// not retain enough line/font metrics to choose a later-line or mixed-font
/// baseline without an explicit metric. Missing evidence uses the cross-start
/// fallback in placement. A nested row with an effective center/end alignment
/// also withholds its container baseline because its physical offset is not
/// represented by this bounded metric.
fn baseline_metric(node: &LayoutNode) -> Result<Option<Rat>, LayoutError> {
    // ponytail: bounded recursive scans are O(n²); cache per-node metrics if
    // large-tree baseline alignment becomes a measured hot path.
    if let Some(baseline) = node.baseline {
        return Ok(Some(Rat::integer(baseline)));
    }
    if node_is_wrapped(node) || node.children.is_empty() {
        return Ok(None);
    }
    if node.reverse
        || !matches!(node.justify, LayoutJustify::Start)
        || (node.direction == LayoutAxis::Row
            && !matches!(
                node.align,
                LayoutAlign::Start | LayoutAlign::Stretch | LayoutAlign::Baseline
            ))
    {
        return Ok(None);
    }
    if node.direction == LayoutAxis::Row
        && node.children.iter().filter(|child| child.position != LayoutPosition::Absolute).any(
            |child| {
                !matches!(
                    effective_cross_align(node, child, child.height),
                    LayoutAlign::Start | LayoutAlign::Stretch | LayoutAlign::Baseline
                )
            },
        )
    {
        return Ok(None);
    }
    let content_top =
        node.border.top.checked_add(node.padding.top).ok_or_else(LayoutError::overflow)?;
    let mut children =
        node.children.iter().filter(|child| child.position != LayoutPosition::Absolute);
    let baseline = match node.direction {
        LayoutAxis::Column => {
            let Some(child) = children.next() else { return Ok(None) };
            baseline_metric(child)?
                .map(|baseline| baseline.add(Rat::integer(child.margin.top)))
                .transpose()?
        }
        LayoutAxis::Row => {
            let mut maximum = None;
            for child in children {
                let Some(baseline) = baseline_metric(child)? else { continue };
                let baseline = baseline.add(Rat::integer(child.margin.top))?;
                maximum = Some(maximum.map_or(baseline, |current: Rat| current.maximum(baseline)));
            }
            maximum
        }
    };
    baseline.map(|baseline| baseline.add(Rat::integer(content_top))).transpose()
}

fn intersect(left: Option<LayoutRect>, right: LayoutRect) -> Option<LayoutRect> {
    let left = left?;
    let right_edge = i64::from(right.x) + i64::from(right.width);
    let right_bottom = i64::from(right.y) + i64::from(right.height);
    let left_edge = i64::from(left.x) + i64::from(left.width);
    let left_bottom = i64::from(left.y) + i64::from(left.height);
    let x = i64::from(left.x).max(i64::from(right.x));
    let y = i64::from(left.y).max(i64::from(right.y));
    let end_x = left_edge.min(right_edge);
    let end_y = left_bottom.min(right_bottom);
    if end_x <= x || end_y <= y {
        return None;
    }
    Some(LayoutRect {
        x: i32::try_from(x).ok()?,
        y: i32::try_from(y).ok()?,
        width: u32::try_from(end_x - x).ok()?,
        height: u32::try_from(end_y - y).ok()?,
    })
}

fn is_visible(rect: Option<LayoutRect>) -> bool {
    rect.is_some_and(|rect| rect.width > 0 && rect.height > 0)
}

fn track_sum(tracks: &[Track<'_>]) -> Result<Rat, LayoutError> {
    tracks.iter().try_fold(Rat::zero(), |sum, track| sum.add(track.main))
}

fn baseline_target(
    axis: LayoutAxis,
    tracks: &[Track<'_>],
    cross_reverse: bool,
) -> Result<Option<Rat>, LayoutError> {
    if axis != LayoutAxis::Row || cross_reverse {
        return Ok(None);
    }
    tracks.iter().filter(|track| track.align == LayoutAlign::Baseline).try_fold(
        None,
        |maximum, track| {
            let Some(baseline) = track.baseline else { return Ok(maximum) };
            let baseline = baseline.add(Rat::integer(track.cross_before))?;
            Ok(Some(maximum.map_or(baseline, |current: Rat| current.maximum(baseline))))
        },
    )
}

fn gap_total(gap: Rat, item_count: usize) -> Result<Rat, LayoutError> {
    if item_count < 2 {
        return Ok(Rat::zero());
    }
    gap.multiply(Rat::from_i128(
        i128::try_from(item_count - 1).map_err(|_| LayoutError::overflow())?,
        1,
    )?)
}

fn justify_distribution(
    justify: LayoutJustify,
    free: Rat,
    item_count: usize,
) -> Result<(Rat, Rat), LayoutError> {
    if item_count < 2 && matches!(justify, LayoutJustify::SpaceBetween) {
        return Ok((Rat::zero(), Rat::zero()));
    }
    let count =
        Rat::from_i128(i128::try_from(item_count).map_err(|_| LayoutError::overflow())?, 1)?;
    let (leading, between) = match justify {
        LayoutJustify::Center => (free.divide(Rat::integer(2))?, Rat::zero()),
        LayoutJustify::End => (free, Rat::zero()),
        LayoutJustify::SpaceBetween if item_count > 1 => (
            Rat::zero(),
            free.divide(Rat::from_i128(
                i128::try_from(item_count - 1).map_err(|_| LayoutError::overflow())?,
                1,
            )?)?,
        ),
        LayoutJustify::SpaceAround if item_count > 0 => {
            let unit = free.divide(count)?;
            (unit.divide(Rat::integer(2))?, unit)
        }
        LayoutJustify::SpaceEvenly if item_count > 0 => {
            let unit = free.divide(count.add(Rat::integer(1))?)?;
            (unit, unit)
        }
        _ => (Rat::zero(), Rat::zero()),
    };
    Ok((leading, between))
}

fn align_content_distribution(
    align: LayoutAlign,
    free: Rat,
    line_count: usize,
) -> Result<(Rat, Rat, Rat), LayoutError> {
    if line_count == 0 {
        return Ok((Rat::zero(), Rat::zero(), Rat::zero()));
    }
    let count =
        Rat::from_i128(i128::try_from(line_count).map_err(|_| LayoutError::overflow())?, 1)?;
    let result = match align {
        LayoutAlign::Center => (free.divide(Rat::integer(2))?, Rat::zero(), Rat::zero()),
        LayoutAlign::End => (free, Rat::zero(), Rat::zero()),
        LayoutAlign::SpaceBetween if line_count > 1 => (
            Rat::zero(),
            free.divide(Rat::from_i128(
                i128::try_from(line_count - 1).map_err(|_| LayoutError::overflow())?,
                1,
            )?)?,
            Rat::zero(),
        ),
        LayoutAlign::SpaceAround => {
            let unit = free.divide(count)?;
            (unit.divide(Rat::integer(2))?, unit, Rat::zero())
        }
        LayoutAlign::SpaceEvenly => {
            let unit = free.divide(count.add(Rat::integer(1))?)?;
            (unit, unit, Rat::zero())
        }
        LayoutAlign::Stretch => (Rat::zero(), Rat::zero(), free.divide(count)?),
        _ => (Rat::zero(), Rat::zero(), Rat::zero()),
    };
    Ok(result)
}

fn distribute_flex(tracks: &mut [Track<'_>], available: Rat) -> Result<(), LayoutError> {
    let mut active: BTreeSet<usize> = tracks
        .iter()
        .enumerate()
        .filter_map(|(index, track)| {
            (!track.grow.is_zero() || !track.shrink.is_zero()).then_some(index)
        })
        .collect();
    loop {
        let used = track_sum(tracks)?;
        let free = available.subtract(used)?;
        if free.is_zero() || active.is_empty() {
            return Ok(());
        }
        let mut weights = vec![(0_usize, Rat::zero()); tracks.len()];
        let mut total = Rat::zero();
        for index in &active {
            let track = &tracks[*index];
            let weight =
                if free.is_positive() { track.grow } else { track.basis.multiply(track.shrink)? };
            weights[*index] = (*index, weight);
            total = total.add(weight)?;
        }
        if total.is_zero() {
            return Ok(());
        }
        let mut froze = false;
        for (index, weight) in &weights {
            if !active.contains(index) {
                continue;
            }
            let share = free.multiply(*weight)?.divide(total)?;
            let proposed = tracks[*index].main.add(share)?;
            let clamped =
                clamp(proposed, Some(tracks[*index].main_minimum), tracks[*index].main_maximum);
            if clamped != proposed {
                tracks[*index].main = clamped;
                active.remove(index);
                froze = true;
            }
        }
        if !froze {
            for (index, weight) in weights {
                if active.contains(&index) {
                    let share = free.multiply(weight)?.divide(total)?;
                    tracks[index].main = tracks[index].main.add(share)?;
                }
            }
            return Ok(());
        }
    }
}

fn quantize(value: Rat) -> Result<i128, LayoutError> {
    let quotient = value.numerator.div_euclid(value.denominator);
    let remainder = value.numerator.rem_euclid(value.denominator);
    let doubled = remainder.checked_mul(2).ok_or_else(LayoutError::overflow)?;
    let rounded = if doubled < value.denominator {
        quotient
    } else if doubled > value.denominator || quotient % 2 != 0 {
        quotient.checked_add(1).ok_or_else(LayoutError::overflow)?
    } else {
        quotient
    };
    Ok(rounded)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn collision_request(child_width: u32) -> LayoutRequest {
        let mut root = LayoutNode::new(1);
        root.width = LayoutLength::fixed(4);
        root.height = LayoutLength::fixed(1);
        root.direction = LayoutAxis::Row;
        let mut child = LayoutNode::new(2);
        child.width = LayoutLength::fixed(child_width);
        child.height = LayoutLength::fixed(1);
        root.children.push(child);
        LayoutRequest::new(LayoutViewport { columns: 4, rows: 1 }, root)
    }

    #[test]
    fn equal_fingerprint_does_not_authorize_structurally_stale_reuse() {
        let adapter = LayoutAdapter::new();
        let mut cache = LayoutCache::new();
        let initial = collision_request(1);
        adapter
            .solve_incremental(&initial, &mut cache, &[1, 2])
            .expect("initial collision fixture solve");

        let changed = collision_request(2);
        let mut changed_cache = LayoutCache::new();
        adapter
            .solve_incremental(&changed, &mut changed_cache, &[1, 2])
            .expect("changed collision fixture solve");
        let changed_fingerprints =
            changed_cache.snapshot.as_ref().expect("changed snapshot").fingerprints.clone();
        let initial_fingerprint = cache
            .snapshot
            .as_ref()
            .expect("initial snapshot")
            .fingerprints
            .get(&(2, 1))
            .copied()
            .expect("initial child fingerprint");
        assert_ne!(initial_fingerprint, changed_fingerprints[&(2, 1)]);

        let snapshot = cache.snapshot.as_mut().expect("mutable initial snapshot");
        for key in [(1, 1), (2, 1)] {
            snapshot.fingerprints.insert(key, changed_fingerprints[&key]);
        }

        let result = adapter
            .solve_incremental(&changed, &mut cache, &[])
            .expect("collision-safe changed solve");
        assert_eq!(result.placements[1].rect.width, 2);
        assert_eq!(cache.stats().reused_nodes, 0);
    }

    #[test]
    fn absolute_children_leave_flow_and_intrinsic_geometry_untouched() {
        let mut flow = LayoutNode::new(2);
        flow.width = LayoutLength::fixed(3);
        flow.height = LayoutLength::fixed(1);

        let mut absolute = LayoutNode::new(3);
        absolute.position = LayoutPosition::Absolute;
        absolute.width = LayoutLength::fixed(4);
        absolute.height = LayoutLength::fixed(2);
        absolute.inset.left = LayoutInset::fixed(5);
        absolute.inset.top = LayoutInset::fixed(2);

        let mut root = LayoutNode::new(1);
        root.width = LayoutLength::fixed(12);
        root.height = LayoutLength::fixed(6);
        root.children = vec![flow, absolute];

        let result = LayoutAdapter::new()
            .solve(&LayoutRequest::new(LayoutViewport { columns: 12, rows: 6 }, root))
            .expect("absolute layout should solve");
        assert_eq!(result.placements[1].rect, LayoutRect { x: 0, y: 0, width: 3, height: 1 });
        assert_eq!(result.placements[2].rect, LayoutRect { x: 5, y: 2, width: 4, height: 2 });
    }

    #[test]
    fn absolute_insets_use_percentage_basis_and_deterministic_size_precedence() {
        let mut absolute = LayoutNode::new(2);
        absolute.position = LayoutPosition::Absolute;
        absolute.width = LayoutLength::fixed(4);
        absolute.height = LayoutLength::auto();
        absolute.inset.left = LayoutInset::percent(2_500);
        absolute.inset.right = LayoutInset::percent(2_500);
        absolute.inset.top = LayoutInset::percent(5_000);
        absolute.inset.bottom = LayoutInset::fixed(1);
        absolute.min_height = Some(3);
        absolute.max_height = Some(4);

        let mut root = LayoutNode::new(1);
        root.width = LayoutLength::fixed(20);
        root.height = LayoutLength::fixed(10);
        root.children.push(absolute);

        let result = LayoutAdapter::new()
            .solve(&LayoutRequest::new(LayoutViewport { columns: 20, rows: 10 }, root))
            .expect("absolute inset layout should solve");
        assert_eq!(result.placements[1].rect, LayoutRect { x: 5, y: 5, width: 4, height: 4 });
    }

    #[test]
    fn absolute_descendants_use_the_nearest_positioned_content_box() {
        let mut absolute = LayoutNode::new(3);
        absolute.position = LayoutPosition::Absolute;
        absolute.width = LayoutLength::fixed(2);
        absolute.height = LayoutLength::fixed(1);
        absolute.inset.left = LayoutInset::fixed(1);
        absolute.inset.top = LayoutInset::fixed(1);

        let mut positioned = LayoutNode::new(2);
        positioned.position = LayoutPosition::Relative;
        positioned.width = LayoutLength::fixed(8);
        positioned.height = LayoutLength::fixed(5);
        positioned.padding.left = 2;
        positioned.padding.top = 1;
        positioned.children.push(absolute);

        let mut root = LayoutNode::new(1);
        root.width = LayoutLength::fixed(20);
        root.height = LayoutLength::fixed(10);
        root.padding.left = 3;
        root.padding.top = 2;
        root.children.push(positioned);

        let result = LayoutAdapter::new()
            .solve(&LayoutRequest::new(LayoutViewport { columns: 20, rows: 10 }, root))
            .expect("nested absolute layout should solve");
        assert_eq!(result.placements[1].rect, LayoutRect { x: 3, y: 2, width: 8, height: 5 });
        assert_eq!(result.placements[2].rect, LayoutRect { x: 6, y: 4, width: 2, height: 1 });
    }

    #[test]
    fn intrinsic_cache_index_preserves_lru_and_invalidation() {
        let limits = IntrinsicMeasurementLimits::new(2, 8, 8, 8).expect("cache limits");
        let mut cache = IntrinsicMeasurementCache::with_limits(limits).expect("cache");
        let constraints = IntrinsicConstraints { width: Rat::integer(20), height: Rat::integer(2) };
        let nodes = [LayoutNode::new(1), LayoutNode::new(2), LayoutNode::new(3)];
        let keys =
            nodes.map(|node| IntrinsicMeasurementKey::from_node(&node, constraints, node.id));

        for (key, width) in keys.iter().zip(1..=2) {
            cache.insert(key, LayoutSize { width, height: 1 }, 1);
        }
        assert_eq!(cache.get(&keys[0]).expect("first entry").width, 1);
        cache.insert(&keys[2], LayoutSize { width: 3, height: 1 }, 1);

        assert!(cache.get(&keys[0]).is_some());
        assert!(cache.get(&keys[1]).is_none());
        assert!(cache.get(&keys[2]).is_some());

        cache.invalidate_identity(1);
        assert_eq!(cache.stats().entries, 1);
        assert_eq!(cache.stats().weight, 1);
        cache.clear();
        assert_eq!(cache.stats().entries, 0);
        assert_eq!(cache.stats().weight, 0);
    }
}
