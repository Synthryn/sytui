//! Exact, bounded layout adapter used by the retained engine.
//!
//! The foundational dependency review rejected a general-purpose layout
//! runtime for this boundary. Such runtimes commonly use floating-point
//! values, allocate according to an implicit global tree, and expose their
//! own node handles. Those properties do not satisfy SyTUI's injected limits,
//! deterministic cell rounding, or generation-independent public API.
//!
//! This module is the deliberately small owned adapter selected in its place.
//! It keeps the input and output model SyTUI-native, performs the contract
//! spike with checked rational arithmetic, and leaves retained-style mapping
//! to the next layout task.

use std::collections::BTreeSet;

use sytui_protocol::{MAX_NESTING_DEPTH, MAX_RECORDS};

/// Maximum number of nodes admitted by the default layout adapter.
pub const MAX_LAYOUT_NODES: usize = MAX_RECORDS as usize;
/// Maximum nesting depth admitted by the default layout adapter.
pub const MAX_LAYOUT_DEPTH: usize = MAX_NESTING_DEPTH as usize;
/// Maximum viewport or intrinsic dimension admitted by the default adapter.
pub const MAX_LAYOUT_DIMENSION: u32 = 32_768;
const MAX_PERCENT_BASIS_POINTS: u32 = 100_000;
const MAX_FLEX_WEIGHT: u32 = 1_000_000;
const MAX_RATIONAL_COMPONENT: i128 = 1_000_000_000_000_000_000;

/// Direction in which a container lays out its children.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum LayoutAxis {
    /// Place children from left to right.
    Row,
    /// Place children from top to bottom.
    #[default]
    Column,
}

/// Main-axis distribution for a layout container.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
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
}

/// Cross-axis alignment for a layout container.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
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
}

/// Overflow policy for a layout node's content box.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum LayoutOverflow {
    /// Clip content to the node's content box.
    Clip,
    /// Allow the compositor to expose a scrollable content region.
    Scroll,
    /// Keep content outside the node's box visible.
    #[default]
    Visible,
}

/// A bounded length accepted by the layout adapter.
///
/// Percent values are expressed in basis points (`100_000` is 100%). This
/// avoids parsing or evaluating floating-point values at the native boundary.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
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
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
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
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct LayoutSize {
    /// Intrinsic width in cells.
    pub width: u32,
    /// Intrinsic height in cells.
    pub height: u32,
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
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LayoutNode {
    /// Stable SyTUI-local node identity.
    pub id: u64,
    /// Child flow direction.
    pub direction: LayoutAxis,
    /// Lay out children from the trailing edge when set.
    pub reverse: bool,
    /// Requested width.
    pub width: LayoutLength,
    /// Requested height.
    pub height: LayoutLength,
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
    /// Main-axis distribution.
    pub justify: LayoutJustify,
    /// Cross-axis alignment.
    pub align: LayoutAlign,
    /// Content overflow policy.
    pub overflow: LayoutOverflow,
    /// Optional measured intrinsic size.
    pub intrinsic: Option<LayoutSize>,
    /// Children in retained source order.
    pub children: Vec<LayoutNode>,
}

impl LayoutNode {
    /// Create a node with safe, intrinsic defaults.
    pub fn new(id: u64) -> Self {
        Self {
            id,
            direction: LayoutAxis::default(),
            reverse: false,
            width: LayoutLength::default(),
            height: LayoutLength::default(),
            min_width: None,
            max_width: None,
            min_height: None,
            max_height: None,
            margin: LayoutInsets::default(),
            padding: LayoutInsets::default(),
            border: LayoutInsets::default(),
            gap: 0,
            justify: LayoutJustify::default(),
            align: LayoutAlign::default(),
            overflow: LayoutOverflow::default(),
            intrinsic: None,
            children: Vec::new(),
        }
    }
}

/// A request passed to [`LayoutAdapter::solve`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LayoutRequest {
    /// Available viewport.
    pub viewport: LayoutViewport,
    /// Root of the layout tree.
    pub root: LayoutNode,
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
    /// Border-box rectangle.
    pub rect: LayoutRect,
    /// Content-box rectangle after padding and border.
    pub content_rect: LayoutRect,
    /// Stable traversal order in the result.
    pub source_order: usize,
}

