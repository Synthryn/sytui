# sytui-frontend

`sytui-frontend` is the small, synchronous Rust authoring layer above
`sytui-engine::Runtime`. It turns typed root, view, text, property, style, and
callback operations into one revisioned `sytui_protocol::MutationBatch` and
submits that batch atomically to the runtime. `SemanticDispatcher` separately
routes already-typed `SemanticEvent` values to callbacks owned by the
application.

The `Ui` facade owns no renderer, component model, layout algorithm, terminal
I/O, or event dispatcher. `CallbackRegistry` and `SemanticDispatcher` are
separate owner-thread frontend components. Use the runtime directly when a
host needs to manage domains, sessions, output, or event queues.

## Canonical names and compatibility aliases

Prefer `Ui::new` and `Ui::transaction`; `Ui::attach` and `Ui::begin` are
aliases. In `UiTransaction`, prefer `root`, `view`, `text`, and
`bind_callback`; their aliases are `create_root`, `create_view`, `create_text`,
and `set_callback`, respectively.

For `CallbackRegistry`, prefer `with_limits`, `for_session`, and
`with_session_and_limits` over `new_with_limits`, `with_session`, and
`for_session_with_limits`. Prefer `register_with_token` over
`register_token` or `register_callback_with_token`, and `remove` over
`unregister`, `unregister_callback`, or `cancel`. `CallbackReservation::cancel`
has the alias `dispose`. `CallbackHandle::remove` has aliases `cancel`,
`dispose`, and `close`; its `disposed` status query returns the inverse of
`is_active`.

For `SemanticDispatcher`, prefer `register_with_token`, `enqueue`, and
`dispatch_with_limit` over `register_token` or `register_callback_with_token`,
`enqueue_event`, and `drain`, respectively. `CallbackRegistry::drain` is also
an alias for `dispatch_with_limit`.

`SemanticDispatcher` is the canonical dispatcher type. `EventDispatcher` is
its compatibility spelling, and `SemanticEventDispatcher` is another alias.
`DispatchError` aliases `CallbackRegistryError`.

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

## Semantic callbacks

Callback execution is an explicit owner-thread operation. The engine does not
store closures, start callback workers, or invoke application code:

```rust
use sytui_frontend::{CallbackToken, SemanticDispatcher, SemanticEvent};

# fn example(event: SemanticEvent) -> Result<(), Box<dyn std::error::Error>> {
let dispatcher = SemanticDispatcher::new();
let token = CallbackToken::new(7)?;
let _handle = dispatcher.register_with_token(token, |event| {
    assert!(matches!(event, SemanticEvent::Command { .. }));
})?;

let outcome = dispatcher.dispatch_event(event)?;
assert!(outcome.is_dispatched());
# Ok(())
# }
```

`CallbackBinding` registrations route key and command tokens, and also route
pointer or focus events carrying the same generation-checked target. Events
are admitted in order and each dispatch turn is bounded by
`DEFAULT_MAX_DISPATCH`; use `dispatch_with_limit` for a smaller explicit turn.
Removing a handle drops its queued work. Replacing a token invalidates the old
handle, while an event with an unknown token returns a stale-token error.
