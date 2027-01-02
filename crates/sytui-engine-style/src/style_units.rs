//! Typed, context-dependent style lengths.
//!
//! [`LayoutLength`](crate::LayoutLength) covers intrinsic, cell, percentage and
//! flex values. This module adds the ones the layout wire value cannot carry:
//! logical pixels, viewport and container sizes, and a min/max range.

use std::fmt;

use crate::{
    LayoutLength, LayoutSize, LayoutUnits, LayoutViewport, MAX_LAYOUT_DIMENSION,
    PERCENT_BASIS_POINTS_PER_HUNDRED, PixelDimensions,
};

mod resolution;
pub(crate) use resolution::{FALLBACK_CELL_HEIGHT_PIXELS, FALLBACK_CELL_WIDTH_PIXELS};
use resolution::{
    clamp_resolved, resolve_basis, resolve_cells, resolve_layout_length, resolve_pixel_logical,
    validate_layout_length, validate_size,
};

/// Maximum basis-point percentage accepted by the canonical style contract.
pub const MAX_STYLE_UNIT_PERCENT_BASIS_POINTS: u32 =
    crate::style_ir::MAX_STYLE_PERCENT_BASIS_POINTS;
/// Maximum flex weight accepted by the canonical style contract.
pub const MAX_STYLE_UNIT_FLEX_WEIGHT: u32 = crate::style_ir::MAX_STYLE_FLEX_WEIGHT;
/// Maximum logical-pixel value accepted by one style length.
pub const MAX_STYLE_UNIT_PIXEL_LOGICAL: u32 = MAX_LAYOUT_DIMENSION;
/// Maximum nesting depth for a typed min/max expression.
pub const MAX_STYLE_UNIT_DEPTH: usize = crate::MAX_LAYOUT_DEPTH;

/// Axis used by viewport and container-relative values.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleUnitAxis {
    /// Horizontal or inline-size axis.
    #[default]
    Width,
    /// Vertical or block-size axis.
    Height,
}

impl StyleUnitAxis {
    /// Return the corresponding width or height from a two-dimensional size.
    #[must_use]
    pub const fn select(self, size: LayoutSize) -> u32 {
        match self {
            Self::Width => size.width,
            Self::Height => size.height,
        }
    }
}

/// The size of one cell in fractions of a logical pixel.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CellMetrics {
    width: u32,
    height: u32,
    per_pixel: u32,
}

impl CellMetrics {
    /// The cell assumed where none was measured: 8 by 16 logical pixels.
    pub const FALLBACK: Self = Self {
        width: FALLBACK_CELL_WIDTH_PIXELS,
        height: FALLBACK_CELL_HEIGHT_PIXELS,
        per_pixel: 1,
    };

    /// A cell of whole logical pixels.
    #[must_use]
    pub const fn whole(size: PixelDimensions) -> Self {
        Self { width: size.width(), height: size.height(), per_pixel: 1 }
    }

    /// A cell 16 logical pixels high with the proportions of the measured `device` cell, so a
    /// layout does not shrink where cells hold more device pixels.
    #[must_use]
    pub fn proportioned(device: PixelDimensions) -> Self {
        const PER_PIXEL: u32 = 1024;
        let height = FALLBACK_CELL_HEIGHT_PIXELS * PER_PIXEL;
        let (across, down) = (u64::from(device.width()), u64::from(device.height().max(1)));
        let width = (across * u64::from(height) + down / 2) / down;
        Self {
            width: u32::try_from(width.max(1)).unwrap_or(u32::MAX),
            height,
            per_pixel: PER_PIXEL,
        }
    }

    /// One unit of a layout solved in `units` finer than a cell, which takes the place of the
    /// cell there: both axes have one scale, 16 logical pixels to the height of a cell.
    #[must_use]
    pub const fn unit(units: LayoutUnits) -> Self {
        Self { width: 1, height: 1, per_pixel: units.rows / FALLBACK_CELL_HEIGHT_PIXELS }
    }

