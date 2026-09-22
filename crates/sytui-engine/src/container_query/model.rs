use std::collections::BTreeSet;

use crate::{LayoutPlacement, LayoutResult, LayoutSize, MAX_LAYOUT_DIMENSION};

use super::validation::{
    ContainerQueryError, validate_layout, validate_name, validate_placement_fields,
};

/// Maximum query containers retained by one evaluation.
pub const MAX_CONTAINER_QUERY_CONTAINERS: usize = crate::MAX_LAYOUT_NODES;
/// Maximum predicates retained by one evaluation.
pub const MAX_CONTAINER_QUERY_QUERIES: usize = crate::MAX_LAYOUT_NODES;
/// Maximum predicates attached to one query.
pub const MAX_CONTAINER_QUERY_PREDICATES: usize = 16;
/// Maximum layout passes used by stabilization.
pub const MAX_CONTAINER_QUERY_PASSES: usize = 8;
/// Maximum UTF-8 bytes in one container or target name.
pub const MAX_CONTAINER_QUERY_NAME_BYTES: usize = 64;

/// Stable identity for a retained layout node used as a query container.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ContainerIdentity {
    /// Stable retained node identity.
    pub node_id: u64,
    /// Generation paired with the node identity.
    pub generation: u64,
}

impl ContainerIdentity {
    /// Construct an identity.  [`Self::validate`] checks admission-boundary values.
    #[must_use]
    pub const fn new(node_id: u64, generation: u64) -> Self {
        Self { node_id, generation }
    }

    /// Return the retained node identity.
    #[must_use]
    pub const fn id(self) -> u64 {
        self.node_id
    }

    /// Validate the stable identity.
    ///
    /// # Errors
    ///
    /// Returns an error when either the node identity or generation is zero.
    pub fn validate(self) -> Result<(), ContainerQueryError> {
        if self.node_id == 0 {
            return Err(ContainerQueryError::invalid("container node IDs must be non-zero"));
        }
        if self.generation == 0 {
            return Err(ContainerQueryError::invalid(
                "container node generations must be non-zero",
            ));
        }
        Ok(())
    }
}

/// A query-container declaration attached to one retained node.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ContainerQueryContainer {
    /// Stable node identity and generation.
    pub identity: ContainerIdentity,
    /// Optional name used by a named query target.
    pub name: Option<String>,
}

impl ContainerQueryContainer {
    /// Construct an unnamed query container.
    #[must_use]
    pub const fn new(identity: ContainerIdentity) -> Self {
        Self { identity, name: None }
    }

    /// Construct a named query container.
    #[must_use]
    pub fn named(identity: ContainerIdentity, name: impl Into<String>) -> Self {
        Self { identity, name: Some(name.into()) }
    }

    /// Attach or replace the query-container name.
    #[must_use]
    pub fn with_name(mut self, name: impl Into<String>) -> Self {
        self.name = Some(name.into());
        self
    }

    /// Measure this container from a solved layout.
    ///
    /// The measurement intentionally uses the final content rectangle rather
    /// than [`LayoutPlacement::scroll_extent`].
    ///
    /// # Errors
    ///
    /// Returns an error when the container is absent, stale, malformed, or an overlay.
    pub fn measure(
        &self,
        layout: &LayoutResult,
    ) -> Result<ContainerQueryMeasurement, ContainerQueryError> {
        self.validate()?;
        validate_layout(layout)?;
        let placement = layout
            .placements
            .iter()
            .find(|placement| placement.id == self.identity.node_id)
            .ok_or_else(|| {
                ContainerQueryError::missing(format!(
                    "query container {} is absent from the solved layout",
                    self.identity.node_id
                ))
            })?;
        self.measure_placement(placement)
    }

    pub(super) fn validate(&self) -> Result<(), ContainerQueryError> {
        self.identity.validate()?;
        validate_name(self.name.as_deref(), "container name")
    }

    pub(super) fn measure_placement(
        &self,
        placement: &LayoutPlacement,
    ) -> Result<ContainerQueryMeasurement, ContainerQueryError> {
        if placement.is_overlay {
            return Err(ContainerQueryError::invalid("overlays cannot establish query containers"));
        }
        if placement.generation != self.identity.generation {
            return Err(ContainerQueryError::stale(format!(
                "query container {} has generation {}, expected {}",
                self.identity.node_id, placement.generation, self.identity.generation
            )));
        }
        Ok(ContainerQueryMeasurement {
            identity: self.identity,
            name: self.name.clone(),
            inner_size: LayoutSize {
                width: placement.content_rect.width,
                height: placement.content_rect.height,
            },
        })
    }
}

