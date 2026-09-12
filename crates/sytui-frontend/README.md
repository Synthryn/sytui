# sytui-frontend

`sytui-frontend` is the small, synchronous Rust authoring layer above
`sytui-engine::Runtime`. It turns typed root, view, text, property, style, and
callback operations into one revisioned `sytui_protocol::MutationBatch` and
submits that batch atomically to the runtime.

The facade owns no renderer, component model, callback registry, layout
algorithm, terminal I/O, or dispatcher. It is intended to be used by one
owner thread at a time. Use the runtime directly when a host needs to manage
domains, sessions, output, or event queues.

```rust
use sytui_engine::Runtime;
use sytui_frontend::Ui;

# fn example() -> Result<(), Box<dyn std::error::Error>> {
let mut runtime = Runtime::new();
let domain = runtime.create_domain()?;
let session = runtime.create_session(domain)?;
let mut ui = Ui::new(&mut runtime, session)?;

let mut transaction = ui.transaction()?;
let root = transaction.root()?;
let panel = transaction.view(root)?;
transaction.text(panel, "ready")?;
transaction.set_property(panel, "role", "status")?;
transaction.commit()?;
# Ok(())
# }
```

`ViewId` values contain the protocol session and generation-checked host
identity. A handle from another session or a handle whose transaction was not
accepted is rejected before authoring operations are emitted.
