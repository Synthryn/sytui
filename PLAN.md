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
not a feasibility study and does not reopen the Rust decision. The planned peak
is **32 concurrent agents**, used only where file ownership and dependencies are
isolated. Each task uses one exact role from the available role set. A task owner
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
Node/Bun TS native loader <-> N-API binding crate
    |
    v
Rust engine: retained nodes, layout, text, cells, diff, ANSI, timing
    |
    v
Rust terminal: raw mode, capabilities, input bytes, resize, writes, restore
```

The Rust workspace is deliberately framework-neutral:

```text
packages/
  sytui/       public facade and CLI
  core/        TypeScript public engine-facing API
  native/      Node/Bun loader and binding types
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
  Solid. Node/Bun integration exists only in `sytui-napi` and `packages/native`.
- Callback execution, cancellation, and user-visible routing remain on the
  TypeScript side; Rust owns timing and queue mechanics that do not require a
  user callback.
- Frame commits are explicit transaction boundaries. Rust may reject a malformed
  batch atomically and return a structured diagnostic.

## TypeScript/Rust Ownership

| Responsibility | Owner | Required invariant |
| --- | --- | --- |
| Public API, JSX, components, widgets | TypeScript | Existing package exports remain compatible until a mapped migration task changes them. |
| State, stores, hooks, context, themes | TypeScript | User state never crosses as an implicit Rust-owned authority. |
| Routing, commands, callback policy | TypeScript | User callbacks are cancellable and never run under Rust locks. |
| Reconciliation and mutation batching | TypeScript | One commit carries structural, property, and text mutations for a frame. |
| Retained node IDs and generations | Rust | Stale handles are rejected deterministically. |
| Tree storage and mutation application | Rust | A malformed batch cannot leave a partial tree. |
| Layout constraints and geometry | Rust | Layout output is bounds-safe, deterministic, and independent of framework. |
| Graphemes, width, wrapping, truncation | Rust | Cell geometry follows one Unicode policy and one cache. |
| Hit testing and scroll geometry | Rust | Paint order, modal scope, clipping, and capture agree. |
| Screen/cell buffers and composition | Rust | Composition is retained and diffable without per-cell FFI. |
| Frame diff and ANSI/cursor encoding | Rust | Output is minimal, deterministic, and capability-aware. |
| Terminal lifecycle, raw mode, restore | Rust | Restore is attempted on every exit path and reports failure explicitly. |
| Input byte, mouse, resize parsing | Rust | Bytes become typed semantic records before callback dispatch. |
| Event routing and user callback scheduling | TypeScript | Events are batched, ordered, cancellable, and isolated from terminal locks. |
| Native timing and animation clocks | Rust | Clock work does not require a JavaScript turn per tick. |
| Extension policy and adapter contracts | TypeScript | Manifest and policy types remain explicit; native code is not an authority. |
| Packaging, release, and platform loading | TS package plus N-API binding | Every supported target has an artifact or an actionable install error. |

## Current Package-to-Target Mapping

| Current package or area | Target location | Migration treatment |
| --- | --- | --- |
| `sytui` | `packages/sytui` | Keep public facade, CLI, docs, and stable entry points; replace its host internals only after parity. |
| `@sytui/core` | `packages/core` plus `crates/sytui-engine` | Keep the TypeScript contract facade; move retained tree, layout, text, cells, and render internals incrementally. |
| `@sytui/host-node` | `packages/native` plus `crates/sytui-napi` and `crates/sytui-terminal` | Replace host implementation with a thin Node/Bun loader and binding calls; keep lifecycle API stable. |
| `@sytui/spec` | `crates/sytui-protocol` with a temporary TS contract facade | Freeze revisions and generated artifacts before moving wire ownership. |
| `@sytui/jsx` | `packages/sytui` and `packages/core` | Keep JSX runtime and projection in TypeScript; emit batched mutations instead of per-cell work. |
| `@sytui/primitives` | `packages/sytui` or `packages/core` public primitive exports | Preserve source until public export and layout contract tasks settle; no broad rewrite. |
| `@sytui/ui` | `packages/sytui` public widgets | Keep widget logic and composition in TypeScript; consume Rust geometry and hit-test results. |
| `@sytui/controllers` | `packages/sytui` controller exports | Keep stateful controllers in TypeScript; use semantic event batches and bounded streams. |
| `@sytui/testing` | `packages/testing` | Add headless Rust conformance driver, golden frames, and deterministic event injection. |
| `@sytui/extension-sdk` | `packages/sytui` extension API | Keep manifest and policy types explicit and versioned. |
| `@sytui/extension-host` | `packages/sytui` extension host | Keep supervision and callback policy in TypeScript; native code exposes no extension authority. |
| `@sytui/react` | `packages/sytui-react` adapter, isolated | Preserve imports and contract tests; defer substantive adapter parity until core boundary is stable. |
| `@sytui/vue` | `packages/sytui-vue` adapter, isolated | Preserve imports and contract tests; defer lifecycle-specific work. |
| `@sytui/solid` | `packages/sytui-solid` adapter, isolated | Preserve imports and contract tests; defer scheduler-specific work. |
| `examples/*` | `examples/*` | Keep showcase, agent console, and PTY smoke as behavior fixtures; migrate each only in its named task. |
| `benchmarks/run.ts` | `benchmarks/run.ts` | Keep one reusable harness and six representative workloads; do not add wrappers. |

## Existing Finding Disposition Matrix

The critique contains 77 ID-bearing finding headings. Every one is listed below.
Grouped IDs remain grouped exactly as written in the critique. The disposition
names are deliberately limited to the required categories.

