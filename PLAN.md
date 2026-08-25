# SyTUI Rust Migration Plan

## Execution Rules

- Every code change must map to a task in `PLAN.md`.
- No unplanned side work.
- No new script unless it is reusable and invoked by a package script or CI.
- No task-numbered or date-numbered scripts.
- No new benchmark harness unless the current reusable harness cannot measure a required milestone.
- Correctness and conformance tests come before performance microbenchmarks.
- Performance checks happen only at major migration milestones.
- Do not fix old TypeScript engine internals that will shortly be deleted unless required to define expected behavior.
- Update task status immediately after merge.
- Add newly discovered work as an explicit task before implementing it.
- Remove superseded TypeScript code as soon as the Rust replacement reaches parity.
- Do not maintain two production engines longer than required for migration.
- One worktree per implementation task.
- One task owner.
- No overlapping file ownership in the same sprint.
- Every sprint ends with integration and regression validation.

The migration is authorized. This document is the implementation authority; it is
not a feasibility study and does not reopen the Rust decision. The backlog contains **159 tasks across 13 sprints**. The planned peak is **32 concurrent agents**. It is derived from the executable
Wave A: `TASK-002` through `TASK-033` all depend only on `TASK-001`, own distinct
contract fixture files, and have no same-wave ownership overlap. `TASK-034` joins
that wave before the first performance run. No later graph wave exceeds 32. Each
task uses one exact role from the available role set. A task owner
must attach its focused tests and commit before handoff; the integration owner
updates this file in the same merge.

## Extracted Repository Baseline

The standalone baseline is commit `df11661263d26d7f3aed5a7a3434cb90c5e7310d`
on branch `extraction/base`. It is the extracted TypeScript implementation, not
Rust work. It contains fourteen workspace packages, three retained examples, one
small reusable benchmark entry point, a fresh standalone lockfile, strict
TypeScript, Oxlint, Oxfmt, Vitest, packaging checks, CI, license, and third-party
notices. The baseline has no `Cargo.toml`, Rust source, N-API dependency, native
binary, or binding crate.

Until `TASK-042` and `TASK-043` merge, implementation ownership remains on the
current `packages/sytui-core` and `packages/sytui-testing` paths. Those tasks
define temporary facades for target `packages/core` and `packages/testing`; the
current paths are deleted only by TASK-149 after the post-parity cleanup gate.

The current public package surface is `sytui`, `@sytui/core`,
`@sytui/host-node`, `@sytui/spec`, `@sytui/jsx`, `@sytui/primitives`,
`@sytui/ui`, `@sytui/controllers`, `@sytui/testing`, `@sytui/extension-sdk`,
`@sytui/extension-host`, and the isolated `@sytui/react`, `@sytui/vue`, and
`@sytui/solid` adapters. The retained examples are `sytui-showcase`,
`sytui-agent-console`, and `sytui-pty-smoke`. The retained benchmark covers
initial render, small updates, large lists, input-to-visible-update latency,
Unicode-heavy layout, and long-session memory without audit scaffolding.

The baseline check is the source-of-truth behavior gate. At extraction it passed
`npm run check`; the seven physical PTY checks remain guarded by the declared
Node support range (`>=22 <25`) when run on an unsupported Node version. Future
migration work must preserve the supported behavior and make the guard explicit,
not weaken it. Existing adapter source is preserved and isolated; adapter parity
is not allowed to block engine extraction unless a task below names it.

## Target Architecture

SyTUI remains a TypeScript/TSX framework powered by a Rust engine. TypeScript is
the framework and Rust is the engine. The dependency direction is:

```text
TS application and components
    |
    v
TS public facade, JSX, state, hooks, themes, routing, commands
    |
    v
TS reconciliation and mutation batching
    |                         ^
    | mutation batches        | semantic event batches
    v                         |
Node TS native loader <-> N-API binding crate (Bun is an explicit unsupported-target error)
    |
    v
Rust engine: retained nodes, layout, text, cells, diff, ANSI, timing
    |
    v
Rust terminal: raw mode, capabilities, input bytes, resize, writes, restore
```

### FFI Boundary Decisions

The boundary is fixed, private, and batch-oriented:

- TypeScript builds a length-prefixed little-endian binary batch in a `Uint8Array`.
  N-API borrows that view only for the duration of the synchronous call and Rust
  decodes it once; Rust never retains a JavaScript pointer.
- The Rust session thread owns engine, terminal, queues, and all native buffers.
  N-API methods submit work to that thread and wait for a typed acknowledgement
  where a commit outcome is required. Terminal writes never route through JS.
- Rust owns a bounded event/outcome queue. TypeScript calls `pollEvents(maxBytes,
maxEvents)` at scheduler boundaries; polling returns one JS-owned `Uint8Array`
  per batch. The only allowed output copy is that one batch copy. There is no
  callback from Rust into JS and no per-event, per-cell, or per-glyph crossing.
- Input batches are bounded before decode by byte count, record count, nesting
  depth, and text length. Output batches have separate event and diagnostic
  budgets. Revision, node generation, coordinate, and disposal checks happen in
  Rust before a batch is accepted or returned.
- `create`, `commit`, `pollEvents`, `drain`, `write`, and `dispose` operate on an
  opaque handle. Disposal prevents new submissions, drains or cancels according
  to the recorded shutdown policy, joins the native session thread, and releases
  all buffers exactly once.
- The native session thread is the only owner of mutable engine and terminal
  state. The TypeScript scheduler remains the owner of callbacks, state updates,
  routing, and callback cancellation. Locks are released before any N-API return.
- The binary representation and its revision are implementation details of the
  binding. They are never exported as a public protocol or accepted as a user
  extension surface.

The Rust workspace is deliberately framework-neutral:

```text
packages/
  sytui/       public facade and CLI
  core/        TypeScript public engine-facing API
  native/      Node loader and binding types
  testing/     deterministic conformance harness

crates/
  sytui-protocol/  versioned mutation and event wire model
  sytui-engine/    retained tree, layout, text, cells, diff, rendering
  sytui-terminal/  terminal lifecycle, parser, capabilities, writes
  sytui-napi/      Node-API binding only
```

The names are target boundaries, not a license to rename every package in one
change. The map below keeps public package names stable until an explicit task
proves a rename is safe.

TypeScript owns the public API, JSX and component composition, components and
widgets, state and stores, hooks or framework lifecycle, themes and context,
routing and commands, application logic, user callbacks, semantic event routing,
and mutation batching.

Rust owns the retained host-node tree, node IDs and generations, layout, Unicode
and grapheme handling, display width measurement, wrapping and truncation,
clipping and scrolling geometry, hit testing, screen and cell buffers, frame
diffing, ANSI generation, cursor state, terminal initialization and restoration,
raw mode, input parsing, mouse parsing, resize handling, capability detection,
terminal writes, and native timing and animation mechanics where appropriate.

Boundary invariants:

- TypeScript sends batches of mutations; it never calls Rust once per cell, glyph,
  border, or draw operation.
- Rust sends batches of semantic events; it never invokes JavaScript while an
  internal Rust lock is held.
- The wire representation is versioned and tested but is not public API.
- `sytui-engine` knows nothing about TypeScript, Node, Bun, JSX, React, Vue, or
  Solid. Node integration exists only in `sytui-napi` and `packages/native`; Bun is explicitly unsupported in this migration and has a negative-loader test.
- Callback execution, cancellation, and user-visible routing remain on the
  TypeScript side; Rust owns timing and queue mechanics that do not require a
  user callback.
- Frame commits are explicit transaction boundaries. Rust may reject a malformed
  batch atomically and return a structured diagnostic.
- The private `sytui-napi` native session is the sole composer: it feeds terminal records into engine targeting, combines engine and terminal outcomes, and owns queue, wakeup, shutdown, and handle lifetime orchestration. Raw pointer decoding stays in `sytui-terminal`; hit-test and capture resolution stays in `sytui-engine`.

## TypeScript/Rust Ownership

| Responsibility                             | Owner                         | Required invariant                                                                     |
| ------------------------------------------ | ----------------------------- | -------------------------------------------------------------------------------------- |
| Public API, JSX, components, widgets       | TypeScript                    | Existing package exports remain compatible until a mapped migration task changes them. |
| State, stores, hooks, context, themes      | TypeScript                    | User state never crosses as an implicit Rust-owned authority.                          |
| Routing, commands, callback policy         | TypeScript                    | User callbacks are cancellable and never run under Rust locks.                         |
| Reconciliation and mutation batching       | TypeScript                    | One commit carries structural, property, and text mutations for a frame.               |
| Retained node IDs and generations          | Rust                          | Stale handles are rejected deterministically.                                          |
| Tree storage and mutation application      | Rust                          | A malformed batch cannot leave a partial tree.                                         |
| Layout constraints and geometry            | Rust                          | Layout output is bounds-safe, deterministic, and independent of framework.             |
| Graphemes, width, wrapping, truncation     | Rust                          | Cell geometry follows one Unicode policy and one cache.                                |
| Hit testing and scroll geometry            | Rust                          | Paint order, modal scope, clipping, and capture agree.                                 |
| Screen/cell buffers and composition        | Rust                          | Composition is retained and diffable without per-cell FFI.                             |
| Frame diff and ANSI/cursor encoding        | Rust                          | Output is minimal, deterministic, and capability-aware.                                |
| Terminal lifecycle, raw mode, restore      | Rust                          | Restore is attempted on every exit path and reports failure explicitly.                |
| Input byte, mouse, resize parsing          | Rust                          | Bytes become typed semantic records before callback dispatch.                          |
| Event routing and user callback scheduling | TypeScript                    | Events are batched, ordered, cancellable, and isolated from terminal locks.            |
| Native timing and animation clocks         | Rust                          | Clock work does not require a JavaScript turn per tick.                                |
| Extension policy and adapter contracts     | TypeScript                    | Manifest and policy types remain explicit; native code is not an authority.            |
| Packaging, release, and platform loading   | TS package plus N-API binding | Every supported target has an artifact or an actionable install error.                 |

## Current Package-to-Target Mapping

