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

`Reconciler` is a deliberately small keyed-tree proof: `View`, `Text`, and
`Input` nodes produce coarse Rust mutation batches, while `Component` renders
state in Go and callback tokens route through `CallbackRegistry`. Use
`NewReconcilerForSession` to submit a batch through cgo. Layout, style,
semantics, and custom-paint rendering remain native-owned; `ForcedCell` only
retains the typed custom-paint declaration's cell fallback subtree.

`SemanticConformanceFixtures` and `SemanticRolePolicies` are generated from
the Rust-owned `accessibility:0.4` contract. They expose framework role,
name, state, live-region, and retained text metadata only; they do not imply
UIAutomation, AT-SPI, AccessKit, or screen-reader support from a terminal.