/// A measured query-container inner viewport.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ContainerQueryMeasurement {
    /// Stable container identity.
    pub identity: ContainerIdentity,
    /// Name retained for named-target resolution.
    pub name: Option<String>,
    /// Final inner content viewport in terminal cells.
    pub inner_size: LayoutSize,
}

impl ContainerQueryMeasurement {
    /// Construct a measurement from one solved placement.
    ///
    /// # Errors
    ///
    /// Returns an error when the placement is an overlay or has invalid identity, geometry, or name.
    pub fn from_placement(
        placement: &LayoutPlacement,
        name: Option<String>,
    ) -> Result<Self, ContainerQueryError> {
        if placement.is_overlay {
            return Err(ContainerQueryError::invalid("overlays cannot establish query containers"));
        }
        let identity = ContainerIdentity::new(placement.id, placement.generation);
        identity.validate()?;
        validate_name(name.as_deref(), "container name")?;
        validate_placement_fields(placement)?;
        Ok(Self {
            identity,
            name,
            inner_size: LayoutSize {
                width: placement.content_rect.width,
                height: placement.content_rect.height,
            },
        })
    }

    /// Return the measured inner width.
    #[must_use]
    pub const fn width(&self) -> u32 {
        self.inner_size.width
    }

    /// Return the measured inner height.
    #[must_use]
    pub const fn height(&self) -> u32 {
        self.inner_size.height
    }
}

/// Axis used by a container-size predicate.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum ContainerQueryAxis {
    /// Inner content width.
    #[default]
    Width,
    /// Inner content height.
    Height,
}

/// A typed inclusive container-size predicate.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum ContainerQueryPredicate {
    /// Require width greater than or equal to the value.
    MinWidth(u32),
    /// Require width less than or equal to the value.
    MaxWidth(u32),
    /// Require height greater than or equal to the value.
    MinHeight(u32),
    /// Require height less than or equal to the value.
    MaxHeight(u32),
}

impl ContainerQueryPredicate {
    /// Construct a minimum-width predicate.
    #[must_use]
    pub const fn min_width(value: u32) -> Self {
        Self::MinWidth(value)
    }

    /// Construct a maximum-width predicate.
    #[must_use]
    pub const fn max_width(value: u32) -> Self {
        Self::MaxWidth(value)
    }

    /// Construct a minimum-height predicate.
    #[must_use]
    pub const fn min_height(value: u32) -> Self {
        Self::MinHeight(value)
    }

    /// Construct a maximum-height predicate.
    #[must_use]
    pub const fn max_height(value: u32) -> Self {
        Self::MaxHeight(value)
    }

    /// Return the predicate axis.
    #[must_use]
    pub const fn axis(self) -> ContainerQueryAxis {
        match self {
            Self::MinWidth(_) | Self::MaxWidth(_) => ContainerQueryAxis::Width,
            Self::MinHeight(_) | Self::MaxHeight(_) => ContainerQueryAxis::Height,
        }
    }

    /// Return the inclusive threshold.
    #[must_use]
    pub const fn value(self) -> u32 {
        match self {
            Self::MinWidth(value)
            | Self::MaxWidth(value)
            | Self::MinHeight(value)
            | Self::MaxHeight(value) => value,
        }
    }

    /// Evaluate against one measured inner size.
    #[must_use]
    pub const fn matches(self, size: LayoutSize) -> bool {
        match self {
            Self::MinWidth(value) => size.width >= value,
            Self::MaxWidth(value) => size.width <= value,
            Self::MinHeight(value) => size.height >= value,
            Self::MaxHeight(value) => size.height <= value,
        }
    }

    fn validate(self) -> Result<(), ContainerQueryError> {
        if self.value() > MAX_LAYOUT_DIMENSION {
            return Err(ContainerQueryError::limit(format!(
                "container query threshold {} exceeds maximum {MAX_LAYOUT_DIMENSION}",
                self.value()
            )));
        }
        Ok(())
    }
}

/// Container selected by a query.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum ContainerQueryTarget {
    /// The nearest declared ancestor container.
    Nearest,
    /// The nearest declared ancestor with this name.
    Named(String),
    /// One exact retained container identity.
    Identity(ContainerIdentity),
}

impl ContainerQueryTarget {
    /// Construct a nearest-container target.
    #[must_use]
    pub const fn nearest() -> Self {
        Self::Nearest
    }

    /// Construct a named-container target.
    #[must_use]
    pub fn named(name: impl Into<String>) -> Self {
        Self::Named(name.into())
    }

    /// Construct an identity target.
    #[must_use]
    pub const fn identity(identity: ContainerIdentity) -> Self {
        Self::Identity(identity)
    }
}