| Current package or area | Target location                                                        | Migration treatment                                                                                                                                              |
| ----------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sytui`                 | `packages/sytui`                                                       | Keep public facade, CLI, docs, and stable entry points; replace its host internals only after parity.                                                            |
| `@sytui/core`           | `packages/core` plus `crates/sytui-engine`                             | Keep the TypeScript contract facade; move retained tree, layout, text, cells, and render internals incrementally.                                                |
| `@sytui/host-node`      | `packages/native` plus `crates/sytui-napi` and `crates/sytui-terminal` | Replace host implementation with a thin Node loader and binding calls; keep lifecycle API stable; Bun is an explicit unsupported-target error in this migration. |
| `@sytui/spec`           | `crates/sytui-protocol` with a temporary TS contract facade            | Freeze revisions and generated artifacts before moving wire ownership.                                                                                           |
| `@sytui/jsx`            | `packages/sytui` and `packages/core`                                   | Keep JSX runtime and projection in TypeScript; emit batched mutations instead of per-cell work.                                                                  |
| `@sytui/primitives`     | `packages/sytui` or `packages/core` public primitive exports           | Preserve source until public export and layout contract tasks settle; no broad rewrite.                                                                          |
| `@sytui/ui`             | `packages/sytui` public widgets                                        | Keep widget logic and composition in TypeScript; consume Rust geometry and hit-test results.                                                                     |
| `@sytui/controllers`    | `packages/sytui` controller exports                                    | Keep stateful controllers in TypeScript; use semantic event batches and bounded streams.                                                                         |
| `@sytui/testing`        | `packages/testing`                                                     | Add headless Rust conformance driver, golden frames, and deterministic event injection.                                                                          |
| `@sytui/extension-sdk`  | `packages/sytui` extension API                                         | Keep manifest and policy types explicit and versioned.                                                                                                           |
| `@sytui/extension-host` | `packages/sytui` extension host                                        | Keep supervision and callback policy in TypeScript; native code exposes no extension authority.                                                                  |
| `@sytui/react`          | `packages/sytui-react` adapter, isolated                               | Preserve imports and contract tests; defer substantive adapter parity until core boundary is stable.                                                             |
| `@sytui/vue`            | `packages/sytui-vue` adapter, isolated                                 | Preserve imports and contract tests; defer lifecycle-specific work.                                                                                              |
| `@sytui/solid`          | `packages/sytui-solid` adapter, isolated                               | Preserve imports and contract tests; defer scheduler-specific work.                                                                                              |
| `examples/*`            | `examples/*`                                                           | Keep showcase, agent console, and PTY smoke as behavior fixtures; migrate each only in its named task.                                                           |
| `benchmarks/run.ts`     | `benchmarks/run.ts`                                                    | Keep one reusable harness and six representative workloads; do not add wrappers.                                                                                 |

## Existing Finding Disposition Matrix

The critique contains 77 ID-bearing finding headings. Every one is listed below. The matrix also accounts for contextual gates after the table.
Grouped IDs remain grouped exactly as written in the critique. The disposition
names are deliberately limited to the required categories.

| Finding                | Disposition                                                     | Migration task(s)                                | Required outcome                                                                                                                                                                                                                      |
| ---------------------- | --------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PERF-02                | Rust-owned and should be implemented correctly during migration | TASK-095, TASK-113                               | Prioritize input and frame deadlines without a repaint FIFO starving events.                                                                                                                                                          |
| PERF-01                | Rust-owned and should be implemented correctly during migration | TASK-081, TASK-085, TASK-087                     | Avoid complete frame materialization and repeated validation on every repaint.                                                                                                                                                        |
| PERF-03                | Rust-owned and should be implemented correctly during migration | TASK-083, TASK-084                               | Diff and encode once from retained cell state with bounded copies.                                                                                                                                                                    |
| PERF-04                | TypeScript-owned and still needs fixing                         | TASK-107, TASK-108, TASK-109                     | Preserve style state and make JSX draft lookup linear or keyed.                                                                                                                                                                       |
| PERF-05                | Rust-owned and should be implemented correctly during migration | TASK-074, TASK-075, TASK-077, TASK-078           | Centralize grapheme, width, and text-run caches.                                                                                                                                                                                      |
| PERF-06                | Rust-owned and should be implemented correctly during migration | TASK-068, TASK-069, TASK-072                     | Bound intrinsic layout work and avoid repeated expensive arithmetic.                                                                                                                                                                  |
| PERF-07                | Rust-owned and should be implemented correctly during migration | TASK-060, TASK-064, TASK-086                     | Use retained revisions and bounded cache admission rather than O(N) probes.                                                                                                                                                           |
| PERF-08/09             | Rust-owned and should be implemented correctly during migration | TASK-069, TASK-082, TASK-085                     | Make validation and composition operate on retained structures, not per-cell strings.                                                                                                                                                 |
| PERF-10                | TypeScript-owned and still needs fixing                         | TASK-079, TASK-110, TASK-127                     | Keep streaming storage bounded and avoid accidental full enumeration.                                                                                                                                                                 |
| PERF-11/12             | Rust-owned and should be implemented correctly during migration | TASK-086, TASK-034, TASK-088, TASK-143, TASK-157 | Weight Rust cache entries, evict by resident memory, report native resident memory at every approved milestone, and keep adapter tuning deferred until engine parity.                                                                 |
| INP-CRASH              | Test/contract requirement                                       | TASK-092, TASK-094, TASK-098, TASK-115           | Arrow bytes and public actions must never terminate a consumer.                                                                                                                                                                       |
| INT-02                 | TypeScript-owned and still needs fixing                         | TASK-111, TASK-112, TASK-113                     | Slow callbacks cannot own the only input lane; cancellation and queue policy are explicit.                                                                                                                                            |
| INT-01                 | Rust-owned and should be implemented correctly during migration | TASK-065, TASK-093, TASK-098                     | Orphan pointer records cannot create selection or bypass capture rules.                                                                                                                                                               |
| INT-03                 | TypeScript-owned and still needs fixing                         | TASK-119                                         | Escape resolution honors active modal and scope ownership.                                                                                                                                                                            |
| INT-04                 | Rust-owned and should be implemented correctly during migration | TASK-065, TASK-093, TASK-119                     | Captured release validates target generation and enabled state.                                                                                                                                                                       |
| INT-05                 | Rust-owned and should be implemented correctly during migration | TASK-065, TASK-082, TASK-119                     | Hit testing uses canonical paint, modal, and clipping order.                                                                                                                                                                          |
| INT-06                 | TypeScript-owned and still needs fixing                         | TASK-116                                         | Public touch types match the single-primary terminal input capability, expose capability inspection, and return bounded unsupported-contact outcomes.                                                                                 |
| INT-07/08              | TypeScript-owned and still needs fixing                         | TASK-117, TASK-100                               | Pending-prefix progress, help projection, overlap rules, transport/application timeout profiles, and native deadlines are explicit and coherent.                                                                                      |
| INT-09                 | TypeScript-owned and still needs fixing                         | TASK-071, TASK-119, TASK-121                     | Directional focus and horizontal scroll have deterministic keyboard routes.                                                                                                                                                           |
| INT-10/11              | TypeScript-owned and still needs fixing                         | TASK-123                                         | Editor feedback, word policy, and drag behavior have explicit TypeScript contracts.                                                                                                                                                   |
| INT-12                 | TypeScript-owned and still needs fixing                         | TASK-119                                         | Programmatic selection is modal-aware.                                                                                                                                                                                                |
| VIS-01                 | Rust-owned and should be implemented correctly during migration | TASK-070, TASK-082, TASK-085                     | Nested surfaces compose without holes or accidental canvas erasure.                                                                                                                                                                   |
| VIS-02                 | TypeScript-owned and still needs fixing                         | TASK-120, TASK-122                               | Collection focus is visible and semantic in every supported color mode.                                                                                                                                                               |
| VIS-03/06              | TypeScript-owned and still needs fixing                         | TASK-070, TASK-120, TASK-121                     | Responsive behavior is task-safe, not merely bounds-safe.                                                                                                                                                                             |
| VIS-04                 | TypeScript-owned and still needs fixing                         | TASK-120                                         | Monochrome preserves semantic state through non-color cues.                                                                                                                                                                           |
| VIS-05                 | TypeScript-owned and still needs fixing                         | TASK-120, TASK-121                               | Public roots establish a usable canvas by default.                                                                                                                                                                                    |
| VIS-07                 | TypeScript-owned and still needs fixing                         | TASK-108, TASK-120                               | Utility and theme cascade has one inspectable source of truth.                                                                                                                                                                        |
| VIS-08                 | TypeScript-owned and still needs fixing                         | TASK-121                                         | Public layout vocabulary exposes needed composition primitives.                                                                                                                                                                       |
| VIS-09                 | TypeScript-owned and still needs fixing                         | TASK-120                                         | Default recipes do not spend excessive terminal area on chrome.                                                                                                                                                                       |
| VIS-10                 | TypeScript-owned and still needs fixing                         | TASK-120, TASK-122                               | Visual states have a complete typed contract.                                                                                                                                                                                         |
| VIS-11                 | TypeScript-owned and still needs fixing                         | TASK-120                                         | Theme checks include readability and contrast policy.                                                                                                                                                                                 |
| VIS-12                 | TypeScript-owned and still needs fixing                         | TASK-121, TASK-122                               | Compound widgets expose geometry and composition seams.                                                                                                                                                                               |
| VIS-13                 | TypeScript-owned and still needs fixing                         | TASK-126                                         | A dev-only inspector emits scene, layout, paint, focus, and hit warnings plus deterministic ANSI, text, and PNG captures.                                                                                                             |
| VIS-14                 | Rust-owned and should be implemented correctly during migration | TASK-075, TASK-077, TASK-120                     | Glyph identity, width, and typography use one policy.                                                                                                                                                                                 |
| LC-01                  | Rust-owned and should be implemented correctly during migration | TASK-090, TASK-096, TASK-098                     | Cleanup is attempted even when failure callbacks fail.                                                                                                                                                                                |
| LC-02                  | Rust-owned and should be implemented correctly during migration | TASK-090, TASK-095, TASK-098                     | Synchronized-output recovery errors are surfaced, not swallowed.                                                                                                                                                                      |
| LC-03                  | TypeScript-owned and still needs fixing                         | TASK-127, TASK-136                               | Forced extension disposal is distinct from terminal termination.                                                                                                                                                                      |
| LC-04                  | Rust-owned and should be implemented correctly during migration | TASK-089, TASK-090                               | Unknown prior modes are represented and restored conservatively.                                                                                                                                                                      |
| LC-05                  | Rust-owned and should be implemented correctly during migration | TASK-090, TASK-097                               | Close status reflects teardown truth and timeout state.                                                                                                                                                                               |
| LC-06                  | Rust-owned and should be implemented correctly during migration | TASK-089, TASK-090                               | Low-level disposal closes and restores the terminal.                                                                                                                                                                                  |
| LC-07                  | TypeScript-owned and still needs fixing                         | TASK-090, TASK-115                               | Public errors use safe stable messages while retaining diagnostic causes internally.                                                                                                                                                  |
| LC-08                  | TypeScript-owned and still needs fixing                         | TASK-136                                         | Extension rate limits measure a time window, not one turn.                                                                                                                                                                            |
| LC-09/10               | TypeScript-owned and still needs fixing                         | TASK-124                                         | Media failures and visible text have explicit public boundaries with hostile-value and sanitization coverage.                                                                                                                         |
| LC-11                  | TypeScript-owned and still needs fixing                         | TASK-134, TASK-136, TASK-140                     | Manifest digests become trust decisions with fail-closed diagnostics.                                                                                                                                                                 |
| A-01                   | TypeScript-owned and still needs fixing                         | TASK-108, TASK-109                               | Public defaults retain style/compiler state.                                                                                                                                                                                          |
| A-02/A-03              | TypeScript-owned and still needs fixing                         | TASK-107, TASK-109                               | Projection and admission share one incremental scene transaction.                                                                                                                                                                     |
| A-04                   | TypeScript-owned and still needs fixing                         | TASK-107, TASK-110                               | Input attachments are indexed incrementally rather than traversed each render.                                                                                                                                                        |
| A-06                   | TypeScript-owned and still needs fixing                         | TASK-110, TASK-113, TASK-114                     | Incremental controls are reachable through the public facade.                                                                                                                                                                         |
| A-07                   | TypeScript-owned and still needs fixing                         | TASK-122, TASK-127                               | DataGrid virtualizes query work as well as visible output.                                                                                                                                                                            |
| A-08/A-17              | TypeScript-owned and still needs fixing                         | TASK-119, TASK-122                               | One authority and one naming contract govern state and props.                                                                                                                                                                         |
| A-09                   | TypeScript-owned and still needs fixing                         | TASK-119, TASK-122                               | Controller registration replaces a hard-coded dispatcher.                                                                                                                                                                             |
| A-10                   | TypeScript-owned and still needs fixing                         | TASK-127, TASK-136                               | Extension policy and manifest types survive adapter boundaries.                                                                                                                                                                       |
| A-11                   | TypeScript-owned and still needs fixing                         | TASK-007, TASK-108, TASK-120                     | Style and theme contracts have one versioned source.                                                                                                                                                                                  |
| A-13                   | Test/contract requirement                                       | TASK-007, TASK-134, TASK-137                     | Package and spec metadata form an honest revisioned surface.                                                                                                                                                                          |
| A-14/A-15/A-16         | TypeScript-owned and still needs fixing                         | TASK-109, TASK-120, TASK-121                     | Retained internals and configuration are narrowed behind public seams.                                                                                                                                                                |
| A-18/A-19/A-20         | TypeScript-owned and still needs fixing                         | TASK-110, TASK-113, TASK-114                     | Source transactions, repaint ownership, and local actions are explicit.                                                                                                                                                               |
| A-21/22/23/24          | TypeScript-owned and still needs fixing                         | TASK-007, TASK-107, TASK-108, TASK-137           | Dependency direction and cache ergonomics are explicit and tested.                                                                                                                                                                    |
| CAT-P1-001             | TypeScript-owned and still needs fixing                         | TASK-118                                         | Strict className contracts and official docs snippets compile against the public API.                                                                                                                                                 |
| CAT-P1-002             | TypeScript-owned and still needs fixing                         | TASK-121                                         | Public layout exposes supported core capabilities.                                                                                                                                                                                    |
| CAT-P1-003             | TypeScript-owned and still needs fixing                         | TASK-121, TASK-122                               | Widgets expose headless composition seams.                                                                                                                                                                                            |
| CAT-P1-004             | TypeScript-owned and still needs fixing                         | TASK-124                                         | Rich content and media use typed extension hooks and sanitized visible text.                                                                                                                                                          |
| CAT-P1-005             | TypeScript-owned and still needs fixing                         | TASK-122, TASK-127                               | DataGrid supports richer cells and bounded query paths.                                                                                                                                                                               |
| CAT-P1-006             | TypeScript-owned and still needs fixing                         | TASK-120, TASK-122                               | Theme recipes have a uniform paint opt-out.                                                                                                                                                                                           |
| CAT-P2-001/002/004/005 | TypeScript-owned and still needs fixing                         | TASK-119, TASK-120, TASK-123, TASK-125           | Controller, responsive, editor, and catalogue contracts are substantive typed API work; the catalogue lane owns a generated versioned JSON catalogue and compiles per-component examples and state fixtures without a one-off script. |
| F-01                   | Adapter-specific and deferred                                   | TASK-127, TASK-151                               | A real SyPi consumer adapter is a downstream integration, not a Rust engine dependency.                                                                                                                                               |
| F-02/F-08              | Rust-owned and should be implemented correctly during migration | TASK-089, TASK-090, TASK-096, TASK-114           | Terminal, signal, and job-control ownership have one lifecycle authority.                                                                                                                                                             |
| F-03/F-04              | Adapter-specific and deferred                                   | TASK-114, TASK-127, TASK-151                     | Existing SyPi component and input authorities are swapped only through an explicit adapter contract.                                                                                                                                  |
| F-05                   | TypeScript-owned and still needs fixing                         | TASK-110, TASK-113, TASK-127                     | Stream invalidation is batched and observable at SyPi scale.                                                                                                                                                                          |
| F-06/F-07              | Test/contract requirement                                       | TASK-007, TASK-134, TASK-137, TASK-141           | Packed checks cover the real graph and revisioned artifacts, not synthetic substitutes.                                                                                                                                               |
| F-09/F-10/F-12         | Adapter-specific and deferred                                   | TASK-127, TASK-132, TASK-151                     | Generic adapters and catalogue names are not counted as SyPi parity without a consumer contract.                                                                                                                                      |
| DGF-001                | Test/contract requirement                                       | TASK-005, TASK-098, TASK-115, TASK-148           | The hostile arrow-input fixture remains a release blocker.                                                                                                                                                                            |
| DGF-002                | Test/contract requirement                                       | TASK-005, TASK-119, TASK-132                     | Initial focus makes advertised shortcuts reachable.                                                                                                                                                                                   |
| DGF-003/DGF-004        | Test/contract requirement                                       | TASK-004, TASK-120, TASK-121, TASK-152           | Color composition and narrow layouts have deterministic golden coverage.                                                                                                                                                              |
| DGF-005                | Test/contract requirement                                       | TASK-034, TASK-088, TASK-143, TASK-157           | Tab-cycle latency and resident-memory checkpoints are measured at milestones 1, 2, 3, and final milestone 4.                                                                                                                          |
| DGF-006                | Test/contract requirement                                       | TASK-004, TASK-075, TASK-080, TASK-152           | Unicode and ZWJ geometry is checked in cell and screenshot goldens.                                                                                                                                                                   |
| DGF-007/DGF-008        | Test/contract requirement                                       | TASK-034, TASK-088, TASK-140, TASK-157           | Semantic tests and capture artifacts are reproducible release evidence.                                                                                                                                                               |
| DGF-009/010/011/012    | TypeScript-owned and still needs fixing                         | TASK-119, TASK-125, TASK-097, TASK-148           | Catalogue/accessibility, routing, and physical fixture paths are exercised through typed APIs and real terminal fixtures.                                                                                                             |

The following non-finding headings are also accounted for without adding work:
`Performance acceptance gate` is covered by TASK-034 and TASK-088; `Release
evidence is correctly fail-closed, but the gate is not green` is covered by
TASK-140 and TASK-157; `Catalogue and missing product primitives` is covered by
TASK-121 through TASK-132; `Minimum actual takeover bar` is covered by TASK-127,
TASK-151, and TASK-157; `Competitive bar and scope limits` is superseded by this
execution plan; and the four `Prioritized no-code-change pivot plan` headings are
superseded by the Rust-owned task map rather than executed as a second plan.

## Script and Tooling Policy

The extracted root surface remains intentionally small: `build`, `test`,
`typecheck`, `lint`, `format`, `format:check`, `check`, `clean`, `pack`, and one
`bench` entry point. A new script is permitted only when it is reusable and
called by a package script or CI. Task IDs, dates, evidence wrappers, signer
wrappers, admission layers, and one-off migration helpers are prohibited. The
existing benchmark remains one harness with representative workloads; no new
benchmark bureaucracy is allowed.

Rust tasks use the workspace formatter, linter, and test commands selected in
TASK-035, but those commands must be invoked by package or CI scripts rather
than copied into ad hoc task files. TypeScript keeps strict compiler settings,
Oxlint with warnings denied, Oxfmt, and Vitest. Package manifests declare their
own dependencies; root hoisting is not a contract. Lockfiles are regenerated
from extracted manifests and never copied from the old monorepo.

## Test Strategy

1. Freeze behavior before replacing a subsystem. TASK-002 through TASK-033
   define independent public, terminal, rendering, interaction, lifecycle, package,
   adapter, example, and accessibility contracts; TASK-034 records the existing
   reusable benchmark only after those contracts exist.
2. Rust crates require deterministic unit tests for each data structure, golden
   tests for frames and ANSI, property or fuzz tests for protocol and parser
   inputs, and integration tests for lifecycle boundaries. No test uses network,
   credentials, locale, wall clock, uncontrolled randomness, or user state.
3. The TS harness injects terminal bytes, dimensions, clocks, callbacks, and
   cancellation. It asserts semantic event batches, mutation atomicity, visual
   output, focus, restoration, and error boundaries. Every changed public
   package keeps import, type, pack, and example coverage.
4. Checkpoints run `npm run check`, Rust workspace check, package/export tests,
   and supported Node smoke tests plus the tested Bun negative-loader path.
   Platform-specific terminal tests are guarded by explicit capability fixtures, never silently skipped on supported
   targets.
5. Performance is measured only four times: before the first hot TypeScript
   replacement, after headless Rust integration, before deleting the TypeScript
   engine, and for final release validation. At each checkpoint use only initial
   render, small update, large list update, input-to-visible-update latency,
   Unicode-heavy layout, and long-session memory. Results guide fixes but do not
   reopen the migration decision.
6. A failed check blocks the owning task with the command and remedy. It cannot
   be hidden by a suppression, a weaker test, a new wrapper, or a changed
   baseline.

## Sprints

### Sprint 1: Extracted baseline and behavioral contract

Tasks in this sprint: TASK-001, TASK-002, TASK-003, TASK-004, TASK-005, TASK-006, TASK-007, TASK-008, TASK-009, TASK-010, TASK-011, TASK-012, TASK-013, TASK-014, TASK-015, TASK-016, TASK-017, TASK-018, TASK-019, TASK-020, TASK-021, TASK-022, TASK-023, TASK-024, TASK-025, TASK-026, TASK-027, TASK-028, TASK-029, TASK-030, TASK-031, TASK-032, TASK-033, TASK-034. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-001] Freeze baseline inventory and behavior manifest

- **Status:** Pending
- **Agent:** orchestrator
- **Difficulty:** Expert
- **Goal:** Record the extracted package, example, script, API, and test baseline.
- **Owned files/areas:** PLAN.md baseline references; extracted repository metadata
- **Changes:** Record commit, package exports, examples, scripts, supported runtimes, and current green checks without changing source.
- **Tests:** Review manifests, exports, check output, and repository status.
- **Acceptance:** Baseline commit and behavior inventory are reproducible from a clean checkout.
- **Depends on:** None
- **Conflict risk:** Low
- **Merge order:** Any

### [TASK-002] Freeze public API and type contract

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Turn current public TypeScript exports and strict type behavior into fixtures.
- **Owned files/areas:** packages/sytui-testing/test/public-api-contract.test.ts; public type fixtures
- **Changes:** Add API snapshots, type fixtures, and compatibility expectations for facade, JSX, primitives, widgets, themes, and controllers.
- **Tests:** Public import, declaration, and strict type tests.
- **Acceptance:** Every supported public entry has a deterministic compatibility fixture.
- **Depends on:** TASK-001
- **Conflict risk:** Medium
- **Merge order:** After TASK-001

### [TASK-003] Freeze terminal lifecycle contract

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Specify terminal ownership, restore, raw mode, signals, capabilities, and close outcomes.
- **Owned files/areas:** packages/sytui-testing/test/terminal-lifecycle-contract.test.ts; lifecycle fixtures
- **Changes:** Capture success, callback failure, timeout, partial restore, unknown mode, signal, and job-control behavior as tests and fixtures.
- **Tests:** Injected stdio and signal lifecycle tests.
- **Acceptance:** Lifecycle outcomes and error visibility are asserted without a real terminal.
- **Depends on:** TASK-001
- **Conflict risk:** High
- **Merge order:** After TASK-001

### [TASK-004] Freeze frame and cell behavior

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Record retained cell, cursor, clipping, and frame behavior that Rust must reproduce.
- **Owned files/areas:** packages/sytui-testing/test/frame-golden.test.ts; frame fixture inputs
- **Changes:** Capture cells, continuation cells, cursor, clipping, scroll, color, monochrome, and incremental frame fixtures without Unicode or ANSI encoder ownership.
- **Tests:** Headless cell and frame golden tests for representative dimensions.
- **Acceptance:** Frame fixtures cover nested surfaces, narrow layouts, cursor state, and incremental updates.
- **Depends on:** TASK-001
- **Conflict risk:** High
- **Merge order:** After TASK-001

### [TASK-005] Freeze interaction and event contract

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Specify semantic keyboard, pointer, focus, modal, capture, resize, and cancellation behavior.
- **Owned files/areas:** packages/sytui-testing/test/interaction-contract.test.ts; controller contract fixtures
- **Changes:** Define ordered input batches, active scope rules, pointer capture, directional focus, scroll keys, and callback cancellation.
- **Tests:** Deterministic injected input and focus tests.
- **Acceptance:** Every event class has ordering, ownership, cancellation, and malformed-input expectations.
- **Depends on:** TASK-001
- **Conflict risk:** High
- **Merge order:** After TASK-001

### [TASK-006] Freeze extension, error, and security contract

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Specify safe errors, extension disposal, rate limits, manifests, digests, and notices.
- **Owned files/areas:** packages/sytui-testing/test/extension-error-contract.test.ts; extension fixtures
- **Changes:** Document typed policy boundaries, failure classes, cleanup precedence, digest decisions, and visible error redaction.
- **Tests:** Policy, disposal, error, rate, and manifest tests with fake clocks.
- **Acceptance:** Extension and lifecycle contracts fail closed and expose no arbitrary cause text.
- **Depends on:** TASK-001
- **Conflict risk:** High
- **Merge order:** After TASK-001

### [TASK-007] Freeze package, spec, and revision contract

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Make package metadata, spec revisions, lockfile rules, and exports explicit.
- **Owned files/areas:** packages/sytui-testing/test/package-spec-contract.test.ts; package and spec fixtures
- **Changes:** Record major.minor revision semantics, exact internal pins, package export maps, notices, and generated artifact checks.
- **Tests:** Manifest, pack, export, and lockfile consistency tests.
- **Acceptance:** A clean install can verify every package without accidental root hoisting.
- **Depends on:** TASK-001
- **Conflict risk:** Medium
- **Merge order:** After TASK-001

### [TASK-008] Freeze Unicode and text behavior

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** High
- **Goal:** Record grapheme, width, wrapping, truncation, and ZWJ behavior.
- **Owned files/areas:** packages/sytui-testing/test/unicode-golden.test.ts
- **Changes:** Capture Unicode text fixtures without editing frame or ANSI fixtures.
- **Tests:** Grapheme, width, wrapping, combining, and ZWJ golden tests.
- **Acceptance:** Unicode policy is explicit and cell geometry is reproducible.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-009] Freeze ANSI and cursor behavior

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Record encoder, style transition, clear, and cursor behavior.
- **Owned files/areas:** packages/sytui-testing/test/ansi-golden.test.ts
- **Changes:** Capture ANSI bytes and cursor fixtures without editing cell or Unicode fixtures.
- **Tests:** ANSI, monochrome, cursor, reset, and capability golden tests.
- **Acceptance:** ANSI output and cursor state are deterministic.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-010] Freeze layout geometry behavior

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** High
- **Goal:** Record constraints, intrinsic sizing, rounding, and overflow behavior.
- **Owned files/areas:** packages/sytui-testing/test/layout-golden.test.ts
- **Changes:** Capture geometry fixtures without editing frame or text fixtures.
- **Tests:** Constraint, intrinsic, narrow, rounding, and overflow tests.
- **Acceptance:** Layout expectations are deterministic and bounds-safe.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-011] Freeze clipping and scroll behavior

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Record nested clip, viewport, and scroll behavior.
- **Owned files/areas:** packages/sytui-testing/test/clip-scroll-golden.test.ts
- **Changes:** Capture clip and scroll fixtures as a separate contract.
- **Tests:** Nested clip, negative offset, scroll range, and visibility tests.
- **Acceptance:** Clipping and scroll expectations are explicit.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-012] Freeze focus candidate behavior

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Record focus scope, directional, modal, and disabled behavior.
- **Owned files/areas:** packages/sytui-testing/test/focus-contract.test.ts
- **Changes:** Capture focus fixtures independently from input parser fixtures.
- **Tests:** Directional, modal, disabled, empty, and tie-break tests.
- **Acceptance:** Focus ownership and candidate ordering are reproducible.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-013] Freeze pointer capture behavior

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Record pointer target, capture, orphan, and resize behavior.
- **Owned files/areas:** packages/sytui-testing/test/pointer-contract.test.ts
- **Changes:** Capture pointer fixtures without changing controller implementation.
- **Tests:** Press, move, release, orphan, capture, and resize tests.
- **Acceptance:** Pointer behavior has a deterministic contract.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-014] Freeze keyboard parser behavior

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** High
- **Goal:** Record escape sequences, prefixes, timeouts, and malformed input behavior.
- **Owned files/areas:** packages/sytui-testing/test/keyboard-parser-contract.test.ts
- **Changes:** Capture raw keyboard bytes and semantic expectations.
- **Tests:** Arrow, prefix, timeout, paste, malformed, and split-buffer tests.
- **Acceptance:** Normal input cannot terminate a consumer.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-015] Freeze signal and job-control behavior

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Record suspend, resume, signal, and terminal ownership behavior.
- **Owned files/areas:** packages/sytui-testing/test/signal-contract.test.ts
- **Changes:** Capture lifecycle transitions independently from terminal mode implementation.
- **Tests:** Injected signal and job-control tests.
- **Acceptance:** Signal ownership and restore ordering are explicit.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-016] Freeze package export behavior

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Record public package names, entry points, and type exports.
- **Owned files/areas:** packages/sytui-testing/test/package-exports-contract.test.ts
- **Changes:** Capture imports and declaration expectations for every public package.
- **Tests:** Import, declaration, and export-map tests.
- **Acceptance:** Public names and entry points are reproducible.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-017] Freeze facade documentation contracts

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Record documented facade, quickstart, and API examples.
- **Owned files/areas:** packages/sytui-testing/test/facade-docs-contract.test.ts
- **Changes:** Exercise documented facade examples under strict TypeScript.
- **Tests:** Docs example typecheck and import tests.
- **Acceptance:** Documented facade examples compile and run.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-018] Freeze React adapter contract

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Record React adapter import and lifecycle surface without stabilizing internals.
- **Owned files/areas:** packages/sytui-testing/test/react-adapter-contract.test.ts
- **Changes:** Capture isolated React adapter public imports and types.
- **Tests:** React adapter import, type, and pack tests.
- **Acceptance:** Adapter source is preserved behind an explicit contract.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-019] Freeze Vue adapter contract

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Record Vue adapter import and lifecycle surface without stabilizing internals.
- **Owned files/areas:** packages/sytui-testing/test/vue-adapter-contract.test.ts
- **Changes:** Capture isolated Vue adapter public imports and types.
- **Tests:** Vue adapter import, type, and pack tests.
- **Acceptance:** Adapter source is preserved behind an explicit contract.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-020] Freeze Solid adapter contract

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Record Solid adapter import and lifecycle surface without stabilizing internals.
- **Owned files/areas:** packages/sytui-testing/test/solid-adapter-contract.test.ts
- **Changes:** Capture isolated Solid adapter public imports and types.
- **Tests:** Solid adapter import, type, and pack tests.
- **Acceptance:** Adapter source is preserved behind an explicit contract.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-021] Freeze stream source contract

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Record append, trim, visible-window, and invalidation behavior.
- **Owned files/areas:** packages/sytui-testing/test/stream-contract.test.ts
- **Changes:** Capture bounded stream fixtures without changing controller source code.
- **Tests:** Append, trim, visible-range, and burst invalidation tests.
- **Acceptance:** Streams never require full enumeration.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-022] Freeze DataGrid contract

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Record rich cell, query, virtualization, and selection behavior.
- **Owned files/areas:** packages/sytui-testing/test/data-grid-contract.test.ts
- **Changes:** Capture DataGrid behavior independently from other widgets.
- **Tests:** Rich cells, bounded query, visible range, focus, and selection tests.
- **Acceptance:** DataGrid contract is explicit.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-023] Freeze editor contract

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Record text editing, word navigation, selection, and drag behavior.
- **Owned files/areas:** packages/sytui-testing/test/editor-contract.test.ts
- **Changes:** Capture editor behavior independently from collection widgets.
- **Tests:** Cursor, word policy, selection, feedback, and drag tests.
- **Acceptance:** Editor behavior is typed and reproducible.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-024] Freeze rich content contract

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Record markdown, code, transcript, media, and extension hook behavior.
- **Owned files/areas:** packages/sytui-testing/test/rich-content-contract.test.ts
- **Changes:** Capture rich content boundaries independently from editor fixtures.
- **Tests:** Markdown, code, transcript, media failure, and extension tests.
- **Acceptance:** Rich content limits and extension seams are explicit.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-025] Freeze theme and semantic state contract

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Record theme readability, state recipes, and monochrome semantics.
- **Owned files/areas:** packages/sytui-testing/test/theme-contract.test.ts
- **Changes:** Capture theme and semantic state fixtures independently from frame bytes.
- **Tests:** Contrast, no-color, focus, error, warning, and success tests.
- **Acceptance:** Themes preserve semantic state without color.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-026] Freeze style cascade contract

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Record style references, utility cascade, and paint ownership.
- **Owned files/areas:** packages/sytui-testing/test/style-contract.test.ts
- **Changes:** Capture style composition and opt-out behavior.
- **Tests:** Cascade, deduplication, inheritance, and opt-out tests.
- **Acceptance:** Style ownership is inspectable.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-027] Freeze public pointer capability types

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Record the actual Node host pointer and touch capability surface.
- **Owned files/areas:** packages/sytui-testing/test/pointer-capability-contract.test.ts
- **Changes:** Capture public type and capability expectations without changing parser code.
- **Tests:** Type-level and capability fixture tests.
- **Acceptance:** Public types do not overstate host support.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-028] Freeze extension supervision contract

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** High
- **Goal:** Record extension disposal, rate, manifest, and error boundaries.
- **Owned files/areas:** packages/sytui-testing/test/extension-contract.test.ts
- **Changes:** Capture policy fixtures independently from implementation.
- **Tests:** Disposal, rate, digest, error, and redaction tests.
- **Acceptance:** Extension policy fails closed.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-029] Freeze deterministic testing harness contract

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Record injected clock, terminal, event, and frame harness boundaries.
- **Owned files/areas:** packages/sytui-testing/test/harness-contract.test.ts
- **Changes:** Capture harness API and no-global-state expectations.
- **Tests:** Fake clock, terminal, event, frame, and cleanup tests.
- **Acceptance:** Tests can run credentialless and networkless.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-030] Freeze showcase behavior fixture

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Record showcase imports, commands, focus, narrow, and Unicode behavior.
- **Owned files/areas:** packages/sytui-testing/test/showcase-contract.test.ts
- **Changes:** Capture showcase fixture expectations without modifying the example.
- **Tests:** Showcase build, import, command, and golden tests.
- **Acceptance:** Showcase remains a useful behavior fixture.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-031] Freeze agent-console behavior fixture

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Record agent console stream, command, and rendering behavior.
- **Owned files/areas:** packages/sytui-testing/test/agent-console-contract.test.ts
- **Changes:** Capture agent-console fixture expectations without modifying the example.
- **Tests:** Agent console build, stream, input, and golden tests.
- **Acceptance:** Agent console remains a useful behavior fixture.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-032] Freeze PTY smoke contract

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Record PTY lifecycle and guarded physical smoke expectations.
- **Owned files/areas:** packages/sytui-testing/test/pty-contract.test.ts
- **Changes:** Capture PTY smoke setup and explicit unsupported-runtime behavior.
- **Tests:** Static PTY checks and guarded physical smoke tests.
- **Acceptance:** PTY smoke has an explicit supported-runtime guard.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-033] Freeze attribution and release contract

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Record license, notices, checksums, and clean release expectations.
- **Owned files/areas:** packages/sytui-testing/test/provenance-contract.test.ts
- **Changes:** Capture inherited attribution and release metadata requirements.
- **Tests:** Attribution, notices, checksum, and clean-tree tests.
- **Acceptance:** No attribution or provenance requirement is implicit.
- **Depends on:** TASK-001
- **Conflict risk:** Low
- **Merge order:** After TASK-001

### [TASK-034] Run the baseline benchmark after contract lanes

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Make the existing six-workload harness the only migration performance baseline after correctness contracts are frozen.
- **Owned files/areas:** benchmarks/run.ts; benchmark result fixtures
- **Changes:** Normalize injected clock, dimensions, input, Unicode, list, and memory workloads and record baseline output.
- **Tests:** Run each workload deterministically twice with stable labels.
- **Acceptance:** One reusable harness reports all six workloads and no new wrapper files exist.
- **Depends on:** TASK-002, TASK-003, TASK-004, TASK-005, TASK-006, TASK-007, TASK-008, TASK-009, TASK-010, TASK-011, TASK-012, TASK-013, TASK-014, TASK-015, TASK-016, TASK-017, TASK-018, TASK-019, TASK-020, TASK-021, TASK-022, TASK-023, TASK-024, TASK-025, TASK-026, TASK-027, TASK-028, TASK-029, TASK-030, TASK-031, TASK-032, TASK-033
- **Conflict risk:** Low
- **Merge order:** After TASK-002, TASK-003, TASK-004, TASK-005, TASK-006, TASK-007, TASK-008, TASK-009, TASK-010, TASK-011, TASK-012, TASK-013, TASK-014, TASK-015, TASK-016, TASK-017, TASK-018, TASK-019, TASK-020, TASK-021, TASK-022, TASK-023, TASK-024, TASK-025, TASK-026, TASK-027, TASK-028, TASK-029, TASK-030, TASK-031, TASK-032, TASK-033

### Sprint 2: Rust workspace and thin N-API loader

Tasks in this sprint: TASK-035, TASK-036, TASK-037, TASK-038, TASK-039, TASK-040, TASK-041, TASK-042, TASK-043, TASK-044, TASK-045, TASK-046, TASK-047, TASK-048, TASK-049, TASK-050. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-035] Create the Rust workspace boundary

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Create the root Rust workspace boundary without owning crate manifests.
- **Owned files/areas:** Cargo.toml workspace manifest; rust-toolchain.toml
- **Changes:** Add the root workspace members policy, edition/toolchain policy, shared feature policy, and license metadata; individual crate Cargo.toml files belong to the explicit bootstrap tasks below.
- **Tests:** Cargo metadata, formatting, workspace-membership, and dependency-direction tests.
- **Acceptance:** The root workspace resolves with no implicit crate-manifest ownership and no TypeScript or framework dependency in engine crates.
- **Depends on:** TASK-002, TASK-003, TASK-007
- **Conflict risk:** High
- **Merge order:** After TASK-002, TASK-003, TASK-007

### [TASK-036] Create the protocol crate manifest

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Own the protocol crate manifest before any protocol source is added.
- **Owned files/areas:** crates/sytui-protocol/Cargo.toml
- **Changes:** Add package metadata, features, minimal dependency declarations, and license metadata; do not edit the root workspace or protocol source.
- **Tests:** Cargo metadata, dependency-direction, and manifest-format tests.
- **Acceptance:** The protocol manifest resolves under the root workspace and has no Node or framework dependency.
- **Depends on:** TASK-035
- **Conflict risk:** Low
- **Merge order:** After TASK-035

### [TASK-037] Create the engine crate manifest

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** High
- **Goal:** Own the engine crate manifest before the framework-neutral engine shell.
- **Owned files/areas:** crates/sytui-engine/Cargo.toml
- **Changes:** Add engine package metadata, feature declarations, minimal dependencies, and license metadata; do not edit root workspace or engine source.
- **Tests:** Cargo metadata, no-framework-dependency, and manifest-format tests.
- **Acceptance:** The engine manifest resolves independently and exposes no Node, Bun, JSX, or terminal dependency.
- **Depends on:** TASK-035
- **Conflict risk:** Low
- **Merge order:** After TASK-035

### [TASK-038] Create the terminal crate manifest

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Own the terminal crate manifest before lifecycle and parser shells.
- **Owned files/areas:** crates/sytui-terminal/Cargo.toml
- **Changes:** Add terminal package metadata, feature declarations, injected-IO dependency policy, and license metadata; do not edit root workspace or terminal source.
- **Tests:** Cargo metadata, fake-IO feature, and manifest-format tests.
- **Acceptance:** The terminal manifest resolves without Node, N-API, or framework dependencies.
- **Depends on:** TASK-035
- **Conflict risk:** Low
- **Merge order:** After TASK-035

### [TASK-039] Create the N-API crate manifest

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** High
- **Goal:** Own the binding crate manifest and isolate all Node-API dependencies.
- **Owned files/areas:** crates/sytui-napi/Cargo.toml
- **Changes:** Add N-API package metadata, binding-only dependencies, feature declarations, and license metadata; do not edit engine, terminal, or root manifests.
- **Tests:** Cargo metadata, feature isolation, and manifest-format tests.
- **Acceptance:** Only the binding crate declares N-API dependencies and the manifest resolves under the workspace.
- **Depends on:** TASK-035
- **Conflict risk:** Medium
- **Merge order:** After TASK-035

### [TASK-040] Create the native package manifest

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Own the standalone native package metadata before loader smoke.
- **Owned files/areas:** packages/native/package.json
- **Changes:** Add the package name, exports, files, runtime declarations, exact internal pins, and package-manager metadata without editing other package manifests.
- **Tests:** Fresh-install, package-export, pack, and dependency-graph tests.
- **Acceptance:** The native package declares every direct dependency it uses and has no install-time script.
- **Depends on:** TASK-035
- **Conflict risk:** Low
- **Merge order:** After TASK-035

### [TASK-041] Create native TypeScript and build configuration

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Own native package compiler and build configuration before loader smoke.
- **Owned files/areas:** packages/native/tsconfig.json; packages/native/tsconfig.build.json; packages/native/build.config.ts
- **Changes:** Add strict compiler, declaration, bundling, and artifact-entry configuration for packages/native; do not edit loader source or root TypeScript references.
- **Tests:** Strict typecheck, build-config, declaration, and clean-package tests.
- **Acceptance:** Native configuration builds the loader package without hidden root paths or framework assumptions.
- **Depends on:** TASK-035
- **Conflict risk:** Low
- **Merge order:** After TASK-035

### [TASK-042] Define the core package boundary and temporary facade

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Map current packages/sytui-core to target packages/core without changing its public package name.
- **Owned files/areas:** packages/sytui-core/package.json; packages/core/package.json; packages/core/src/index.ts; core export fixtures
- **Changes:** Define public name @sytui/core, target directory, temporary re-export facade source entry at packages/core/src/index.ts, dependency direction, export compatibility, and deletion point at TASK-149 after native parity, retained facade migration, and old-engine cleanup. Until this task merges, all core ownership remains under packages/sytui-core.
- **Tests:** Current-path import, target-path source-entry import, target-path export, strict type, and dependency-direction tests.
- **Acceptance:** @sytui/core has one documented public name, a working temporary source facade, no reverse dependency, and a named deletion task.
- **Depends on:** TASK-035, TASK-007
- **Conflict risk:** High
- **Merge order:** After TASK-035, TASK-007

### [TASK-043] Define the testing package boundary and temporary facade

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Map current packages/sytui-testing to target packages/testing without losing conformance entry points.
- **Owned files/areas:** packages/sytui-testing/package.json; packages/testing/package.json; packages/testing/src/index.ts; testing export fixtures
- **Changes:** Define public name @sytui/testing, target directory, temporary re-export facade source entry at packages/testing/src/index.ts, dependency direction, export compatibility, and deletion point at TASK-149 after native parity, retained testing-source migration, and old-engine cleanup. Until this task merges, all testing ownership remains under packages/sytui-testing.
- **Tests:** Current-path import, target-path source-entry import, target-path export, pack, and harness tests.
- **Acceptance:** @sytui/testing has one documented public name, a working temporary source facade, no reverse dependency, and a named deletion task.
- **Depends on:** TASK-035, TASK-007
- **Conflict risk:** Medium
- **Merge order:** After TASK-035, TASK-007

### [TASK-044] Define the engine crate API shell

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Establish a framework-neutral Rust engine entry surface.
- **Owned files/areas:** crates/sytui-engine/src/lib.rs; engine module shell
- **Changes:** Add opaque engine state and typed error/result shells without Node, Bun, JSX, or terminal imports.
- **Tests:** Rust unit test for construction, error classification, and feature isolation.
- **Acceptance:** Engine crate compiles standalone and exposes no binding-specific symbols.
- **Depends on:** TASK-035, TASK-037
- **Conflict risk:** Medium
- **Merge order:** After TASK-035, TASK-037

### [TASK-045] Define the terminal crate API shell

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** High
- **Goal:** Establish terminal lifecycle and byte-stream ownership without rendering logic.
- **Owned files/areas:** crates/sytui-terminal/src/lib.rs; terminal module shell
- **Changes:** Add typed terminal session, capabilities, byte input, resize, and restore shells with injected IO traits.
- **Tests:** Rust unit tests using fake IO and capability fixtures.
- **Acceptance:** Terminal crate compiles without Node or engine implementation dependencies.
- **Depends on:** TASK-035, TASK-038
- **Conflict risk:** Medium
- **Merge order:** After TASK-035, TASK-038

### [TASK-046] Build the thin N-API binding loader

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Expose a minimal native handle and batch entry points through Node-API.
- **Owned files/areas:** crates/sytui-napi/src/lib.rs; packages/native/src/index.ts
- **Changes:** Add binding module shape, opaque handles, load errors, and typed TS declarations against the explicit native manifests; do not expose protocol bytes publicly.
- **Tests:** Binding construction, disposal, unsupported-platform, and malformed-call tests.
- **Acceptance:** Node can load and dispose a no-op native handle through one thin boundary.
- **Depends on:** TASK-035, TASK-036, TASK-037, TASK-038, TASK-039, TASK-040, TASK-041, TASK-044, TASK-045
- **Conflict risk:** High
- **Merge order:** After TASK-035, TASK-036, TASK-037, TASK-038, TASK-039, TASK-040, TASK-041, TASK-044, TASK-045

### [TASK-047] Define Node loading and Bun negative policy

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Make Node loading deterministic and the explicitly unsupported Bun failure actionable.
- **Owned files/areas:** packages/native/src/loader.ts; runtime-selection tests
- **Changes:** Implement Node runtime detection, Node-API artifact lookup, supported ABI checks, and actionable failure messages. Detect Bun explicitly as unsupported for this migration and return the tested negative-loader remedy; do not add install scripts.
- **Tests:** Node loader tests plus Bun negative-loader tests with fake platform and runtime metadata.
- **Acceptance:** Node 22-24 selects one artifact path; Bun and unsupported targets fail deterministically with the documented remedy.
- **Depends on:** TASK-046, TASK-040, TASK-041
- **Conflict risk:** High
- **Merge order:** After TASK-046, TASK-040, TASK-041

### [TASK-048] Define native features and ABI policy

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Pin the supported Node-API ABI and optional terminal capabilities.
- **Owned files/areas:** packages/native/abi.json; native feature policy fixtures
- **Changes:** Add N-API ABI metadata and feature names in the binding crate only; do not edit packages/native loader files or engine behavior.
- **Tests:** Binding feature matrix and ABI compatibility tests.
- **Acceptance:** Every enabled binding feature has a documented capability and no framework feature leaks into Rust engine crates.
- **Depends on:** TASK-039, TASK-040
- **Conflict risk:** Medium
- **Merge order:** After TASK-039, TASK-040

### [TASK-049] Add Rust quality gates to CI

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Run formatting, lint, unit tests, and metadata checks for the workspace.
- **Owned files/areas:** .github/workflows; root package scripts only where reusable
- **Changes:** Add one reusable Rust check command and a minimal CI lane; preserve existing TS checks.
- **Tests:** CI command dry run and clean-worktree check.
- **Acceptance:** Rust quality checks are invoked by CI, not task-specific scripts.
- **Depends on:** TASK-035
- **Conflict risk:** Low
- **Merge order:** After TASK-035

### [TASK-050] Verify workspace and loader smoke

- **Status:** Pending
- **Agent:** orchestrator
- **Difficulty:** High
- **Goal:** Integrate the empty workspace and thin loader before protocol work.
- **Owned files/areas:** integration branch; package lock and CI records
- **Changes:** Merge the actual root workspace, six explicit bootstrap manifest/config tasks, package-boundary facades, API shells, loader, runtime policy, ABI policy, and CI in dependency order; record task status.
- **Tests:** Cargo check, npm check, Node loader smoke, and clean install.
- **Acceptance:** Workspace and loader are green with no protocol or rendering implementation yet.
- **Depends on:** TASK-035, TASK-042, TASK-043, TASK-036, TASK-037, TASK-038, TASK-039, TASK-040, TASK-041, TASK-044, TASK-045, TASK-046, TASK-047, TASK-048, TASK-049
- **Conflict risk:** Medium
- **Merge order:** After TASK-035, TASK-042, TASK-043, TASK-036, TASK-037, TASK-038, TASK-039, TASK-040, TASK-041, TASK-044, TASK-045, TASK-046, TASK-047, TASK-048, TASK-049

### Sprint 3: Mutation and event protocols

Tasks in this sprint: TASK-051, TASK-052, TASK-053, TASK-054, TASK-055, TASK-056, TASK-057, TASK-058, TASK-059. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-051] Define mutation protocol schema

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Specify versioned structural, property, text, and deletion mutations.
- **Owned files/areas:** crates/sytui-protocol/src/mutation.rs; mutation schema fixtures
- **Changes:** Add discriminated structural, property, text, and deletion mutation records, node references, generations, and transaction IDs without editing event or manifest files.
- **Tests:** Schema serialization and invalid-record tests.
- **Acceptance:** Schema is framework-neutral, versioned, and rejects partial records.
- **Depends on:** TASK-035, TASK-050
- **Conflict risk:** High
- **Merge order:** After TASK-035, TASK-050

### [TASK-052] Define semantic event protocol schema

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Specify keyboard, pointer, resize, capability, lifecycle, and diagnostic events.
- **Owned files/areas:** crates/sytui-protocol/src/event.rs; event schema fixtures
- **Changes:** Add typed keyboard, pointer, resize, capability, lifecycle, and diagnostic records without editing mutation or spec manifest files.
- **Tests:** Schema round-trip and invalid-event tests.
- **Acceptance:** Events contain no callback or framework object and preserve ordering metadata.
- **Depends on:** TASK-035, TASK-050
- **Conflict risk:** High
- **Merge order:** After TASK-035, TASK-050

### [TASK-053] Implement private batch encoding

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Encode mutation and event batches efficiently behind a private versioned boundary.
- **Owned files/areas:** crates/sytui-protocol/src/encoding.rs; TypeScript codec adapter
- **Changes:** Implement the private length-prefixed little-endian binary encoding for mutation and event batches, bounds checks, and copy ownership; keep the bytes private to the binding.
- **Tests:** Round-trip, truncation, size, and fuzz tests.
- **Acceptance:** A batch crosses once, rejects malformed input atomically, and has no per-cell API.
- **Depends on:** TASK-051, TASK-052
- **Conflict risk:** High
- **Merge order:** After TASK-051, TASK-052

### [TASK-054] Build the TypeScript mutation batch builder

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Collect reconciliation changes into one typed commit batch.
- **Owned files/areas:** packages/core/src/mutation-builder.ts; packages/sytui-jsx/src/mutation-adapter.ts
- **Changes:** Add structural, style, text, and property builders with deterministic ordering and deduplication.
- **Tests:** Mutation ordering, duplicate-property, and empty-batch tests.
- **Acceptance:** One frame produces one typed batch with no drawCell or drawText crossing.
- **Depends on:** TASK-051, TASK-053
- **Conflict risk:** High
- **Merge order:** After TASK-051, TASK-053

### [TASK-055] Build the TypeScript semantic event decoder

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Decode native event batches into safe TypeScript records.
- **Owned files/areas:** packages/native/src/event-decoder.ts; packages/core/src/event-types.ts
- **Changes:** Decode, validate, sequence, and reject unsupported revisions without invoking callbacks.
- **Tests:** Malformed, reordered, duplicate, and unknown-event tests.
- **Acceptance:** Decoder returns typed records and never executes user code.
- **Depends on:** TASK-052, TASK-053
- **Conflict risk:** High
- **Merge order:** After TASK-052, TASK-053

### [TASK-056] Define commit atomicity and acknowledgements

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Make mutation commit, rejection, and acknowledgement semantics explicit.
- **Owned files/areas:** crates/sytui-protocol/src/ack.rs; packages/core/src/commit-result.ts
- **Changes:** Add transaction IDs, accepted revisions, structured rejection diagnostics, and retry policy.
- **Tests:** Atomic apply/reject tests and retry tests.
- **Acceptance:** A rejected batch leaves the previous committed tree and frame unchanged.
- **Depends on:** TASK-053, TASK-054, TASK-055
- **Conflict risk:** High
- **Merge order:** After TASK-053, TASK-054, TASK-055

### [TASK-057] Freeze private FFI representation and thread ownership

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Make every native boundary decision exact before N-API session integration.
- **Owned files/areas:** crates/sytui-napi/src/ffi.rs; packages/native/src/ffi-types.ts; private FFI contract fixtures
- **Changes:** Choose the private length-prefixed little-endian binary records carried in Uint8Array views; borrow input bytes only during a synchronous call, decode once, and copy each polled output batch once into a JS-owned Uint8Array. Define Rust-owned session-thread state, main-thread N-API handoff, max batch bytes/events, revision and bounds validation, disposal, and no callback under locks. No binary bytes or protocol types are public API.
- **Tests:** ArrayBuffer lifetime, max-size, malformed revision, stale generation, dispose, thread handoff, and one-copy budget tests.
- **Acceptance:** The representation, ownership, copy limit, polling model, thread handoff, validation, and disposal rules are executable and leave no FFI choice unresolved.
- **Depends on:** TASK-046, TASK-053, TASK-056
- **Conflict risk:** High
- **Merge order:** After TASK-046, TASK-053, TASK-056

### [TASK-058] Add protocol property and fuzz coverage

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Exercise batch codecs and schema invariants beyond hand-authored examples.
- **Owned files/areas:** crates/sytui-protocol/tests/properties.rs; packages/sytui-testing/test/protocol-fuzz.test.ts
- **Changes:** Add bounded generators for nodes, styles, text, events, truncation, and unknown revisions.
- **Tests:** Property, fuzz-seed replay, and deterministic corpus tests.
- **Acceptance:** All seeded failures reproduce without network, wall clock, or random global state.
- **Depends on:** TASK-053, TASK-055, TASK-056
- **Conflict risk:** Medium
- **Merge order:** After TASK-053, TASK-055, TASK-056

### [TASK-059] Gate protocol revisions and artifacts

- **Status:** Pending
- **Agent:** reviewer
- **Difficulty:** High
- **Goal:** Prevent accidental wire or spec drift during later sprints.
- **Owned files/areas:** spec/manifest.json; generated protocol artifacts; CI revision gate report
- **Changes:** Read-only review gate for revision/hash changes and migration error messages; implementation changes require a separate builder task.
- **Tests:** Fresh-generation, stale-generation, incompatible-major, and compatible-minor checks.
- **Acceptance:** Review gate returns PASS or an actionable finding before any protocol revision merges.
- **Depends on:** TASK-056, TASK-058
- **Conflict risk:** High
- **Merge order:** After TASK-056, TASK-058

### Sprint 4: Retained node tree and identity

Tasks in this sprint: TASK-060, TASK-061, TASK-062, TASK-063, TASK-064, TASK-065, TASK-066. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-060] Implement node IDs and generations

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Create stable node identity and stale-handle rejection in Rust.
- **Owned files/areas:** crates/sytui-engine/src/node-id.rs
- **Changes:** Add IDs, generations, allocation, release, and lookup primitives.
- **Tests:** Identity reuse, stale reference, and generation overflow tests.
- **Acceptance:** No stale handle can mutate a newer node.
- **Depends on:** TASK-044, TASK-051
- **Conflict risk:** High
- **Merge order:** After TASK-044, TASK-051

### [TASK-061] Implement retained tree storage

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Store parent, child, sibling, property, and text relationships efficiently.
- **Owned files/areas:** crates/sytui-engine/src/tree.rs
- **Changes:** Add ownership, traversal, ordering, and removal operations without layout or rendering code.
- **Tests:** Tree insertion, reorder, deletion, and leak tests.
- **Acceptance:** Tree operations are deterministic and mutation-safe for supported batch shapes.
- **Depends on:** TASK-060, TASK-056
- **Conflict risk:** High
- **Merge order:** After TASK-060, TASK-056

### [TASK-062] Apply structural and property mutations

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Apply protocol batches atomically to the retained tree.
- **Owned files/areas:** crates/sytui-engine/src/mutation-apply.rs
- **Changes:** Implement create, update, append, move, text, style, and delete operations using generations.
- **Tests:** Atomic batch, invalid parent, duplicate ID, and rollback tests.
- **Acceptance:** Every accepted mutation updates one revision; every rejected mutation leaves state unchanged.
- **Depends on:** TASK-061, TASK-056
- **Conflict risk:** High
- **Merge order:** After TASK-061, TASK-056

### [TASK-063] Define key and reparent identity semantics

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Preserve identity across keyed reorder and explicit reparent operations.
- **Owned files/areas:** crates/sytui-engine/src/identity.rs
- **Changes:** Implement documented key matching, generation changes, and focus-preserving identity rules.
- **Tests:** Key reorder, duplicate key, reparent, and unkeyed replacement tests.
- **Acceptance:** Identity behavior is explicit and matches TASK-002 fixtures.
- **Depends on:** TASK-062, TASK-002
- **Conflict risk:** Medium
- **Merge order:** After TASK-062, TASK-002

### [TASK-064] Add dirty revisions and invalidation flags

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Track structural, layout, text, paint, and input dirtiness without scanning the whole tree.
- **Owned files/areas:** crates/sytui-engine/src/dirty.rs
- **Changes:** Add revision propagation, bounded dirty sets, and clear-on-commit semantics.
- **Tests:** Dirty propagation, clear, partial update, and large-tree tests.
- **Acceptance:** Dirty state identifies the minimum affected work for a frame.
- **Depends on:** TASK-062, TASK-063
- **Conflict risk:** High
- **Merge order:** After TASK-062, TASK-063

### [TASK-065] Implement retained hit-test index

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Resolve hit targets using geometry, clipping, paint order, modal scope, and capture identity.
- **Owned files/areas:** crates/sytui-engine/src/hit-test.rs
- **Changes:** Add index rebuild/incremental update hooks and generation-aware pointer capture records.
- **Tests:** Overlap, clipping, modal, orphan, disabled, capture, and resize tests.
- **Acceptance:** One canonical hit-test result is shared by all input paths.
- **Depends on:** TASK-063, TASK-064
- **Conflict risk:** High
- **Merge order:** After TASK-063, TASK-064

### [TASK-066] Run retained-tree conformance gate

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Verify tree, identity, invalidation, and hit-test behavior before layout work.
- **Owned files/areas:** packages/sytui-testing/test/retained-tree-conformance.test.ts
- **Changes:** Connect TS mutation batches to the headless Rust tree and compare expected revisions.
- **Tests:** Protocol-to-tree integration and golden identity tests.
- **Acceptance:** Tree conformance passes for all baseline structural fixtures.
- **Depends on:** TASK-058, TASK-062, TASK-063, TASK-064, TASK-065
- **Conflict risk:** High
- **Merge order:** After TASK-058, TASK-062, TASK-063, TASK-064, TASK-065

### Sprint 5: Layout engine

Tasks in this sprint: TASK-067, TASK-068, TASK-069, TASK-070, TASK-071, TASK-072, TASK-073. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-067] Define layout input and style measurement model

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Translate retained properties into framework-neutral layout inputs.
- **Owned files/areas:** crates/sytui-engine/src/layout-input.rs
- **Changes:** Add typed dimensions, constraints, padding, borders, flex/grid primitives, and measurement requests.
- **Tests:** Input normalization, invalid dimension, and deterministic serialization tests.
- **Acceptance:** Layout accepts only validated inputs and does not render or parse terminal bytes.
- **Depends on:** TASK-062, TASK-066
- **Conflict risk:** Medium
- **Merge order:** After TASK-062, TASK-066

### [TASK-068] Implement layout constraints and solver

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Solve node geometry from constraints without terminal or widget policy.
- **Owned files/areas:** crates/sytui-engine/src/layout-solver.rs
- **Changes:** Implement deterministic constraint resolution, intrinsic hooks, fractional allocation, and overflow rules.
- **Tests:** Constraint, rounding, overflow, and degenerate-tree tests.
- **Acceptance:** Solver returns stable geometry for all baseline layout fixtures.
- **Depends on:** TASK-067
- **Conflict risk:** High
- **Merge order:** After TASK-067

### [TASK-069] Bound intrinsic measurement work

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Prevent repeated intrinsic layout and expensive arithmetic from dominating frames.
- **Owned files/areas:** crates/sytui-engine/src/measurement-cache.rs
- **Changes:** Add revision-keyed measurement cache, bounded invalidation, and explicit fallback behavior.
- **Tests:** Cache hit/miss, invalidation, large-tree, and arithmetic edge tests.
- **Acceptance:** Repeated unchanged layout does not revisit unchanged intrinsic nodes.
- **Depends on:** TASK-068, TASK-064
- **Conflict risk:** High
- **Merge order:** After TASK-068, TASK-064

### [TASK-070] Implement clipping and scrolling geometry

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Produce bounds-safe clip, viewport, content, and scroll rectangles.
- **Owned files/areas:** crates/sytui-engine/src/clipping.rs
- **Changes:** Add nested clip intersection, scroll offsets, overscroll policy, and visible-range geometry.
- **Tests:** Nested clip, negative offset, narrow viewport, and scroll range tests.
- **Acceptance:** Geometry is safe for narrow dimensions and agrees with hit-test inputs.
- **Depends on:** TASK-068, TASK-065
- **Conflict risk:** High
- **Merge order:** After TASK-068, TASK-065

### [TASK-071] Define focus geometry and directional candidates

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Expose deterministic focus candidates from layout geometry.
- **Owned files/areas:** crates/sytui-engine/src/focus-geometry.rs
- **Changes:** Add candidate rectangles, scope metadata, directional distance data, and disabled filtering.
- **Tests:** Directional tie, modal scope, disabled, and empty-candidate tests.
- **Acceptance:** Focus candidates do not fall back to unstable source order when geometry exists.
- **Depends on:** TASK-068, TASK-070
- **Conflict risk:** Medium
- **Merge order:** After TASK-068, TASK-070

### [TASK-072] Add layout invalidation and partial solve

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Recompute only affected layout regions while preserving geometry revisions.
- **Owned files/areas:** crates/sytui-engine/src/layout-invalidation.rs
- **Changes:** Connect dirty flags to layout scopes and preserve unaffected geometry.
- **Tests:** Partial invalidation, ancestor, sibling, and viewport change tests.
- **Acceptance:** Unchanged subtrees retain geometry and changed ancestors recompute safely.
- **Depends on:** TASK-069, TASK-070, TASK-071
- **Conflict risk:** High
- **Merge order:** After TASK-069, TASK-070, TASK-071

### [TASK-073] Run layout conformance gate

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Verify geometry, clips, scroll, and focus outputs against baseline fixtures.
- **Owned files/areas:** packages/sytui-testing/test/layout-conformance.test.ts
- **Changes:** Connect layout outputs to headless test assertions without rendering or terminal IO.
- **Tests:** Golden geometry and narrow terminal tests.
- **Acceptance:** All baseline layout fixtures pass with deterministic revisions.
- **Depends on:** TASK-072, TASK-004, TASK-005
- **Conflict risk:** Medium
- **Merge order:** After TASK-072, TASK-004, TASK-005

### Sprint 6: Unicode and text engine

Tasks in this sprint: TASK-074, TASK-075, TASK-076, TASK-077, TASK-078, TASK-079, TASK-080. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-074] Implement grapheme segmentation

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** High
- **Goal:** Provide one Unicode segmentation policy for the engine.
- **Owned files/areas:** crates/sytui-engine/src/grapheme.rs
- **Changes:** Add grapheme cluster iteration, control handling, and invalid UTF-8 policy at the TS boundary.
- **Tests:** Grapheme, combining mark, control, and malformed input tests.
- **Acceptance:** Segmentation is deterministic and never splits a required cluster.
- **Depends on:** TASK-044, TASK-059
- **Conflict risk:** Medium
- **Merge order:** After TASK-044, TASK-059

### [TASK-075] Implement display-width measurement

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Measure grapheme and glyph display width consistently.
- **Owned files/areas:** crates/sytui-engine/src/width.rs
- **Changes:** Add width policy, ZWJ/emoji fixtures, ambiguous-width configuration, and zero-width handling.
- **Tests:** Unicode width and cell geometry tests across fixture policies.
- **Acceptance:** Every text path uses the same width result and does not corrupt cells.
- **Depends on:** TASK-074
- **Conflict risk:** High
- **Merge order:** After TASK-074

### [TASK-076] Implement wrapping and truncation

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Wrap and truncate text to cell bounds without splitting graphemes.
- **Owned files/areas:** crates/sytui-engine/src/text-layout.rs
- **Changes:** Add hard/soft wrap, ellipsis, clipping, and long-line policy.
- **Tests:** Wrap, truncate, empty, narrow, and ZWJ tests.
- **Acceptance:** Text output fits declared cell bounds for all baseline cases.
- **Depends on:** TASK-075, TASK-070
- **Conflict risk:** High
- **Merge order:** After TASK-075, TASK-070

### [TASK-077] Represent text runs and cell spans

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Carry measured text through layout and paint without re-segmentation.
- **Owned files/areas:** crates/sytui-engine/src/text-runs.rs; crates/sytui-protocol/src/text-ref.rs
- **Changes:** Add immutable measured runs, spans, style references, and cell occupancy metadata.
- **Tests:** Span merge, style boundary, wide glyph, and clipped-run tests.
- **Acceptance:** Renderer receives measured spans and never rescans source strings per cell.
- **Depends on:** TASK-075, TASK-076, TASK-051
- **Conflict risk:** High
- **Merge order:** After TASK-075, TASK-076, TASK-051

### [TASK-078] Add bounded Unicode caches

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Bound memory and invalidation for segmentation and width caches.
- **Owned files/areas:** crates/sytui-engine/src/unicode-cache.rs
- **Changes:** Add revision-independent keying, limits, eviction, and diagnostics.
- **Tests:** Budget, eviction, repeated text, and long-session memory tests.
- **Acceptance:** Cache memory stays within declared limits and invalidates only relevant policy changes.
- **Depends on:** TASK-074, TASK-075, TASK-064
- **Conflict risk:** Medium
- **Merge order:** After TASK-074, TASK-075, TASK-064

### [TASK-079] Preserve bounded streaming text storage

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Keep stream-backed text bounded while exposing visible ranges.
- **Owned files/areas:** packages/core/src/stream-bridge.ts; crates/sytui-engine/src/stream-input.rs
- **Changes:** Define append, trim, visible-window, and invalidation messages without enumerating the full source.
- **Tests:** Bounded append, trim, visible-range, and large-stream tests.
- **Acceptance:** Visible updates do not enumerate or retain the entire stream.
- **Depends on:** TASK-054, TASK-076
- **Conflict risk:** High
- **Merge order:** After TASK-054, TASK-076

### [TASK-080] Run Unicode and text conformance gate

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Verify segmentation, width, wrapping, spans, clipping, and memory behavior.
- **Owned files/areas:** packages/sytui-testing/test/unicode-conformance.test.ts; examples/unicode-goldens
- **Changes:** Compare Rust cell output with baseline fixtures and record the approved policy.
- **Tests:** Unicode golden, ZWJ, combining, wide-cell, wrap, and memory tests.
- **Acceptance:** All baseline Unicode fixtures pass with no cell overlap or invalid continuation cells.
- **Depends on:** TASK-076, TASK-077, TASK-078, TASK-079, TASK-004
- **Conflict risk:** High
- **Merge order:** After TASK-076, TASK-077, TASK-078, TASK-079, TASK-004

### Sprint 7: Cell buffer, compositor, diffing, and ANSI

Tasks in this sprint: TASK-081, TASK-082, TASK-083, TASK-084, TASK-085, TASK-086, TASK-087, TASK-088. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-081] Implement cell and screen buffers

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Store styled cells, continuation cells, cursor state, and frame revisions.
- **Owned files/areas:** crates/sytui-engine/src/cell-buffer.rs
- **Changes:** Add cell representation, double-width invariants, reusable front/back buffers, and dirty ranges.
- **Tests:** Cell invariant, resize, wide glyph, clear, and buffer reuse tests.
- **Acceptance:** Buffers represent every baseline frame without per-cell FFI calls.
- **Depends on:** TASK-077, TASK-072
- **Conflict risk:** High
- **Merge order:** After TASK-077, TASK-072

### [TASK-082] Implement retained compositor and paint order

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Compose styled runs and surfaces in canonical paint order.
- **Owned files/areas:** crates/sytui-engine/src/compositor.rs
- **Changes:** Apply clipping, scroll, nested surfaces, transparency policy, and hit-test paint order.
- **Tests:** Layer, overlap, clip, modal, and transparent-cell tests.
- **Acceptance:** Visual composition and hit testing use the same retained order.
- **Depends on:** TASK-081, TASK-070, TASK-065
- **Conflict risk:** High
- **Merge order:** After TASK-081, TASK-070, TASK-065

### [TASK-083] Implement frame diffing

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Compute minimal changed cell ranges between committed buffers.
- **Owned files/areas:** crates/sytui-engine/src/diff.rs
- **Changes:** Add row/run diff, cursor changes, clear behavior, and capability-independent diff records.
- **Tests:** No-op, full, sparse, wide-cell, cursor, and resize diff tests.
- **Acceptance:** Diff output is deterministic and contains no duplicate scans or unnecessary copies.
- **Depends on:** TASK-081
- **Conflict risk:** High
- **Merge order:** After TASK-081

### [TASK-084] Implement ANSI and cursor encoding

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Encode diff records and cursor state into capability-aware ANSI output.
- **Owned files/areas:** crates/sytui-engine/src/ansi.rs
- **Changes:** Add style transitions, resets, cursor movement, clear operations, and no-color policy.
- **Tests:** ANSI golden, malformed style, monochrome, and cursor tests.
- **Acceptance:** Encoder consumes diff records once and emits stable bytes for every capability fixture.
- **Depends on:** TASK-083, TASK-075
- **Conflict risk:** High
- **Merge order:** After TASK-083, TASK-075

### [TASK-085] Assemble committed frames

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Build a complete frame from retained layout, text, and composition revisions.
- **Owned files/areas:** crates/sytui-engine/src/frame.rs
- **Changes:** Connect dirty scopes to buffer updates and expose immutable frame metadata to the terminal writer.
- **Tests:** Initial, incremental, clipped, scrolled, and no-op frame tests.
- **Acceptance:** Unchanged regions are reused and frame assembly never materializes redundant whole-scene data.
- **Depends on:** TASK-082, TASK-083, TASK-084
- **Conflict risk:** High
- **Merge order:** After TASK-082, TASK-083, TASK-084

### [TASK-086] Bound render cache reuse

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Make render cache admission and reuse revision-keyed and bounded.
- **Owned files/areas:** crates/sytui-engine/src/render-cache.rs
- **Changes:** Add keyed entries, budget accounting, eviction, invalidation, and diagnostics.
- **Tests:** Hit/miss, >1024-node, invalidation, and long-session memory tests.
- **Acceptance:** Cache admission does not perform an avoidable O(N) scan and stays within budget.
- **Depends on:** TASK-085, TASK-064, TASK-078
- **Conflict risk:** High
- **Merge order:** After TASK-085, TASK-064, TASK-078

### [TASK-087] Integrate the headless Rust render engine

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Connect retained tree, layout, text, buffers, compositor, diff, and encoder without terminal IO.
- **Owned files/areas:** crates/sytui-engine/src/native-render-session.rs; packages/sytui-testing/test/headless-render.test.ts
- **Changes:** Implement one headless commit/render API that accepts a mutation batch and returns frame records.
- **Tests:** End-to-end headless golden, malformed batch, no-op, and incremental update tests.
- **Acceptance:** Headless Rust engine reproduces all baseline frame and ANSI fixtures.
- **Depends on:** TASK-066, TASK-073, TASK-080, TASK-085, TASK-086
- **Conflict risk:** High
- **Merge order:** After TASK-066, TASK-073, TASK-080, TASK-085, TASK-086

### [TASK-088] Run first approved render benchmark checkpoint

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Compare the headless engine with the frozen TypeScript hot-path baseline.
- **Owned files/areas:** benchmarks/run.ts; benchmark result fixtures
- **Changes:** Run the six workloads and record latency, allocations or memory, and correctness hashes at the first replacement boundary.
- **Tests:** Deterministic benchmark run plus conformance gate.
- **Acceptance:** Checkpoint is reproducible, includes correctness hashes, and creates no new harness.
- **Depends on:** TASK-034, TASK-087
- **Conflict risk:** Medium
- **Merge order:** After TASK-034, TASK-087

### Sprint 8: Terminal lifecycle, input, mouse, resize, capabilities, and native session

Tasks in this sprint: TASK-089, TASK-090, TASK-091, TASK-092, TASK-093, TASK-094, TASK-095, TASK-096, TASK-097, TASK-098, TASK-099, TASK-100, TASK-101, TASK-102, TASK-103, TASK-104, TASK-105. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-089] Implement terminal lifecycle and raw mode

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Own terminal initialization, raw mode, alternate screen, and restore state in Rust.
- **Owned files/areas:** crates/sytui-terminal/src/lifecycle.rs
- **Changes:** Add injected stream handles, mode leases, alternate-screen policy, and idempotent close state.
- **Tests:** Fake terminal lifecycle, repeated close, and initialization failure tests.
- **Acceptance:** Every lifecycle path has explicit state and restore intent.
- **Depends on:** TASK-045
- **Conflict risk:** High
- **Merge order:** After TASK-045

### [TASK-090] Implement restoration and failure boundaries

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Make teardown truthful, fail-safe, and diagnostically useful.
- **Owned files/areas:** crates/sytui-terminal/src/restore.rs; packages/native/src/errors.ts
- **Changes:** Handle callback failure, timeout, unknown prior modes, synchronized-output recovery, dispose, and safe public errors.
- **Tests:** Injected failure, timeout, partial restore, signal, and redaction tests.
- **Acceptance:** Cleanup cannot be skipped or falsely reported complete, and public errors reveal no arbitrary causes.
- **Depends on:** TASK-089
- **Conflict risk:** High
- **Merge order:** After TASK-089

### [TASK-091] Implement terminal capability detection

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Detect color, cursor, synchronized output, mouse, size, and platform capabilities.
- **Owned files/areas:** crates/sytui-terminal/src/capabilities.rs
- **Changes:** Add environment and device-query adapters with explicit injected fixtures.
- **Tests:** Capability matrix and unavailable-feature tests.
- **Acceptance:** Capabilities are typed, deterministic, and never inferred from framework identity.
- **Depends on:** TASK-045, TASK-089
- **Conflict risk:** Medium
- **Merge order:** After TASK-045, TASK-089

### [TASK-092] Implement terminal byte parser

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Parse keyboard bytes and escape sequences into raw input records.
- **Owned files/areas:** crates/sytui-terminal/src/input-parser.rs
- **Changes:** Add incremental buffering, incomplete sequence handling, malformed input recovery, and sequence limits.
- **Tests:** Byte corpus, split-buffer, malformed, arrow, paste, and timeout tests.
- **Acceptance:** Normal arrows and malformed sequences cannot terminate the session.
- **Depends on:** TASK-052, TASK-089
- **Conflict risk:** High
- **Merge order:** After TASK-052, TASK-089

### [TASK-093] Implement mouse and resize decoding

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Decode mouse records and terminal resize notifications into typed raw records.
- **Owned files/areas:** crates/sytui-terminal/src/mouse.rs; crates/sytui-terminal/src/resize.rs
- **Changes:** Add protocol variants, coordinate bounds, button state, capture metadata, and resize coalescing.
- **Tests:** Mouse protocol, orphan release, out-of-bounds, and resize tests.
- **Acceptance:** Raw records preserve coordinates and never invent unsupported touch capability.
- **Depends on:** TASK-092, TASK-091
- **Conflict risk:** High
- **Merge order:** After TASK-092, TASK-091

### [TASK-094] Assemble semantic terminal events

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Turn raw parser records into versioned semantic event batches without callback routing.
- **Owned files/areas:** crates/sytui-terminal/src/semantic.rs; semantic event fixtures
- **Changes:** Normalize key, pointer, resize, capability, lifecycle, and diagnostic records with sequence ordering; pointer target resolution is a separate Rust task.
- **Tests:** Event ordering, coalescing, unsupported input, and malformed record tests.
- **Acceptance:** Semantic batches match TASK-052 and contain no TypeScript callback objects.
- **Depends on:** TASK-092, TASK-093, TASK-052
- **Conflict risk:** High
- **Merge order:** After TASK-092, TASK-093, TASK-052

### [TASK-095] Implement terminal writer and flush boundary

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Write encoded frame bytes and cursor state through one controlled terminal boundary.
- **Owned files/areas:** crates/sytui-terminal/src/writer.rs; packages/native/src/writer.ts
- **Changes:** Add bounded writes, flush state, synchronized output recovery, and injected writer errors.
- **Tests:** Write ordering, partial write, flush, recovery, and no-op frame tests.
- **Acceptance:** No per-cell write crosses the binding and every write error is observable.
- **Depends on:** TASK-084, TASK-089, TASK-091
- **Conflict risk:** High
- **Merge order:** After TASK-084, TASK-089, TASK-091

### [TASK-096] Implement signal and job-control ownership

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Define signal, suspend, resume, and terminal ownership transitions.
- **Owned files/areas:** crates/sytui-terminal/src/signal.rs
- **Changes:** Add signal hooks, suspend/resume state, restore-before-yield, and reinitialize-after-resume behavior.
- **Tests:** Injected signal and job-control transition tests.
- **Acceptance:** Signal paths preserve terminal restoration and do not race callback dispatch.
- **Depends on:** TASK-089, TASK-090
- **Conflict risk:** High
- **Merge order:** After TASK-089, TASK-090

### [TASK-097] Run terminal integration fixtures

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Exercise lifecycle, capability, writer, signal, input, and resize boundaries together.
- **Owned files/areas:** packages/sytui-testing/test/terminal-integration.test.ts; examples/sytui-pty-smoke fixtures
- **Changes:** Connect fake terminal sessions and supported PTY fixtures without changing public app behavior.
- **Tests:** Hermetic lifecycle integration plus guarded physical PTY smoke tests.
- **Acceptance:** Supported terminal fixtures pass and unsupported capabilities fail with explicit reasons.
- **Depends on:** TASK-090, TASK-091, TASK-093, TASK-094, TASK-095, TASK-096
- **Conflict risk:** High
- **Merge order:** After TASK-090, TASK-091, TASK-093, TASK-094, TASK-095, TASK-096

### [TASK-098] Run input and lifecycle conformance gate

- **Status:** Pending
- **Agent:** critical_reviewer
- **Difficulty:** Expert
- **Goal:** Independently verify safety-critical terminal and parser behavior.
- **Owned files/areas:** terminal-conformance-report.md; conformance fixture index
- **Changes:** Review and test arrow safety, pointer capture, modal scope inputs, cleanup precedence, and error redaction.
- **Tests:** Full terminal and parser corpus, fault injection, and zero-warning checks.
- **Acceptance:** No P0/P1 lifecycle or parser finding remains open in the conformance report.
- **Depends on:** TASK-092, TASK-093, TASK-094, TASK-095, TASK-096, TASK-097
- **Conflict risk:** High
- **Merge order:** After TASK-092, TASK-093, TASK-094, TASK-095, TASK-096, TASK-097

### [TASK-099] Resolve batched pointer targets in Rust

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Resolve pointer coordinates against the committed tree before TypeScript routing.
- **Owned files/areas:** crates/sytui-terminal/src/pointer.rs; crates/sytui-engine/src/pointer-target.rs; crates/sytui-napi/src/pointer-session.rs
- **Changes:** Decode raw pointer bytes only in sytui-terminal, resolve hit testing, capture, modal scope, clipping, resize geometry, committed revision, and node generation only in sytui-engine, and let only private sytui-napi session modules feed records into engine targeting. Discard stale targets and return one event batch to TypeScript with no per-event FFI.
- **Tests:** Raw-decode isolation, engine hit-test/capture, committed-revision, stale-generation, modal, clipping, resize, orphan, batch, and dependency-direction tests.
- **Acceptance:** Terminal performs no targeting, engine performs no N-API orchestration, the private binding is the sole record feeder, and every target decision is revision-safe and batched.
- **Depends on:** TASK-057, TASK-065, TASK-070, TASK-093, TASK-094
- **Conflict risk:** High
- **Merge order:** After TASK-057, TASK-065, TASK-070, TASK-093, TASK-094

### [TASK-100] Implement native clocks and deadlines

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** High
- **Goal:** Provide deterministic engine frame and animation clocks plus terminal escape-prefix deadlines.
- **Owned files/areas:** crates/sytui-engine/src/clock.rs; crates/sytui-terminal/src/deadline.rs
- **Changes:** Put frame cadence, animation ticks, and injected monotonic clocks in sytui-engine; put escape-prefix deadlines and parser timeout profiles in sytui-terminal. Do not place queues, wakeups, shutdown, or user callbacks in either clock module.
- **Tests:** Engine fake-clock frame and animation tests plus terminal escape-prefix deadline, pause, resume, and long-session tests.
- **Acceptance:** Engine timing and terminal parser deadlines are deterministic, injectable, and never require a JavaScript callback per tick.
- **Depends on:** TASK-098
- **Conflict risk:** Medium
- **Merge order:** After TASK-098

### [TASK-101] Implement prioritized and coalesced native queues

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Bound and prioritize native work without starving urgent input.
- **Owned files/areas:** crates/sytui-napi/src/queue.rs
- **Changes:** Add private binding-session queues with priority ordering, resize and frame coalescing, input preservation, bounded backpressure outcomes, and explicit byte/event budgets; queues do not become terminal or engine API.
- **Tests:** Burst, starvation, overflow, coalescing, priority, and bounded-resident-memory tests.
- **Acceptance:** Urgent input cannot be starved by repaint work and queue memory stays within budget in the private session module.
- **Depends on:** TASK-100
- **Conflict risk:** High
- **Merge order:** After TASK-100

### [TASK-102] Implement native wakeups and scheduler handoff

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Wake the native session for input, mutation, deadline, and shutdown work.
- **Owned files/areas:** crates/sytui-napi/src/wakeup.rs
- **Changes:** Add a private session wake primitive, spurious-wake handling, and one handoff path for input, mutation, deadlines, and shutdown; callbacks remain TypeScript.
- **Tests:** Wake, missed-wake, spurious-wake, and shutdown-wake tests.
- **Acceptance:** Every queued wake is observed without busy spinning or a native callback into JavaScript.
- **Depends on:** TASK-101
- **Conflict risk:** Medium
- **Merge order:** After TASK-101

### [TASK-103] Enforce lock release before N-API delivery

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Prevent Rust locks from spanning N-API calls or TypeScript callbacks.
- **Owned files/areas:** crates/sytui-napi/src/handoff.rs
- **Changes:** Detach event/outcome batches while the session lock is held, release the lock, then return one polled Uint8Array; callbacks remain entirely TypeScript.
- **Tests:** Reentrancy, callback throw, concurrent poll, stale handle, and lock-order tests.
- **Acceptance:** No N-API operation or callback executes while a Rust session lock is held.
- **Depends on:** TASK-101, TASK-099, TASK-057
- **Conflict risk:** High
- **Merge order:** After TASK-101, TASK-099, TASK-057

### [TASK-104] Implement deterministic native queue shutdown

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Close clocks, queues, wakeups, and handoff state without losing lifecycle outcomes.
- **Owned files/areas:** crates/sytui-napi/src/shutdown.rs
- **Changes:** Add ordered stop, queue drain, cancellation, wake, worker join, and final outcome rules in the private binding session; TypeScript owns user callback cancellation policy.
- **Tests:** Shutdown race, queued mutation, queued event, timeout, double-dispose, and worker-join tests.
- **Acceptance:** Dispose is deterministic, idempotent, bounded, and returns every required outcome exactly once from the private session.
- **Depends on:** TASK-100, TASK-101, TASK-102, TASK-103
- **Conflict risk:** High
- **Merge order:** After TASK-100, TASK-101, TASK-102, TASK-103

### [TASK-105] Integrate the atomic Rust and N-API native session

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Own engine and terminal lifetimes behind one opaque native session handle.
- **Owned files/areas:** crates/sytui-napi/src/session.rs; packages/native/src/session.ts; native-session integration fixtures
- **Changes:** Make the private N-API session the sole composer: it owns engine and terminal lifetimes, frame clocks, queues, wakeups, handoff, mutation commit -> render -> write, semantic event/outcome batches, write-failure propagation, drain, and dispose. Keep engine and terminal state on the session thread and expose only typed outcomes; no other crate composes the native session.
- **Tests:** Create, mutation commit/render/write, write-failure, event drain, revision, dispose, double-dispose, dependency-direction, and clean-shutdown integration tests.
- **Acceptance:** One handle owns the complete native session; mutation and event traffic is batched; all lifecycle, write, drain, and disposal outcomes are tested.
- **Depends on:** TASK-057, TASK-087, TASK-098, TASK-099, TASK-100, TASK-101, TASK-102, TASK-103, TASK-104
- **Conflict risk:** High
- **Merge order:** After TASK-057, TASK-087, TASK-098, TASK-099, TASK-100, TASK-101, TASK-102, TASK-103, TASK-104

### Sprint 9: TypeScript reconciliation and callback bridge

Tasks in this sprint: TASK-106, TASK-107, TASK-108, TASK-109, TASK-110, TASK-111, TASK-112, TASK-113. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-106] Create the TypeScript native engine handle

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Give the TS core one typed lifetime and commit handle for the native engine.
- **Owned files/areas:** packages/core/src/native-engine.ts; packages/native/src/types.ts
- **Changes:** Add create, commit, event poll, frame result, and dispose types without exposing binary protocol bytes.
- **Tests:** Handle lifecycle, revision, malformed result, and disposal tests.
- **Acceptance:** TypeScript can own one engine handle with explicit revision and error outcomes.
- **Depends on:** TASK-046, TASK-056, TASK-042, TASK-043, TASK-105
- **Conflict risk:** High
- **Merge order:** After TASK-046, TASK-056, TASK-042, TASK-043, TASK-105

### [TASK-107] Emit batched mutations from JSX reconciliation

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Replace per-cell and whole-scene projection work with typed mutation commits.
- **Owned files/areas:** packages/sytui-jsx/src/reconcile.ts; packages/core/src/mutation-adapter.ts
- **Changes:** Use keyed drafts, retained style references, structural deltas, and one commit boundary.
- **Tests:** Initial, reorder, style-only, text-only, and deletion reconciliation tests.
- **Acceptance:** JSX changes produce bounded mutation batches and preserve public component semantics.
- **Depends on:** TASK-054, TASK-063, TASK-106
- **Conflict risk:** High
- **Merge order:** After TASK-054, TASK-063, TASK-106

### [TASK-108] Retain TypeScript style and theme state

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Keep style compilation and theme context stable across incremental frames.
- **Owned files/areas:** packages/sytui-jsx/src/styles.ts; packages/sytui-ui/src/theme-types.ts
- **Changes:** Deduplicate style/theme contracts, assign stable style references, and expose inspectable theme state.
- **Tests:** Style cache, theme switch, monochrome, and context propagation tests.
- **Acceptance:** Unchanged styles are not recompiled and public theme types have one authority.
- **Depends on:** TASK-106, TASK-078, TASK-107
- **Conflict risk:** High
- **Merge order:** After TASK-106, TASK-078, TASK-107

### [TASK-109] Implement TypeScript incremental reconciliation

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Apply native acknowledgements to the TS scene without duplicate admission or projection passes.
- **Owned files/areas:** packages/sytui-jsx/src/incremental-render.ts; packages/core/src/reconcile.ts
- **Changes:** Add revision tracking, rejected-batch recovery, keyed lookup, and stale-result handling.
- **Tests:** Incremental update, rejection, retry, concurrent invalidation, and large-tree tests.
- **Acceptance:** TS and Rust revisions converge without whole-scene scans on unchanged frames.
- **Depends on:** TASK-056, TASK-064, TASK-107, TASK-108
- **Conflict risk:** High
- **Merge order:** After TASK-056, TASK-064, TASK-107, TASK-108

### [TASK-110] Implement TS invalidation and source transactions

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Make repaint ownership, controller sources, stream invalidation, and local actions explicit.
- **Owned files/areas:** packages/core/src/sources.ts; packages/sytui-controllers/src/invalidation.ts
- **Changes:** Add transaction boundaries, coalescing, bounded stream windows, and source-to-mutation scheduling.
- **Tests:** Source burst, cancellation, stream trim, and no-op invalidation tests.
- **Acceptance:** One source burst yields one bounded commit and no full stream enumeration.
- **Depends on:** TASK-109, TASK-079
- **Conflict risk:** High
- **Merge order:** After TASK-109, TASK-079

### [TASK-111] Implement semantic event callback bridge

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Deliver decoded event batches to TypeScript routing without Rust lock callbacks.
- **Owned files/areas:** packages/core/src/event-bridge.ts; packages/native/src/event-poll.ts
- **Changes:** Decode only the private event batch returned by pollEvents(maxBytes, maxEvents), then enqueue semantic events on the TypeScript callback queue; add sequence checks and callback isolation without any Rust callback or per-event FFI.
- **Tests:** Event ordering, callback throw, reentrancy, queue drain, and malformed event tests.
- **Acceptance:** TypeScript callback delivery begins after decoding a bounded pollEvents(maxBytes, maxEvents) batch, preserves ordering and cancellation, and never crosses the boundary once per event.
- **Depends on:** TASK-055, TASK-094, TASK-099, TASK-105
- **Conflict risk:** High
- **Merge order:** After TASK-055, TASK-094, TASK-099, TASK-105

### [TASK-112] Implement cancellation and callback backpressure

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Prevent slow or cancelled callbacks from blocking terminal input and frame progress.
- **Owned files/areas:** packages/core/src/callback-scheduler.ts; packages/sytui-host-node/src/callback-compat.ts
- **Changes:** Add cancellation tokens, bounded queues, deadline policy, drop/coalesce rules, and error isolation.
- **Tests:** Slow callback, cancellation race, queue overflow, and recovery tests.
- **Acceptance:** A slow callback cannot starve urgent input or falsely complete a frame.
- **Depends on:** TASK-111, TASK-110
- **Conflict risk:** High
- **Merge order:** After TASK-111, TASK-110

### [TASK-113] Integrate the TypeScript scheduler

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Connect state updates, mutation commits, semantic events, callbacks, and native timing.
- **Owned files/areas:** packages/sytui/src/scheduler.ts
- **Changes:** Add one scheduler policy with frame commit, event drain, animation tick, and shutdown phases.
- **Tests:** Input-to-visible-update, reentrant update, animation, shutdown, and cancellation tests.
- **Acceptance:** Scheduler has explicit ownership and completes a safe end-to-end TS/native loop.
- **Depends on:** TASK-109, TASK-110, TASK-111, TASK-112, TASK-105, TASK-104
- **Conflict risk:** High
- **Merge order:** After TASK-109, TASK-110, TASK-111, TASK-112, TASK-105, TASK-104

### Sprint 10: Public component integration

Tasks in this sprint: TASK-114, TASK-115, TASK-116, TASK-117, TASK-118, TASK-119, TASK-120, TASK-121, TASK-122, TASK-123, TASK-124, TASK-125, TASK-126, TASK-127, TASK-128, TASK-129, TASK-130, TASK-131, TASK-132, TASK-133. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-114] Attach the public facade to the native engine

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Make `sytui` use the typed native engine while preserving public lifecycle APIs.
- **Owned files/areas:** packages/sytui/src/native-facade.ts; packages/native/src/integration.ts
- **Changes:** Replace host internals behind existing facade entry points; keep callback, command, and error types stable.
- **Tests:** Public start, update, dispose, error, and restart tests.
- **Acceptance:** Facade runs through one native handle with no public wire protocol exposure.
- **Depends on:** TASK-113, TASK-097
- **Conflict risk:** High
- **Merge order:** After TASK-113, TASK-097

### [TASK-115] Integrate JSX runtime and public imports

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Keep JSX and starter imports working over batched reconciliation.
- **Owned files/areas:** packages/sytui-jsx/src/index.ts; packages/sytui/src/exports.ts; public import fixtures
- **Changes:** Update runtime attachment and export wiring without changing documented JSX ownership.
- **Tests:** Public import, JSX runtime, starter, strict type, and pack tests.
- **Acceptance:** All baseline JSX/public import fixtures pass on the native-backed facade.
- **Depends on:** TASK-114, TASK-107
- **Conflict risk:** Medium
- **Merge order:** After TASK-114, TASK-107

### [TASK-116] Define public terminal capability inspection

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Correct public touch and contact types to the single-primary terminal input capability.
- **Owned files/areas:** packages/sytui/src/capabilities.ts; packages/sytui-testing/test/capabilities.test.ts
- **Changes:** Expose capability inspection from the public TypeScript API, model only the supported primary terminal input path, and return bounded typed unsupported-contact outcomes without pretending to provide a second input transport.
- **Tests:** Strict type, capability-inspection, supported-primary-input, unsupported-contact, bounds, and public-export tests.
- **Acceptance:** Public touch types match the supported terminal capability, capability inspection is deterministic, and unsupported contact is bounded, typed, and non-fatal.
- **Depends on:** TASK-115
- **Conflict risk:** Medium
- **Merge order:** After TASK-115

### [TASK-117] Define TypeScript prefix progress and timeout policy

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Make pending-prefix progress, help projection, and timeout profiles explicit at the TypeScript boundary.
- **Owned files/areas:** packages/sytui/src/prefix-policy.ts; packages/sytui-testing/test/prefix-policy.test.ts
- **Changes:** Project pending-prefix progress and help events, define explicit overlapping-prefix, transport, and application timeout profiles, and translate native deadline outcomes without owning terminal parsing.
- **Tests:** Pending-prefix progress, help projection, overlap, transport-timeout, application-timeout, cancellation, and native-deadline integration tests.
- **Acceptance:** TypeScript exposes one documented prefix policy with bounded progress and explicit timeout outcomes while native deadlines remain in the terminal clock task.
- **Depends on:** TASK-100, TASK-111, TASK-115
- **Conflict risk:** Medium
- **Merge order:** After TASK-100, TASK-111, TASK-115

### [TASK-118] Compile the strict className contract and docs snippets

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Make className types strict and compile official documentation examples.
- **Owned files/areas:** packages/sytui-jsx/src/class-names.ts; packages/sytui-testing/test/class-name-docs.test.ts
- **Changes:** Define the typed className contract and compile official docs snippets under strict TypeScript without any or suppression shortcuts.
- **Tests:** Strict typecheck, className inference, package export, and documentation snippet compilation tests.
- **Acceptance:** Documented className examples compile against the public API and preserve the chosen type contract.
- **Depends on:** TASK-115
- **Conflict risk:** Low
- **Merge order:** After TASK-115

### [TASK-119] Integrate focus and controller routing

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Route semantic events through modal, focus, pointer capture, and controller ownership rules.
- **Owned files/areas:** packages/sytui-ui/src/controllers.ts; packages/sytui/src/input-routing.ts; controller registry tests
- **Changes:** Replace hard-coded switchboard paths with typed registrations and canonical hit-test results.
- **Tests:** Keyboard, pointer, modal, capture, directional focus, and cancellation tests.
- **Acceptance:** All event ownership decisions are deterministic and scope-aware.
- **Depends on:** TASK-114, TASK-115, TASK-065, TASK-111
- **Conflict risk:** High
- **Merge order:** After TASK-114, TASK-115, TASK-065, TASK-111

### [TASK-120] Integrate styles, themes, and responsive policy

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Expose coherent visual states and responsive behavior through the public API.
- **Owned files/areas:** packages/sytui-ui/src/theme.ts; packages/sytui-ui/src/styles.ts; responsive policy tests
- **Changes:** Connect typed styles to native style references, semantic monochrome states, canvas defaults, and narrow-layout policy.
- **Tests:** Theme readability, no-color, focus, nested surface, narrow width, and golden tests.
- **Acceptance:** Public visual contracts pass in color, monochrome, and narrow fixtures.
- **Depends on:** TASK-108, TASK-115, TASK-070, TASK-082
- **Conflict risk:** High
- **Merge order:** After TASK-108, TASK-115, TASK-070, TASK-082

### [TASK-121] Integrate public layout primitives

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Expose the layout vocabulary needed for product composition.
- **Owned files/areas:** packages/sytui-ui/src/layout.ts; packages/sytui-primitives/src/index.ts; layout type fixtures
- **Changes:** Map public layout props to native geometry while preserving headless composition seams.
- **Tests:** Layout type, geometry, empty, narrow, scroll, and composition tests.
- **Acceptance:** Documented layout capabilities are reachable without leaking Rust internals.
- **Depends on:** TASK-115, TASK-120, TASK-073
- **Conflict risk:** Medium
- **Merge order:** After TASK-115, TASK-120, TASK-073

### [TASK-122] Integrate collection widgets

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Preserve list, select, tabs, and DataGrid behavior while consuming native geometry and text spans.
- **Owned files/areas:** packages/sytui-ui/src/list.ts; packages/sytui-ui/src/data-grid.ts; packages/sytui-ui/src/tabs.ts; packages/sytui-ui/src/select.ts
- **Changes:** Add headless seams, richer cells, bounded query paths, and collection paint opt-outs without editing editor, markdown, media, or catalogue modules.
- **Tests:** Collection focus, DataGrid query, selection, tabs, and golden tests.
- **Acceptance:** Collection widgets meet the typed component contract without owning terminal geometry privately.
- **Depends on:** TASK-119, TASK-120, TASK-121, TASK-076
- **Conflict risk:** High
- **Merge order:** After TASK-119, TASK-120, TASK-121, TASK-076

### [TASK-123] Integrate editor widgets

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** High
- **Goal:** Preserve editor feedback, word policy, selection, and drag behavior as a separate public widget boundary.
- **Owned files/areas:** packages/sytui-ui/src/editor.ts; packages/sytui-ui/src/composer.ts
- **Changes:** Add typed editor seams and consume native text spans without changing collection or rich-content modules.
- **Tests:** Cursor, word, selection, feedback, drag, and narrow-layout tests.
- **Acceptance:** Editor behavior is public, typed, and independent of terminal geometry ownership.
- **Depends on:** TASK-119, TASK-121, TASK-122
- **Conflict risk:** High
- **Merge order:** After TASK-119, TASK-121, TASK-122

### [TASK-124] Integrate rich content and media widgets

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Preserve markdown, code, transcript, media, and extension-hook behavior.
- **Owned files/areas:** packages/sytui-ui/src/markdown.ts; packages/sytui-ui/src/code-block.ts; packages/sytui-ui/src/transcript.ts; packages/sytui-ui/src/media.ts
- **Changes:** Integrate rich content and media through typed extension seams; validate hostile getters and values at the TypeScript boundary; sanitize visible text for bidi controls, format controls, and unpaired surrogates with deterministic replacement/diagnostics; do not hard-code markdown-only limits.
- **Tests:** Rich-content, media-failure, hostile getter/value, bidi-control, format-control, unpaired-surrogate, visible-text-sanitization, and bounded-render tests.
- **Acceptance:** Rich content and media remain extensible, hostile values cannot escape sanitization, and every visible-text path has deterministic safe output.
- **Depends on:** TASK-120, TASK-121, TASK-122
- **Conflict risk:** Medium
- **Merge order:** After TASK-120, TASK-121, TASK-122

### [TASK-125] Integrate catalogue and accessibility contracts

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Make catalogue, responsive, accessibility, and documentation-facing component contracts explicit.
- **Owned files/areas:** packages/sytui-ui/src/catalogue/catalogue.json; packages/sytui-ui/src/catalogue/*; packages/sytui-ui/test/catalogue-examples.test.ts; packages/sytui-ui/test/catalogue-state-fixtures.test.ts
- **Changes:** Add typed catalogue composition, a checked-in versioned JSON catalogue, per-component example compilation and state fixtures, responsive task policy, focus visibility, state labels, and inspectable visual state; generation remains a reusable package or CI step and no one-off script is added.
- **Tests:** Catalogue-version/hash, per-component example compilation, state-fixture compilation, narrow, focus, semantic-state, accessibility, and responsive tests.
- **Acceptance:** The versioned JSON catalogue and every component example/state fixture are deterministic, reusable, and substantive TS/API artifacts with no task-specific generator or documentation-only substitute.
- **Depends on:** TASK-119, TASK-120, TASK-121, TASK-122
- **Conflict risk:** High
- **Merge order:** After TASK-119, TASK-120, TASK-121, TASK-122

### [TASK-126] Add the dev-only visual inspector and diagnostics

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Provide deterministic developer diagnostics for scene, layout, paint, focus, and hit behavior.
- **Owned files/areas:** packages/sytui/src/dev-inspector.ts; packages/sytui-testing/test/visual-inspector.test.ts
- **Changes:** Add a dev-only inspector that reports scene, layout, paint, focus, and hit warnings and captures deterministic ANSI, text, and PNG representations without adding production payload.
- **Tests:** Deterministic warning, ANSI, text, PNG-capture, and production-build exclusion tests.
- **Acceptance:** Developers can reproduce visible state and actionable warnings while production exports exclude inspector code.
- **Depends on:** TASK-114, TASK-119, TASK-120, TASK-121
- **Conflict risk:** Medium
- **Merge order:** After TASK-114, TASK-119, TASK-120, TASK-121

### [TASK-127] Preserve bounded streams and controller sources

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Keep stream/controller behavior bounded and observable over the batched native bridge.
- **Owned files/areas:** packages/sytui-controllers/src/agent-stream.ts; stream source tests
- **Changes:** Update minimal stream bridge types, visible-window invalidation, append/trim behavior, and cancellation without editing framework adapter packages.
- **Tests:** Import, stream, bounded append, trim, visible-range, and invalidation tests.
- **Acceptance:** Stream paths stay bounded and do not enumerate the entire source.
- **Depends on:** TASK-110, TASK-115, TASK-122
- **Conflict risk:** Medium
- **Merge order:** After TASK-110, TASK-115, TASK-122

### [TASK-128] Isolate the React adapter bridge

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Isolate the React adapter bridge without coupling Vue or Solid work.
- **Owned files/areas:** packages/sytui-react/**
- **Changes:** Preserve React imports and lifecycle translation on the public contract; keep React-specific scheduler behavior isolated from engine and core changes.
- **Tests:** React import, type, pack, lifecycle, and minimal render bridge tests.
- **Acceptance:** React adapter tests pass without creating a framework dependency in Rust or the core facade.
- **Depends on:** TASK-115, TASK-127
- **Conflict risk:** Medium
- **Merge order:** After TASK-115, TASK-127

### [TASK-129] Isolate the Vue adapter bridge

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Preserve Vue imports and lifecycle semantics in one isolated adapter lane.
- **Owned files/areas:** packages/sytui-vue/**
- **Changes:** Keep the Vue adapter on the public contract, document lifecycle translation, and avoid engine or core ownership.
- **Tests:** Vue import, type, pack, lifecycle, and minimal render bridge tests.
- **Acceptance:** Vue adapter tests pass without creating a framework dependency in Rust or the core facade.
- **Depends on:** TASK-115
- **Conflict risk:** Medium
- **Merge order:** After TASK-115

### [TASK-130] Isolate the Solid adapter bridge

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Preserve Solid imports and scheduler semantics in one isolated adapter lane.
- **Owned files/areas:** packages/sytui-solid/**
- **Changes:** Keep the Solid adapter on the public contract, document scheduler translation, and avoid engine or core ownership.
- **Tests:** Solid import, type, pack, scheduler, and minimal render bridge tests.
- **Acceptance:** Solid adapter tests pass without creating a framework dependency in Rust or the core facade.
- **Depends on:** TASK-115
- **Conflict risk:** Medium
- **Merge order:** After TASK-115

### [TASK-131] Run the adapter integration gate

- **Status:** Pending
- **Agent:** orchestrator
- **Difficulty:** High
- **Goal:** Verify React, Vue, and Solid remain isolated and compatible after their separate lanes.
- **Owned files/areas:** adapter-integration-report.md
- **Changes:** Integrate the three adapter lanes and record public import, lifecycle, scheduler, type, and pack outcomes without changing adapter implementation files.
- **Tests:** All adapter import, type, pack, and minimal bridge checks.
- **Acceptance:** React, Vue, and Solid checks are green and no adapter dependency leaks into Rust or core.
- **Depends on:** TASK-128, TASK-129, TASK-130
- **Conflict risk:** Medium
- **Merge order:** After TASK-128, TASK-129, TASK-130

### [TASK-132] Review public exports and deprecation contracts

- **Status:** Pending
- **Agent:** reviewer
- **Difficulty:** High
- **Goal:** Review the public API surface before packaging native artifacts.
- **Owned files/areas:** public-export-audit.md; deprecation contract report
- **Changes:** Read-only review of accidental internals, aliases, public names, and removal behavior; source changes require a separate builder task.
- **Tests:** API snapshot, strict type, package export, and docs contract checks.
- **Acceptance:** Review returns PASS or actionable P0-P3 findings before packaging changes merge.
- **Depends on:** TASK-115, TASK-121, TASK-122, TASK-127
- **Conflict risk:** Medium
- **Merge order:** After TASK-115, TASK-121, TASK-122, TASK-127

### [TASK-133] Run the public component integration gate

- **Status:** Pending
- **Agent:** orchestrator
- **Difficulty:** Expert
- **Goal:** Integrate every Sprint 10 implementation lane before packaging.
- **Owned files/areas:** sprint10-integration-report.md
- **Changes:** Merge facade, JSX, routing, styles, layout, collection, editor, rich-content, catalogue, streams, inspector, className, and three adapter lanes; record the complete Sprint 10 outcome without changing implementation files.
- **Tests:** All Sprint 10 focused tests, strict checks, adapter integration, and public import checks.
- **Acceptance:** Every Sprint 10 implementation task and adapter gate is green before any Sprint 11 packaging task starts.
- **Depends on:** TASK-114, TASK-115, TASK-116, TASK-117, TASK-118, TASK-119, TASK-120, TASK-121, TASK-122, TASK-123, TASK-124, TASK-125, TASK-126, TASK-127, TASK-128, TASK-129, TASK-130, TASK-131, TASK-132
- **Conflict risk:** High
- **Merge order:** After TASK-114, TASK-115, TASK-116, TASK-117, TASK-118, TASK-119, TASK-120, TASK-121, TASK-122, TASK-123, TASK-124, TASK-125, TASK-126, TASK-127, TASK-128, TASK-129, TASK-130, TASK-131, TASK-132

### Sprint 11: Packaging, native binaries, and CI

Tasks in this sprint: TASK-134, TASK-135, TASK-136, TASK-137, TASK-138, TASK-139, TASK-140, TASK-141. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-134] Move protocol and package revision metadata

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Align spec revisions, generated artifacts, package pins, and native protocol revisions.
- **Owned files/areas:** spec/manifest.json; crates/sytui-protocol/src/revision.rs; generated protocol artifacts
- **Changes:** Add major.minor revision checks, exact internal pins, generated hashes, and compatible-minor handling.
- **Tests:** Revision mismatch, artifact hash, lockfile, and pack tests.
- **Acceptance:** Release checks fail closed on incompatible or stale protocol metadata.
- **Depends on:** TASK-059, TASK-132, TASK-133
- **Conflict risk:** High
- **Merge order:** After TASK-059, TASK-132, TASK-133

### [TASK-135] Define native artifact packaging

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Build and package one native binary per supported target without install-time scripts.
- **Owned files/areas:** crates/sytui-napi/release.toml; packages/native/artifacts metadata
- **Changes:** Add artifact naming, package exports, symbol stripping, checksums, and loader metadata.
- **Tests:** Local pack, artifact lookup, checksum, and unsupported-target tests.
- **Acceptance:** A packed package loads exactly one target artifact or reports an actionable error.
- **Depends on:** TASK-046, TASK-048, TASK-095, TASK-134, TASK-133
- **Conflict risk:** High
- **Merge order:** After TASK-046, TASK-048, TASK-095, TASK-134, TASK-133

### [TASK-136] Harden extension and manifest boundaries

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Review extension policy, rate limits, digests, disposal, and notices at the native boundary.
- **Owned files/areas:** packages/sytui-extension-sdk/src/**; packages/sytui-extension-sdk/test/**; packages/sytui-extension-host/src/**; packages/sytui-extension-host/test/**; package policy tests
- **Changes:** Keep all extension authority in TypeScript, implement time-window rate limits and fail-closed digest decisions, and ensure native handles cannot bypass policy or cleanup. Do not edit package.json or lockfiles; packaging owns manifests.
- **Tests:** Policy, digest, rate, disposal, error, and adversarial manifest tests under the explicit source/test paths.
- **Acceptance:** No extension boundary erases policy types or executes untrusted code in Rust, and this task owns no package manifest.
- **Depends on:** TASK-132, TASK-134, TASK-133
- **Conflict risk:** High
- **Merge order:** After TASK-132, TASK-134, TASK-133

### [TASK-137] Finalize package exports and peer dependencies

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Make every workspace package self-contained and publishable with explicit dependencies.
- **Owned files/areas:** packages/*/package.json; package-lock.json
- **Changes:** Set exports, peer ranges, optional native packages, files lists, notices, and exact internal pins.
- **Tests:** Install, typecheck, import, pack, peer, and lockfile tests.
- **Acceptance:** Fresh install and packed imports work without accidental root hoisting.
- **Depends on:** TASK-132, TASK-134, TASK-135, TASK-133
- **Conflict risk:** High
- **Merge order:** After TASK-132, TASK-134, TASK-135, TASK-133