| Finding | Disposition | Migration task(s) | Required outcome |
| --- | --- | --- | --- |
| PERF-02 | Rust-owned and should be implemented correctly during migration | TASK-060, TASK-071 | Prioritize input and frame deadlines without a repaint FIFO starving events. |
| PERF-01 | Rust-owned and should be implemented correctly during migration | TASK-046, TASK-050, TASK-052 | Avoid complete frame materialization and repeated validation on every repaint. |
| PERF-03 | Rust-owned and should be implemented correctly during migration | TASK-048, TASK-049 | Diff and encode once from retained cell state with bounded copies. |
| PERF-04 | TypeScript-owned and still needs fixing | TASK-065, TASK-066, TASK-067 | Preserve style state and make JSX draft lookup linear or keyed. |
| PERF-05 | Rust-owned and should be implemented correctly during migration | TASK-039, TASK-040, TASK-042, TASK-043 | Centralize grapheme, width, and text-run caches. |
| PERF-06 | Rust-owned and should be implemented correctly during migration | TASK-033, TASK-034, TASK-037 | Bound intrinsic layout work and avoid repeated expensive arithmetic. |
| PERF-07 | Rust-owned and should be implemented correctly during migration | TASK-025, TASK-029, TASK-051 | Use retained revisions and bounded cache admission rather than O(N) probes. |
| PERF-08/09 | Rust-owned and should be implemented correctly during migration | TASK-034, TASK-047, TASK-050 | Make validation and composition operate on retained structures, not per-cell strings. |
| PERF-10 | TypeScript-owned and still needs fixing | TASK-044, TASK-068, TASK-078 | Keep streaming storage bounded and avoid accidental full enumeration. |
| PERF-11/12 | Adapter-specific and deferred | TASK-078, TASK-092 | Keep adapter memory contracts isolated; defer framework-specific tuning until engine parity. |
| INP-CRASH | Test/contract requirement | TASK-057, TASK-059, TASK-063, TASK-073 | Arrow bytes and public actions must never terminate a consumer. |
| INT-02 | TypeScript-owned and still needs fixing | TASK-069, TASK-070, TASK-071 | Slow callbacks cannot own the only input lane; cancellation and queue policy are explicit. |
| INT-01 | Rust-owned and should be implemented correctly during migration | TASK-030, TASK-058, TASK-063 | Orphan pointer records cannot create selection or bypass capture rules. |
| INT-03 | TypeScript-owned and still needs fixing | TASK-074 | Escape resolution honors active modal and scope ownership. |
| INT-04 | Rust-owned and should be implemented correctly during migration | TASK-030, TASK-058, TASK-074 | Captured release validates target generation and enabled state. |
| INT-05 | Rust-owned and should be implemented correctly during migration | TASK-030, TASK-047, TASK-074 | Hit testing uses canonical paint, modal, and clipping order. |
| INT-06 | TypeScript-owned and still needs fixing | TASK-058, TASK-073 | Public touch types describe actual Node host capabilities. |
| INT-07/08 | TypeScript-owned and still needs fixing | TASK-024, TASK-059, TASK-074 | Prefix and timeout contracts are discoverable and coherent. |
| INT-09 | TypeScript-owned and still needs fixing | TASK-036, TASK-074, TASK-076 | Directional focus and horizontal scroll have deterministic keyboard routes. |
| INT-10/11 | TypeScript-owned and still needs fixing | TASK-074, TASK-077 | Editor feedback, word policy, and drag behavior have explicit contracts. |
| INT-12 | TypeScript-owned and still needs fixing | TASK-074 | Programmatic selection is modal-aware. |
| VIS-01 | Rust-owned and should be implemented correctly during migration | TASK-035, TASK-047, TASK-050 | Nested surfaces compose without holes or accidental canvas erasure. |
| VIS-02 | TypeScript-owned and still needs fixing | TASK-075, TASK-077 | Collection focus is visible and semantic in every supported color mode. |
| VIS-03/06 | TypeScript-owned and still needs fixing | TASK-035, TASK-075, TASK-076 | Responsive behavior is task-safe, not merely bounds-safe. |
| VIS-04 | TypeScript-owned and still needs fixing | TASK-075 | Monochrome preserves semantic state through non-color cues. |
| VIS-05 | TypeScript-owned and still needs fixing | TASK-075, TASK-076 | Public roots establish a usable canvas by default. |
| VIS-07 | TypeScript-owned and still needs fixing | TASK-066, TASK-075 | Utility and theme cascade has one inspectable source of truth. |
| VIS-08 | TypeScript-owned and still needs fixing | TASK-076 | Public layout vocabulary exposes needed composition primitives. |
| VIS-09 | TypeScript-owned and still needs fixing | TASK-075 | Default recipes do not spend excessive terminal area on chrome. |
| VIS-10 | TypeScript-owned and still needs fixing | TASK-075, TASK-077 | Visual states have a complete typed contract. |
| VIS-11 | TypeScript-owned and still needs fixing | TASK-075 | Theme checks include readability and contrast policy. |
| VIS-12 | TypeScript-owned and still needs fixing | TASK-076, TASK-077 | Compound widgets expose geometry and composition seams. |
| VIS-13 | Test/contract requirement | TASK-004, TASK-053, TASK-079 | Visual state is serializable, reproducible, and golden-tested. |
| VIS-14 | Rust-owned and should be implemented correctly during migration | TASK-040, TASK-042, TASK-075 | Glyph identity, width, and typography use one policy. |
| LC-01 | Rust-owned and should be implemented correctly during migration | TASK-055, TASK-061, TASK-063 | Cleanup is attempted even when failure callbacks fail. |
| LC-02 | Rust-owned and should be implemented correctly during migration | TASK-055, TASK-060, TASK-063 | Synchronized-output recovery errors are surfaced, not swallowed. |
| LC-03 | TypeScript-owned and still needs fixing | TASK-078, TASK-082 | Forced extension disposal is distinct from terminal termination. |
| LC-04 | Rust-owned and should be implemented correctly during migration | TASK-054, TASK-055 | Unknown prior modes are represented and restored conservatively. |
| LC-05 | Rust-owned and should be implemented correctly during migration | TASK-055, TASK-062 | Close status reflects teardown truth and timeout state. |
| LC-06 | Rust-owned and should be implemented correctly during migration | TASK-054, TASK-055 | Low-level disposal closes and restores the terminal. |
| LC-07 | TypeScript-owned and still needs fixing | TASK-055, TASK-073 | Public errors use safe stable messages while retaining diagnostic causes internally. |
| LC-08 | TypeScript-owned and still needs fixing | TASK-082 | Extension rate limits measure a time window, not one turn. |
| LC-09/10 | TypeScript-owned and still needs fixing | TASK-077, TASK-079 | Media failures and visible text have explicit public boundaries. |
| LC-11 | TypeScript-owned and still needs fixing | TASK-080, TASK-082, TASK-086 | Manifest digests become trust decisions with fail-closed diagnostics. |
| A-01 | TypeScript-owned and still needs fixing | TASK-066, TASK-067 | Public defaults retain style/compiler state. |
| A-02/A-03 | TypeScript-owned and still needs fixing | TASK-065, TASK-067 | Projection and admission share one incremental scene transaction. |
| A-04 | TypeScript-owned and still needs fixing | TASK-065, TASK-068 | Input attachments are indexed incrementally rather than traversed each render. |
| A-06 | TypeScript-owned and still needs fixing | TASK-068, TASK-071, TASK-072 | Incremental controls are reachable through the public facade. |
| A-07 | TypeScript-owned and still needs fixing | TASK-077, TASK-078 | DataGrid virtualizes query work as well as visible output. |
| A-08/A-17 | TypeScript-owned and still needs fixing | TASK-074, TASK-077 | One authority and one naming contract govern state and props. |
| A-09 | TypeScript-owned and still needs fixing | TASK-074, TASK-077 | Controller registration replaces a hard-coded dispatcher. |
| A-10 | TypeScript-owned and still needs fixing | TASK-078, TASK-082 | Extension policy and manifest types survive adapter boundaries. |
| A-11 | TypeScript-owned and still needs fixing | TASK-007, TASK-066, TASK-075 | Style and theme contracts have one versioned source. |
| A-13 | Test/contract requirement | TASK-007, TASK-080, TASK-083 | Package and spec metadata form an honest revisioned surface. |
| A-14/A-15/A-16 | TypeScript-owned and still needs fixing | TASK-067, TASK-075, TASK-076 | Retained internals and configuration are narrowed behind public seams. |
| A-18/A-19/A-20 | TypeScript-owned and still needs fixing | TASK-068, TASK-071, TASK-072 | Source transactions, repaint ownership, and local actions are explicit. |
| A-21/22/23/24 | TypeScript-owned and still needs fixing | TASK-007, TASK-065, TASK-066, TASK-083 | Dependency direction and cache ergonomics are explicit and tested. |
| CAT-P1-001 | TypeScript-owned and still needs fixing | TASK-073, TASK-079 | Strict TypeScript accepts documented class examples. |
| CAT-P1-002 | TypeScript-owned and still needs fixing | TASK-076 | Public layout exposes supported core capabilities. |
| CAT-P1-003 | TypeScript-owned and still needs fixing | TASK-076, TASK-077 | Widgets expose headless composition seams. |
| CAT-P1-004 | TypeScript-owned and still needs fixing | TASK-077, TASK-078 | Rich content has extension hooks without hard-coded markdown limits. |
| CAT-P1-005 | TypeScript-owned and still needs fixing | TASK-077, TASK-078 | DataGrid supports richer cells and bounded query paths. |
| CAT-P1-006 | TypeScript-owned and still needs fixing | TASK-075, TASK-077 | Theme recipes have a uniform paint opt-out. |
| CAT-P2-001/002/004/005 | Documentation-only | TASK-079, TASK-095 | Controller, responsive, editor, and docs contracts are explicit in public docs. |
| F-01 | Adapter-specific and deferred | TASK-078, TASK-095 | A real SyPi consumer adapter is a downstream integration, not a Rust engine dependency. |
| F-02/F-08 | Rust-owned and should be implemented correctly during migration | TASK-054, TASK-055, TASK-061, TASK-072 | Terminal, signal, and job-control ownership have one lifecycle authority. |
| F-03/F-04 | Adapter-specific and deferred | TASK-072, TASK-078, TASK-095 | Existing SyPi component and input authorities are swapped only through an explicit adapter contract. |
| F-05 | TypeScript-owned and still needs fixing | TASK-068, TASK-071, TASK-078 | Stream invalidation is batched and observable at SyPi scale. |
| F-06/F-07 | Test/contract requirement | TASK-007, TASK-080, TASK-083, TASK-087 | Packed checks cover the real graph and revisioned artifacts, not synthetic substitutes. |
| F-09/F-10/F-12 | Adapter-specific and deferred | TASK-078, TASK-079, TASK-095 | Generic adapters and catalogue names are not counted as SyPi parity without a consumer contract. |
| DGF-001 | Test/contract requirement | TASK-005, TASK-063, TASK-073, TASK-091 | The hostile arrow-input fixture remains a release blocker. |
| DGF-002 | Test/contract requirement | TASK-005, TASK-074, TASK-079 | Initial focus makes advertised shortcuts reachable. |
| DGF-003/DGF-004 | Test/contract requirement | TASK-004, TASK-075, TASK-076, TASK-096 | Color composition and narrow layouts have deterministic golden coverage. |
| DGF-005 | Test/contract requirement | TASK-008, TASK-053, TASK-093 | Tab-cycle latency is measured at the four approved milestones. |
| DGF-006 | Test/contract requirement | TASK-004, TASK-040, TASK-045, TASK-096 | Unicode and ZWJ geometry is checked in cell and screenshot goldens. |
| DGF-007/DGF-008 | Test/contract requirement | TASK-008, TASK-053, TASK-086, TASK-098 | Semantic tests and capture artifacts are reproducible release evidence. |
| DGF-009/010/011/012 | TypeScript-owned and still needs fixing | TASK-075, TASK-076, TASK-077, TASK-079 | Utility, layout, composition, and accessibility friction is addressed through typed APIs. |

The following non-finding headings are also accounted for without adding work:
`Performance acceptance gate` is covered by TASK-008 and TASK-053; `Release
evidence is correctly fail-closed, but the gate is not green` is covered by
TASK-086 and TASK-098; `Catalogue and missing product primitives` is covered by
TASK-076 through TASK-079; `Minimum actual takeover bar` is covered by TASK-078,
TASK-095, and TASK-098; `Competitive bar and scope limits` is superseded by this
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
TASK-009, but those commands must be invoked by package or CI scripts rather
than copied into ad hoc task files. TypeScript keeps strict compiler settings,
Oxlint with warnings denied, Oxfmt, and Vitest. Package manifests declare their
own dependencies; root hoisting is not a contract. Lockfiles are regenerated
from extracted manifests and never copied from the old monorepo.

## Test Strategy

1. Freeze behavior before replacing a subsystem. TASK-002 through TASK-007
   define public, terminal, rendering, interaction, lifecycle, and package
   contracts; TASK-008 records the existing reusable benchmark only after those
   contracts exist.
2. Rust crates require deterministic unit tests for each data structure, golden
   tests for frames and ANSI, property or fuzz tests for protocol and parser
   inputs, and integration tests for lifecycle boundaries. No test uses network,
   credentials, locale, wall clock, uncontrolled randomness, or user state.
3. The TS harness injects terminal bytes, dimensions, clocks, callbacks, and
   cancellation. It asserts semantic event batches, mutation atomicity, visual
   output, focus, restoration, and error boundaries. Every changed public
   package keeps import, type, pack, and example coverage.
4. Checkpoints run `npm run check`, Rust workspace check, package/export tests,
   and supported Node/Bun smoke tests. Platform-specific terminal tests are
   guarded by explicit capability fixtures, never silently skipped on supported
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

The task blocks below are the complete migration backlog. All tasks are pending
until implemented and merged. Dependencies are explicit and acyclic. Independent
tasks in the same sprint may run concurrently in separate worktrees; the peak
planned concurrency is 32.

### Sprint 1: Extracted baseline and behavioral contract

Tasks in this sprint: TASK-001, TASK-002, TASK-003, TASK-004, TASK-005, TASK-006, TASK-007, TASK-008. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-001] Freeze baseline inventory and behavior manifest

* **Status:** Pending
* **Agent:** orchestrator
* **Difficulty:** Expert
* **Goal:** Record the extracted package, example, script, API, and test baseline.
* **Owned files/areas:** PLAN.md baseline references; extracted repository metadata
* **Changes:** Record commit, package exports, examples, scripts, supported runtimes, and current green checks without changing source.
* **Tests:** Review manifests, exports, check output, and repository status.
* **Acceptance:** Baseline commit and behavior inventory are reproducible from a clean checkout.
* **Depends on:** None
* **Conflict risk:** Low
* **Merge order:** Any

### [TASK-002] Freeze public API and type contract

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Turn current public TypeScript exports and strict type behavior into fixtures.
* **Owned files/areas:** packages/sytui; packages/sytui-jsx; packages/sytui-ui; packages/sytui-spec contract fixtures
* **Changes:** Add API snapshots, type fixtures, and compatibility expectations for facade, JSX, primitives, widgets, themes, and controllers.
* **Tests:** Public import, declaration, and strict type tests.
* **Acceptance:** Every supported public entry has a deterministic compatibility fixture.
* **Depends on:** TASK-001
* **Conflict risk:** Medium
* **Merge order:** After TASK-001

### [TASK-003] Freeze terminal lifecycle contract

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Specify terminal ownership, restore, raw mode, signals, capabilities, and close outcomes.
* **Owned files/areas:** packages/sytui-host-node lifecycle contract tests
* **Changes:** Capture success, callback failure, timeout, partial restore, unknown mode, signal, and job-control behavior as tests and fixtures.
* **Tests:** Injected stdio and signal lifecycle tests.
* **Acceptance:** Lifecycle outcomes and error visibility are asserted without a real terminal.
* **Depends on:** TASK-001
* **Conflict risk:** High
* **Merge order:** After TASK-001

### [TASK-004] Freeze frame, Unicode, and ANSI goldens

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Record visual and cell behavior that Rust must reproduce.
* **Owned files/areas:** packages/sytui-testing goldens; examples fixture inputs
* **Changes:** Capture cells, graphemes, widths, wrapping, clipping, scroll, cursor, color, monochrome, and ANSI output fixtures.
* **Tests:** Headless golden tests for representative dimensions and Unicode cases.
* **Acceptance:** Goldens cover nested surfaces, ZWJ, narrow layouts, and incremental frames.
* **Depends on:** TASK-001
* **Conflict risk:** High
* **Merge order:** After TASK-001

