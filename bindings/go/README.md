# SyTUI Go binding

This package is a thin cgo wrapper around the narrow `sytui-cabi` boundary.
Mutation batches cross cgo once per submit, while event and output drains copy
Rust-owned memory before releasing it. No Go pointer is retained by C.

Build the native library from the repository root, then run the package tests:

```sh
cargo build -p sytui-cabi --locked
(
  cd bindings/go
  go test -count=1 ./...
  go test -count=1 -race ./...
  go vet ./...
  go test -count=1 -gcflags=all=-d=checkptr=2 ./...
  GOEXPERIMENT=cgocheck2 go test -count=1 ./...
)
npm run test:go:fresh
```

The fresh-module smoke creates an isolated module, adds this module through a
local `replace`, installs and builds its consumer, renders one frame, receives
its commit event, and closes the native owners. It uses the canonical
`crates/sytui-cabi/include/sytui_cabi.h` header and the host debug dynamic
library (`target/debug/libsytui_cabi.dylib` on macOS or
`target/debug/libsytui_cabi.so` on Linux). This repository-local check does not
publish the module, certify cross-compilation, or claim Windows support.

| Go target    | Fresh-module check                                                     |
| ------------ | ---------------------------------------------------------------------- |
| Native macOS | Available; selects the host `.dylib`                                   |
| Native Linux | Available; selects the host `.so`                                      |
| Windows      | Unavailable; no checked cgo import-library layout                      |
| Cross-target | Unavailable; no C cross-compiler or matching Rust artifact is selected |

`Runtime.OpenSession` creates a headless retained session. Submit an encoded
semantic mutation batch with `Session.Submit`, then consume commit metadata with
`DrainEvents` and terminal bytes with `DrainOutput`.
`Session.Snapshot` copies the Rust-owned authority snapshot; its semantic
snapshot uses the canonical `accessibility:0.5` identity, independently of the
generated role-policy vocabulary revision below.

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

`TcellScreenAdapter` captures one complete tcell `Screen` snapshot, including
cell styles, wide-cell continuations, cursor state, and resize dimensions. A
`Commit` serializes that snapshot into one `SYTC` buffer and submits it through
the narrow C ABI. Each frame declares the exact pinned Rust Unicode profile
hash used for grapheme widths; captures default to `DefaultUnicodeProfileHash`
and callers can select the CJK-wide profile only when their screen reports
matching widths. Input is mapped to the shared `Event` model with
`MapTcellEvent`/`MapEvent`; tcell remains responsible for widgets, layout, and
application state. External panel cells are not native SyTUI style targets;
only content explicitly converted into native nodes can receive native style
semantics. Cursor state must be changed through the adapter's synchronized
`ShowCursor`, `HideCursor`, or `SetCursor` methods; stateless tcell mouse
events are rejected until a stable press/drag/release identity contract exists.
Session-bound reconcilers and tcell adapters share one session transaction
authority. Tcell allocation and native admission are atomic; a prepared
reconciliation that is overtaken by another writer is rebased at admission so
interleaving commits cannot become stale.

The adapter pins `github.com/gdamore/tcell/v2` at `v2.8.1`, the newest
documented v2 line compatible with this module's Go 1.22 directive; newer v2
releases require a newer toolchain. The pin uses the stable `Screen`,
`GetContent`, `EventKey`, and `EventResize` APIs.

`SemanticConformanceFixtures` and `SemanticRolePolicies` are generated from
the Rust-owned `accessibility:0.4` contract. They expose framework role,
name, state, live-region, and retained text metadata only; they do not imply
UIAutomation, AT-SPI, AccessKit, or screen-reader support from a terminal.

## Canonical names and compatibility aliases

Prefer `Runtime.Close` and `Session.Close` over `Release`; prefer
`Session.SessionID` over `ID`, and `Session.Submit` over `SubmitBatch`.
`NewCallbackRegistry`, `CallbackRegistry.Register`, `Enqueue`, and `Cancel` are
the canonical callback names; `NewRegistry`, `RegisterCallback`,
`EnqueueEvents`, and `Unregister` remain aliases. `CallbackHandle.Close` and
`CallbackHandle.Dispose` alias `Cancel`.

For tcell frames, prefer `NewTcellScreenAdapter`, `Commit`, `EncodeCellFrame`,
and `DecodeCellFrame`; their aliases are `NewTcellAdapter`, `Submit`,
`EncodeTcellFrame`, and `DecodeTcellFrame`. `TcellFrame`, `TcellFrameCell`, and
`TcellCursor` are the canonical type names; `CellFrame`, `CellFrameCell`, and
`CellFrameCursor` are aliases. `StyleParameterID` and `Handle` are canonical;
`StyleParameterId` and `HostHandle` are aliases.

Use `ModifierControl` and `MutationTagCallback` instead of `ModifierCtrl` and
`MutationTagCallbackToken`. The canonical wire limits are `NativeWireMaxRecords`,
`NativeWireMaxTextBytes`, `NativeWireMaxEventBytes`, and
`NativeWireMaxDiagnosticBytes`. Their aliases are `MaxMutationRecords` and
`MaxEventRecords`; `MaxMutationText` and `MaxEventTextBytes`; `MaxEventBytes`;
and `MaxEventDiagnosticBytes`, respectively.