### [TASK-138] Add cross-platform native CI matrix

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Build and test supported Node-API artifacts on each release target.
- **Owned files/areas:** .github/workflows/native.yml; reusable CI commands
- **Changes:** Add macOS, Linux glibc/musl, and Windows architecture lanes with Rust and TS checks.
- **Tests:** CI configuration validation and per-target smoke commands.
- **Acceptance:** Every packaging target has build, load, and conformance coverage or an explicit capability guard.
- **Depends on:** TASK-135, TASK-137, TASK-133
- **Conflict risk:** High
- **Merge order:** After TASK-135, TASK-137, TASK-133

### [TASK-139] Run Node load and Bun negative smoke

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Verify the Node loader and the explicitly unsupported Bun path on packed public imports.
- **Owned files/areas:** packages/native/test/runtime-load.test.ts; examples/sytui-pty-smoke smoke commands
- **Changes:** Add one Node 22-24 lane and one deterministic Bun negative-loader lane; do not add an install script.
- **Tests:** Packed Node import, create/dispose, frame commit, Bun negative-loader, and unsupported-artifact tests.
- **Acceptance:** Node loading is deterministic; Bun and unsupported targets return the documented remedy.
- **Depends on:** TASK-135, TASK-137, TASK-138, TASK-133
- **Conflict risk:** Medium
- **Merge order:** After TASK-135, TASK-137, TASK-138, TASK-133