    /// The cell's extent along `axis`, in units of [`Self::per_pixel`].
    #[must_use]
    pub const fn along(self, axis: StyleUnitAxis) -> u32 {
        match axis {
            StyleUnitAxis::Width => self.width,
            StyleUnitAxis::Height => self.height,
        }
    }

    /// How many units make one logical pixel.
    #[must_use]
    pub const fn per_pixel(self) -> u32 {
        self.per_pixel
    }
}

/// A compiled style length.
///
/// Variants other than `Layout` depend on context and are resolved only with a
/// [`StyleResolutionContext`].
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleLength {
    /// A canonical layout value such as auto, cells, percent, or flex.
    Layout(LayoutLength),
    /// Logical terminal pixels.  Conversion to cells requires observed cell
    /// pixel metrics; native resolution preserves this value as pixels.
    PixelLogical(u32),
    /// A percentage of the current terminal viewport on one axis.
    Viewport {
        /// Axis whose viewport extent supplies the basis.
        axis: StyleUnitAxis,
        /// Percentage in basis points (`10_000` is 100%).
        basis_points: u32,
    },
    /// A percentage of the nearest measured style container on one axis.
    Container {
        /// Axis whose container extent supplies the basis.
        axis: StyleUnitAxis,
        /// Percentage in basis points (`10_000` is 100%).
        basis_points: u32,
    },
    /// The containing extent clamped to two typed bounds; not a grid or flex
    /// min/max track distribution.
    MinMax {
        /// Inclusive lower bound.
        minimum: Box<Self>,
        /// Inclusive upper bound.
        maximum: Box<Self>,
    },
}

impl StyleLength {
    /// Wrap an existing canonical layout length without changing its meaning.
    #[must_use]
    pub const fn from_layout(length: LayoutLength) -> Self {
        Self::Layout(length)
    }

    /// Construct canonical intrinsic sizing.
    #[must_use]
    pub const fn auto() -> Self {
        Self::Layout(LayoutLength::Auto)
    }

    /// Construct a canonical cell length.
    #[must_use]
    pub const fn cells(value: u32) -> Self {
        Self::Layout(LayoutLength::Fixed(value))
    }

    /// Construct a canonical basis-point percentage.
    #[must_use]
    pub const fn percent(basis_points: u32) -> Self {
        Self::Layout(LayoutLength::Percent(basis_points))
    }

    /// Construct a canonical flex/fraction value.
    #[must_use]
    pub const fn fraction(weight: u32) -> Self {
        Self::Layout(LayoutLength::Flex { grow: weight, shrink: 1 })
    }

    /// Construct a logical-pixel value.
    #[must_use]
    pub const fn pixel_logical(pixels: u32) -> Self {
        Self::PixelLogical(pixels)
    }

    /// Construct a viewport-relative value.
    #[must_use]
    pub const fn viewport(axis: StyleUnitAxis, basis_points: u32) -> Self {
        Self::Viewport { axis, basis_points }
    }

    /// Construct a viewport-width percentage.
    #[must_use]
    pub const fn viewport_width(basis_points: u32) -> Self {
        Self::viewport(StyleUnitAxis::Width, basis_points)
    }

    /// Construct a container-relative value.
    #[must_use]
    pub const fn container(axis: StyleUnitAxis, basis_points: u32) -> Self {
        Self::Container { axis, basis_points }
    }

    /// Construct a container-width percentage.
    #[must_use]
    pub const fn container_width(basis_points: u32) -> Self {
        Self::container(StyleUnitAxis::Width, basis_points)
    }

    /// Construct a container-height percentage.
    #[must_use]
    pub const fn container_height(basis_points: u32) -> Self {
        Self::container(StyleUnitAxis::Height, basis_points)
    }

