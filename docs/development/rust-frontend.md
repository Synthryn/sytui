# Rust frontend

`sytui-frontend` routes already-typed `SemanticEvent` values to callbacks owned
by the application. It owns no renderer, component model, layout algorithm or
terminal I/O. Apps written in Rust alone, and extensions, are not goals of the
first stable line.

## Semantic callbacks

Callback execution is an explicit owner-thread operation. The engine does not
store closures, start callback workers, or invoke application code:

```rust
use sytui_frontend::{CallbackToken, SemanticDispatcher, SemanticEvent};

fn example(event: SemanticEvent) -> Result<(), Box<dyn std::error::Error>> {
    let dispatcher = SemanticDispatcher::new();
    let token = CallbackToken::new(7)?;
    let _handle = dispatcher.register_with_token(token, |event| {
        assert!(matches!(event, SemanticEvent::Command { .. }));
    })?;

    let outcome = dispatcher.dispatch_event(event)?;
    assert!(outcome.is_dispatched());
    Ok(())
}
```

`CallbackBinding` registrations route key and command tokens, and also route
pointer or focus events carrying the same generation-checked target. Events
are admitted in order and each dispatch turn is bounded by
`DEFAULT_MAX_DISPATCH` (32); use `dispatch_with_limit` for a smaller explicit turn.
Removing a handle drops its queued work. Replacing a token invalidates the old
handle, while an event with an unknown token returns a stale-token error.