### [TASK-140] Finalize release provenance and notices

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Preserve attribution and make native release evidence auditable.
- **Owned files/areas:** LICENSE; THIRD-PARTY-NOTICES; release provenance records
- **Changes:** Add source and binary attribution checks, checksums, manifest records, and concise release notes.
- **Tests:** Attribution, checksum, artifact, and clean-release-tree tests.
- **Acceptance:** No inherited attribution is lost and release evidence is reproducible without audit bureaucracy.
- **Depends on:** TASK-134, TASK-135, TASK-137, TASK-133
- **Conflict risk:** Medium
- **Merge order:** After TASK-134, TASK-135, TASK-137, TASK-133

### [TASK-141] Run packaging integration gate

- **Status:** Pending
- **Agent:** orchestrator
- **Difficulty:** High
- **Goal:** Integrate native artifacts, package graph, CI, provenance, and runtime smoke.
- **Owned files/areas:** packaging-integration-report.md; CI outcome records
- **Changes:** Merge packaging lanes in order and record all target outcomes.
- **Tests:** Fresh install, full check, pack, Node smoke, Bun negative-loader, cross-platform CI, and attribution checks.
- **Acceptance:** All supported package and artifact checks are green before engine removal.
- **Depends on:** TASK-136, TASK-138, TASK-139, TASK-140, TASK-133
- **Conflict risk:** High
- **Merge order:** After TASK-136, TASK-138, TASK-139, TASK-140, TASK-133

