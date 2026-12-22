//! Native test helper: a separate process, not a Node-API artifact, so Rust owns the session and
//! its evidence. It answers one bounded, versioned JSON response per request line.

mod protocol;

#[expect(
    clippy::disallowed_methods,
    reason = "The executable protocol owns process stdin/stdout as its transport boundary."
)]
fn main() -> Result<(), protocol::ProtocolError> {
    protocol::run(std::io::stdin().lock(), std::io::stdout().lock())
}
