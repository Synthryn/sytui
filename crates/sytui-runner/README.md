# sytui-runner

`sytui-runner` is the synchronous Rust host boundary for one SyTUI owner
thread. It composes `sytui-frontend::Ui` and `SemanticDispatcher` with one
`sytui-terminal::TerminalSession` and one `sytui-engine::Runtime`.

The runner never starts a worker or implements a second parser or renderer.
`step_at` performs one bounded turn: it advances and reads the terminal
parser, routes already-assembled semantic events, writes complete runtime
frames, and drains completion evidence after output succeeds.

Interactive applications should use `Runner::open` and close it in a
`finally`-equivalent path. Pipes, tests, and hosts that already own terminal
modes should use `Runner::open_headless`:

```rust,no_run
use sytui_runner::{Runner, RunnerConfig};
use sytui_terminal::testing::{FakeTerminalIo, FakeTerminalPlatform};

# fn main() -> Result<(), Box<dyn std::error::Error>> {
let mut runner = Runner::open_headless(
    FakeTerminalIo::default(),
    FakeTerminalPlatform::default(),
    RunnerConfig::default(),
)?;
{
    let mut ui = runner.ui()?;
    let mut transaction = ui.transaction()?;
    let root = transaction.root()?;
    transaction.text(root, "hello")?;
    transaction.commit()?;
}
let step = runner.step_at(0)?;
assert!(step.output_frames() > 0);

let token = sytui_protocol::CallbackToken::new(1)?;
let _callback = runner.dispatcher().register_with_token(token, |_event| {})?;
runner.route_command(
    token,
    "quit",
    sytui_protocol::CommandOutcome::Accepted,
)?;
runner.close()?;
# Ok(())
# }
```

`FakeTerminalIo` and `FakeTerminalPlatform` are test-only terminal helpers;
enable the `sytui-terminal` `fake-io` feature in a test target that uses them.
For a physical POSIX or Windows terminal, `Runner::open_physical` proves the
terminal route before acquiring raw and alternate-screen modes.