### Sprint 12: Remove the old TypeScript engine

Tasks in this sprint: TASK-142, TASK-143, TASK-144, TASK-145, TASK-146, TASK-147, TASK-148, TASK-149, TASK-150. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-142] Audit Rust and TypeScript parity

- **Status:** Pending
- **Agent:** orchestrator
- **Difficulty:** Expert
- **Goal:** Prove every old engine responsibility has a Rust owner and a passing contract.
- **Owned files/areas:** parity-matrix.md; ownership-map.md
- **Changes:** Compare TASK-002 through TASK-033 fixtures and every TypeScript engine responsibility with native coverage.
- **Tests:** Full conformance, API, lifecycle, event, frame, and package checks.
- **Acceptance:** Parity matrix has no unowned responsibility and all removal prerequisites are green.
- **Depends on:** TASK-088, TASK-098, TASK-113, TASK-132, TASK-141
- **Conflict risk:** High
- **Merge order:** After TASK-088, TASK-098, TASK-113, TASK-132, TASK-141

### [TASK-143] Run the pre-removal performance checkpoint

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Run milestone 3 after parity and packaging, before deleting any TypeScript engine subsystem.
- **Owned files/areas:** benchmarks/run.ts; benchmark fixtures
- **Changes:** Run the six approved workloads, compare correctness hashes, and record latency, resident memory, and queue/flush behavior at the final dual-engine boundary.
- **Tests:** Deterministic benchmark run plus full correctness suite.
- **Acceptance:** Milestone 3 is reproducible, includes correctness hashes and memory data, and is merged before every deletion task.
- **Depends on:** TASK-034, TASK-141, TASK-142
- **Conflict risk:** Medium
- **Merge order:** After TASK-034, TASK-141, TASK-142

