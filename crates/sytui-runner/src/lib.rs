//! Single-owner composition of the Rust frontend, runtime, and terminal.
//!
//! [`Runner`] is intentionally synchronous. It opens one
//! [`sytui_terminal::TerminalSession`], owns one [`sytui_engine::Runtime`],
//! drains bounded runtime output into that session, and invokes frontend
//! callbacks on the caller's thread. It does not add a renderer, a thread, or
//! a second input protocol.

#[path = "lib/model.rs"]
mod model;
pub use model::{
    DEFAULT_DISPATCH_PER_STEP, DEFAULT_EVENT_DRAIN_PER_STEP, DEFAULT_INPUT_BUFFER_BYTES,
    DEFAULT_OUTPUT_FRAMES_PER_STEP, OutputDrain, Runner, RunnerConfig, RunnerConfigError,
    RunnerError, RunnerStep,
};

#[cfg(test)]
#[path = "lib/tests.rs"]
mod tests;