    /// Construct a bounded min/max value.
    #[must_use]
    pub fn minmax(minimum: Self, maximum: Self) -> Self {
        Self::MinMax { minimum: Box::new(minimum), maximum: Box::new(maximum) }
    }

    /// Construct and validate a bounded min/max value.
    ///
    /// Bound ordering is checked after a context is supplied because bounds
    /// may themselves be viewport, container, or pixel values.
    ///
    /// # Errors
    ///
    /// Returns an error when either bound violates the typed value contract or
    /// the expression is too deeply nested.
    pub fn try_minmax(minimum: Self, maximum: Self) -> Result<Self, StyleUnitError> {
        let value = Self::minmax(minimum, maximum);
        value.validate()?;
        Ok(value)
    }

    /// Construct cells from a signed compile-time value.
    ///
    /// # Errors
    ///
    /// Returns [`StyleUnitErrorKind::InvalidValue`] for negative values.
    pub fn try_cells(value: i64) -> Result<Self, StyleUnitError> {
        let value = u32::try_from(value)
            .map_err(|_| StyleUnitError::invalid("cell length must be non-negative"))?;
        if value > MAX_LAYOUT_DIMENSION {
            return Err(StyleUnitError::limit(format!(
                "cell length {value} exceeds maximum {MAX_LAYOUT_DIMENSION}"
            )));
        }
        Ok(Self::cells(value))
    }

    /// Construct a percentage from a signed compile-time value.
    ///
    /// # Errors
    ///
    /// Returns [`StyleUnitErrorKind::InvalidValue`] for negative values and
    /// [`StyleUnitErrorKind::LimitExceeded`] above the canonical bound.
    pub fn try_percent(value: i64) -> Result<Self, StyleUnitError> {
        let value = u32::try_from(value)
            .map_err(|_| StyleUnitError::invalid("percentage must be non-negative"))?;
        if value > MAX_STYLE_UNIT_PERCENT_BASIS_POINTS {
            return Err(StyleUnitError::limit(format!(
                "percentage {value} exceeds maximum {MAX_STYLE_UNIT_PERCENT_BASIS_POINTS}"
            )));
        }
        Ok(Self::percent(value))
    }

    /// Construct a logical-pixel value from a signed compile-time value.
    ///
    /// # Errors
    ///
    /// Returns an error for negative or oversized values.
    pub fn try_pixel_logical(value: i64) -> Result<Self, StyleUnitError> {
        let value = u32::try_from(value)
            .map_err(|_| StyleUnitError::invalid("logical pixels must be non-negative"))?;
        if value > MAX_STYLE_UNIT_PIXEL_LOGICAL {
            return Err(StyleUnitError::limit(format!(
                "logical pixels {value} exceed maximum {MAX_STYLE_UNIT_PIXEL_LOGICAL}"
            )));
        }
        Ok(Self::pixel_logical(value))
    }

    /// Construct a positive flex/fraction value from a signed compile-time
    /// value.
    ///
    /// # Errors
    ///
    /// Returns an error for zero, negative, or oversized weights.
    pub fn try_fraction(value: i64) -> Result<Self, StyleUnitError> {
        let value = u32::try_from(value)
            .map_err(|_| StyleUnitError::invalid("fraction weight must be positive"))?;
        if value == 0 {
            return Err(StyleUnitError::invalid("fraction weight must be positive"));
        }
        if value > MAX_STYLE_UNIT_FLEX_WEIGHT {
            return Err(StyleUnitError::limit(format!(
                "fraction weight {value} is outside 1..={MAX_STYLE_UNIT_FLEX_WEIGHT}"
            )));
        }
        Ok(Self::fraction(value))
    }