### [TASK-144] Remove superseded TypeScript host internals

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Delete old host scheduling, parser, writer, and terminal implementation after parity.
- **Owned files/areas:** packages/sytui-host-node/src/legacy-scheduler.ts; compatibility exports
- **Changes:** Remove duplicate host internals and route remaining public names to packages/native.
- **Tests:** Host import, lifecycle, parser, writer, and pack tests.
- **Acceptance:** No production path instantiates the old TypeScript host engine.
- **Depends on:** TASK-142, TASK-143
- **Conflict risk:** High
- **Merge order:** After TASK-142, TASK-143

### [TASK-145] Remove superseded TypeScript layout and text engine

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Delete the old retained layout, Unicode, wrapping, truncation, and text measurement implementation after native parity.
- **Owned files/areas:** packages/sytui-core/src/layout*; render-layout*; unicode*; text measurement internals
- **Changes:** Delete only the old TypeScript layout, Unicode, wrapping, truncation, and text measurement implementation after native parity; preserve the TS public facade and test fixtures.
- **Tests:** Native layout/text conformance, Unicode golden, API, and package tests.
- **Acceptance:** No production TypeScript layout or text engine remains and all native geometry/text fixtures pass.
- **Depends on:** TASK-142, TASK-143
- **Conflict risk:** High
- **Merge order:** After TASK-142, TASK-143