### [TASK-005] Freeze interaction and event contract

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Specify semantic keyboard, pointer, focus, modal, capture, resize, and cancellation behavior.
* **Owned files/areas:** packages/sytui-testing event fixtures; controller contract tests
* **Changes:** Define ordered input batches, active scope rules, pointer capture, directional focus, scroll keys, and callback cancellation.
* **Tests:** Deterministic injected input and focus tests.
* **Acceptance:** Every event class has ordering, ownership, cancellation, and malformed-input expectations.
* **Depends on:** TASK-001
* **Conflict risk:** High
* **Merge order:** After TASK-001

### [TASK-006] Freeze extension, error, and security contract

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Specify safe errors, extension disposal, rate limits, manifests, digests, and notices.
* **Owned files/areas:** packages/sytui-extension-sdk; packages/sytui-extension-host contract fixtures
* **Changes:** Document typed policy boundaries, failure classes, cleanup precedence, digest decisions, and visible error redaction.
* **Tests:** Policy, disposal, error, rate, and manifest tests with fake clocks.
* **Acceptance:** Extension and lifecycle contracts fail closed and expose no arbitrary cause text.
* **Depends on:** TASK-001
* **Conflict risk:** High
* **Merge order:** After TASK-001

### [TASK-007] Freeze package, spec, and revision contract

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** Medium
* **Goal:** Make package metadata, spec revisions, lockfile rules, and exports explicit.
* **Owned files/areas:** packages/*/package.json; spec/manifest.json; package-lock.json contract tests
* **Changes:** Record major.minor revision semantics, exact internal pins, package export maps, notices, and generated artifact checks.
* **Tests:** Manifest, pack, export, and lockfile consistency tests.
* **Acceptance:** A clean install can verify every package without accidental root hoisting.
* **Depends on:** TASK-001
* **Conflict risk:** Medium
* **Merge order:** After TASK-001

### [TASK-008] Retain the single approved benchmark harness

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** Medium
* **Goal:** Make the existing six-workload harness the only migration performance baseline.
* **Owned files/areas:** benchmarks/run.ts; packages/sytui-testing benchmark entry
* **Changes:** Normalize injected clock, dimensions, input, Unicode, list, and memory workloads and record baseline output.
* **Tests:** Run each workload deterministically twice with stable labels.
* **Acceptance:** One reusable harness reports all six workloads and no new wrapper files exist.
* **Depends on:** TASK-002, TASK-003, TASK-004, TASK-005, TASK-006, TASK-007
* **Conflict risk:** Low
* **Merge order:** After TASK-002 through TASK-007

### Sprint 2: Rust workspace and thin N-API loader

Tasks in this sprint: TASK-009, TASK-010, TASK-011, TASK-012, TASK-013, TASK-014, TASK-015, TASK-016. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-009] Create the Rust workspace boundary

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Create the future crate graph without implementing engine behavior.
* **Owned files/areas:** Cargo workspace manifest; crates/sytui-protocol; crates/sytui-engine; crates/sytui-terminal; crates/sytui-napi
* **Changes:** Add minimal manifests, edition/toolchain policy, feature names, license metadata, and dependency direction only.
* **Tests:** Cargo metadata, formatting, lint, and empty crate tests.
* **Acceptance:** Workspace resolves with no TypeScript or framework dependency in engine crates.
* **Depends on:** TASK-002, TASK-003, TASK-007
* **Conflict risk:** High
* **Merge order:** After TASK-002, TASK-003, TASK-007

### [TASK-010] Define the engine crate API shell

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Establish a framework-neutral Rust engine entry surface.
* **Owned files/areas:** crates/sytui-engine/src/lib.rs; engine module layout
* **Changes:** Add opaque engine state and typed error/result shells without Node, Bun, JSX, or terminal imports.
* **Tests:** Rust unit test for construction, error classification, and feature isolation.
* **Acceptance:** Engine crate compiles standalone and exposes no binding-specific symbols.
* **Depends on:** TASK-009
* **Conflict risk:** Medium
* **Merge order:** After TASK-009

### [TASK-011] Define the terminal crate API shell

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** High
* **Goal:** Establish terminal lifecycle and byte-stream ownership without rendering logic.
* **Owned files/areas:** crates/sytui-terminal/src/lib.rs; terminal module layout
* **Changes:** Add typed terminal session, capabilities, byte input, resize, and restore shells with injected IO traits.
* **Tests:** Rust unit tests using fake IO and capability fixtures.
* **Acceptance:** Terminal crate compiles without Node or engine implementation dependencies.
* **Depends on:** TASK-009
* **Conflict risk:** Medium
* **Merge order:** After TASK-009

### [TASK-012] Build the thin N-API binding loader

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Expose a minimal native handle and batch entry points through Node-API.
* **Owned files/areas:** crates/sytui-napi; packages/native
* **Changes:** Add binding module shape, opaque handles, load errors, and typed TS declarations; do not expose protocol bytes publicly.
* **Tests:** Binding construction, disposal, unsupported-platform, and malformed-call tests.
* **Acceptance:** Node can load and dispose a no-op native handle through one thin boundary.
* **Depends on:** TASK-009, TASK-010, TASK-011
* **Conflict risk:** High
* **Merge order:** After TASK-009 through TASK-011

### [TASK-013] Define Node and Bun native loading policy

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Make runtime loading deterministic and actionable across Node and Bun.
* **Owned files/areas:** packages/native loader and package exports
* **Changes:** Implement runtime detection, artifact lookup, supported ABI checks, and actionable failure messages without install scripts.
* **Tests:** Node and Bun loader unit tests with fake platform and runtime metadata.
* **Acceptance:** Loader selects one artifact path and never falls back to an undeclared engine.
* **Depends on:** TASK-012
* **Conflict risk:** High
* **Merge order:** After TASK-012

### [TASK-014] Define native features and ABI policy

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Pin the supported Node-API ABI and optional terminal capabilities.
* **Owned files/areas:** crates/sytui-napi Cargo features; packages/native metadata
* **Changes:** Add feature names, ABI metadata, and capability reporting without changing engine ownership.
* **Tests:** Feature matrix and ABI compatibility tests.
* **Acceptance:** Every enabled feature has a documented capability and no framework feature leaks into Rust engine crates.
* **Depends on:** TASK-012
* **Conflict risk:** Medium
* **Merge order:** After TASK-012

### [TASK-015] Add Rust quality gates to CI

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** Medium
* **Goal:** Run formatting, lint, unit tests, and metadata checks for the workspace.
* **Owned files/areas:** .github/workflows; root package scripts only where reusable
* **Changes:** Add one reusable Rust check command and a minimal CI lane; preserve existing TS checks.
* **Tests:** CI command dry run and clean-worktree check.
* **Acceptance:** Rust quality checks are invoked by CI, not task-specific scripts.
* **Depends on:** TASK-009
* **Conflict risk:** Low
* **Merge order:** After TASK-009

### [TASK-016] Verify workspace and loader smoke

* **Status:** Pending
* **Agent:** orchestrator
* **Difficulty:** High
* **Goal:** Integrate the empty workspace and thin loader before protocol work.
* **Owned files/areas:** integration branch; package lock and CI records
* **Changes:** Merge 009-015 in dependency order and record task status.
* **Tests:** Cargo check, npm check, Node loader smoke, and clean install.
* **Acceptance:** Workspace and loader are green with no protocol or rendering implementation yet.
* **Depends on:** TASK-010, TASK-011, TASK-012, TASK-013, TASK-014, TASK-015
* **Conflict risk:** Medium
* **Merge order:** After TASK-010 through TASK-015

### Sprint 3: Mutation and event protocols

Tasks in this sprint: TASK-017, TASK-018, TASK-019, TASK-020, TASK-021, TASK-022, TASK-023, TASK-024. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-017] Define mutation protocol schema

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Specify versioned structural, property, text, and deletion mutations.
* **Owned files/areas:** crates/sytui-protocol mutation schema; spec manifest
* **Changes:** Add discriminated mutation records, node references, generations, transaction IDs, and revision rules.
* **Tests:** Schema serialization and invalid-record tests.
* **Acceptance:** Schema is framework-neutral, versioned, and rejects partial records.
* **Depends on:** TASK-009, TASK-016
* **Conflict risk:** High
* **Merge order:** After TASK-016

### [TASK-018] Define semantic event protocol schema

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Specify keyboard, pointer, resize, capability, lifecycle, and diagnostic events.
* **Owned files/areas:** crates/sytui-protocol event schema; spec manifest
* **Changes:** Add typed event records, source metadata, sequence IDs, timestamps from injected clocks, and cancellation hints.
* **Tests:** Schema round-trip and invalid-event tests.
* **Acceptance:** Events contain no callback or framework object and preserve ordering metadata.
* **Depends on:** TASK-009, TASK-016
* **Conflict risk:** High
* **Merge order:** After TASK-016

### [TASK-019] Implement private batch encoding

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Encode mutation and event batches efficiently behind a private versioned boundary.
* **Owned files/areas:** crates/sytui-protocol encoding; TS codec adapter
* **Changes:** Implement binary or compact typed encoding, bounds checks, and copy ownership; keep bytes private to the binding.
* **Tests:** Round-trip, truncation, size, and fuzz tests.
* **Acceptance:** A batch crosses once, rejects malformed input atomically, and has no per-cell API.
* **Depends on:** TASK-017, TASK-018
* **Conflict risk:** High
* **Merge order:** After TASK-017 and TASK-018

### [TASK-020] Build the TypeScript mutation batch builder

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Collect reconciliation changes into one typed commit batch.
* **Owned files/areas:** packages/core mutation builder; packages/sytui-jsx adapter
* **Changes:** Add structural, style, text, and property builders with deterministic ordering and deduplication.
* **Tests:** Mutation ordering, duplicate-property, and empty-batch tests.
* **Acceptance:** One frame produces one typed batch with no drawCell or drawText crossing.
* **Depends on:** TASK-017, TASK-019
* **Conflict risk:** High
* **Merge order:** After TASK-017 and TASK-019

### [TASK-021] Build the TypeScript semantic event decoder

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Decode native event batches into safe TypeScript records.
* **Owned files/areas:** packages/native event decoder; packages/core event types
* **Changes:** Decode, validate, sequence, and reject unsupported revisions without invoking callbacks.
* **Tests:** Malformed, reordered, duplicate, and unknown-event tests.
* **Acceptance:** Decoder returns typed records and never executes user code.
* **Depends on:** TASK-018, TASK-019
* **Conflict risk:** High
* **Merge order:** After TASK-018 and TASK-019

### [TASK-022] Define commit atomicity and acknowledgements

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Make mutation commit, rejection, and acknowledgement semantics explicit.
* **Owned files/areas:** protocol acknowledgements; packages/core commit result types
* **Changes:** Add transaction IDs, accepted revisions, structured rejection diagnostics, and retry policy.
* **Tests:** Atomic apply/reject tests and retry tests.
* **Acceptance:** A rejected batch leaves the previous committed tree and frame unchanged.
* **Depends on:** TASK-019, TASK-020, TASK-021
* **Conflict risk:** High
* **Merge order:** After TASK-019 through TASK-021

### [TASK-023] Add protocol property and fuzz coverage

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Exercise batch codecs and schema invariants beyond hand-authored examples.
* **Owned files/areas:** crates/sytui-protocol tests; packages/sytui-testing protocol fixtures
* **Changes:** Add bounded generators for nodes, styles, text, events, truncation, and unknown revisions.
* **Tests:** Property, fuzz-seed replay, and deterministic corpus tests.
* **Acceptance:** All seeded failures reproduce without network, wall clock, or random global state.
* **Depends on:** TASK-019, TASK-021, TASK-022
* **Conflict risk:** Medium
* **Merge order:** After TASK-019 through TASK-022

### [TASK-024] Gate protocol revisions and artifacts

* **Status:** Pending
* **Agent:** reviewer
* **Difficulty:** High
* **Goal:** Prevent accidental wire or spec drift during later sprints.
* **Owned files/areas:** spec/manifest.json; generated protocol artifacts; CI check
* **Changes:** Add revision/hash gate and migration error messages; do not expose binary format as public API.
* **Tests:** Fresh-generation, stale-generation, incompatible-major, and compatible-minor tests.
* **Acceptance:** CI fails closed on stale or incompatible artifacts with a remedy.
* **Depends on:** TASK-022, TASK-023
* **Conflict risk:** High
* **Merge order:** After TASK-022 and TASK-023

### Sprint 4: Retained node tree and identity

Tasks in this sprint: TASK-025, TASK-026, TASK-027, TASK-028, TASK-029, TASK-030, TASK-031. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-025] Implement node IDs and generations

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Create stable node identity and stale-handle rejection in Rust.
* **Owned files/areas:** crates/sytui-engine tree identity modules
* **Changes:** Add IDs, generations, allocation, release, and lookup primitives.
* **Tests:** Identity reuse, stale reference, and generation overflow tests.
* **Acceptance:** No stale handle can mutate a newer node.
* **Depends on:** TASK-010, TASK-017
* **Conflict risk:** High
* **Merge order:** After TASK-010 and TASK-017

### [TASK-026] Implement retained tree storage

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Store parent, child, sibling, property, and text relationships efficiently.
* **Owned files/areas:** crates/sytui-engine retained tree storage
* **Changes:** Add ownership, traversal, ordering, and removal operations without layout or rendering code.
* **Tests:** Tree insertion, reorder, deletion, and leak tests.
* **Acceptance:** Tree operations are deterministic and mutation-safe for supported batch shapes.
* **Depends on:** TASK-025, TASK-022
* **Conflict risk:** High
* **Merge order:** After TASK-025 and TASK-022

### [TASK-027] Apply structural and property mutations

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Apply protocol batches atomically to the retained tree.
* **Owned files/areas:** crates/sytui-engine mutation application
* **Changes:** Implement create, update, append, move, text, style, and delete operations using generations.
* **Tests:** Atomic batch, invalid parent, duplicate ID, and rollback tests.
* **Acceptance:** Every accepted mutation updates one revision; every rejected mutation leaves state unchanged.
* **Depends on:** TASK-026, TASK-022
* **Conflict risk:** High
* **Merge order:** After TASK-026 and TASK-022

### [TASK-028] Define key and reparent identity semantics

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Preserve identity across keyed reorder and explicit reparent operations.
* **Owned files/areas:** crates/sytui-engine identity policy; testing fixtures
* **Changes:** Implement documented key matching, generation changes, and focus-preserving identity rules.
* **Tests:** Key reorder, duplicate key, reparent, and unkeyed replacement tests.
* **Acceptance:** Identity behavior is explicit and matches TASK-002 fixtures.
* **Depends on:** TASK-027, TASK-002
* **Conflict risk:** Medium
* **Merge order:** After TASK-027 and TASK-002

### [TASK-029] Add dirty revisions and invalidation flags

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Track structural, layout, text, paint, and input dirtiness without scanning the whole tree.
* **Owned files/areas:** crates/sytui-engine revision and dirty state
* **Changes:** Add revision propagation, bounded dirty sets, and clear-on-commit semantics.
* **Tests:** Dirty propagation, clear, partial update, and large-tree tests.
* **Acceptance:** Dirty state identifies the minimum affected work for a frame.
* **Depends on:** TASK-027, TASK-028
* **Conflict risk:** High
* **Merge order:** After TASK-027 and TASK-028

### [TASK-030] Implement retained hit-test index

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Resolve hit targets using geometry, clipping, paint order, modal scope, and capture identity.
* **Owned files/areas:** crates/sytui-engine hit testing
* **Changes:** Add index rebuild/incremental update hooks and generation-aware pointer capture records.
* **Tests:** Overlap, clipping, modal, orphan, disabled, capture, and resize tests.
* **Acceptance:** One canonical hit-test result is shared by all input paths.
* **Depends on:** TASK-028, TASK-029
* **Conflict risk:** High
* **Merge order:** After TASK-028 and TASK-029

### [TASK-031] Run retained-tree conformance gate

* **Status:** Pending
* **Agent:** reviewer
* **Difficulty:** High
* **Goal:** Verify tree, identity, invalidation, and hit-test behavior before layout work.
* **Owned files/areas:** packages/sytui-testing headless retained-tree fixtures
* **Changes:** Connect TS mutation batches to the headless Rust tree and compare expected revisions.
* **Tests:** Protocol-to-tree integration and golden identity tests.
* **Acceptance:** Tree conformance passes for all baseline structural fixtures.
* **Depends on:** TASK-023, TASK-027, TASK-028, TASK-029, TASK-030
* **Conflict risk:** High
* **Merge order:** After TASK-023 and TASK-027 through TASK-030

### Sprint 5: Layout engine

Tasks in this sprint: TASK-032, TASK-033, TASK-034, TASK-035, TASK-036, TASK-037, TASK-038. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-032] Define layout input and style measurement model

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Translate retained properties into framework-neutral layout inputs.
* **Owned files/areas:** crates/sytui-engine layout input modules
* **Changes:** Add typed dimensions, constraints, padding, borders, flex/grid primitives, and measurement requests.
* **Tests:** Input normalization, invalid dimension, and deterministic serialization tests.
* **Acceptance:** Layout accepts only validated inputs and does not render or parse terminal bytes.
* **Depends on:** TASK-027, TASK-031
* **Conflict risk:** Medium
* **Merge order:** After TASK-027 and TASK-031

### [TASK-033] Implement layout constraints and solver

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Solve node geometry from constraints without terminal or widget policy.
* **Owned files/areas:** crates/sytui-engine layout solver
* **Changes:** Implement deterministic constraint resolution, intrinsic hooks, fractional allocation, and overflow rules.
* **Tests:** Constraint, rounding, overflow, and degenerate-tree tests.
* **Acceptance:** Solver returns stable geometry for all baseline layout fixtures.
* **Depends on:** TASK-032
* **Conflict risk:** High
* **Merge order:** After TASK-032

### [TASK-034] Bound intrinsic measurement work

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Prevent repeated intrinsic layout and expensive arithmetic from dominating frames.
* **Owned files/areas:** crates/sytui-engine layout measurement cache
* **Changes:** Add revision-keyed measurement cache, bounded invalidation, and explicit fallback behavior.
* **Tests:** Cache hit/miss, invalidation, large-tree, and arithmetic edge tests.
* **Acceptance:** Repeated unchanged layout does not revisit unchanged intrinsic nodes.
* **Depends on:** TASK-033, TASK-029
* **Conflict risk:** High
* **Merge order:** After TASK-033 and TASK-029

### [TASK-035] Implement clipping and scrolling geometry

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Produce bounds-safe clip, viewport, content, and scroll rectangles.
* **Owned files/areas:** crates/sytui-engine clipping and scroll modules
* **Changes:** Add nested clip intersection, scroll offsets, overscroll policy, and visible-range geometry.
* **Tests:** Nested clip, negative offset, narrow viewport, and scroll range tests.
* **Acceptance:** Geometry is safe for narrow dimensions and agrees with hit-test inputs.
* **Depends on:** TASK-033, TASK-030
* **Conflict risk:** High
* **Merge order:** After TASK-033 and TASK-030

### [TASK-036] Define focus geometry and directional candidates

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Expose deterministic focus candidates from layout geometry.
* **Owned files/areas:** crates/sytui-engine focus geometry output
* **Changes:** Add candidate rectangles, scope metadata, directional distance data, and disabled filtering.
* **Tests:** Directional tie, modal scope, disabled, and empty-candidate tests.
* **Acceptance:** Focus candidates do not fall back to unstable source order when geometry exists.
* **Depends on:** TASK-033, TASK-035
* **Conflict risk:** Medium
* **Merge order:** After TASK-033 and TASK-035

### [TASK-037] Add layout invalidation and partial solve

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Recompute only affected layout regions while preserving geometry revisions.
* **Owned files/areas:** crates/sytui-engine layout invalidation
* **Changes:** Connect dirty flags to layout scopes and preserve unaffected geometry.
* **Tests:** Partial invalidation, ancestor, sibling, and viewport change tests.
* **Acceptance:** Unchanged subtrees retain geometry and changed ancestors recompute safely.
* **Depends on:** TASK-034, TASK-035, TASK-036
* **Conflict risk:** High
* **Merge order:** After TASK-034 through TASK-036

### [TASK-038] Run layout conformance gate

* **Status:** Pending
* **Agent:** reviewer
* **Difficulty:** High
* **Goal:** Verify geometry, clips, scroll, and focus outputs against baseline fixtures.
* **Owned files/areas:** packages/sytui-testing layout fixtures
* **Changes:** Connect layout outputs to headless test assertions without rendering or terminal IO.
* **Tests:** Golden geometry and narrow terminal tests.
* **Acceptance:** All baseline layout fixtures pass with deterministic revisions.
* **Depends on:** TASK-037, TASK-004, TASK-005
* **Conflict risk:** Medium
* **Merge order:** After TASK-004, TASK-005, and TASK-037

### Sprint 6: Unicode and text engine

Tasks in this sprint: TASK-039, TASK-040, TASK-041, TASK-042, TASK-043, TASK-044, TASK-045. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-039] Implement grapheme segmentation

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** High
* **Goal:** Provide one Unicode segmentation policy for the engine.
* **Owned files/areas:** crates/sytui-engine text segmentation
* **Changes:** Add grapheme cluster iteration, control handling, and invalid UTF-8 policy at the TS boundary.
* **Tests:** Grapheme, combining mark, control, and malformed input tests.
* **Acceptance:** Segmentation is deterministic and never splits a required cluster.
* **Depends on:** TASK-010, TASK-024
* **Conflict risk:** Medium
* **Merge order:** After TASK-010 and TASK-024

### [TASK-040] Implement display-width measurement

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Measure grapheme and glyph display width consistently.
* **Owned files/areas:** crates/sytui-engine text width
* **Changes:** Add width policy, ZWJ/emoji fixtures, ambiguous-width configuration, and zero-width handling.
* **Tests:** Unicode width and cell geometry tests across fixture policies.
* **Acceptance:** Every text path uses the same width result and does not corrupt cells.
* **Depends on:** TASK-039
* **Conflict risk:** High
* **Merge order:** After TASK-039

### [TASK-041] Implement wrapping and truncation

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Wrap and truncate text to cell bounds without splitting graphemes.
* **Owned files/areas:** crates/sytui-engine text layout
* **Changes:** Add hard/soft wrap, ellipsis, clipping, and long-line policy.
* **Tests:** Wrap, truncate, empty, narrow, and ZWJ tests.
* **Acceptance:** Text output fits declared cell bounds for all baseline cases.
* **Depends on:** TASK-040, TASK-035
* **Conflict risk:** High
* **Merge order:** After TASK-040 and TASK-035

### [TASK-042] Represent text runs and cell spans

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Carry measured text through layout and paint without re-segmentation.
* **Owned files/areas:** crates/sytui-engine text runs; protocol text references
* **Changes:** Add immutable measured runs, spans, style references, and cell occupancy metadata.
* **Tests:** Span merge, style boundary, wide glyph, and clipped-run tests.
* **Acceptance:** Renderer receives measured spans and never rescans source strings per cell.
* **Depends on:** TASK-040, TASK-041, TASK-017
* **Conflict risk:** High
* **Merge order:** After TASK-040, TASK-041, and TASK-017

### [TASK-043] Add bounded Unicode caches

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Bound memory and invalidation for segmentation and width caches.
* **Owned files/areas:** crates/sytui-engine text caches
* **Changes:** Add revision-independent keying, limits, eviction, and diagnostics.
* **Tests:** Budget, eviction, repeated text, and long-session memory tests.
* **Acceptance:** Cache memory stays within declared limits and invalidates only relevant policy changes.
* **Depends on:** TASK-039, TASK-040, TASK-029
* **Conflict risk:** Medium
* **Merge order:** After TASK-039, TASK-040, and TASK-029

### [TASK-044] Preserve bounded streaming text storage

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Keep stream-backed text bounded while exposing visible ranges.
* **Owned files/areas:** packages/core stream bridge; crates/sytui-engine stream text inputs
* **Changes:** Define append, trim, visible-window, and invalidation messages without enumerating the full source.
* **Tests:** Bounded append, trim, visible-range, and large-stream tests.
* **Acceptance:** Visible updates do not enumerate or retain the entire stream.
* **Depends on:** TASK-020, TASK-041
* **Conflict risk:** High
* **Merge order:** After TASK-020 and TASK-041

### [TASK-045] Run Unicode and text conformance gate

* **Status:** Pending
* **Agent:** reviewer
* **Difficulty:** High
* **Goal:** Verify segmentation, width, wrapping, spans, clipping, and memory behavior.
* **Owned files/areas:** packages/sytui-testing Unicode fixtures; examples Unicode goldens
* **Changes:** Compare Rust cell output with baseline fixtures and record the approved policy.
* **Tests:** Unicode golden, ZWJ, combining, wide-cell, wrap, and memory tests.
* **Acceptance:** All baseline Unicode fixtures pass with no cell overlap or invalid continuation cells.
* **Depends on:** TASK-041, TASK-042, TASK-043, TASK-044, TASK-004
* **Conflict risk:** High
* **Merge order:** After TASK-004 and TASK-041 through TASK-044

### Sprint 7: Cell buffer, compositor, diffing, and ANSI

Tasks in this sprint: TASK-046, TASK-047, TASK-048, TASK-049, TASK-050, TASK-051, TASK-052, TASK-053. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-046] Implement cell and screen buffers

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Store styled cells, continuation cells, cursor state, and frame revisions.
* **Owned files/areas:** crates/sytui-engine cell and screen buffers
* **Changes:** Add cell representation, double-width invariants, reusable front/back buffers, and dirty ranges.
* **Tests:** Cell invariant, resize, wide glyph, clear, and buffer reuse tests.
* **Acceptance:** Buffers represent every baseline frame without per-cell FFI calls.
* **Depends on:** TASK-042, TASK-037
* **Conflict risk:** High
* **Merge order:** After TASK-042 and TASK-037

### [TASK-047] Implement retained compositor and paint order

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Compose styled runs and surfaces in canonical paint order.
* **Owned files/areas:** crates/sytui-engine compositor
* **Changes:** Apply clipping, scroll, nested surfaces, transparency policy, and hit-test paint order.
* **Tests:** Layer, overlap, clip, modal, and transparent-cell tests.
* **Acceptance:** Visual composition and hit testing use the same retained order.
* **Depends on:** TASK-046, TASK-035, TASK-030
* **Conflict risk:** High
* **Merge order:** After TASK-046, TASK-035, and TASK-030

### [TASK-048] Implement frame diffing

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Compute minimal changed cell ranges between committed buffers.
* **Owned files/areas:** crates/sytui-engine diff
* **Changes:** Add row/run diff, cursor changes, clear behavior, and capability-independent diff records.
* **Tests:** No-op, full, sparse, wide-cell, cursor, and resize diff tests.
* **Acceptance:** Diff output is deterministic and contains no duplicate scans or unnecessary copies.
* **Depends on:** TASK-046
* **Conflict risk:** High
* **Merge order:** After TASK-046

### [TASK-049] Implement ANSI and cursor encoding

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Encode diff records and cursor state into capability-aware ANSI output.
* **Owned files/areas:** crates/sytui-engine ANSI encoder
* **Changes:** Add style transitions, resets, cursor movement, clear operations, and no-color policy.
* **Tests:** ANSI golden, malformed style, monochrome, and cursor tests.
* **Acceptance:** Encoder consumes diff records once and emits stable bytes for every capability fixture.
* **Depends on:** TASK-048, TASK-040
* **Conflict risk:** High
* **Merge order:** After TASK-048 and TASK-040

### [TASK-050] Assemble committed frames

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Build a complete frame from retained layout, text, and composition revisions.
* **Owned files/areas:** crates/sytui-engine frame assembly
* **Changes:** Connect dirty scopes to buffer updates and expose immutable frame metadata to the terminal writer.
* **Tests:** Initial, incremental, clipped, scrolled, and no-op frame tests.
* **Acceptance:** Unchanged regions are reused and frame assembly never materializes redundant whole-scene data.
* **Depends on:** TASK-047, TASK-048, TASK-049
* **Conflict risk:** High
* **Merge order:** After TASK-047 through TASK-049

### [TASK-051] Bound render cache reuse

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Make render cache admission and reuse revision-keyed and bounded.
* **Owned files/areas:** crates/sytui-engine render caches
* **Changes:** Add keyed entries, budget accounting, eviction, invalidation, and diagnostics.
* **Tests:** Hit/miss, >1024-node, invalidation, and long-session memory tests.
* **Acceptance:** Cache admission does not perform an avoidable O(N) scan and stays within budget.
* **Depends on:** TASK-050, TASK-029, TASK-043
* **Conflict risk:** High
* **Merge order:** After TASK-050, TASK-029, and TASK-043

### [TASK-052] Integrate the headless Rust render engine

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Connect retained tree, layout, text, buffers, compositor, diff, and encoder without terminal IO.
* **Owned files/areas:** crates/sytui-engine integration; packages/sytui-testing headless driver
* **Changes:** Implement one headless commit/render API that accepts a mutation batch and returns frame records.
* **Tests:** End-to-end headless golden, malformed batch, no-op, and incremental update tests.
* **Acceptance:** Headless Rust engine reproduces all baseline frame and ANSI fixtures.
* **Depends on:** TASK-031, TASK-038, TASK-045, TASK-050, TASK-051
* **Conflict risk:** High
* **Merge order:** After TASK-031, TASK-038, TASK-045, TASK-050, TASK-051

### [TASK-053] Run first approved render benchmark checkpoint

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Compare the headless engine with the frozen TypeScript hot-path baseline.
* **Owned files/areas:** benchmarks/run.ts; benchmark result fixtures
* **Changes:** Run the six workloads and record latency, allocations or memory, and correctness hashes at the first replacement boundary.
* **Tests:** Deterministic benchmark run plus conformance gate.
* **Acceptance:** Checkpoint is reproducible, includes correctness hashes, and creates no new harness.
* **Depends on:** TASK-008, TASK-052
* **Conflict risk:** Medium
* **Merge order:** After TASK-008 and TASK-052

### Sprint 8: Terminal lifecycle, input, mouse, resize, and capabilities

Tasks in this sprint: TASK-054, TASK-055, TASK-056, TASK-057, TASK-058, TASK-059, TASK-060, TASK-061, TASK-062, TASK-063. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-054] Implement terminal lifecycle and raw mode

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Own terminal initialization, raw mode, alternate screen, and restore state in Rust.
* **Owned files/areas:** crates/sytui-terminal lifecycle modules
* **Changes:** Add injected stream handles, mode leases, alternate-screen policy, and idempotent close state.
* **Tests:** Fake terminal lifecycle, repeated close, and initialization failure tests.
* **Acceptance:** Every lifecycle path has explicit state and restore intent.
* **Depends on:** TASK-011
* **Conflict risk:** High
* **Merge order:** After TASK-011

### [TASK-055] Implement restoration and failure boundaries

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Make teardown truthful, fail-safe, and diagnostically useful.
* **Owned files/areas:** crates/sytui-terminal restore modules; packages/native error mapping
* **Changes:** Handle callback failure, timeout, unknown prior modes, synchronized-output recovery, dispose, and safe public errors.
* **Tests:** Injected failure, timeout, partial restore, signal, and redaction tests.
* **Acceptance:** Cleanup cannot be skipped or falsely reported complete, and public errors reveal no arbitrary causes.
* **Depends on:** TASK-054
* **Conflict risk:** High
* **Merge order:** After TASK-054

### [TASK-056] Implement terminal capability detection

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Detect color, cursor, synchronized output, mouse, size, and platform capabilities.
* **Owned files/areas:** crates/sytui-terminal capability modules
* **Changes:** Add environment and device-query adapters with explicit injected fixtures.
* **Tests:** Capability matrix and unavailable-feature tests.
* **Acceptance:** Capabilities are typed, deterministic, and never inferred from framework identity.
* **Depends on:** TASK-011, TASK-054
* **Conflict risk:** Medium
* **Merge order:** After TASK-011 and TASK-054

### [TASK-057] Implement terminal byte parser

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Parse keyboard bytes and escape sequences into raw input records.
* **Owned files/areas:** crates/sytui-terminal input parser
* **Changes:** Add incremental buffering, incomplete sequence handling, malformed input recovery, and sequence limits.
* **Tests:** Byte corpus, split-buffer, malformed, arrow, paste, and timeout tests.
* **Acceptance:** Normal arrows and malformed sequences cannot terminate the session.
* **Depends on:** TASK-018, TASK-054
* **Conflict risk:** High
* **Merge order:** After TASK-018 and TASK-054

### [TASK-058] Implement mouse and resize decoding

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Decode mouse records and terminal resize notifications into typed raw records.
* **Owned files/areas:** crates/sytui-terminal mouse and resize modules
* **Changes:** Add protocol variants, coordinate bounds, button state, capture metadata, and resize coalescing.
* **Tests:** Mouse protocol, orphan release, out-of-bounds, and resize tests.
* **Acceptance:** Raw records preserve coordinates and never invent unsupported touch capability.
* **Depends on:** TASK-057, TASK-056
* **Conflict risk:** High
* **Merge order:** After TASK-057 and TASK-056

### [TASK-059] Assemble semantic terminal events

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Turn raw parser records into versioned semantic event batches without callback routing.
* **Owned files/areas:** crates/sytui-terminal semantic event adapter
* **Changes:** Normalize key, pointer, resize, capability, lifecycle, and diagnostic records with sequence ordering.
* **Tests:** Event ordering, coalescing, unsupported input, and malformed record tests.
* **Acceptance:** Semantic batches match TASK-018 and contain no TypeScript callback objects.
* **Depends on:** TASK-057, TASK-058, TASK-018
* **Conflict risk:** High
* **Merge order:** After TASK-057, TASK-058, and TASK-018

### [TASK-060] Implement terminal writer and flush boundary

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Write encoded frame bytes and cursor state through one controlled terminal boundary.
* **Owned files/areas:** crates/sytui-terminal writer; packages/native writer handle
* **Changes:** Add bounded writes, flush state, synchronized output recovery, and injected writer errors.
* **Tests:** Write ordering, partial write, flush, recovery, and no-op frame tests.
* **Acceptance:** No per-cell write crosses the binding and every write error is observable.
* **Depends on:** TASK-049, TASK-054, TASK-056
* **Conflict risk:** High
* **Merge order:** After TASK-049, TASK-054, and TASK-056

### [TASK-061] Implement signal and job-control ownership

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Define signal, suspend, resume, and terminal ownership transitions.
* **Owned files/areas:** crates/sytui-terminal signal modules
* **Changes:** Add signal hooks, suspend/resume state, restore-before-yield, and reinitialize-after-resume behavior.
* **Tests:** Injected signal and job-control transition tests.
* **Acceptance:** Signal paths preserve terminal restoration and do not race callback dispatch.
* **Depends on:** TASK-054, TASK-055
* **Conflict risk:** High
* **Merge order:** After TASK-054 and TASK-055

### [TASK-062] Run terminal integration fixtures

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Exercise lifecycle, capability, writer, signal, input, and resize boundaries together.
* **Owned files/areas:** packages/sytui-testing terminal driver; examples/sytui-pty-smoke fixtures
* **Changes:** Connect fake terminal sessions and supported PTY fixtures without changing public app behavior.
* **Tests:** Hermetic lifecycle integration plus guarded physical PTY smoke tests.
* **Acceptance:** Supported terminal fixtures pass and unsupported capabilities fail with explicit reasons.
* **Depends on:** TASK-055, TASK-056, TASK-058, TASK-059, TASK-060, TASK-061
* **Conflict risk:** High
* **Merge order:** After TASK-055 through TASK-061

### [TASK-063] Run input and lifecycle conformance gate

* **Status:** Pending
* **Agent:** critical_reviewer
* **Difficulty:** Expert
* **Goal:** Independently verify safety-critical terminal and parser behavior.
* **Owned files/areas:** terminal conformance reports; no production source outside named test fixtures
* **Changes:** Review and test arrow safety, pointer capture, modal scope inputs, cleanup precedence, and error redaction.
* **Tests:** Full terminal and parser corpus, fault injection, and zero-warning checks.
* **Acceptance:** No P0/P1 lifecycle or parser finding remains open in the conformance report.
* **Depends on:** TASK-057, TASK-058, TASK-059, TASK-060, TASK-061, TASK-062
* **Conflict risk:** High
* **Merge order:** After TASK-057 through TASK-062

### Sprint 9: TypeScript reconciliation and callback bridge

Tasks in this sprint: TASK-064, TASK-065, TASK-066, TASK-067, TASK-068, TASK-069, TASK-070, TASK-071. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-064] Create the TypeScript native engine handle

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Give the TS core one typed lifetime and commit handle for the native engine.
* **Owned files/areas:** packages/core native engine adapter; packages/native declarations
* **Changes:** Add create, commit, event poll, frame result, and dispose types without exposing binary protocol bytes.
* **Tests:** Handle lifecycle, revision, malformed result, and disposal tests.
* **Acceptance:** TypeScript can own one engine handle with explicit revision and error outcomes.
* **Depends on:** TASK-012, TASK-022, TASK-052, TASK-063
* **Conflict risk:** High
* **Merge order:** After TASK-012, TASK-022, TASK-052, TASK-063

### [TASK-065] Emit batched mutations from JSX reconciliation

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Replace per-cell and whole-scene projection work with typed mutation commits.
* **Owned files/areas:** packages/sytui-jsx scene and render; packages/core mutation adapter
* **Changes:** Use keyed drafts, retained style references, structural deltas, and one commit boundary.
* **Tests:** Initial, reorder, style-only, text-only, and deletion reconciliation tests.
* **Acceptance:** JSX changes produce bounded mutation batches and preserve public component semantics.
* **Depends on:** TASK-020, TASK-028, TASK-064
* **Conflict risk:** High
* **Merge order:** After TASK-020, TASK-028, and TASK-064

### [TASK-066] Retain TypeScript style and theme state

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Keep style compilation and theme context stable across incremental frames.
* **Owned files/areas:** packages/sytui-jsx style projection; packages/sytui-ui theme types
* **Changes:** Deduplicate style/theme contracts, assign stable style references, and expose inspectable theme state.
* **Tests:** Style cache, theme switch, monochrome, and context propagation tests.
* **Acceptance:** Unchanged styles are not recompiled and public theme types have one authority.
* **Depends on:** TASK-064, TASK-043, TASK-065
* **Conflict risk:** High
* **Merge order:** After TASK-064, TASK-043, and TASK-065

### [TASK-067] Implement TypeScript incremental reconciliation

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Apply native acknowledgements to the TS scene without duplicate admission or projection passes.
* **Owned files/areas:** packages/sytui-jsx render; packages/core reconciliation
* **Changes:** Add revision tracking, rejected-batch recovery, keyed lookup, and stale-result handling.
* **Tests:** Incremental update, rejection, retry, concurrent invalidation, and large-tree tests.
* **Acceptance:** TS and Rust revisions converge without whole-scene scans on unchanged frames.
* **Depends on:** TASK-022, TASK-029, TASK-065, TASK-066
* **Conflict risk:** High
* **Merge order:** After TASK-022, TASK-029, TASK-065, and TASK-066

### [TASK-068] Implement TS invalidation and source transactions

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Make repaint ownership, controller sources, stream invalidation, and local actions explicit.
* **Owned files/areas:** packages/core sources; packages/sytui-controllers invalidation
* **Changes:** Add transaction boundaries, coalescing, bounded stream windows, and source-to-mutation scheduling.
* **Tests:** Source burst, cancellation, stream trim, and no-op invalidation tests.
* **Acceptance:** One source burst yields one bounded commit and no full stream enumeration.
* **Depends on:** TASK-067, TASK-044
* **Conflict risk:** High
* **Merge order:** After TASK-067 and TASK-044

### [TASK-069] Implement semantic event callback bridge

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Deliver decoded event batches to TypeScript routing without Rust lock callbacks.
* **Owned files/areas:** packages/core event bridge; packages/native event polling
* **Changes:** Add polling or queued delivery, sequence checks, callback isolation, and typed dispatch records.
* **Tests:** Event ordering, callback throw, reentrancy, queue drain, and malformed event tests.
* **Acceptance:** No JavaScript callback executes under Rust lock and event order is preserved.
* **Depends on:** TASK-021, TASK-059, TASK-064
* **Conflict risk:** High
* **Merge order:** After TASK-021, TASK-059, and TASK-064

### [TASK-070] Implement cancellation and callback backpressure

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Prevent slow or cancelled callbacks from blocking terminal input and frame progress.
* **Owned files/areas:** packages/core callback scheduler; packages/sytui-host-node compatibility adapter
* **Changes:** Add cancellation tokens, bounded queues, deadline policy, drop/coalesce rules, and error isolation.
* **Tests:** Slow callback, cancellation race, queue overflow, and recovery tests.
* **Acceptance:** A slow callback cannot starve urgent input or falsely complete a frame.
* **Depends on:** TASK-069, TASK-068
* **Conflict risk:** High
* **Merge order:** After TASK-069 and TASK-068

### [TASK-071] Integrate the TypeScript scheduler

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Connect state updates, mutation commits, semantic events, callbacks, and native timing.
* **Owned files/areas:** packages/sytui facade scheduler and host adapter
* **Changes:** Add one scheduler policy with frame commit, event drain, animation tick, and shutdown phases.
* **Tests:** Input-to-visible-update, reentrant update, animation, shutdown, and cancellation tests.
* **Acceptance:** Scheduler has explicit ownership and completes a safe end-to-end TS/native loop.
* **Depends on:** TASK-067, TASK-068, TASK-069, TASK-070
* **Conflict risk:** High
* **Merge order:** After TASK-067 through TASK-070

### Sprint 10: Public component integration

Tasks in this sprint: TASK-072, TASK-073, TASK-074, TASK-075, TASK-076, TASK-077, TASK-078, TASK-079. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-072] Attach the public facade to the native engine

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Make `sytui` use the typed native engine while preserving public lifecycle APIs.
* **Owned files/areas:** packages/sytui facade; packages/native integration
* **Changes:** Replace host internals behind existing facade entry points; keep callback, command, and error types stable.
* **Tests:** Public start, update, dispose, error, and restart tests.
* **Acceptance:** Facade runs through one native handle with no public wire protocol exposure.
* **Depends on:** TASK-071, TASK-062
* **Conflict risk:** High
* **Merge order:** After TASK-071 and TASK-062

### [TASK-073] Integrate JSX runtime and public imports

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Keep JSX and starter imports working over batched reconciliation.
* **Owned files/areas:** packages/sytui-jsx; packages/sytui entry exports; public type fixtures
* **Changes:** Update runtime attachment and export wiring without changing documented JSX ownership.
* **Tests:** Public import, JSX runtime, starter, strict type, and pack tests.
* **Acceptance:** All baseline JSX/public import fixtures pass on the native-backed facade.
* **Depends on:** TASK-072, TASK-065
* **Conflict risk:** Medium
* **Merge order:** After TASK-072 and TASK-065

### [TASK-074] Integrate focus and controller routing

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Route semantic events through modal, focus, pointer capture, and controller ownership rules.
* **Owned files/areas:** packages/sytui-controllers; packages/sytui-ui/controllers; packages/sytui input routing
* **Changes:** Replace hard-coded switchboard paths with typed registrations and canonical hit-test results.
* **Tests:** Keyboard, pointer, modal, capture, directional focus, and cancellation tests.
* **Acceptance:** All event ownership decisions are deterministic and scope-aware.
* **Depends on:** TASK-072, TASK-073, TASK-030, TASK-069
* **Conflict risk:** High
* **Merge order:** After TASK-072, TASK-073, TASK-030, TASK-069

### [TASK-075] Integrate styles, themes, and responsive policy

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Expose coherent visual states and responsive behavior through the public API.
* **Owned files/areas:** packages/sytui-ui theme, styles, layout policy, state recipes
* **Changes:** Connect typed styles to native style references, semantic monochrome states, canvas defaults, and narrow-layout policy.
* **Tests:** Theme readability, no-color, focus, nested surface, narrow width, and golden tests.
* **Acceptance:** Public visual contracts pass in color, monochrome, and narrow fixtures.
* **Depends on:** TASK-066, TASK-073, TASK-035, TASK-047
* **Conflict risk:** High
* **Merge order:** After TASK-066, TASK-073, TASK-035, TASK-047

### [TASK-076] Integrate public layout primitives

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Expose the layout vocabulary needed for product composition.
* **Owned files/areas:** packages/sytui-ui/layout; packages/sytui-primitives; public type exports
* **Changes:** Map public layout props to native geometry while preserving headless composition seams.
* **Tests:** Layout type, geometry, empty, narrow, scroll, and composition tests.
* **Acceptance:** Documented layout capabilities are reachable without leaking Rust internals.
* **Depends on:** TASK-073, TASK-075, TASK-038
* **Conflict risk:** Medium
* **Merge order:** After TASK-073, TASK-075, TASK-038

### [TASK-077] Integrate collection, editor, and rich widgets

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Preserve high-level widget behavior while consuming native geometry and text spans.
* **Owned files/areas:** packages/sytui-ui collection, editor, markdown, media, tabs, list, grid
* **Changes:** Add headless seams, richer cells, bounded query paths, editor feedback, drag behavior, and paint opt-outs.
* **Tests:** Widget focus, DataGrid query, editor, markdown extension, media error, and golden tests.
* **Acceptance:** Representative widgets meet the typed component contract without owning terminal geometry privately.
* **Depends on:** TASK-074, TASK-075, TASK-076, TASK-041
* **Conflict risk:** High
* **Merge order:** After TASK-074 through TASK-076 and TASK-041

### [TASK-078] Preserve streams and isolate framework adapters

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Keep stream/controller behavior and React, Vue, and Solid source without making adapters engine authorities.
* **Owned files/areas:** packages/sytui-controllers; packages/sytui-react; packages/sytui-vue; packages/sytui-solid; adapter docs
* **Changes:** Update minimal bridge types, keep adapter imports/builds, and explicitly defer lifecycle-specific parity.
* **Tests:** Import, type, pack, stream, and adapter contract tests; no full adapter rewrite.
* **Acceptance:** Adapters remain isolated and green enough not to block engine removal; stream paths stay bounded.
* **Depends on:** TASK-068, TASK-073, TASK-077
* **Conflict risk:** Medium
* **Merge order:** After TASK-068, TASK-073, TASK-077

### [TASK-079] Lock public exports and deprecation contracts

* **Status:** Pending
* **Agent:** reviewer
* **Difficulty:** High
* **Goal:** Review the public API surface before packaging native artifacts.
* **Owned files/areas:** packages/* exports, docs contract fixtures, spec metadata
* **Changes:** Remove accidental internals, preserve aliases only when documented, and record deprecation/removal behavior.
* **Tests:** API snapshot, strict type, package export, and docs contract tests.
* **Acceptance:** Every public export has an owner, revision, and removal path.
* **Depends on:** TASK-073, TASK-076, TASK-077, TASK-078
* **Conflict risk:** Medium
* **Merge order:** After TASK-073, TASK-076, TASK-077, TASK-078

### Sprint 11: Packaging, native binaries, and CI

Tasks in this sprint: TASK-080, TASK-081, TASK-082, TASK-083, TASK-084, TASK-085, TASK-086, TASK-087. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-080] Move protocol and package revision metadata

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Align spec revisions, generated artifacts, package pins, and native protocol revisions.
* **Owned files/areas:** crates/sytui-protocol metadata; spec/manifest.json; package manifests
* **Changes:** Add major.minor revision checks, exact internal pins, generated hashes, and compatible-minor handling.
* **Tests:** Revision mismatch, artifact hash, lockfile, and pack tests.
* **Acceptance:** Release checks fail closed on incompatible or stale protocol metadata.
* **Depends on:** TASK-024, TASK-079
* **Conflict risk:** High
* **Merge order:** After TASK-024 and TASK-079

### [TASK-081] Define native artifact packaging

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Build and package one native binary per supported target without install-time scripts.
* **Owned files/areas:** crates/sytui-napi release profile; packages/native optional artifacts
* **Changes:** Add artifact naming, package exports, symbol stripping, checksums, and loader metadata.
* **Tests:** Local pack, artifact lookup, checksum, and unsupported-target tests.
* **Acceptance:** A packed package loads exactly one target artifact or reports an actionable error.
* **Depends on:** TASK-012, TASK-014, TASK-060, TASK-080
* **Conflict risk:** High
* **Merge order:** After TASK-012, TASK-014, TASK-060, TASK-080

### [TASK-082] Harden extension and manifest boundaries

* **Status:** Pending
* **Agent:** critical_reviewer
* **Difficulty:** Expert
* **Goal:** Review extension policy, rate limits, digests, disposal, and notices at the native boundary.
* **Owned files/areas:** packages/sytui-extension-sdk; packages/sytui-extension-host; package policy tests
* **Changes:** Keep all extension authority in TS and ensure native handles cannot bypass policy or cleanup.
* **Tests:** Policy, digest, rate, disposal, error, and adversarial manifest tests.
* **Acceptance:** No extension boundary erases policy types or executes untrusted code in Rust.
* **Depends on:** TASK-079, TASK-080
* **Conflict risk:** High
* **Merge order:** After TASK-079 and TASK-080

### [TASK-083] Finalize package exports and peer dependencies

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Make every workspace package self-contained and publishable with explicit dependencies.
* **Owned files/areas:** packages/*/package.json; root package scripts; package-lock.json
* **Changes:** Set exports, peer ranges, optional native packages, files lists, notices, and exact internal pins.
* **Tests:** Install, typecheck, import, pack, peer, and lockfile tests.
* **Acceptance:** Fresh install and packed imports work without accidental root hoisting.
* **Depends on:** TASK-079, TASK-080, TASK-081
* **Conflict risk:** High
* **Merge order:** After TASK-079 through TASK-081