    /// Construct a viewport-relative value from a signed compile-time value.
    ///
    /// # Errors
    ///
    /// Returns an error for negative or oversized percentages.
    pub fn try_viewport(axis: StyleUnitAxis, basis_points: i64) -> Result<Self, StyleUnitError> {
        let basis_points = u32::try_from(basis_points)
            .map_err(|_| StyleUnitError::invalid("viewport percentage must be non-negative"))?;
        if basis_points > MAX_STYLE_UNIT_PERCENT_BASIS_POINTS {
            return Err(StyleUnitError::limit(format!(
                "viewport percentage {basis_points} exceeds maximum {MAX_STYLE_UNIT_PERCENT_BASIS_POINTS}"
            )));
        }
        Ok(Self::viewport(axis, basis_points))
    }

    /// Construct a container-relative value from a signed compile-time value.
    ///
    /// # Errors
    ///
    /// Returns an error for negative or oversized percentages.
    pub fn try_container(axis: StyleUnitAxis, basis_points: i64) -> Result<Self, StyleUnitError> {
        let basis_points = u32::try_from(basis_points)
            .map_err(|_| StyleUnitError::invalid("container percentage must be non-negative"))?;
        if basis_points > MAX_STYLE_UNIT_PERCENT_BASIS_POINTS {
            return Err(StyleUnitError::limit(format!(
                "container percentage {basis_points} exceeds maximum {MAX_STYLE_UNIT_PERCENT_BASIS_POINTS}"
            )));
        }
        Ok(Self::container(axis, basis_points))
    }

    /// Return the canonical layout value, if this is a layout-backed length.
    #[must_use]
    pub const fn layout_length(&self) -> Option<LayoutLength> {
        match self {
            Self::Layout(length) => Some(*length),
            Self::PixelLogical(_)
            | Self::Viewport { .. }
            | Self::Container { .. }
            | Self::MinMax { .. } => None,
        }
    }

    /// Return whether this value depends on runtime context.
    #[must_use]
    pub fn is_context_dependent(&self) -> bool {
        match self {
            Self::Layout(LayoutLength::Auto | LayoutLength::Percent(_))
            | Self::PixelLogical(_)
            | Self::Viewport { .. }
            | Self::Container { .. }
            // The containing extent is the preferred value for a range, even with fixed bounds.
            | Self::MinMax { .. } => true,
            Self::Layout(LayoutLength::Fixed(_) | LayoutLength::Flex { .. }) => false,
        }
    }

    /// Validate this typed value before it enters a resolver or compiler.
    ///
    /// # Errors
    ///
    /// Returns an error for values outside the canonical layout bounds or an
    /// excessively nested min/max expression.
    pub fn validate(&self) -> Result<(), StyleUnitError> {
        self.validate_at_depth(0)
    }

    fn validate_at_depth(&self, depth: usize) -> Result<(), StyleUnitError> {
        if depth > MAX_STYLE_UNIT_DEPTH {
            return Err(StyleUnitError::limit(format!(
                "style unit nesting exceeds maximum {MAX_STYLE_UNIT_DEPTH}"
            )));
        }
        match self {
            Self::Layout(length) => validate_layout_length(*length),
            Self::PixelLogical(value) if *value <= MAX_STYLE_UNIT_PIXEL_LOGICAL => Ok(()),
            Self::PixelLogical(_) => Err(StyleUnitError::limit(format!(
                "logical-pixel value exceeds maximum {MAX_STYLE_UNIT_PIXEL_LOGICAL}"
            ))),
            Self::Viewport { basis_points, .. } | Self::Container { basis_points, .. }
                if *basis_points <= MAX_STYLE_UNIT_PERCENT_BASIS_POINTS =>
            {
                Ok(())
            }
            Self::Viewport { .. } | Self::Container { .. } => Err(StyleUnitError::limit(format!(
                "relative percentage exceeds maximum {MAX_STYLE_UNIT_PERCENT_BASIS_POINTS}"
            ))),
            Self::MinMax { minimum, maximum } => {
                minimum.validate_at_depth(depth + 1)?;
                maximum.validate_at_depth(depth + 1)
            }
        }
    }