### [TASK-146] Remove the superseded TypeScript cell and ANSI renderer

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Delete the old cell buffer, compositor, diff, cursor, and ANSI production implementation after milestone 3.
- **Owned files/areas:** packages/sytui-core/src/frame*; render-composition*; encoder*; encoder-diff*
- **Changes:** Remove only the duplicate cell/render/ANSI engine and route the public facade to native output; preserve fixtures and public types.
- **Tests:** Native frame, diff, ANSI, cursor, monochrome, and package tests.
- **Acceptance:** No duplicate TypeScript cell, diff, compositor, or ANSI renderer remains.
- **Depends on:** TASK-145, TASK-143
- **Conflict risk:** High
- **Merge order:** After TASK-145, TASK-143

### [TASK-147] Remove the superseded TypeScript JSX projection engine

- **Status:** Pending
- **Agent:** builder_strong
- **Difficulty:** Expert
- **Goal:** Delete duplicate JSX scene projection and admission after native reconciliation parity and milestone 3.
- **Owned files/areas:** packages/sytui-jsx/src/scene.ts; packages/sytui-jsx/src/render.ts; projection internals
- **Changes:** Remove old whole-scene projection and admission paths while retaining JSX runtime and public authoring types.
- **Tests:** Native-backed JSX initial, delta, style, reorder, and public import tests.
- **Acceptance:** JSX remains a TypeScript framework surface with no duplicate production projection engine.
- **Depends on:** TASK-145, TASK-143, TASK-146
- **Conflict risk:** High
- **Merge order:** After TASK-145, TASK-143, TASK-146