/// Result of one deterministic layout solve.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LayoutResult {
    /// The admitted viewport.
    pub viewport: LayoutViewport,
    /// Placements in preorder/source order.
    pub placements: Vec<LayoutPlacement>,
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
    pub fn validate(self) -> Result<(), LayoutError> {
        if self.max_nodes == 0 {
            return Err(LayoutError::invalid("layout node limit must be non-zero"));
        }
        if self.max_nodes > MAX_LAYOUT_NODES {
            return Err(LayoutError::limit("layout node limit", self.max_nodes, MAX_LAYOUT_NODES));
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

/// The owned exact layout seam selected for the native engine.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct LayoutAdapter {
    limits: LayoutLimits,
}

impl LayoutAdapter {
    /// Construct an adapter with the default protocol-aligned bounds.
    pub const fn new() -> Self {
        Self {
            limits: LayoutLimits {
                max_nodes: MAX_LAYOUT_NODES,
                max_depth: MAX_LAYOUT_DEPTH,
                max_dimension: MAX_LAYOUT_DIMENSION,
            },
        }
    }

    /// Construct an adapter with injected bounds.
    pub const fn with_limits(limits: LayoutLimits) -> Self {
        Self { limits }
    }

    /// Return the budgets used for the next solve.
    pub const fn limits(self) -> LayoutLimits {
        self.limits
    }

    /// Validate and solve one bounded request.
    pub fn solve(self, request: &LayoutRequest) -> Result<LayoutResult, LayoutError> {
        self.limits.validate()?;
        let mut context = SolveContext::new(self.limits, request.viewport)?;
        context.validate_node(&request.root, 0)?;
        let intrinsic = SolveContext::intrinsic_size(&request.root)?;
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
        context.place_node(&request.root, Rat::zero(), Rat::zero(), width, height)?;
        Ok(LayoutResult { viewport: request.viewport, placements: context.placements })
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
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
        if numerator.abs() > MAX_RATIONAL_COMPONENT || denominator > MAX_RATIONAL_COMPONENT {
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
        self.add(Self { numerator: -other.numerator, denominator: other.denominator })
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
        let left = self.numerator * other.denominator;
        let right = other.numerator * self.denominator;
        left.cmp(&right)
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

struct SolveContext {
    limits: LayoutLimits,
    seen: BTreeSet<u64>,
    node_count: usize,
    placements: Vec<LayoutPlacement>,
}

impl SolveContext {
    fn new(limits: LayoutLimits, viewport: LayoutViewport) -> Result<Self, LayoutError> {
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
        Ok(Self { limits, seen: BTreeSet::new(), node_count: 0, placements: Vec::new() })
    }

    fn validate_node(&mut self, node: &LayoutNode, depth: usize) -> Result<(), LayoutError> {
        if depth >= self.limits.max_depth {
            return Err(LayoutError::limit("layout depth", depth + 1, self.limits.max_depth));
        }
        if node.id == 0 {
            return Err(LayoutError::invalid("layout node IDs must be non-zero"));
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
        self.validate_length(node.width)?;
        self.validate_length(node.height)?;
        self.validate_bounds(node.min_width, node.max_width, "width")?;
        self.validate_bounds(node.min_height, node.max_height, "height")?;
        self.validate_insets(node.margin)?;
        self.validate_insets(node.padding)?;
        self.validate_insets(node.border)?;
        self.validate_dimension(node.gap, "layout gap")?;
        if let Some(intrinsic) = node.intrinsic {
            self.validate_dimension(intrinsic.width, "intrinsic width")?;
            self.validate_dimension(intrinsic.height, "intrinsic height")?;
        }
        for child in &node.children {
            self.validate_node(child, depth + 1)?;
        }
        Ok(())
    }

    fn validate_length(&self, length: LayoutLength) -> Result<(), LayoutError> {
        match length {
            LayoutLength::Fixed(value) => self.validate_dimension(value, "fixed layout length"),
            LayoutLength::Percent(value) if value <= MAX_PERCENT_BASIS_POINTS => Ok(()),
            LayoutLength::Percent(_) => Err(LayoutError::invalid("layout percentage exceeds 100%")),
            LayoutLength::Auto => Ok(()),
            LayoutLength::Flex { grow, shrink }
                if grow <= MAX_FLEX_WEIGHT && shrink <= MAX_FLEX_WEIGHT =>
            {
                Ok(())
            }
            LayoutLength::Flex { .. } => Err(LayoutError::invalid("flex weight exceeds the bound")),
        }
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

    fn intrinsic_size(node: &LayoutNode) -> Result<SizeRat, LayoutError> {
        let measured = if let Some(intrinsic) = node.intrinsic {
            SizeRat { width: Rat::integer(intrinsic.width), height: Rat::integer(intrinsic.height) }
        } else if node.children.is_empty() {
            SizeRat { width: Rat::zero(), height: Rat::zero() }
        } else {
            let mut width = Rat::zero();
            let mut height = Rat::zero();
            for (index, child) in node.children.iter().enumerate() {
                let child_size = Self::intrinsic_size(child)?;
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
                        height = height.maximum(child_height);
                    }
                    LayoutAxis::Column => {
                        width = width.maximum(child_width);
                        height = height.add(child_height)?;
                    }
                }
                if index > 0 {
                    match node.direction {
                        LayoutAxis::Row => width = width.add(Rat::integer(node.gap))?,
                        LayoutAxis::Column => height = height.add(Rat::integer(node.gap))?,
                    }
                }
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
        Ok(SizeRat {
            width: measured.width.add(Rat::integer(horizontal))?,
            height: measured.height.add(Rat::integer(vertical))?,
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
                    i128::from(MAX_PERCENT_BASIS_POINTS),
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

    fn place_node(
        &mut self,
        node: &LayoutNode,
        x: Rat,
        y: Rat,
        width: Rat,
        height: Rat,
    ) -> Result<(), LayoutError> {
        let rect = Self::quantize_rect(x, y, width, height)?;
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
        let content_width = width.subtract(Rat::integer(horizontal))?;
        let content_height = height.subtract(Rat::integer(vertical))?;
        let content_width = if content_width.is_negative() { Rat::zero() } else { content_width };
        let content_height =
            if content_height.is_negative() { Rat::zero() } else { content_height };
        let content_rect =
            Self::quantize_rect(content_x, content_y, content_width, content_height)?;
        let source_order = self.placements.len();
        self.placements.push(LayoutPlacement { id: node.id, rect, content_rect, source_order });
        self.place_children(node, content_x, content_y, content_width, content_height)
    }

    fn place_children(
        &mut self,
        node: &LayoutNode,
        origin_x: Rat,
        origin_y: Rat,
        available_width: Rat,
        available_height: Rat,
    ) -> Result<(), LayoutError> {
        if node.children.is_empty() {
            return Ok(());
        }
        let main_available = match node.direction {
            LayoutAxis::Row => available_width,
            LayoutAxis::Column => available_height,
        };
        let cross_available = match node.direction {
            LayoutAxis::Row => available_height,
            LayoutAxis::Column => available_width,
        };
        let mut tracks = Self::build_tracks(node, main_available, cross_available)?;
        let gap = Rat::integer(node.gap);
        let margins = tracks.iter().try_fold(Rat::zero(), |sum, track| {
            let (before, after) = main_margins(track.child.margin, node.direction);
            sum.add(Rat::integer(before))?.add(Rat::integer(after))
        })?;
        let gaps = if tracks.len() > 1 {
            gap.multiply(Rat::integer(
                u32::try_from(tracks.len() - 1).map_err(|_| LayoutError::overflow())?,
            ))?
        } else {
            Rat::zero()
        };
        distribute_flex(&mut tracks, main_available.subtract(margins)?.subtract(gaps)?)?;
        let used = track_sum(&tracks)?.add(margins)?.add(gaps)?;
        let free = main_available.subtract(used)?;
        let between = if node.justify == LayoutJustify::SpaceBetween
            && tracks.len() > 1
            && free.is_positive()
        {
            free.divide(Rat::integer(
                u32::try_from(tracks.len() - 1).map_err(|_| LayoutError::overflow())?,
            ))?
        } else {
            Rat::zero()
        };
        let mut leading = match node.justify {
            LayoutJustify::Center => free.divide(Rat::integer(2))?,
            LayoutJustify::End => free,
            _ => Rat::zero(),
        };
        let child_count = tracks.len();
        for (index, track) in tracks.into_iter().enumerate() {
            leading = self.place_track(
                ChildPlacement {
                    node,
                    origin_x,
                    origin_y,
                    cross_available,
                    cursor: leading,
                    gap,
                    between,
                    has_next: index + 1 < child_count,
                },
                &track,
            )?;
        }
        Ok(())
    }

    fn build_tracks(
        node: &LayoutNode,
        main_available: Rat,
        cross_available: Rat,
    ) -> Result<Vec<Track<'_>>, LayoutError> {
        let mut tracks = Vec::with_capacity(node.children.len());
        for child in &node.children {
            let intrinsic = Self::intrinsic_size(child)?;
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
            let resolved = Self::resolve_length(main_length, main_available, main_intrinsic)?;
            tracks.push(Track {
                child,
                main: clamp(resolved.size, minimum, maximum),
                cross: Self::resolve_cross(
                    child,
                    cross_length,
                    cross_available,
                    cross_intrinsic,
                    node.align,
                    node.direction,
                )?,
                grow: resolved.grow,
                shrink: resolved.shrink,
                main_minimum: minimum,
                main_maximum: maximum,
            });
        }
        Ok(tracks)
    }

    fn place_track(
        &mut self,
        placement: ChildPlacement<'_>,
        track: &Track<'_>,
    ) -> Result<Rat, LayoutError> {
        let ChildPlacement {
            node,
            origin_x,
            origin_y,
            cross_available,
            mut cursor,
            gap,
            between,
            has_next,
        } = placement;
        let (main_before, main_after) = main_margins(track.child.margin, node.direction);
        let (cross_before, _) = cross_margins(track.child.margin, node.direction);
        cursor = cursor.add(Rat::integer(main_before))?;
        let cross_free = cross_available.subtract(track.cross)?;
        let cross_offset = match node.align {
            LayoutAlign::Center => cross_free.divide(Rat::integer(2))?,
            LayoutAlign::End => cross_free,
            _ => Rat::zero(),
        };
        let cross_position = cross_offset.add(Rat::integer(cross_before))?;
        let (child_x, child_y, child_width, child_height) = match node.direction {
            LayoutAxis::Row => {
                (origin_x.add(cursor)?, origin_y.add(cross_position)?, track.main, track.cross)
            }
            LayoutAxis::Column => {
                (origin_x.add(cross_position)?, origin_y.add(cursor)?, track.cross, track.main)
            }
        };
        self.place_node(track.child, child_x, child_y, child_width, child_height)?;
        cursor = cursor.add(track.main)?.add(Rat::integer(main_after))?;
        if has_next {
            cursor = cursor.add(gap)?.add(between)?;
        }
        Ok(cursor)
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
            let (before, after) = cross_margins(child.margin, axis);
            available.subtract(Rat::integer(before))?.subtract(Rat::integer(after))?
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
        if x.is_negative() || y.is_negative() || width.is_negative() || height.is_negative() {
            return Err(LayoutError::invalid(
                "layout coordinates and dimensions must be non-negative",
            ));
        }
        let x_start = quantize(x)?;
        let y_start = quantize(y)?;
        let x_end = quantize(x.add(width)?)?;
        let y_end = quantize(y.add(height)?)?;
        let width = x_end.checked_sub(x_start).ok_or_else(LayoutError::overflow)?;
        let height = y_end.checked_sub(y_start).ok_or_else(LayoutError::overflow)?;
        Ok(LayoutRect {
            x: i32::try_from(x_start).map_err(|_| LayoutError::overflow())?,
            y: i32::try_from(y_start).map_err(|_| LayoutError::overflow())?,
            width,
            height,
        })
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

#[derive(Clone, Copy)]
struct Track<'a> {
    child: &'a LayoutNode,
    main: Rat,
    cross: Rat,
    grow: Rat,
    shrink: Rat,
    main_minimum: Option<u32>,
    main_maximum: Option<u32>,
}

#[derive(Clone, Copy)]
struct ChildPlacement<'a> {
    node: &'a LayoutNode,
    origin_x: Rat,
    origin_y: Rat,
    cross_available: Rat,
    cursor: Rat,
    gap: Rat,
    between: Rat,
    has_next: bool,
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

fn cross_margins(insets: LayoutInsets, axis: LayoutAxis) -> (u32, u32) {
    match axis {
        LayoutAxis::Row => (insets.top, insets.bottom),
        LayoutAxis::Column => (insets.left, insets.right),
    }
}

fn track_sum(tracks: &[Track<'_>]) -> Result<Rat, LayoutError> {
    tracks.iter().try_fold(Rat::zero(), |sum, track| sum.add(track.main))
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
                if free.is_positive() { track.grow } else { track.main.multiply(track.shrink)? };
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
            let clamped = clamp(proposed, tracks[*index].main_minimum, tracks[*index].main_maximum);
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

fn quantize(value: Rat) -> Result<u32, LayoutError> {
    if value.is_negative() {
        return Err(LayoutError::invalid(
            "layout quantization cannot represent a negative coordinate",
        ));
    }
    let quotient = value.numerator / value.denominator;
    let remainder = value.numerator % value.denominator;
    let doubled = remainder.checked_mul(2).ok_or_else(LayoutError::overflow)?;
    let rounded = if doubled < value.denominator {
        quotient
    } else if doubled > value.denominator || quotient % 2 != 0 {
        quotient.checked_add(1).ok_or_else(LayoutError::overflow)?
    } else {
        quotient
    };
    u32::try_from(rounded).map_err(|_| LayoutError::overflow())
}