### [TASK-084] Add cross-platform native CI matrix

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Build and test supported Node-API artifacts on each release target.
* **Owned files/areas:** .github/workflows; reusable CI commands
* **Changes:** Add macOS, Linux glibc/musl, and Windows architecture lanes with Rust and TS checks.
* **Tests:** CI configuration validation and per-target smoke commands.
* **Acceptance:** Every packaging target has build, load, and conformance coverage or an explicit capability guard.
* **Depends on:** TASK-081, TASK-083
* **Conflict risk:** High
* **Merge order:** After TASK-081 and TASK-083

### [TASK-085] Run Node and Bun load smoke

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** Medium
* **Goal:** Verify runtime loaders and packed public imports on supported runtimes.
* **Owned files/areas:** packages/native tests; examples/sytui-pty-smoke smoke commands
* **Changes:** Add one Node lane and one Bun lane where available; do not add an install script.
* **Tests:** Packed import, create/dispose, frame commit, and unsupported-artifact tests.
* **Acceptance:** Runtime loading is deterministic and errors identify the remedy.
* **Depends on:** TASK-081, TASK-083, TASK-084
* **Conflict risk:** Medium
* **Merge order:** After TASK-081, TASK-083, TASK-084

### [TASK-086] Finalize release provenance and notices

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** Medium
* **Goal:** Preserve attribution and make native release evidence auditable.
* **Owned files/areas:** LICENSE; THIRD-PARTY-NOTICES; release metadata and CI artifacts
* **Changes:** Add source and binary attribution checks, checksums, manifest records, and concise release notes.
* **Tests:** Attribution, checksum, artifact, and clean-release-tree tests.
* **Acceptance:** No inherited attribution is lost and release evidence is reproducible without audit bureaucracy.
* **Depends on:** TASK-080, TASK-081, TASK-083
* **Conflict risk:** Medium
* **Merge order:** After TASK-080, TASK-081, TASK-083

