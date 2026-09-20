//! Executable-only native test helper.
//!
//! The helper is deliberately a process boundary rather than a Node-API
//! artifact.  Rust owns the session and all retained evidence; callers send
//! bounded, versioned JSON requests over stdin and receive one response per
//! request on stdout.

mod protocol;

#[expect(
    clippy::disallowed_methods,
    reason = "The executable protocol owns process stdin/stdout as its transport boundary."
)]
fn main() -> Result<(), protocol::ProtocolError> {
    protocol::run(std::io::stdin().lock(), std::io::stdout().lock())
}