    /// Resolve this value for a layout or native-pixel consumer.
    ///
    /// Cell mode emits integer terminal cells; native mode emits integer
    /// logical pixels. Missing runtime observations return
    /// [`ResolvedStyleLength::Unresolved`] instead of guessing a conversion.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid values, invalid context, or checked
    /// arithmetic overflow.
    pub fn resolve(
        &self,
        context: &StyleResolutionContext,
        axis: StyleUnitAxis,
        target: StyleResolutionTarget,
    ) -> Result<ResolvedStyleLength, StyleUnitError> {
        self.validate()?;
        context.validate()?;
        self.resolve_at_depth(context, axis, target, 0)
    }

    /// Resolve directly to terminal cells.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid values, invalid context, or checked
    /// arithmetic overflow.
    pub fn resolve_cells(
        &self,
        context: &StyleResolutionContext,
        axis: StyleUnitAxis,
    ) -> Result<ResolvedStyleLength, StyleUnitError> {
        self.resolve(context, axis, StyleResolutionTarget::Cell)
    }

    /// Resolve and clamp this value using optional typed min/max bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when a value or bound is invalid, the context is
    /// malformed, bounds are reversed, or checked arithmetic overflows.
    pub fn resolve_bounded(
        &self,
        context: &StyleResolutionContext,
        axis: StyleUnitAxis,
        target: StyleResolutionTarget,
        minimum: Option<&Self>,
        maximum: Option<&Self>,
    ) -> Result<ResolvedStyleLength, StyleUnitError> {
        self.validate()?;
        context.validate()?;
        if let Some(minimum) = minimum {
            minimum.validate()?;
        }
        if let Some(maximum) = maximum {
            maximum.validate()?;
        }
        let value = self.resolve_at_depth(context, axis, target, 0);
        clamp_resolved(
            value,
            minimum.map(|bound| bound.resolve_at_depth(context, axis, target, 0)),
            maximum.map(|bound| bound.resolve_at_depth(context, axis, target, 0)),
        )
    }

    fn resolve_at_depth(
        &self,
        context: &StyleResolutionContext,
        axis: StyleUnitAxis,
        target: StyleResolutionTarget,
        depth: usize,
    ) -> Result<ResolvedStyleLength, StyleUnitError> {
        if depth > MAX_STYLE_UNIT_DEPTH {
            return Ok(ResolvedStyleLength::Unresolved(StyleUnresolved::NestingLimit));
        }
        match self {
            Self::Layout(length) => resolve_layout_length(*length, context, axis, target),
            Self::PixelLogical(value) => resolve_pixel_logical(*value, context, axis, target),
            Self::Viewport { axis: unit_axis, basis_points } => {
                resolve_basis(*unit_axis, *basis_points, context.viewport_size(), context, target)
            }
            Self::Container { axis: unit_axis, basis_points } => {
                let Some(container) = context.container else {
                    return Ok(ResolvedStyleLength::Unresolved(StyleUnresolved::MissingContainer));
                };
                resolve_basis(*unit_axis, *basis_points, container, context, target)
            }
            Self::MinMax { minimum, maximum } => {
                let minimum = minimum.resolve_at_depth(context, axis, target, depth + 1)?;
                let maximum = maximum.resolve_at_depth(context, axis, target, depth + 1)?;
                let preferred =
                    resolve_cells(axis.select(context.containing), context, axis, target)?;
                clamp_resolved(Ok(preferred), Some(Ok(minimum)), Some(Ok(maximum)))
            }
        }
    }
}

impl From<LayoutLength> for StyleLength {
    fn from(length: LayoutLength) -> Self {
        Self::from_layout(length)
    }
}

/// How padding, margin and gap round a part of a cell (`--density`). Sizes and borders always
/// round as [`Self::Up`].
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum SpacingRounding {
    /// Nearest cell, and any non-zero length keeps at least one.
    #[default]
    Up,
    /// Nearest cell, so less than half a cell is none.
    Nearest,
    /// Whole cells only.
    Floor,
}