### [TASK-087] Run packaging integration gate

* **Status:** Pending
* **Agent:** orchestrator
* **Difficulty:** High
* **Goal:** Integrate native artifacts, package graph, CI, provenance, and runtime smoke.
* **Owned files/areas:** integration branch; package lock; CI records
* **Changes:** Merge packaging lanes in order and record all target outcomes.
* **Tests:** Fresh install, full check, pack, Node/Bun smoke, cross-platform CI, and attribution checks.
* **Acceptance:** All supported package and artifact checks are green before engine removal.
* **Depends on:** TASK-082, TASK-084, TASK-085, TASK-086
* **Conflict risk:** High
* **Merge order:** After TASK-082 and TASK-084 through TASK-086

### Sprint 12: Remove the old TypeScript engine

Tasks in this sprint: TASK-088, TASK-089, TASK-090, TASK-091, TASK-092, TASK-093, TASK-094. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-088] Audit Rust and TypeScript parity

* **Status:** Pending
* **Agent:** orchestrator
* **Difficulty:** Expert
* **Goal:** Prove every old engine responsibility has a Rust owner and a passing contract.
* **Owned files/areas:** parity matrix; package ownership map; no production behavior changes
* **Changes:** Compare TASK-002 through TASK-007 fixtures and every TypeScript engine responsibility with native coverage.
* **Tests:** Full conformance, API, lifecycle, event, frame, and package checks.
* **Acceptance:** Parity matrix has no unowned responsibility and all removal prerequisites are green.
* **Depends on:** TASK-053, TASK-063, TASK-071, TASK-079, TASK-087
* **Conflict risk:** High
* **Merge order:** After TASK-053, TASK-063, TASK-071, TASK-079, TASK-087