/// One query evaluated for a retained node.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ContainerQuery {
    /// Stable query identity.
    pub id: u64,
    /// Node whose style/layout depends on this query.
    pub consumer: ContainerIdentity,
    /// Ancestor container selected by this query.
    pub target: ContainerQueryTarget,
    /// Conjunctive typed predicates.
    pub predicates: Vec<ContainerQueryPredicate>,
}

impl ContainerQuery {
    /// Construct a query with an explicit stable identity.
    #[must_use]
    pub const fn new(
        id: u64,
        consumer: ContainerIdentity,
        target: ContainerQueryTarget,
        predicates: Vec<ContainerQueryPredicate>,
    ) -> Self {
        Self { id, consumer, target, predicates }
    }

    /// Append one predicate while retaining source-order construction ergonomics.
    #[must_use]
    pub fn with_predicate(mut self, predicate: ContainerQueryPredicate) -> Self {
        self.predicates.push(predicate);
        self
    }

    pub(super) fn validate(&self, limits: ContainerQueryLimits) -> Result<(), ContainerQueryError> {
        if self.id == 0 {
            return Err(ContainerQueryError::invalid("container query IDs must be non-zero"));
        }
        self.consumer.validate()?;
        if self.predicates.len() > limits.max_predicates {
            return Err(ContainerQueryError::limit(format!(
                "query {} has {} predicates, maximum is {}",
                self.id,
                self.predicates.len(),
                limits.max_predicates
            )));
        }
        let mut predicates = BTreeSet::new();
        for predicate in &self.predicates {
            predicate.validate()?;
            if !predicates.insert(*predicate) {
                return Err(ContainerQueryError::invalid(format!(
                    "query {} repeats a predicate",
                    self.id
                )));
            }
        }
        match &self.target {
            ContainerQueryTarget::Nearest => {}
            ContainerQueryTarget::Named(name) => validate_name(Some(name), "query target name")?,
            ContainerQueryTarget::Identity(identity) => identity.validate()?,
        }
        Ok(())
    }
}

/// Limits applied before query evaluation or stabilization.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ContainerQueryLimits {
    /// Maximum query containers.
    pub max_containers: usize,
    /// Maximum queries.
    pub max_queries: usize,
    /// Maximum predicates per query.
    pub max_predicates: usize,
    /// Maximum layout passes in one stabilization request.
    pub max_passes: usize,
}

impl ContainerQueryLimits {
    /// Construct and validate query limits.
    ///
    /// # Errors
    ///
    /// Returns an error when any configured bound is zero or exceeds its hard limit.
    pub fn new(
        max_containers: usize,
        max_queries: usize,
        max_predicates: usize,
        max_passes: usize,
    ) -> Result<Self, ContainerQueryError> {
        let limits = Self { max_containers, max_queries, max_predicates, max_passes };
        limits.validate()?;
        Ok(limits)
    }

    /// Validate query limits.
    ///
    /// # Errors
    ///
    /// Returns an error when any configured bound is zero or exceeds its hard limit.
    pub fn validate(self) -> Result<(), ContainerQueryError> {
        if self.max_containers == 0 || self.max_containers > MAX_CONTAINER_QUERY_CONTAINERS {
            return Err(ContainerQueryError::limit(format!(
                "container limit {} is outside 1..={MAX_CONTAINER_QUERY_CONTAINERS}",
                self.max_containers
            )));
        }
        if self.max_queries == 0 || self.max_queries > MAX_CONTAINER_QUERY_QUERIES {
            return Err(ContainerQueryError::limit(format!(
                "query limit {} is outside 1..={MAX_CONTAINER_QUERY_QUERIES}",
                self.max_queries
            )));
        }
        if self.max_predicates == 0 || self.max_predicates > MAX_CONTAINER_QUERY_PREDICATES {
            return Err(ContainerQueryError::limit(format!(
                "predicate limit {} is outside 1..={MAX_CONTAINER_QUERY_PREDICATES}",
                self.max_predicates
            )));
        }
        if self.max_passes == 0 || self.max_passes > MAX_CONTAINER_QUERY_PASSES {
            return Err(ContainerQueryError::limit(format!(
                "pass limit {} is outside 1..={MAX_CONTAINER_QUERY_PASSES}",
                self.max_passes
            )));
        }
        Ok(())
    }
}

impl Default for ContainerQueryLimits {
    fn default() -> Self {
        Self {
            max_containers: MAX_CONTAINER_QUERY_CONTAINERS,
            max_queries: MAX_CONTAINER_QUERY_QUERIES,
            max_predicates: MAX_CONTAINER_QUERY_PREDICATES,
            max_passes: MAX_CONTAINER_QUERY_PASSES,
        }
    }
}

/// Compatibility spelling for a measured query container.
pub type QueryContainerMeasurement = ContainerQueryMeasurement;
