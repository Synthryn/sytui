//! Layout limits and the typed errors the solver reports.

use super::model::{
    MAX_LAYOUT_DEPTH, MAX_LAYOUT_DIMENSION, MAX_LAYOUT_NODE_CAPACITY, MAX_LAYOUT_NODES,
};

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
#[non_exhaustive]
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
    pub(crate) fn invalid(message: impl Into<String>) -> Self {
        Self { kind: LayoutErrorKind::InvalidInput, message: message.into() }
    }

    /// Create an invalid-input error from an owned or borrowed message.
    pub fn invalid_owned(message: impl Into<String>) -> Self {
        Self { kind: LayoutErrorKind::InvalidInput, message: message.into() }
    }

    pub(crate) fn limit(label: &str, actual: usize, maximum: usize) -> Self {
        Self {
            kind: LayoutErrorKind::LimitExceeded,
            message: format!("{label} {actual} exceeds maximum {maximum}"),
        }
    }

    pub(crate) fn overflow() -> Self {
        Self {
            kind: LayoutErrorKind::ArithmeticOverflow,
            message: String::from("layout arithmetic exceeded the checked rational bound"),
        }
    }

    /// Create an error of a given kind from a message.
    pub fn mapped(kind: LayoutErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    /// Returns the failure classification.
    #[must_use]
    pub const fn kind(&self) -> LayoutErrorKind {
        self.kind
    }

    /// Returns the actionable failure text.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl std::fmt::Display for LayoutError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for LayoutError {}

/// Maximum number of retained intrinsic results admitted by one cache: a full
/// tree measured under a few distinct constraints must stay resident, or every
/// solve evicts the entries the next solve needs.
pub const MAX_INTRINSIC_ENTRIES: usize = MAX_LAYOUT_NODES.saturating_mul(4);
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