### [TASK-089] Remove superseded TypeScript host internals

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Delete old host scheduling, parser, writer, and terminal implementation after parity.
* **Owned files/areas:** packages/sytui-host-node old engine modules; compatibility exports only
* **Changes:** Remove duplicate host internals and route remaining public names to packages/native.
* **Tests:** Host import, lifecycle, parser, writer, and pack tests.
* **Acceptance:** No production path instantiates the old TypeScript host engine.
* **Depends on:** TASK-088
* **Conflict risk:** High
* **Merge order:** After TASK-088

### [TASK-090] Remove superseded TypeScript render engine

* **Status:** Pending
* **Agent:** builder_strong
* **Difficulty:** Expert
* **Goal:** Delete old retained layout, text, buffer, diff, and ANSI implementations after parity.
* **Owned files/areas:** packages/sytui-core old engine modules; packages/sytui-jsx old projection paths
* **Changes:** Remove duplicate production engine code while preserving public type facades and test fixtures.
* **Tests:** Headless/native conformance, API, golden, and package tests.
* **Acceptance:** There is one production renderer and it is the Rust engine.
* **Depends on:** TASK-088, TASK-089
* **Conflict risk:** High
* **Merge order:** After TASK-088 and TASK-089

### [TASK-091] Remove duplicate TypeScript terminal paths

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Delete remaining legacy terminal, input, and signal paths that Rust now owns.
* **Owned files/areas:** packages/sytui input and host compatibility paths
* **Changes:** Remove obsolete parser, lifecycle, and writer branches; retain only typed bridge and public routing.
* **Tests:** Arrow, pointer, resize, signal, restore, and hostile consumer tests.
* **Acceptance:** No duplicate terminal authority remains and DGF-001/DGF-005 fixtures pass.
* **Depends on:** TASK-089, TASK-090
* **Conflict risk:** High
* **Merge order:** After TASK-089 and TASK-090