impl SpacingRounding {
    /// The scope variable that selects the rounding: `floor`, `nearest` or `up`.
    pub const VARIABLE: &str = "--density";

    /// The mode `value` names; anything else keeps the default.
    #[must_use]
    pub fn parse(value: &str) -> Self {
        match value.trim() {
            "floor" => Self::Floor,
            "nearest" => Self::Nearest,
            _ => Self::Up,
        }
    }
}

/// Runtime inputs needed to resolve context-bearing style lengths.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleResolutionContext {
    /// Containing content size in [`Self::units`].
    pub containing: LayoutSize,
    /// Current terminal viewport in [`Self::units`].
    pub viewport: LayoutViewport,
    /// Nearest measured style container, when one exists.
    pub container: Option<LayoutSize>,
    /// Measured intrinsic size for the current node, when available.
    pub intrinsic: Option<LayoutSize>,
    /// The measured size of one terminal cell, or of one unit when those are finer.
    pub pixel_metrics: Option<CellMetrics>,
    /// What the sizes here and the resolved lengths are counted in.
    pub units: LayoutUnits,
    /// The density of the node's theme scope.
    pub spacing: SpacingRounding,
}

impl StyleResolutionContext {
    /// Construct a root context whose containing size is the viewport.
    #[must_use]
    pub const fn new(viewport: LayoutViewport) -> Self {
        Self {
            containing: LayoutSize { width: viewport.columns, height: viewport.rows },
            viewport,
            container: None,
            intrinsic: None,
            pixel_metrics: None,
            units: LayoutUnits::CELL,
            spacing: SpacingRounding::Up,
        }
    }

    /// Construct a context with an explicit containing size.
    #[must_use]
    pub const fn with_sizes(containing: LayoutSize, viewport: LayoutViewport) -> Self {
        Self { containing, ..Self::new(viewport) }
    }

    /// Replace the containing content size for a nested node.
    #[must_use]
    pub const fn with_containing(self, containing: LayoutSize) -> Self {
        Self { containing, ..self }
    }

    /// Attach the nearest measured container size.
    #[must_use]
    pub const fn with_container(self, container: LayoutSize) -> Self {
        Self { container: Some(container), ..self }
    }

    /// Attach measured intrinsic content size.
    #[must_use]
    pub const fn with_intrinsic(self, intrinsic: LayoutSize) -> Self {
        Self { intrinsic: Some(intrinsic), ..self }
    }

    /// Attach a cell of whole logical pixels.
    #[must_use]
    pub const fn with_pixel_metrics(self, pixel_metrics: PixelDimensions) -> Self {
        self.with_cell_metrics(CellMetrics::whole(pixel_metrics))
    }

    /// Attach the measured size of a cell.
    #[must_use]
    pub const fn with_cell_metrics(self, cell: CellMetrics) -> Self {
        Self { pixel_metrics: Some(cell), ..self }
    }

    /// The measured size of a cell, or the one assumed.
    #[must_use]
    pub fn cell_metrics(&self) -> CellMetrics {
        self.pixel_metrics.unwrap_or(CellMetrics::FALLBACK)
    }

    /// Return the viewport as a two-dimensional layout size.
    #[must_use]
    pub const fn viewport_size(self) -> LayoutSize {
        LayoutSize { width: self.viewport.columns, height: self.viewport.rows }
    }

    /// Validate context dimensions before resolution.
    ///
    /// # Errors
    ///
    /// Returns an error when the viewport is empty or any cell-sized input is
    /// outside the canonical layout bound.
    pub fn validate(self) -> Result<(), StyleUnitError> {
        if self.viewport.columns == 0 || self.viewport.rows == 0 {
            return Err(StyleUnitError::context("style resolution viewport must be non-empty"));
        }
        validate_size(self.containing, "containing size")?;
        validate_size(self.viewport_size(), "viewport size")?;
        if let Some(container) = self.container {
            validate_size(container, "container size")?;
        }
        if let Some(intrinsic) = self.intrinsic {
            validate_size(intrinsic, "intrinsic size")?;
        }
        Ok(())
    }
}

