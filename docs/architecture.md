# SyTUI architecture

SyTUI has a TypeScript authoring and control plane and a Rust native execution
plane. The public facade keeps those planes separate: applications describe a
component tree and handle actions in TypeScript, while `sytui-native-session`
owns the native session and prepares frames for the Node host to write.

This page records the ownership boundaries that contributors should preserve.
The [package map](../README.md#package-map) is the short application-facing
overview; this page includes the native crates and the event handoff.

## Boundary at a glance

```text
Application
    |
    v
TypeScript authoring and control plane
  sytui facade -> TSX components -> reconciliation -> source state/actions
    |
    | bounded, revisioned mutations and semantic input records
    v
@sytui/host-node (TypeScript adaptation, Node loader, process streams, output writer)
    |
    | private Node-API/session ABI
    v
sytui-napi (thin Rust Node-API binding)
    |
    v
sytui-native-session (Rust native session implementation core)
    |
    +--> sytui-engine    (retained tree -> layout -> text/cells -> render)
    +--> sytui-frontend  (owner-thread frontend dispatch)
    +--> sytui-protocol  (encoded mutation/event values and spec revisions)
    +--> sytui-terminal  (terminal lifecycle, input parsing, capabilities, IO)
    |
    | framed output returns through sytui-napi and @sytui/host-node
    v
Physical terminal output (single writer in @sytui/host-node)
```

The TypeScript side does not become a second native renderer. It owns the
application-facing representation and interaction policy, and it adapts those
values to the native protocol. `sytui-protocol` owns encoded mutation and event
values and spec revisions. `sytui-native-session` is the Rust implementation
core: it owns session state, retained-engine coordination, scheduling, and
terminal lifecycle, and depends on `sytui-engine`, `sytui-frontend`,
`sytui-protocol`, and `sytui-terminal`. `sytui-napi` is a thin Node-API binding
that registers JavaScript classes, converts boundary arguments, and delegates
to `sytui-native-session`; the Rust dependency points from the adapter to the
core, never the reverse. `@sytui/host-node` supplies the TypeScript adaptation,
loads the packaged `sytui-napi` addon, and owns the Node process adapter and the
single physical output writer. The private Node-API/session ABI is the
shared contract between those adapters; it carries commit witnesses, input
provenance, framed output, queue counts, and wake/drain coordination, but it is
not the native session implementation. The Rust side does not evaluate
components or invoke application callbacks.

Semantic role, name, state, and disclosure policy follows the same boundary:
`sytui-protocol` is the Rust authority for the closed `accessibility:0.5`
vocabulary, while `@sytui/spec` publishes generated TypeScript, Python, and Go
projections. A frontend may author a semantic value, but it must not invent a
second role or state policy. The projection describes framework metadata and a
textual view; it does not imply UIAutomation, AT-SPI, AccessKit, or
screen-reader parity on a terminal route.

## Ownership map

The path in each row is the first place to inspect when changing that
responsibility. Keep a change in the owning layer unless a contract explicitly
requires a boundary change.

| Responsibility                                                                                                           | Owner                   | Source and focused validation                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Public facade, source state, lifecycle, native bridge, input/action routing                                              | `sytui`                 | [`packages/sytui/src/`](../packages/sytui/src/); `npm --workspace=sytui run test`                                               |
| Application components and widgets                                                                                       | `@sytui/ui`             | [`packages/sytui-ui/src/`](../packages/sytui-ui/src/); `npm --workspace=@sytui/ui run test`                                     |
| TSX element evaluation, reconciliation, and action registry                                                              | `@sytui/jsx`            | [`packages/sytui-jsx/src/`](../packages/sytui-jsx/src/); `npm --workspace=@sytui/jsx run test`                                  |
| Stateful keyboard, pointer, focus, and domain controllers                                                                | `@sytui/controllers`    | [`packages/sytui-controllers/src/`](../packages/sytui-controllers/src/); `npm --workspace=@sytui/controllers run test`          |
| Responsive layout primitives                                                                                             | `@sytui/primitives`     | [`packages/sytui-primitives/src/`](../packages/sytui-primitives/src/); `npm --workspace=@sytui/primitives run test`             |
| Framework-neutral semantic and lifecycle primitives                                                                      | `@sytui/core`           | [`packages/sytui-core/src/`](../packages/sytui-core/src/); `npm --workspace=@sytui/core run test`                               |
| Versioned semantic contract and generated contract artifacts                                                             | `@sytui/spec`           | [`packages/sytui-spec/src/`](../packages/sytui-spec/src/); `npm --workspace=@sytui/spec run test`                               |
| Deterministic headless conformance and diagnostics                                                                       | `@sytui/testing`        | [`packages/sytui-testing/src/`](../packages/sytui-testing/src/); `npm --workspace=@sytui/testing run test`                      |
| TypeScript host adaptation, Node loader, process-stream adapter, and physical output boundary                            | `@sytui/host-node`      | [`packages/sytui-host-node/src/`](../packages/sytui-host-node/src/); `npm --workspace=@sytui/host-node run test`                |
| Rust native session implementation core (session state, orchestration, engine and terminal coordination)                 | `sytui-native-session`  | [`crates/sytui-native-session/src/`](../crates/sytui-native-session/src/); `npm run check:rust`                                 |
| Thin Node-API binding (JavaScript registration and argument conversion)                                                  | `sytui-napi`            | [`crates/sytui-napi/`](../crates/sytui-napi/); `npm run check:rust`                                                             |
| Encoded mutation and event values, plus spec revisions                                                                   | `sytui-protocol`        | [`crates/sytui-protocol/`](../crates/sytui-protocol/); `npm run check:rust`                                                     |
| Native retained tree, layout geometry, Unicode/text cells, composition, frame rendering, frame diff, and render encoding | `sytui-engine`          | [`crates/sytui-engine/`](../crates/sytui-engine/); `npm run check:rust`                                                         |
| Native terminal lifecycle, platform operations, input parsing, capabilities, and terminal IO                             | `sytui-terminal`        | [`crates/sytui-terminal/`](../crates/sytui-terminal/); `npm run check:rust`                                                     |
| Extension contract and versioned admission types                                                                         | `@sytui/extension-sdk`  | [`packages/sytui-extension-sdk/src/`](../packages/sytui-extension-sdk/src/); `npm --workspace=@sytui/extension-sdk run test`    |
| Extension supervision and controlled integration policy                                                                  | `@sytui/extension-host` | [`packages/sytui-extension-host/src/`](../packages/sytui-extension-host/src/); `npm --workspace=@sytui/extension-host run test` |

The extension packages (`@sytui/extension-sdk` and
`@sytui/extension-host`) own extension contracts and supervision policy. They
consume the public semantic boundary; they must not reach into retained
engine or terminal implementation details. Their focused check is
`npm --workspace=@sytui/extension-host run test` or
`npm --workspace=@sytui/extension-sdk run test` as appropriate.

First-party package and crate edges are allowlisted in
[`scripts/dependency-edges.json`](../scripts/dependency-edges.json). The
`npm run check:dependencies` gate reads root/workspace npm manifests and Cargo
workspace metadata; unlisted or stale edges fail, including acyclic edges that
cross an ownership boundary. Review architecture changes before updating this
policy.

## Renderer seams: shipped and gated

The current renderer is cell-native and has two additive input paths: the
retained scene path and the separately admitted custom-surface path. The names
below are the source seams to preserve; they are not permission to add a
second renderer in TypeScript.

### Shipped seams

| Concern                    | Verified seam                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Boundary rule                                                                                                                                                                                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capability profile         | `CapabilityLedger.snapshot` in [`@sytui/host-node`](../packages/sytui-host-node/src/capability.ts) returns `CapabilityLedgerSnapshot`; its nested `.capabilities` is the spec `CapabilitySnapshot`. [`createPublicNativeBridge`](../packages/sytui/src/native-public-bridge.ts) passes that nested snapshot as `NativeCapabilitySnapshot`; [`CommitContext::from_napi`](../crates/sytui-napi/src/session.rs) validates it and `frame_options` lowers it to engine `AnsiCapabilities`. [`TerminalCapabilityProbe` and `TerminalCapabilities`](../crates/sytui-terminal/src/capabilities.rs) are the platform evidence seam.                                                  | `CapabilityProfile` is not a shipped type. Do not introduce one by merging capability evidence, output selection, and terminal modes: those are separate inputs with separate owners.                                                                                                                           |
| Style IR                   | `StyleIR` is the alias for `DeclaredStyleIR` in [`@sytui/core` style.ts](../packages/sytui-core/src/style.ts); `compileStyle` returns it inside `StyleCompilation`. [`StyleRetention.resolveForHost`](../packages/sytui-jsx/src/style-retention.ts) maps its layout, paint, interaction, and glyph values to bounded `SlicePropertyValue`s, and [`HostIdentity`](../packages/sytui-jsx/src/host-identity.ts) emits style mutations.                                                                                                                                                                                                                                         | Core owns authoring and theme lowering; JSX owns retention and mutation encoding; native code receives scalar style values, never the TypeScript IR object.                                                                                                                                                     |
| Paint IR                   | Native [`PaintIR`/`PaintList`](../crates/sytui-engine/src/paint/mod.rs) is the retained, bounded, renderer-neutral list of `PaintNode`s. Public [`RendererInput` and `plan_renderer_backend`](../crates/sytui-engine/src/renderer_backend.rs) borrow it to produce a cell-plus-graphics plan; [`renderer_backend_contract`](../crates/sytui-engine/tests/renderer_backend_contract.rs) verifies that boundary for external crates. TypeScript [`StylePaintIR`](../packages/sytui-core/src/style.ts) remains the separate authoring style shape; [`stylePropertyMap`](../packages/sytui-jsx/src/style-retention.ts) emits bounded style mutations rather than the native IR. | The native engine owns `PaintIR`; the TypeScript style IR does not cross the boundary as the same object. [`LayoutMapper::map_styles_for_parent`](../crates/sytui-engine/src/layout_mapping.rs) deliberately ignores paint keys, and paint is never written directly to a terminal.                             |
| Separate graphics artifact | [`CustomSurfaceRenderDescriptor` and `CustomSurfaceSnapshot`](../packages/sytui-core/src/custom-surface.ts) are semantic/native visual artifacts. [`renderNativeCustomSurface`](../packages/sytui-host-node/src/custom-surface.ts) calls the N-API `render_custom_surface`, which delegates to engine `render_custom_surface` in [`custom_surface.rs`](../crates/sytui-engine/src/custom_surface.rs).                                                                                                                                                                                                                                                                       | A custom-surface receipt/snapshot is separate from the retained mutation batch. `mountCustomSurface` may project its admitted result into ordinary semantic nodes, but the artifact itself is not a direct cell or terminal escape hatch. `NativeArtifactManifest` remains package-load identity, not graphics. |

`CapabilityProfile` is not a shipped type. The native `PaintIR`/`PaintList`
representation is shipped by `sytui-engine` and is separate from the
TypeScript `StylePaintIR` authoring shape; keeping those names distinct makes
the ownership and validation at this boundary explicit.

### Mutation-to-output path

The verified normal-frame path is:

```text
HostIdentityReconciler.reconcile
  -> HostIdentityReconciler.#finish (private)
       -> encodeSliceMutationBatch
  -> NativeSession::commit_with_context_handle
  -> SessionState.work: PendingWork::Commit
  -> worker_loop -> execute_commit -> apply_pending_commit
  -> Engine::apply_batch
  -> Engine::layout or Engine::layout_with_overlays
       -> LayoutMapper::map_state_with_count
       -> LayoutAdapter::solve_incremental_with_cache
  -> Engine::commit_frame_with_options
       -> frame_pipeline::build_composite
       -> TextRunBuffer::new -> TextRunBuffer::layout
       -> PaintSurface -> compose -> CompositeFrame
  -> frame_pipeline::finish_frame
       -> diff_frames -> encode_frame_diff_with_options -> AnsiFrame
  -> write_commit_output -> NativeTerminal::write_frame
       -> NativeTerminal::take_output
       -> SessionState.output: OutputRecord
          and SessionState.completed: CompletedCommit
  -> NativeSession::drain_output_with_provenance_handle / drain_events_handle
  -> NativeFacadeOutputQueue.queue -> drainNativeFacadeOutput
  -> NodeTerminalHost.writeNativeOutput -> nativeOutputWrite
  -> TerminalSession.send -> SerializedWriter
```

`SessionState.work` is the bounded native work queue; `SessionState.output` and
`SessionState.completed` are bounded ready queues. The host output queue drains
framed records in order and the host's serialized writer is the sole physical
writer on the public native route. A wake handler schedules a drain; it is not
the frame payload.

### Gated direction

New capability or graphics contracts must first gain an explicit versioned
contract, an owning package or crate, bounded admission, and an independent
validation path. Extend the existing capability snapshot, native `PaintIR`,
`DeclaredStyleIR`, renderer backend, or custom-surface artifact only at the
seams above. Do not add an alternate TS renderer, a new layout paint input, or
a direct terminal writer as a shortcut.

## Commit, wake, and drain flow

One native frame follows this sequence:

1. A component or controller changes source state or requests an action. The
   TypeScript source scheduler coalesces invalidation and the TSX reconciler
   evaluates components and emits a bounded, revisioned mutation batch.
2. The facade admits that batch to a `NativeSession` with its scene and
   viewport witness. Admission is synchronous and bounded; it does not wait
   for native rendering.
3. The native worker applies the batch to the retained tree, solves layout,
   materializes Unicode-safe text cells, composes the frame, and queues framed
   output and completion evidence in bounded native queues. If output can have
   partially progressed, the session marks the output desynchronized and
   preserves a recovery barrier before publishing later incremental output.
4. A transition from an empty ready queue to a non-empty ready queue invokes
   the payload-free wake handler. A linked full-frame recovery commit may also
   rearm the wake while that barrier is active. The wake is a scheduling hint,
   not the event payload and not proof that a particular event is still
   available.
5. The TypeScript host schedules a bounded drain, reads completed commit
   evidence and framed output, and sends bytes through the host's serialized
   physical writer. Draining is ordered and may be repeated until the ready
   queue is empty. Incremental commits remain fenced until a linked full-frame
   recovery commit has restored output authority.
6. Terminal input, resize, signals, and composition are admitted through the
   native session. The host drains revisioned semantic records and input
   provenance in order and routes them to the TypeScript interaction host and
   action handlers. A resulting state change starts the next cycle.

Retained overlay projection identifies the native overlay root and its final
origin explicitly, without caching descendant rectangles in the binding.
Nested origins use the presented anchor or owner position. Explicit relative
placement takes precedence over anchoring; cyclic active placement dependencies
are rejected before publication.
Overlay roots use viewport sizing and do not consume parent flow or scroll extent. Rust
preserves each descendant's content box, scroll extent, offset and enabled axes,
and recomputes translated overflow clips through that root before viewport
clipping. Natural offscreen clipping is not reused after translation. Generic
authored rectangle overlays retain their independent geometry contract.
Natural geometry remains intact across two-pass admission and in the layout
cache. Only presented results suppress the original source placements, keeping
paint and hit testing on the projected entries without collapsing layout.

Overlay geometry probes and their motion frames cannot publish terminal output
or input authority. Motion is discarded while its matching overlay publication
is pending; the final overlay must pass layout and awaited interaction
cancellation before presentation. After publication, motion retains that scene's
overlay identity plan so synthetic native placements still resolve to their
semantic modal owners after the pending commit has been retired.

The native API exposes separate pending and ready counts so a host can avoid a
busy loop and can distinguish admitted work from completed work. Disposal
stops admission, drains or discards only according to the session contract,
restores terminal state, removes the wake handler, and releases the worker
before the public app is considered closed.

## Adding a change

Start from a clean checkout and inspect the owner row before editing. For work
that will be integrated by a coordinator, use a real worktree and keep one
ticket and one write scope per branch:

```sh
git status --short --branch
git worktree add -b work/<topic> ../sytui-<topic> dev
cd ../sytui-<topic>
```

Make the smallest change in the owning package or crate, add a deterministic
focused test, and run the narrowest owner check. Before handoff, run the
repository gates, commit only the intended files, and leave the worktree
clean:

```sh
npm run check
npm run check:rust
git diff --check
git status --short --branch
git add <owned-files>
git commit -m "<type>(<scope>): <imperative summary>"
```

The coordinator rebases a prepared branch onto the current integrated `dev`,
runs the gates again on that exact snapshot, and merges in dependency order.
Do not stage another worker's files, rewrite an unowned change, push, publish,
or treat a green isolated check as permission to bypass a declared gate.

## Canonical validation

Run `npm ci` once for a clean dependency installation. The commands below are
the canonical checks; package-local checks are for iteration and do not replace
the full gate.

| Command                                                   | Covers                                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `npm run check`                                           | TypeScript build, strict typecheck, denied-warning lint, format check, tests, and package checks |
| `npm run check:rust`                                      | Rust formatting, locked workspace check, Clippy, tests, and locked metadata                      |
| `npm run pack`                                            | Package metadata and packed-consumer checks exposed by each workspace                            |
| `npm --workspace=@sytui/host-node run runtime:smoke:node` | Packed native host smoke under Node                                                              |
| `npm --workspace=@sytui/host-node run runtime:smoke:bun`  | Packed native host smoke under Bun                                                               |
| `npm --workspace=@example/sytui-showcase run check`       | Showcase build, tests, lint, format, and packed install                                          |
| `npm --workspace=@example/sytui-agent-console run check`  | Agent Console consumer and packed install checks                                                 |
| `npm --workspace=@example/sytui-pty-smoke run check`      | POSIX PTY example and packed install checks                                                      |

For a release-bound branch, rebase first and rerun the complete aggregate
command before handoff:

```sh
git rebase dev && npm run check && npm run check:rust && npm run pack:check --workspaces --if-present
```

See [Contributing](../CONTRIBUTING.md) for the short checklist and
[CI](../.github/workflows/ci.yml) for the machine-run gate definitions.