### [TASK-092] Clean adapter and test dependencies

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** Medium
* **Goal:** Remove dependencies and fixtures made obsolete by engine deletion without breaking isolated adapters.
* **Owned files/areas:** package manifests; adapter tests; testing harness
* **Changes:** Prune unused engine imports, old benchmark helpers, and stale compatibility fixtures; keep adapter source isolated.
* **Tests:** Install, lint, typecheck, adapter import, and conformance tests.
* **Acceptance:** Lockfile and package graph contain no deleted engine dependency or hidden fallback.
* **Depends on:** TASK-090, TASK-091
* **Conflict risk:** Medium
* **Merge order:** After TASK-090 and TASK-091

### [TASK-093] Run pre-removal performance checkpoint

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Measure the native-backed product before final deletion is declared complete.
* **Owned files/areas:** benchmarks/run.ts; benchmark fixtures
* **Changes:** Run the six approved workloads, compare correctness hashes, and record latency and memory deltas.
* **Tests:** Deterministic benchmark run plus full correctness suite.
* **Acceptance:** Checkpoint is reproducible and shows no correctness regression before release cleanup.
* **Depends on:** TASK-087, TASK-090, TASK-091, TASK-008
* **Conflict risk:** Medium
* **Merge order:** After TASK-087, TASK-090, TASK-091, TASK-008