impl Default for StyleResolutionContext {
    fn default() -> Self {
        Self::new(LayoutViewport { columns: 1, rows: 1 })
    }
}

/// Output target for a length resolution.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleResolutionTarget {
    /// Snap to integer terminal cells.
    #[default]
    Cell,
    /// Preserve or derive integer logical native pixels.
    Native,
}

/// A resolved style length or an explicit missing-runtime-input result.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum ResolvedStyleLength {
    /// Integer terminal-cell output.
    Cells(u32),
    /// Integer native logical-pixel output.
    Pixels(u32),
    /// A valid typed value whose runtime basis is not currently available.
    Unresolved(StyleUnresolved),
}

impl ResolvedStyleLength {
    /// Return the cell result, if this resolution targeted cells.
    #[must_use]
    pub const fn cells(self) -> Option<u32> {
        match self {
            Self::Cells(value) => Some(value),
            Self::Pixels(_) | Self::Unresolved(_) => None,
        }
    }

    /// Return the native-pixel result, if this resolution targeted pixels.
    #[must_use]
    pub const fn pixels(self) -> Option<u32> {
        match self {
            Self::Pixels(value) => Some(value),
            Self::Cells(_) | Self::Unresolved(_) => None,
        }
    }

    /// Return the unresolved reason, if runtime input is missing.
    #[must_use]
    pub const fn unresolved(self) -> Option<StyleUnresolved> {
        match self {
            Self::Unresolved(reason) => Some(reason),
            Self::Cells(_) | Self::Pixels(_) => None,
        }
    }
}

/// Why a typed style length could not yet be resolved.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleUnresolved {
    /// An automatic value has no measured intrinsic size.
    MissingIntrinsic,
    /// A cell/pixel conversion has no observed cell metric.
    MissingPixelMetrics,
    /// A container-relative value has no measured container.
    MissingContainer,
    /// Flex distribution belongs to the layout algorithm, not scalar unit resolution.
    Flexible,
    /// A min/max expression exceeded the typed nesting bound.
    NestingLimit,
}

/// Classification for typed-unit admission and resolution errors.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum StyleUnitErrorKind {
    /// The value or context violates the typed contract.
    InvalidValue,
    /// The value exceeds an explicit bound.
    LimitExceeded,
    /// Checked integer arithmetic could not represent an intermediate.
    ArithmeticOverflow,
    /// Runtime resolution context is malformed.
    InvalidContext,
    /// A compiler attempted to admit a unit outside the closed vocabulary.
    UnsupportedUnit,
}

/// Error returned by typed style-unit validation and resolution.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleUnitError {
    kind: StyleUnitErrorKind,
    message: String,
}

impl StyleUnitError {
    fn invalid(message: impl Into<String>) -> Self {
        Self { kind: StyleUnitErrorKind::InvalidValue, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self { kind: StyleUnitErrorKind::LimitExceeded, message: message.into() }
    }

    fn overflow(message: impl Into<String>) -> Self {
        Self { kind: StyleUnitErrorKind::ArithmeticOverflow, message: message.into() }
    }

    fn context(message: impl Into<String>) -> Self {
        Self { kind: StyleUnitErrorKind::InvalidContext, message: message.into() }
    }

    /// Construct an explicit unsupported-unit error for a compile boundary.
    pub fn unsupported(unit: impl Into<String>) -> Self {
        Self {
            kind: StyleUnitErrorKind::UnsupportedUnit,
            message: format!("unsupported style unit {:?}", unit.into()),
        }
    }

    /// Return the stable error classification.
    #[must_use]
    pub const fn kind(&self) -> StyleUnitErrorKind {
        self.kind
    }

    /// Return the actionable error text.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for StyleUnitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for StyleUnitError {}
