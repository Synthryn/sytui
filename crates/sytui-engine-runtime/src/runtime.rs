//! Direct Rust runtime facade for bounded mutation batches and frame events.
//!
//! The facade owns domains and sessions, while [`Engine`] remains the only
//! retained-scene implementation.  It deliberately has no terminal, binding,
//! or framework dependency; callers submit the same revisioned protocol
//! batches used by the existing native boundary, or a bounded external cell
//! panel through the separate frame queue.
//!
//! ```
//! use sytui_engine_runtime::{Runtime, RuntimeResult};
//!
//! # fn example() -> RuntimeResult<()> {
//! let mut runtime = Runtime::new();
//! let domain = runtime.create_domain()?;
//! let session = runtime.create_session(domain)?;
//! runtime.close_session(session)?;
//! runtime.close_domain(domain)?;
//! # Ok(())
//! # }
//! ```

mod commit;
mod model;
mod output;
mod scheduling;
mod validation;

#[cfg(test)]
mod tests;

pub use model::{
    DEFAULT_RUNTIME_COLUMNS, DEFAULT_RUNTIME_ROWS, DomainHandle, MAX_RUNTIME_EVENT_MEMORY_BYTES,
    MAX_RUNTIME_OUTPUT_BYTES, RuntimeCommitReceipt, RuntimeError, RuntimeErrorKind, RuntimeEvent,
    RuntimeFrame, RuntimeId, RuntimeIdentifierKind, RuntimeOutputChunk, RuntimeResult,
    RuntimeSessionOptions, SessionHandle,
};
pub use scheduling::Runtime;