### [TASK-094] Independently review engine removal

* **Status:** Pending
* **Agent:** critical_reviewer
* **Difficulty:** Expert
* **Goal:** Verify no old engine, fallback, unsafe boundary, or missing ownership remains.
* **Owned files/areas:** repository tree; package graph; removal report
* **Changes:** Review deleted paths, native loading, public exports, lifecycle, security, and attribution.
* **Tests:** Zero-old-engine search, full checks, package graph, and release artifact audit.
* **Acceptance:** Removal review is PASS with no P0/P1 finding and all required cleanup is merged.
* **Depends on:** TASK-091, TASK-092, TASK-093
* **Conflict risk:** High
* **Merge order:** After TASK-091 through TASK-093

### Sprint 13: Documentation, examples, and final integration

Tasks in this sprint: TASK-095, TASK-096, TASK-097, TASK-098, TASK-099, TASK-100. Independent tasks may run concurrently when their `Depends on` fields are satisfied.

### [TASK-095] Update architecture and contributor documentation

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** Medium
* **Goal:** Document the final TS framework and Rust engine boundaries for contributors.
* **Owned files/areas:** README.md; CONTRIBUTING.md; package docs; architecture docs
* **Changes:** Describe mutation/event batches, ownership, worktree/task rules, native loading, troubleshooting, and supported runtimes.
* **Tests:** Docs link, code example, and command smoke tests.
* **Acceptance:** A new contributor can locate the owner and validation command for every public subsystem.
* **Depends on:** TASK-094
* **Conflict risk:** Low
* **Merge order:** After TASK-094

### [TASK-096] Migrate retained examples and smoke fixtures

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** High
* **Goal:** Keep showcase, agent console, and PTY smoke as useful native-backed behavior fixtures.
* **Owned files/areas:** examples/sytui-showcase; examples/sytui-agent-console; examples/sytui-pty-smoke
* **Changes:** Update only integration wiring and fixtures; preserve representative input, narrow, Unicode, and error cases.
* **Tests:** Example build, unit tests, public import, and guarded PTY smoke.
* **Acceptance:** All retained examples exercise the native engine and remain useful release fixtures.
* **Depends on:** TASK-094
* **Conflict risk:** Medium
* **Merge order:** After TASK-094

### [TASK-097] Finalize contributor and release tooling

* **Status:** Pending
* **Agent:** builder
* **Difficulty:** Medium
* **Goal:** Make final checks, CI, packaging, and local development commands consistent.
* **Owned files/areas:** root package scripts; CI; editor/tooling config; release docs
* **Changes:** Consolidate reusable commands, remove migration-only paths, and preserve strict formatting/linting.
* **Tests:** Clean install, all checks, pack, CI config, and format diff checks.
* **Acceptance:** No task/date script or one-off benchmark remains and the documented check is green.
* **Depends on:** TASK-084, TASK-087, TASK-094
* **Conflict risk:** Low
* **Merge order:** After TASK-084, TASK-087, TASK-094

### [TASK-098] Run final conformance and release validation

* **Status:** Pending
* **Agent:** orchestrator
* **Difficulty:** Expert
* **Goal:** Validate the complete standalone repository against all acceptance gates.
* **Owned files/areas:** repository-wide test and release records
* **Changes:** Run full TS and Rust checks, package exports, native matrix, examples, benchmarks, attribution, and zero-old-engine audit.
* **Tests:** All deterministic tests plus the final approved benchmark milestone.
* **Acceptance:** All final acceptance criteria are green on a clean worktree.
* **Depends on:** TASK-095, TASK-096, TASK-097
* **Conflict risk:** High
* **Merge order:** After TASK-095 through TASK-097

### [TASK-099] Perform final security and provenance review

* **Status:** Pending
* **Agent:** critical_reviewer
* **Difficulty:** Expert
* **Goal:** Independently review native boundary, terminal cleanup, packages, notices, and release evidence.
* **Owned files/areas:** repository tree; release artifacts; security and attribution checks
* **Changes:** Review lock ownership, callbacks, handles, capabilities, manifest trust, binaries, and inherited notices.
* **Tests:** Adversarial boundary tests, attribution audit, package audit, and clean release dry run.
* **Acceptance:** Reviewer returns PASS with no unresolved P0/P1 and no untracked release material.
* **Depends on:** TASK-098
* **Conflict risk:** High
* **Merge order:** After TASK-098

### [TASK-100] Integrate final migration and close the plan

* **Status:** Pending
* **Agent:** orchestrator
* **Difficulty:** Expert
* **Goal:** Merge the completed sprints and mark every task complete with evidence links.
* **Owned files/areas:** PLAN.md; integration branch; release checklist
* **Changes:** Update task statuses immediately after merge, record final versions and checks, and close only this migration plan.
* **Tests:** Clean-worktree check, full check, package smoke, and plan consistency validation.
* **Acceptance:** All TASK-001 through TASK-099 are complete, TASK-100 is merged, and no Rust work is left undocumented.
* **Depends on:** TASK-099
* **Conflict risk:** High
* **Merge order:** After TASK-099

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

1. TASK-002 through TASK-007 fixtures pass against the native-backed path.
2. TASK-024 protocol revision and artifact gates are green.
3. TASK-031, TASK-038, TASK-045, TASK-052, and TASK-063 conformance gates are
   green for tree, layout, text, rendering, terminal, parser, lifecycle, and
   event behavior.
4. TASK-071 and TASK-072 prove one TypeScript scheduler and one native handle
   drive the public facade.
5. TASK-079 and TASK-083 prove stable public exports, types, package metadata,
   lockfile, and packed imports.
6. TASK-087 proves supported native artifacts load on the release matrix and
   reports actionable failures elsewhere.
7. TASK-088 identifies no unowned old-engine responsibility; TASK-089 through
   TASK-092 remove the duplicate production paths and stale dependencies.
8. TASK-093 records the approved pre-removal performance checkpoint with matching
   correctness hashes. TASK-094 returns PASS.
9. A repository search finds no old production renderer, terminal writer, parser,
   or fallback engine. Public TypeScript framework code and isolated adapters may
   remain; only the superseded engine internals are deleted.

## Native Packaging Matrix

| Target | Runtimes | Artifact and loading | Required checks |
| --- | --- | --- | --- |
| macOS arm64 | Node 22-24; Bun lane when supported | Node-API native package with arm64 binary and `packages/native` loader metadata | Build, packed import, lifecycle, ANSI, PTY smoke, checksum |
| macOS x64 | Node 22-24; Bun lane when supported | Node-API native package with x64 binary and the same public loader | Build, packed import, lifecycle, ANSI, PTY smoke, checksum |
| Linux glibc x64 | Node 22-24; Bun lane when supported | glibc x64 artifact, explicit runtime/ABI metadata | Build, packed import, terminal fixture, stream, checksum |
| Linux glibc arm64 | Node 22-24; Bun lane when supported | glibc arm64 artifact, explicit runtime/ABI metadata | Build, packed import, terminal fixture, stream, checksum |
| Linux musl x64 | Node 22-24; Bun lane when supported | musl x64 artifact built in a musl lane | Build, packed import, capability fixture, checksum |
| Linux musl arm64 | Node 22-24; Bun lane when supported | musl arm64 artifact built in a musl lane | Build, packed import, capability fixture, checksum |
| Windows x64 | Node 22-24; Bun lane when supported | Windows x64 Node-API artifact with console mode capability reporting | Build, packed import, resize/input fixture, checksum |
| Windows arm64 | Node 22-24; Bun lane when supported | Windows arm64 Node-API artifact with console mode capability reporting | Build, packed import, resize/input fixture, checksum |
| Unsupported OS, architecture, or ABI | None | No undeclared fallback; loader returns an actionable supported-target message | Negative loader, package, and error-contract tests |

Artifact packages must be reproducible from CI, carry checksums and attribution,
and avoid install-time downloads or scripts. A platform capability that is not
available is reported as a typed capability, not silently emulated by a second
production engine.

## Final Acceptance Criteria

The migration is complete only when:

- TASK-001 through TASK-100 are merged and their statuses are `Complete`.
- The TypeScript public framework remains usable and documented; Rust is the only
  production terminal/render engine.
- Mutation and semantic event traffic is batched, versioned, private, and
  atomic. No per-cell, per-glyph, border, or callback crossing exists.
- Rust engine crates compile and test without Node, Bun, JSX, React, Vue, or
  Solid imports. Node/Bun integration exists only in the binding and loader.
- Retained tree identity, layout, Unicode, text, clipping, scroll, hit testing,
  buffers, compositor, diff, ANSI, cursor, lifecycle, parser, mouse, resize,
  capabilities, writes, timing, and restoration have passing conformance tests.
- Public components, controllers, themes, adapters, examples, and callbacks use
  the documented TypeScript ownership split and have no hidden second authority.
- Fresh install, strict typecheck, lint, format check, unit tests, package/export
  checks, examples, native artifact loading, attribution, and supported runtime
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
