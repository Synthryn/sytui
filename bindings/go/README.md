# SyTUI Go binding

This package is a thin cgo wrapper around the narrow `sytui-cabi` boundary.
Mutation batches cross cgo once per submit, while event and output drains copy
Rust-owned memory before releasing it. No Go pointer is retained by C.

Build the native library from the repository root, then run the package tests:

```sh
cargo build -p sytui-cabi --locked
go test ./...
go test -race ./...
```

`Runtime.OpenSession` creates a headless retained session. Submit an encoded
semantic mutation batch with `Session.Submit`, then consume commit metadata with
`DrainEvents` and terminal bytes with `DrainOutput`.

`CallbackRegistry` decodes bounded semantic event batches and routes key or
command tokens to Go callbacks. `Enqueue` is non-blocking and reports dropped
work when its queue is full. Use `Start(ctx)` for a dedicated Go callback
goroutine, or `Dispatch(ctx)` to drain synchronously. Cancelling a callback
handle removes its queued work; closing the registry drops all registrations.