### [TASK-148] Remove duplicate TypeScript terminal paths

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Delete remaining legacy terminal, input, and signal paths that Rust now owns.
- **Owned files/areas:** packages/sytui/src/input-*.ts; packages/sytui/src/signal.ts
- **Changes:** Remove obsolete parser, lifecycle, and writer branches; retain only typed bridge and public routing.
- **Tests:** Arrow, pointer, resize, signal, restore, and hostile consumer tests.
- **Acceptance:** No duplicate terminal authority remains and DGF-001/DGF-005 fixtures pass.
- **Depends on:** TASK-144, TASK-145, TASK-143, TASK-146, TASK-147
- **Conflict risk:** High
- **Merge order:** After TASK-144, TASK-145, TASK-143, TASK-146, TASK-147

### [TASK-149] Delete old TypeScript package paths and clean dependencies

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Delete obsolete package paths only after retained facades and testing sources have moved.
- **Owned files/areas:** packages/sytui-core/**; packages/sytui-testing/**; packages/core/**; packages/testing/**; package manifests and package-graph fixtures
- **Changes:** After retained TypeScript facade sources move to packages/core and retained testing sources move to packages/testing, delete packages/sytui-core and packages/sytui-testing, prune their dependencies and stale fixtures, and remove every old-path export or fallback. Do not delete either old package before TASK-143 and the subsystem removals complete.
- **Tests:** Exports, package-graph, fresh-install, lockfile, adapter import, conformance, and zero-old-path search tests.
- **Acceptance:** The old packages/sytui-core and packages/sytui-testing paths, exports, graph nodes, lockfile entries, and production fallbacks are absent after their retained sources are verified in the target packages.
- **Depends on:** TASK-143, TASK-144, TASK-145, TASK-146, TASK-147, TASK-148
- **Conflict risk:** Medium
- **Merge order:** After TASK-143, TASK-144, TASK-145, TASK-146, TASK-147, TASK-148

### [TASK-150] Independently review engine removal

- **Status:** Pending
- **Agent:** critical_reviewer
- **Difficulty:** Expert
- **Goal:** Verify no old engine, fallback, unsafe boundary, or missing ownership remains.
- **Owned files/areas:** engine-removal-report.md; package-graph-removal-report.md
- **Changes:** Review deleted paths, native loading, public exports, lifecycle, security, and attribution.
- **Tests:** Zero-old-engine search, full checks, package graph, and release artifact audit.
- **Acceptance:** Removal review is PASS with no P0/P1 finding and all required cleanup is merged.
- **Depends on:** TASK-148, TASK-149, TASK-143
- **Conflict risk:** High
- **Merge order:** After TASK-148, TASK-149, TASK-143

### Sprint 13: Documentation, examples, and final integration

Tasks in this sprint: TASK-151, TASK-152, TASK-153, TASK-154, TASK-155, TASK-156, TASK-157, TASK-158, TASK-159. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-151] Update architecture and contributor documentation

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Document the final TS framework and Rust engine boundaries for contributors.
- **Owned files/areas:** README.md; CONTRIBUTING.md; packages/*/docs; architecture docs
- **Changes:** Describe mutation/event batches, ownership, worktree/task rules, native loading, troubleshooting, supported runtimes, and the explicit Bun limitation.
- **Tests:** Docs link, code example, and command smoke tests.
- **Acceptance:** A new contributor can locate the owner and validation command for every public subsystem.
- **Depends on:** TASK-150
- **Conflict risk:** Low
- **Merge order:** After TASK-150

### [TASK-152] Migrate the showcase example

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Keep the showcase example as a useful native-backed behavior fixture.
- **Owned files/areas:** examples/sytui-showcase/**
- **Changes:** Update only native integration wiring and fixture assertions while preserving representative input, narrow, Unicode, and error cases.
- **Tests:** Showcase build, unit, public-import, and smoke tests.
- **Acceptance:** The showcase example builds and exercises the native engine with its behavior fixture intact.
- **Depends on:** TASK-150
- **Conflict risk:** Medium
- **Merge order:** After TASK-150

### [TASK-153] Migrate the agent-console example

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Keep the agent-console example as a native-backed behavior fixture.
- **Owned files/areas:** examples/sytui-agent-console/**
- **Changes:** Update only native integration wiring and fixture assertions while preserving representative input, routing, and error cases.
- **Tests:** Example build, unit, public-import, and smoke tests.
- **Acceptance:** The agent-console example builds and exercises the native engine with its behavior fixture intact.
- **Depends on:** TASK-150
- **Conflict risk:** Low
- **Merge order:** After TASK-150

### [TASK-154] Migrate the PTY smoke example

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** High
- **Goal:** Keep the PTY smoke example as the guarded terminal release fixture.
- **Owned files/areas:** examples/sytui-pty-smoke/**
- **Changes:** Update only native loader and PTY fixture wiring; retain supported Node guards and explicit unsupported-target outcomes.
- **Tests:** Guarded PTY, Node load, Bun negative-loader, and restore tests.
- **Acceptance:** The PTY smoke example remains a useful release fixture and passes on the declared supported Node range.
- **Depends on:** TASK-150, TASK-139
- **Conflict risk:** Medium
- **Merge order:** After TASK-150, TASK-139

### [TASK-155] Run the retained examples integration gate

- **Status:** Pending
- **Agent:** orchestrator
- **Difficulty:** High
- **Goal:** Verify each retained example independently and together before final validation.
- **Owned files/areas:** example-integration-report.md
- **Changes:** Integrate showcase, agent-console, and PTY lanes and record build, unit, import, guarded PTY, and native-session outcomes.
- **Tests:** All retained example checks and guarded physical fixture checks.
- **Acceptance:** Every retained example is native-backed, independently green, and represented in the release fixture report.
- **Depends on:** TASK-150, TASK-152, TASK-153, TASK-154
- **Conflict risk:** Medium
- **Merge order:** After TASK-150, TASK-152, TASK-153, TASK-154

### [TASK-156] Finalize contributor and release tooling

- **Status:** Pending
- **Agent:** builder
- **Difficulty:** Medium
- **Goal:** Make final checks, CI, packaging, and local development commands consistent.
- **Owned files/areas:** root package scripts; .github/workflows; release configuration
- **Changes:** Consolidate reusable commands, remove migration-only paths, and preserve strict formatting/linting without editing contributor or architecture docs.
- **Tests:** Clean install, all checks, pack, CI config, and format diff checks.
- **Acceptance:** No task/date script or one-off benchmark remains and the documented check is green.
- **Depends on:** TASK-138, TASK-141, TASK-150
- **Conflict risk:** Low
- **Merge order:** After TASK-138, TASK-141, TASK-150

### [TASK-157] Run final conformance and release validation

- **Status:** Pending
- **Agent:** orchestrator
- **Difficulty:** Expert
- **Goal:** Validate the complete standalone repository against all acceptance gates and run milestone 4 final release validation.
- **Owned files/areas:** final-validation-report.md
- **Changes:** Run full TS and Rust checks, package exports, native matrix, examples, benchmarks, attribution, and zero-old-engine audit; milestone 4 is the final approved benchmark run.
- **Tests:** All deterministic tests plus the final approved benchmark milestone.
- **Acceptance:** All final acceptance criteria are green on a clean worktree and the final benchmark is recorded after deletion.
- **Depends on:** TASK-151, TASK-156, TASK-155
- **Conflict risk:** High
- **Merge order:** After TASK-151, TASK-156, TASK-155

### [TASK-158] Perform final security and provenance review

- **Status:** Pending
- **Agent:** critical_reviewer
- **Difficulty:** Expert
- **Goal:** Independently review native boundary, terminal cleanup, packages, notices, and release evidence.
- **Owned files/areas:** final-security-report.md; final-provenance-report.md
- **Changes:** Review lock ownership, callbacks, handles, capabilities, manifest trust, binaries, and inherited notices.
- **Tests:** Adversarial boundary tests, attribution audit, package audit, and clean release dry run.
- **Acceptance:** Reviewer returns PASS with no unresolved P0/P1 and no untracked release material.
- **Depends on:** TASK-157
- **Conflict risk:** High
- **Merge order:** After TASK-157

### [TASK-159] Integrate final migration and close the plan

- **Status:** Pending
- **Agent:** orchestrator
- **Difficulty:** Expert
- **Goal:** Merge the completed sprints and mark every task complete with evidence links.
- **Owned files/areas:** PLAN.md; integration branch status
- **Changes:** Update task statuses immediately after merge, record final versions and checks, and close only this migration plan.
- **Tests:** Clean-worktree check, full check, package smoke, and plan consistency validation.
- **Acceptance:** All TASK-001 through TASK-158 are complete, TASK-159 is merged, and no Rust work is left undocumented.
- **Depends on:** TASK-158
- **Conflict risk:** High
- **Merge order:** After TASK-158

## Integration Strategy

- Start every implementation task from the latest integrated sprint branch in a
  dedicated worktree. The task owner is the only writer for its owned area.
- A task may merge only after its focused tests, formatting, lint, type checks,
  and package or crate checks pass. The integrator updates `Status` immediately
  after merge and records any new task before further code is written.
- Merge in dependency order. Parallel lanes are permitted only when owned files
  do not overlap. The integration owner resolves conflicts by preserving the
  contract and does not silently choose one implementation.
- At the end of each sprint, run the complete relevant TS and Rust checks,
  protocol/spec checks, package/export checks, and regression fixtures before
  opening the next sprint. Sprints 7, 9, 11, 12, and 13 are hard integration
  gates.
- Use routine independent review after a meaningful batch of completed tasks.
  Use `critical_reviewer` for terminal cleanup, native boundaries, extension
  policy, release artifacts, and engine removal. Findings use `P0` through `P3`,
  a location, problem, impact, and expected correction.
- Never push, publish, or add a dependency outside a named task. Never add an
  install script. Preserve MIT attribution and third-party notices in source,
  packages, and native binary release records.

## TypeScript Engine Removal Criteria

The old TypeScript engine may be removed only when all of the following are true:

1. TASK-002 through TASK-033 fixtures pass against the native-backed path.
2. TASK-059 protocol revision and artifact gates are green.
3. TASK-066, TASK-073, TASK-080, TASK-087, and TASK-098 conformance gates are
   green for tree, layout, text, rendering, terminal, parser, lifecycle, and
   event behavior.
4. TASK-113 and TASK-114 prove one TypeScript scheduler and one native handle
   drive the public facade.
5. TASK-132 and TASK-137 prove stable public exports, types, package metadata,
   lockfile, and packed imports.
6. TASK-141 proves supported native artifacts load on the release matrix and
   reports actionable failures elsewhere.
7. TASK-142 identifies no unowned old-engine responsibility; TASK-144 through
   TASK-149 remove the duplicate production paths and stale dependencies.
8. TASK-143 records the approved pre-removal performance checkpoint with matching
   correctness hashes. TASK-150 returns PASS.
9. A repository search finds no old production renderer, terminal writer, parser,
   or fallback engine. Public TypeScript framework code and isolated adapters may
   remain; only the superseded engine internals are deleted.

## Native Packaging Matrix

| Target                               | Runtimes                                                 | Artifact and loading                                                            | Required checks                                            |
| ------------------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| macOS arm64                          | Node 22-24; Bun explicitly unsupported in this migration | Node-API native package with arm64 binary and `packages/native` loader metadata | Build, packed import, lifecycle, ANSI, PTY smoke, checksum |
| macOS x64                            | Node 22-24; Bun explicitly unsupported in this migration | Node-API native package with x64 binary and the same public loader              | Build, packed import, lifecycle, ANSI, PTY smoke, checksum |
| Linux glibc x64                      | Node 22-24; Bun explicitly unsupported in this migration | glibc x64 artifact, explicit runtime/ABI metadata                               | Build, packed import, terminal fixture, stream, checksum   |
| Linux glibc arm64                    | Node 22-24; Bun explicitly unsupported in this migration | glibc arm64 artifact, explicit runtime/ABI metadata                             | Build, packed import, terminal fixture, stream, checksum   |
| Linux musl x64                       | Node 22-24; Bun explicitly unsupported in this migration | musl x64 artifact built in a musl lane                                          | Build, packed import, capability fixture, checksum         |
| Linux musl arm64                     | Node 22-24; Bun explicitly unsupported in this migration | musl arm64 artifact built in a musl lane                                        | Build, packed import, capability fixture, checksum         |
| Windows x64                          | Node 22-24; Bun explicitly unsupported in this migration | Windows x64 Node-API artifact with console mode capability reporting            | Build, packed import, resize/input fixture, checksum       |
| Windows arm64                        | Node 22-24; Bun explicitly unsupported in this migration | Windows arm64 Node-API artifact with console mode capability reporting          | Build, packed import, resize/input fixture, checksum       |
| Unsupported OS, architecture, or ABI | None                                                     | No undeclared fallback; loader returns an actionable supported-target message   | Negative loader, package, and error-contract tests         |

Artifact packages must be reproducible from CI, carry checksums and attribution,
and avoid install-time downloads or scripts. A platform capability that is not
available is reported as a typed capability, not silently emulated by a second
production engine.

## Final Acceptance Criteria

The migration is complete only when:

- `TASK-002` through `TASK-033` form the verified 32-task disjoint baseline wave and `TASK-034` joins it before performance measurement.
- Bun is explicitly unsupported for this migration, and its negative loader test and remedy are green.
- TASK-001 through TASK-159 are merged and their statuses are `Complete`.
- The TypeScript public framework remains usable and documented; Rust is the only
  production terminal/render engine.
- Mutation and semantic event traffic is batched, versioned, private, and
  atomic. No per-cell, per-glyph, border, or callback crossing exists.
- Rust engine crates compile and test without Node, Bun, JSX, React, Vue, or
  Solid imports. Node integration exists only in the binding and loader.
- Retained tree identity, layout, Unicode, text, clipping, scroll, hit testing,
  buffers, compositor, diff, ANSI, cursor, lifecycle, parser, mouse, resize,
  capabilities, writes, timing, and restoration have passing conformance tests.
- Public components, controllers, themes, adapters, examples, and callbacks use
  the documented TypeScript ownership split and have no hidden second authority.
- Fresh install, strict typecheck, lint, format check, unit tests, package/export
  checks, examples, native artifact loading, attribution, and supported Node runtime and tested Bun negative-loader
  smoke tests pass on a clean worktree.
- The one benchmark harness passes at the four approved milestones with
  correctness hashes and recorded latency/memory results. No benchmark sprawl,
  audit framework, or a large application corpus requirement has been added.
- The package graph and lockfile contain only declared dependencies, internal
  pins are exact, spec hashes/revisions agree, and release artifacts are
  reproducible.
- Old TypeScript engine internals, migration-only scripts, duplicate fallback
  paths, and stale generated files are removed immediately after the removal
  criteria pass. No Rust implementation starts before its mapped task is active.
- `PLAN.md` remains the single authoritative migration backlog; newly discovered
  work is added as a task before implementation and no competing plan is kept.
