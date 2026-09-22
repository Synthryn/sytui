//! Bounded admission for terminal capability probes.
//!
//! This module deliberately contains no IO or asynchronous coordination. It
//! validates untrusted sizes before they are copied, and gives the coordinator
//! one small, finite resource ledger to use for probes, retries, startup, and
//! diagnostics.

mod accounting;
mod admission;
mod model;
mod validation;

pub use accounting::{DiagnosticRetention, StartupBudget};
pub use admission::ProbeCoordinator;
pub use model::{
    DEFAULT_MAX_DEADLINE_MS, DEFAULT_MAX_DIAGNOSTIC_BYTES, DEFAULT_MAX_DIAGNOSTICS,
    DEFAULT_MAX_IMAGE_QUERY_BYTES, DEFAULT_MAX_OUTSTANDING_PROBES, DEFAULT_MAX_QUERY_BYTES,
    DEFAULT_MAX_REPLY_BYTES, DEFAULT_MAX_REPLY_FIELDS, DEFAULT_MAX_RETRIES,
    DEFAULT_MAX_STARTUP_BUDGET_MS, DEFAULT_MAX_STARTUP_PROBES, DEFAULT_MAX_STARTUP_REPLY_BYTES,
    ProbeLimitError, ProbeLimitKind, ProbeLimits, ProbeMode, ProbeRequest, ProbeToken,
};

#[cfg(test)]
mod tests;
