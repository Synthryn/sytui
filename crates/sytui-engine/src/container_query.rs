//! Bounded, layout-owned container-query evaluation.
//!
//! Container queries consume solved cell geometry.  They do not parse style
//! text or run a second layout engine: the only size exposed to a query is the
//! final inner content viewport reported by [`LayoutPlacement::content_rect`].

mod evaluation;
mod model;
mod parsing;
#[cfg(test)]
mod tests;
mod validation;

pub use evaluation::{
    ContainerQueryDependency, ContainerQueryDependencyKind, ContainerQueryDiagnostic,
    ContainerQueryEvaluation, ContainerQueryResolver, ContainerQueryResult, ContainerQueryRuntime,
    ContainerQueryState,
};
pub use model::{
    ContainerIdentity, ContainerQuery, ContainerQueryAxis, ContainerQueryContainer,
    ContainerQueryLimits, ContainerQueryMeasurement, ContainerQueryPredicate, ContainerQueryTarget,
    MAX_CONTAINER_QUERY_CONTAINERS, MAX_CONTAINER_QUERY_NAME_BYTES, MAX_CONTAINER_QUERY_PASSES,
    MAX_CONTAINER_QUERY_PREDICATES, MAX_CONTAINER_QUERY_QUERIES, QueryContainerMeasurement,
};
pub use validation::{ContainerQueryError, ContainerQueryErrorKind};
