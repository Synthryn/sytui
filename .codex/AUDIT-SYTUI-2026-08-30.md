# SyTUI Repository Audit - 2026-08-30

Audit target: SyTUI repository at commit `ef442db0` (`dev`)

Audit type: adversarial, repository-wide, read-only product audit

## 1. Executive summary

SyTUI has a strong underlying design: a deliberately narrow TypeScript authoring layer, a revisioned Rust/JavaScript protocol, a retained Rust engine, explicit terminal ownership, bounded data structures, a private/incubating package graph, and unusually broad contract tests. Unsafe Rust is confined to a scoped, reviewed Windows FFI boundary; no unsafe-code defect was identified. The audit found no evidence of terminal-text injection, an unbounded extension IPC path, or a general rendering failure. Focused black-box captures successfully exercised nested layout, clipping, scrolling, overlays, focus, Unicode, cursor invalidation, dynamic updates, and tiny-to-large resizing.

The audit nevertheless found three high-severity issues:

1. Terminal acquisition is not failure-transactional. Failed rollback after raw-mode or alternate-screen side effects can return without a restoration owner while leaving the invoking shell modified.
2. Concurrent destruction of the final cloned terminal platform handles can skip restoration because cleanup election relies on a racy `Arc::strong_count` observation.
3. Fresh-clone CI and the release dry-run require a valid private `PLAN.md`, but no CI provisioning path supplies that intentionally ignored release evidence.

The audit also confirmed material medium-severity defects in mismatched keyed viewport identity, the compatibility `read_key` API, event-sequence validation, dialog focus, keyboard popup closure, custom-surface bookkeeping, incremental-update complexity, terminal capability claims, UI width/profile props, document-editor pointer behavior, catalogue exports, and the offline starter workflow. Several test gaps increase the chance that platform-specific or boundary regressions remain undetected despite the repository's high test count.

No CRITICAL finding was established. One HIGH lifecycle risk remains only LIKELY: native-session finalization can abandon retryable cleanup while a worker remains nonquiescent. It needs a controlled stalled-worker/GC reproduction before being treated as confirmed.

### Finding totals

| Severity | Confirmed | Likely / needs investigation |
| -------- | --------: | ---------------------------: |
| CRITICAL |         0 |                            0 |
| HIGH     |         3 |                            1 |
| MEDIUM   |        17 |                            1 |
| LOW      |         6 |                            3 |
| INFO     |         0 |                            0 |

The highest-leverage remediation order is: terminal restoration correctness; release/CI private-plan provisioning; native finalization verification; JSX identity correctness; interaction state-machine corrections; protocol and custom-surface validation; then measured hot-path work and test-matrix strengthening.

## 2. Audit methodology

The audit used 20 independent specialist/reviewer assignments in bounded waves. Luna agents performed repository and subsystem investigation; Terra agents provided independent product, performance, packaging, rendering, and developer-experience perspectives; Sol reviewers challenged the significant findings. The coordinator inventoried, dispatched, deduplicated, conflict-resolved, and assembled the evidence rather than re-reading every file.

### Audit lanes

1. repository inventory and architecture
2. Rust engine
3. Rust terminal
4. Rust protocol and N-API boundary
5. TypeScript core, spec, and deferred primitives
6. Node host/native integration
7. UI rendering components
8. controllers and input
9. public facade and JSX
10. extension SDK and host
11. test quality and CI graph
12. performance and scalability
13. security and reliability
14. packaging, build, and release
15. documentation and developer experience
16. black-box rendering and interaction
17. product/framework design
18. independent verification of high-risk terminal, protocol, and controller claims
19. independent verification of JSX, custom-surface, UI, prototype, and performance claims
20. final report review

### Evidence standard

- Static suspicions were not promoted without a causal path and realistic impact.
- Significant claims were reproduced or independently challenged.
- Scratch Cargo/TypeScript/TSX applications lived outside the repository and were removed.
- Rendering probes inspected captured cell frames rather than treating a successful exit as visual correctness.
- Deferred/internal prototype defects were separated from active-path defects.
- Explicitly unsupported Node 26 behavior was not reported as a SyTUI defect.
- Scanner output was used only as hypothesis generation.

### Commands and results

| Command / experiment                                                                                                                              | Result                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cargo test --workspace --all-features --locked`                                                                                                  | PASS across all four crates                                                                                                                                  |
| `cargo clippy -p sytui-engine --all-targets -- -D warnings`                                                                                       | PASS                                                                                                                                                         |
| `cargo clippy -p sytui-protocol -p sytui-napi --all-targets -- -D warnings`                                                                       | PASS                                                                                                                                                         |
| `cargo clippy -p sytui-napi -p sytui-terminal --all-targets --quiet`                                                                              | PASS                                                                                                                                                         |
| `npm ci --ignore-scripts`                                                                                                                         | completed; warned correctly that Node 26 is outside `>=22 <25`                                                                                               |
| `npm run build`                                                                                                                                   | PASS for all TypeScript packages and the local Darwin arm64 native artifact                                                                                  |
| `npm run check`                                                                                                                                   | build, typecheck, lint, and format passed; tests then failed because the audit host uses explicitly unsupported Node `v26.7.0` and the native API refused it |
| `npm test --workspace=@sytui/controllers`                                                                                                         | PASS, 240 tests; confirmed defects are uncovered cases                                                                                                       |
| `npm run test:release`                                                                                                                            | PASS, 147 tests                                                                                                                                              |
| `npm run publish:dry-run`                                                                                                                         | FAIL: `release: plan file is missing: PLAN.md`                                                                                                               |
| `node /Users/dev/Projects/sypi/.agents/skills/jardo-code-quality/scripts/quality-scan.mjs /Users/dev/Projects/sytui-audit-20260830 --summary` | 1,173 files, 343,116 lines, 2,606 hypotheses; findings were manually triaged                                                                                 |
| `node_modules/.bin/vitest run --config /tmp/sytui-a16/vitest-target.config.ts`                                                                    | PASS, 9 focused capture experiments; the disposable config/source was removed                                                                                |
| public compiled-facade PTY scratch run                                                                                                            | alternate-screen setup, initial paint, and teardown observed; exact scratch launcher was not retained                                                        |

### Environment limitations

- The available Node runtime was `v26.7.0`; SyTUI explicitly supports Node `>=22 <25`. Native-backed JavaScript suites therefore fail closed with `SYTUI_NATIVE_API_UNSUPPORTED`. This is not treated as a product failure, but it prevented one complete supported-Node `npm run check` witness.
- A public PTY app produced a raw capture, but the local `node-pty` resize driver failed with `posix_spawnp failed`; resize correctness was instead verified through the native headless path.
- Windows, Linux, musl, ARM, ConPTY, SSH, and multiplexer behavior was inspected through code and CI evidence, not executed locally on this Darwin arm64 host.
- The audit instructions required disposable scratch artifacts to be removed. Exact source and stable hashes were not retained for the one-off renderer, PTY, and performance probes. Their inputs and observations are recorded in Sections 12 and 18, but the numeric performance results are supporting one-run evidence rather than a durable benchmark baseline. The O(N) conclusions are independently supported by source, counters in existing tests, and a second reviewer.

## 3. Repository and product inventory

The repository contains four Rust crates, eleven TypeScript packages, three consumer examples, release/build tooling, a revisioned specification corpus, benchmarks, and CI workflows.

### Rust crates

| Crate                   | Tracked files | Responsibility                                                                                                      |
| ----------------------- | ------------: | ------------------------------------------------------------------------------------------------------------------- |
| `crates/sytui-protocol` |            10 | bounds, revisions, events, mutations, wire values, codecs                                                           |
| `crates/sytui-engine`   |            50 | retained tree, layout, Unicode/text, compositor, screen, frame diff/cache/pipeline, focus/hit-test, custom surfaces |
| `crates/sytui-terminal` |            21 | terminal capabilities, IO, input parsing, lifecycle, platform modes, signals, records                               |
| `crates/sytui-napi`     |             7 | Node-API session boundary, worker lifecycle, terminal orchestration, custom surfaces                                |

### TypeScript packages

| Package                         | Tracked files | Responsibility                                                                     |
| ------------------------------- | ------------: | ---------------------------------------------------------------------------------- |
| `packages/sytui-spec`           |            45 | canonical schemas, compatibility, manifests, closed JSON parsing                   |
| `packages/sytui-core`           |            69 | semantic host contracts, styles, lifecycle, accessibility, virtual lists           |
| `packages/sytui-controllers`    |            94 | selection, forms, input/editor, dialog/menu, stream and clipboard state machines   |
| `packages/sytui-jsx`            |            47 | JSX runtime, factories, reconciliation, semantic lowering, native mutation batches |
| `packages/sytui-host-node`      |           166 | native loading, input/output adapters, scheduling, session and terminal bridge     |
| `packages/sytui-ui`             |           174 | layout and control primitives, catalogue widgets, themes, responsive shell         |
| `packages/sytui`                |           160 | public application facade, starter, scheduling, input binding, lifecycle           |
| `packages/sytui-testing`        |           100 | native/headless renderer, user-event harness, diagnostics, benchmarks              |
| `packages/sytui-extension-sdk`  |            25 | declarative extension schema and compatibility contract                            |
| `packages/sytui-extension-host` |            62 | extension process boundary, admission, isolation, supervision, cleanup             |
| `packages/sytui-primitives`     |            10 | explicitly deferred internal responsive-layout prototype                           |

### Examples and infrastructure

- `examples/sytui-showcase` (17 files): broad catalogue and interaction showcase.
- `examples/sytui-agent-console` (12 files): streaming, table, editor, palette, and modal consumer.
- `examples/sytui-pty-smoke` (10 files): packed physical-terminal lifecycle smoke.
- `scripts/` (32 files): package builds, cleanup, packing, plan validation, release checks, and native aggregation.
- `spec/` (30 files): current and historical manifests, schemas, identities, compatibility and revision ledgers.
- Root Cargo/npm/TypeScript/Vitest/Oxlint/Oxfmt configuration and GitHub Actions workflows.

### Runtime ownership flow

```text
application
  -> sytui facade
  -> JSX / UI / controllers
  -> core semantic contracts
  -> host-node
  -> N-API
  -> protocol + engine + terminal
  -> physical terminal
```

The dependency direction is coherent. Rust metadata shows protocol at the base, engine and terminal above it, and N-API depending on all three. Tests prohibit several accidental renderer/platform dependencies and prevent the deferred primitives package from entering the public runtime.

## 4. Architecture assessment

### Assessment

The architecture is stronger than typical framework-incubation code. Responsibility is deliberately divided: TypeScript owns authoring and reconciliation; Rust owns retained state, layout, rendering, and physical terminal concerns. The wire contract is centralized and revisioned. The public facade does not expose the retained renderer directly, and the extension process boundary is separate from ordinary component execution.

The largest architectural risk is not package direction but concentration inside individual ownership modules. Native session, layout, line layout, and key parsing modules are large enough that lifecycle and failure-state reasoning is costly. This concentration contributed directly to the restoration and accounting findings.

### Positive architecture evidence

- Rust workspace denies unsafe code by default and common panic/debug shortcuts; the Windows adapter has a scoped `#![expect(unsafe_code)]` for four reviewed Win32 FFI calls.
- Protocol, engine, terminal, and N-API concerns are distinct crates.
- Package export maps are narrow and ESM-only.
- Private `0.0.0` packages use exact internal pins.
- Active UI code cannot import the deferred primitives prototype.
- Extension admission, execution, and host-facing component integration have distinct owners.

### Architectural concerns

- `@sytui/core/_private/custom-surface` is a real packed cross-package contract consumed by host-node despite its private label (SYTUI-022).
- `sytui-napi/src/session.rs`, `sytui-napi/src/lib.rs`, engine layout/line-layout, terminal key parsing, and host orchestration are high-change-amplification modules (SYTUI-023).
- The deferred primitives package duplicates responsive-layout concepts already owned by active UI code and contains known correctness issues, although it is correctly blocked from the runtime (SYTUI-024).

## 5. Rust assessment

### Correctness and safety

Unsafe Rust is confined to four scoped Win32 FFI calls in `crates/sytui-terminal/src/platform/windows.rs:302-334` under a module-level `#![expect(unsafe_code)]`; no unsafe-code defect was identified. No production `unwrap`/`expect`/`panic` path was established in the audited runtime code. Checked arithmetic, bounded collections, typed errors, stale generation/session checks, atomic mutation semantics, and explicit restoration intent are pervasive. Cargo tests and targeted Clippy runs passed.

The principal Rust defects are lifecycle and state-transition defects rather than memory-unsafety defects:

- terminal acquisition does not retain recovery ownership for all possibly-applied side effects;
- final-restorer election is based on `Arc::strong_count` rather than an exactly-once protocol;
- `read_key` treats a byte stream as exactly one record;
- event batches do not enforce their monotonic sequence contract;
- resize accepts dimensions that initial open rejects;
- custom-surface text accounting includes internal profile and frame-hash metadata not described by the public text-budget contract;
- failure atomicity and value-returning caches produce whole-state O(N) copies.

### Ownership, concurrency, and errors

The normal explicit-dispose path is careful: worker cancellation, joining, output uncertainty, full-frame recovery, and restoration are modeled. The weak point is abandonment/finalization when a worker is not yet quiescent. The wrapper can drop the retry owner without installing a background reaper. That risk remains likely rather than confirmed because eventual normal worker exit can still trigger native terminal drop restoration.

### Performance

Release probes show mutation cost scaling with total retained-tree size even for a one-node update, and no-op layout still walks/copies the whole result. These are credible medium-severity scalability defects, not theoretical micro-optimizations.

## 6. TypeScript assessment

### Type and runtime truth

TypeScript is maximally strict in configuration and generally matches runtime validation. Public elements and snapshots are immutable, controllers use discriminated commands, and boundary packages validate untrusted shapes. No broad `any`-driven public API failure was established.

The most consequential TypeScript defect is an identity mismatch in JSX viewport lowering (SYTUI-003). It is limited to cases where a keyed viewport placeholder and its resolved child have different identities; unkeyed and explicitly matching controls pass. The remaining TypeScript defects are mainly API/runtime inconsistencies:

- width/profile props that are typed and documented but discarded;
- controllers that report handled focus/activation while not performing the implied state transition;
- a documented catalogue controller exported only as a type;
- a generated offline starter whose dev-tool ranges cannot be satisfied by the supplied offline package set.

### Modules and packaging

The ESM export maps, `sideEffects: false`, strict package-root imports, and packed-consumer tests are strengths. The current packages are intentionally private and not registry-consumable; this is an adoption constraint, not a defect during incubation.

## 7. Rust/JavaScript boundary assessment

### Strong boundary properties

- fixed-width wire fields, revision checks, two-pass bounded decode, UTF-8 validation, and trailing-byte rejection;
- stable N-API error codes and redacted error payloads;
- session/node/generation handles with stale and foreign-session rejection;
- native result-shape validation and invalid receiver guards in the Node layer;
- output desynchronization that fails closed and requires a full-frame recovery;
- loader checksums, provenance, attestation, target, and platform validation.

### Boundary weaknesses

- The event codec validates only nonzero sequence values, not strict ordering (SYTUI-006). The canonical interaction bridge later rejects regressions, but other protocol consumers can accept malformed batches.
- Native custom surfaces intentionally share one budget across semantic and visual text, but also charge profile identifiers and decimal frame hashes even though those internal values are not part of the documented text contract (SYTUI-009).
- Native finalization may lose retry ownership while a worker remains nonquiescent (SYTUI-U01).

No native panic/crash escaping into JavaScript was reproduced.

## 8. Rendering assessment

### Verified behavior

Nine focused headless experiments inspected actual frames:

- nested 24x8 layout placed `LEFT` at column 2/row 2 and `RIGHT` at column 13/row 2;
- clipped scrolling exposed only the expected second through fourth rows at offset 2;
- Tab/Enter focus routing activated the expected elements while offscreen content stayed outside focus order;
- a top overlay correctly occluded base and lower overlay layers;
- combining `e\u0301` and CJK text survived layout and clipping without a crash;
- dynamic resizing from tiny to 80x24 and back produced `D`, then `DYNAMIC-1`, then `DY`, with no stale frame;
- cursor position changed and then cleared when a 2x1 viewport clipped the input;
- an empty 8x3 surface remained bounded;
- global handlers received expected text and arrow input.

A public compiled PTY app emitted alternate-screen setup, an initial 80x24 paint, and teardown. A physical resize witness could not be captured because the local PTY driver could not spawn.

### Rendering defects and gaps

- `Radio` and `Switch` ignore their `columns` and `unicodeProfile` props (SYTUI-014).
- The deferred prototype has stale hash, overflow, border, and collection-bound problems, but it is not on the product path (SYTUI-024).
- UI unit tests emphasize semantic/cell geometry over captured terminal output. The black-box audit partially closes this gap, but durable repository coverage should include the same narrow-width and Unicode witnesses.

No general clipping, overlay z-order, cursor invalidation, or stale-frame defect was reproduced.

## 9. Input and interaction assessment

Input parsing is bounded and supports split UTF-8, CSI/Kitty keys, bracketed paste, focus, mouse, malformed records, and route generations in the main incremental pipeline. The compatibility `read_key` convenience path does not share those stream-safe semantics and loses coalesced or split records (SYTUI-005).

Controller snapshots are immutable and listener dispatch avoids common reentrancy problems. Text input has strong grapheme-aware pointer selection, double-click word selection, composition revision checks, and drag cleanup. However:

- dialog focus commands are no-ops (SYTUI-007);
- open combobox and menu keyboard activation does not close them (SYTUI-008);
- document-editor pointer coordinates and phases are not consumed (SYTUI-015);
- selection modifier and document-editor caret-reveal semantics remain incomplete or unclear (SYTUI-U03 and SYTUI-U04).

The controller package's 240 tests passed, demonstrating that these are missing behavior cases rather than red existing tests.

## 10. Public API and developer experience assessment

Focused packed consumers established that a basic dashboard, controlled form, and advanced dashboard using themes, lazy data, virtual lists, and toasts can compile strictly through public packages. The framework has a credible escalation path from simple elements to typed actions, controllers, themes, bounded data surfaces, local components, native customization, and supervised extensions.

The principal DX problems are:

- an apparently supported keyed viewport factory fails only after semantic lowering (SYTUI-003);
- `ToastQueueController` is missing as a value from the natural `sytui/ui` catalogue surface (SYTUI-016);
- the documented offline starter cannot install only from the package set present in this checkout (SYTUI-017);
- sophisticated widgets require close reading of precise data-authority unions and property names.

Error behavior is otherwise strong: boundary errors are typed, coded, redacted, and usually include remedies. The native runtime rejects unsupported Node 26 rather than attempting an unsafe fallback.

## 11. Testing assessment

The repository has broad tests: 31 Rust integration files, 24 Rust source files with local tests, approximately 356 Rust test declarations, and 285 TypeScript/TSX/MJS test files. It covers layout, Unicode, frame diff, parser, lifecycle, native provenance, packed installs, PTY/ConPTY smoke, extension admission, controller stress, and component rendering.

Important gaps remain:

- cross-platform jobs run packed smoke rather than broad package suites (SYTUI-018);
- ASAN excludes the N-API crate (SYTUI-019);
- tests named fuzz smoke are fixed 256-case no-panic probes, not semantic fuzzing (SYTUI-020);
- Windows PTY coverage is not behaviorally equivalent to the Unix PTY workflow (SYTUI-021);
- no coverage instrumentation or threshold exists (SYTUI-026, low severity);
- none of the confirmed controller defects had direct state-transition tests;
- terminal rollback-failure and concurrent-last-drop paths lack deterministic contract tests;
- keyed nested viewport factories lack coverage;
- captured rendering coverage is shallower than semantic geometry coverage.

Test count should therefore not be mistaken for full failure-path protection.

## 12. Performance assessment

### Measured retained-tree mutation cost

A removed release-mode probe applied 100 one-node `SetText` batches:

| Retained nodes |    p50 |    p95 |
| -------------: | -----: | -----: |
|            101 |  10 us |  12 us |
|          1,001 | 188 us | 201 us |
|          2,001 | 407 us | 424 us |

`Engine::apply_batch` clones the complete `EngineState`; native commit clones again before rendering. The measured linear growth supports SYTUI-010.

### Measured cached/no-op layout cost

One hundred no-op incremental solves produced:

| Nodes |    p50 |    p95 | validated/result-copied nodes |
| ----: | -----: | -----: | ----------------------------: |
|   101 |   3 us |   5 us |               10,100 / 10,100 |
| 1,001 |  55 us |  57 us |             100,100 / 100,100 |
| 2,001 | 118 us | 129 us |             200,100 / 200,100 |

Geometry visits were zero, but request validation and result copying remained O(N), supporting SYTUI-011.

The disposable release probe was invoked with `cargo run --release --offline` from its temporary Cargo project, then removed as required. Its exact source/hash was not retained, so the timings are one-run supporting evidence, not a reproducible benchmark baseline. The complexity conclusions remain independently reproducible from the cited source and `cargo test -p sytui-engine --test partial_layout_contract --locked`, whose counters confirm placement-proportional validation/result copying.

### Positive performance properties

- virtual lists materialize visible rows plus bounded overscan;
- render caches have count/weight bounds and eviction;
- overlay frame work has an explicit budget;
- parser and protocol allocations are bounded;
- full-frame recovery is explicit rather than allowing indefinite corrupt incremental state.

## 13. Reliability and failure-mode assessment

The main reliability concern is terminal restoration. Normal explicit shutdown is well designed, but acquisition failure, concurrent final-handle drop, and nonquiescent finalization have separate ways to lose cleanup ownership.

Other confirmed failure-mode issues include:

- compatibility key reads losing valid input;
- an injected terminal adapter can violate the documented size contract and make resize cache zero dimensions without a second defensive check;
- restore diagnostics retaining only the last of multiple failures;
- event batches accepting sequence regressions;
- input state machines reporting handled behavior without completing expected transitions.

No deadlock, native crash, memory leak, stale-frame loop, or corrupted persistent state was reproduced.

## 14. Security and robustness assessment

No material terminal-injection or extension-sandbox escape was established.

Positive evidence includes:

- bounded CSI/OSC/DCS/APC/paste/text/UTF-8 buffers;
- control characters rendered visibly rather than emitted raw;
- OSC 52 opt-in, gesture, route-generation, policy, UTF-16, and byte checks;
- hyperlinks limited to bounded `http`, `https`, and `mailto`, rejecting controls, bidi characters, surrogates, whitespace, and userinfo;
- protocol revision, record, nesting, text, batch, event, and diagnostic limits;
- exact extension capability intersection and instance scoping;
- bounded length-framed extension IPC with strict request/response schemas;
- Node permission/VM restrictions and OS isolation hooks;
- artifact digest, platform, provenance, publisher, and import revalidation before initial and restarted extension instances.

Resource-denial resistance is generally strong. The most important robustness exceptions are the deferred prototype's unbounded nested collections and the active custom-surface budget's incorrect accounting. The former is isolated from the product path; the latter rejects too early rather than allocating without limit.

## 15. Packaging, build, and release assessment

### Strengths

- exact private internal pins and lock validation;
- narrow exports and files lists;
- declared Node/Bun engine ranges;
- eight native target cells: Darwin/Linux GNU/Linux musl/Windows across arm64 and x64;
- checksum, provenance, compatibility, and attestation validation;
- aggregate native artifact and packed Node/Bun consumer checks;
- release contract ties packages, spec identities/revisions, native provenance, source cleanliness, and Rust toolchain identity.

### Blocking defect

`scripts/plan-validator.mjs` requires `PLAN.md`, while `.gitignore:23` and `scripts/release-check.mjs:66` deliberately classify that file as private local release evidence. Fresh-clone CI nevertheless invokes the aggregate publish dry-run without a provisioning step for this private input, so it fails immediately (SYTUI-004). `PLAN-2.md` is a separate `BETA-*` roadmap and is not a replacement for the canonical `TASK-*` release plan. Release unit tests pass because they use fixtures; they do not establish that CI can obtain the live private plan.

### Incubation constraints

All packages remain private `0.0.0`; no registry artifact or stable compatibility promise is authorized. This is clearly documented and not treated as a defect, but it is currently the largest intentional adoption constraint.

## 16. Documentation assessment

Nineteen tracked documentation surfaces, package READMEs, public API/quickstart/migration/product guides, example READMEs, and relative links were reviewed. Documentation is unusually candid about:

- private `0.0.0` status and lack of registry installation;
- Node `>=22 <25` and Bun requirements;
- native runtime requirement and lack of a JavaScript fallback;
- package-root import rules;
- unsupported platform/terminal cells.

No broken relative link or confident false runtime guarantee was found. The two material documentation/workflow mismatches are narrower:

- catalogue docs imply the toast queue controller is available from the catalogue surface, but it is only exported as a type there (SYTUI-016);
- the offline starter workflow omits the exact dev-tool package/cache requirement needed to satisfy the generated dependency ranges (SYTUI-017).

## 17. Product and framework design assessment

SyTUI is coherent enough to support both small and sophisticated TUIs. It does not require React or a DOM; ordinary applications can use TSX, typed actions, a state source, controllers, catalogue components, themes, and a headless test renderer. Advanced consumers have custom components, semantic contracts, native custom surfaces, and supervised extensions.

The framework's strongest design choice is ownership clarity: component code describes intent while native code owns layout, rendering, and terminal state. Its weakest current design area is interaction semantics split between generic selection controllers, component wrappers, and host-side behavior. The dialog and popup findings show that a command can be structurally accepted without owning the complete user-visible transition.

Adoption blockers, in order, are:

1. intentional private/incubation status;
2. release dry-run and fresh-clone CI blocked by an unprovisioned private plan;
3. restoration correctness risk for real terminals;
4. sharp edges in dynamic keyed JSX and interaction controllers;
5. learning cost for sophisticated component authority/props;
6. supported-runtime and native-artifact constraints.

## 18. Scratch-app experiments and observed results

| Probe                           | Public surface                  | Observed result                                                                        |
| ------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------- |
| nested layout                   | target-source headless renderer | expected placement at exact inspected cells                                            |
| clip/wrap/scroll                | target-source headless renderer | correct bounded visible rows at offset 2                                               |
| focus and actions               | public component renderer       | Tab/Enter routed as expected; offscreen element absent from focus order                |
| overlays/z-order                | public component renderer       | top overlay occluded lower layers correctly                                            |
| Unicode                         | public component renderer       | combining and CJK text retained/clipped without crash                                  |
| resize/dynamic state            | public component renderer       | tiny/large/tiny frames updated without stale content                                   |
| cursor                          | public component renderer       | cursor moved and cleared when clipped                                                  |
| empty surface                   | public component renderer       | bounded 8x3 frame                                                                      |
| PTY lifecycle                   | packed public facade            | alternate-screen setup, initial paint, teardown captured                               |
| coalesced key bytes             | Rust terminal public API        | `b"ab"` became one unsupported sequence, then would-block; both keys lost              |
| event sequence                  | Rust protocol public API        | `[2,1]` and duplicate sequences constructed, encoded, and decoded successfully         |
| keyed viewport child            | JSX semantic API                | nested keyed factory returned `SYTUI_SCHEMA_VALIDATION_FAILED`; unkeyed control passed |
| custom-surface budget           | Rust engine public API          | empty 1x1 at 26 text units failed at 45; one `x` at 30 failed at 46                    |
| dialog focus                    | controller public API           | Tab and Shift+Tab left index/revision unchanged                                        |
| popup activation                | controller public API           | Enter/Space activated but left combobox/menu open                                      |
| UI width/profile props          | component element output        | columns 1/5/80 and CJK profile produced identical text/props                           |
| retained-tree update            | release Rust probe              | one-node updates scaled linearly with total nodes                                      |
| no-op layout                    | release Rust probe              | zero geometry work but O(N) validation/result-copy counts                              |
| packed basic/form/advanced apps | public packages                 | strict TypeScript compilation passed                                                   |
| generated offline starter       | facade starter                  | generation passed; offline install failed `ENOTCACHED` for Node type package           |

All scratch source, captures, and temporary build harnesses were removed.

## 19. Confirmed findings

### SYTUI-001 - Terminal acquisition can return with modes still applied

- **Category:** reliability / terminal lifecycle
- **Severity:** HIGH
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `crates/sytui-terminal/src/lifecycle.rs:252-277`; `platform/posix.rs:225-267,302-305`; `platform/windows.rs:227-282,345-348`
- **Evidence:** POSIX applies raw termios before nonblocking flags and ignores a failed compensating restore. Windows changes input mode before output mode and similarly ignores rollback failure. Alternate-screen entry writes and flushes before recording ownership; a flush failure can occur after the terminal acted on the bytes. `open` then has no durable owner for all possibly-applied state.
- **Reproduction:** Fault-injection inspection across each side-effect/rollback boundary; independently verified by a second reviewer.
- **Expected:** Acquisition either succeeds with ownership of all applied modes or returns after verified rollback while retaining a recovery owner for uncertain state.
- **Actual:** An error can escape while raw/input/alternate-screen state remains applied and internally unowned.
- **Impact:** The invoking shell can remain raw, noncanonical, or in the alternate screen after failed initialization.
- **Root cause:** Side effects precede durable restoration-intent ownership; rollback failures are treated as secondary.
- **Recommended direction:** Model acquisition as a transaction with possibly-applied intent set before each side effect, restore all intents on failure, and retain a retryable recovery owner if rollback is uncertain.
- **Related:** SYTUI-002, SYTUI-U01.

### SYTUI-002 - Concurrent last-handle drops can skip terminal restoration

- **Category:** reliability / concurrency
- **Severity:** HIGH
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `crates/sytui-terminal/src/platform/posix.rs:307-338`; `platform/windows.rs:350-381`; `platform/mod.rs:86-91`
- **Evidence:** Cleanup is conditional on `Arc::strong_count(state) == 1`. Two final handles dropped concurrently can both observe count two and both return before decrementing. A deterministic model of the exact election produced zero restorations.
- **Reproduction:** Concurrent last-owner model; source path independently reviewed.
- **Expected:** Exactly one final owner restores modes before the process lease is released.
- **Actual:** No owner may restore, while the lease can still be released.
- **Impact:** Raw/alternate-screen state can remain active, and a new session may snapshot contaminated terminal state as its baseline.
- **Root cause:** `Arc::strong_count` is an observation, not an atomic cleanup-election primitive.
- **Recommended direction:** Put cleanup in the shared allocation destructor or use an explicit atomic/locked exactly-once restorer protocol; release the lease only after verified restoration.
- **Related:** SYTUI-001, SYTUI-U01.

### SYTUI-003 - Mismatched keyed viewport identities fail semantic lowering

- **Category:** JSX / rendering correctness / public API
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `packages/sytui-jsx/src/elements.ts:43-67`; `semantic.ts:247-255,322-327`; `semantic-native.ts:528-548`
- **Evidence:** Traversal indexes the resolved factory result using the resolved child's identity. Native reconstruction later looks up the draft using the unresolved keyed placeholder identity.
- **Reproduction:** One keyed child, two keyed children, and nested keyed `createViewportElement` probes all returned `SYTUI_SCHEMA_VALIDATION_FAILED`; the unkeyed control and a resolved element carrying the same key passed.
- **Expected:** The key supplied to `createViewportElement` remains the stable identity of the nested child.
- **Actual:** The placeholder and resolved child disagree, making the native draft lookup fail and rejecting the whole tree.
- **Impact:** A keyed viewport placeholder whose resolved child is unkeyed or differently keyed rejects that render. Built-in unkeyed/matching responsive paths were not shown to fail, but custom dynamic composition has a sharp fail-closed edge.
- **Root cause:** Identity is recomputed on different representations at traversal and reconstruction time.
- **Recommended direction:** Preserve one placeholder identity through resolution, or require and validate an exactly matching resolved key; add keyed nested/reorder regressions.
- **Related:** SYTUI-023.

### SYTUI-004 - Fresh-clone CI requires unprovisioned private release evidence

- **Category:** packaging / release
- **Severity:** HIGH
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `.gitignore:23`; `scripts/plan-validator.mjs:25`; `scripts/release-check.mjs:66,865-870,921-922`; `package.json:33`; `.github/workflows/ci.yml:359-360`
- **Evidence:** `PLAN.md` is intentionally ignored and explicitly admitted as a private local path, yet fresh-clone CI invokes a gate that requires its canonical `TASK-*` release evidence. No provisioning step supplies it. Tracked `PLAN-2.md` is a distinct `BETA-*` roadmap and is not validator-compatible.
- **Reproduction:** `npm run publish:dry-run` immediately prints `release: plan file is missing: PLAN.md`.
- **Expected:** CI securely receives or derives valid canonical release evidence while preserving the intended private-plan boundary, then executes the full dry-run gate.
- **Actual:** The gate exits before candidate validation.
- **Impact:** A fresh clone cannot pass the declared aggregate CI/release path, so no candidate can be accepted through that path without undocumented local state.
- **Root cause:** CI depends on intentionally private release evidence without an explicit secure provisioning contract; fixture-based tests do not exercise fresh-clone closure.
- **Recommended direction:** Define and test how CI obtains valid canonical `TASK-*` release evidence while keeping it private. Do not rename or repurpose `PLAN-2.md`, and do not weaken the evidence gate.
- **Related:** SYTUI-018.

### SYTUI-005 - `read_key` consumes a stream chunk as exactly one key

- **Category:** input correctness
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `crates/sytui-terminal/src/lifecycle.rs:463-466`; `key.rs:287-312`
- **Evidence:** One arbitrary up-to-eight-byte `read` is passed to exact-one-record `parse_key`; no surplus or partial buffer exists.
- **Reproduction:** Queueing `b"ab"` yielded `UnsupportedSequence`, followed by `WouldBlock`; both valid keys were consumed. The same structure loses split UTF-8 and escape records.
- **Expected:** A stream API preserves partial input and queues surplus decoded records.
- **Actual:** OS read chunking changes behavior and can destroy valid input.
- **Impact:** Rapid/coalesced input, partial escape sequences, or split Unicode can produce parse errors or missing keystrokes.
- **Root cause:** Record-oriented convenience parsing is layered directly on byte-stream reads.
- **Recommended direction:** Use the incremental parser with an event/surplus queue, or remove/narrow the convenience API; add coalesced and split-record tests.
- **Related:** SYTUI-021.

### SYTUI-006 - Event codecs do not enforce monotonic sequence order

- **Category:** protocol / event ordering
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `crates/sytui-protocol/src/value.rs:42`; `event.rs:462-478,643-672,790`; `packages/sytui-host-node/src/event-decoder.ts:735-778`
- **Evidence:** `EventSequence` is documented as monotonic but validators require only nonzero. Rust and TypeScript codecs accept decreasing and duplicate values.
- **Reproduction:** `[2,1]` was constructed, encoded, and decoded successfully.
- **Expected:** A batch rejects non-increasing sequences; cross-batch continuity remains a consumer responsibility.
- **Actual:** Protocol-valid batches can regress or duplicate sequence values.
- **Impact:** Noncanonical consumers can process stale/out-of-order focus, input, or lifecycle events. The main interaction bridge mitigates this later but does not repair the codec contract.
- **Root cause:** Sequence validation is scalar rather than batch-relational.
- **Recommended direction:** Enforce strict order in Rust construction/decode and TypeScript decode; add shared duplicate/decreasing vectors.
- **Related:** SYTUI-018.

### SYTUI-007 - Dialog focus commands are successful no-ops

- **Category:** input / accessibility / controller API
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `packages/sytui-controllers/src/dialog.ts:78-114,120-134`
- **Evidence:** Tab, Shift+Tab, explicit focus, and pointer focus resolve to `dialog.focus`, but dispatch returns `changed:false` without changing `focusedIndex`.
- **Reproduction:** Multi-control dialog probes left index 0 and revision unchanged for both Tab directions; controller tests still passed because the case is absent.
- **Expected:** Forward/reverse focus wraps or the API explicitly delegates traversal elsewhere.
- **Actual:** The advertised controller cannot traverse its focusable IDs.
- **Impact:** Keyboard users remain stuck on one control; pointer/command focus requests misleadingly appear handled.
- **Root cause:** Command normalization exists without an owned transition.
- **Recommended direction:** Define indexed next/previous/wrapping focus semantics, including empty/one/removed/disabled cases, or remove the misleading command contract.
- **Related:** SYTUI-008, SYTUI-015.

### SYTUI-008 - Keyboard popup activation does not close open comboboxes or menus

- **Category:** input / controller consistency
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `packages/sytui-controllers/src/combobox.ts:94-118`; `menu.ts:71-83`; `selection.ts:174-181`
- **Evidence:** Enter/Space falls through to generic `selection.activate`, setting `activated:true` but leaving `open:true`. Pointer and indexed commands use `selectAndClose`.
- **Reproduction:** Open combobox and context-menu probes reproduced the state divergence for Enter and Space.
- **Expected:** Valid keyboard activation follows the same select/activate/close transition as pointer activation.
- **Actual:** Keyboard activation leaves the popup rendered and focused.
- **Impact:** Repeated activation and inconsistent keyboard/pointer/accessibility state.
- **Root cause:** Generic selection activation does not own popup lifecycle, and wrappers do not intercept it.
- **Recommended direction:** Route keyboard activation through the wrapper's select-and-close path while preserving open state only for invalid/disabled selection.
- **Related:** SYTUI-007.

### SYTUI-009 - Custom-surface text limits charge internal metadata

- **Category:** Rust/JS boundary / resource budgets
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `crates/sytui-engine/src/custom_surface.rs:389-408,459-535,701-710,762-771,950-966`
- **Evidence:** The contract deliberately charges both semantic and visual representations to one budget, but the same accumulator also charges profile identifiers and decimal frame-hash text, which are internal bookkeeping rather than surface text.
- **Reproduction:** Empty 1x1 surface with limit 26 failed at 45 units; one `x` with limit 30 failed at 46. These cases demonstrate that non-content charges consume a material share of the limit.
- **Expected:** The documented combined semantic-plus-visual budget excludes internal profile/hash bookkeeping, or explicitly documents and separately bounds it.
- **Actual:** Internal metadata consumes the caller's text allowance.
- **Impact:** Tight but legitimate custom-surface limits are materially less usable and produce confusing failures.
- **Root cause:** One accumulator is reused for public semantic/visual text and internal metadata.
- **Recommended direction:** Preserve the deliberate combined semantic-plus-visual contract unless intentionally revised, but exclude or separately bound profile and frame-hash metadata.
- **Related:** SYTUI-022.

### SYTUI-010 - One-node mutations clone the complete retained engine state

- **Category:** performance / engine architecture
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `crates/sytui-engine/src/tree.rs:59-63`; amplified at `crates/sytui-napi/src/session.rs:1347`
- **Evidence:** `Engine::apply_batch` clones complete `EngineState` for failure atomicity; native commit clones again before render/output.
- **Reproduction:** One-node updates scaled from p50 10 us at 101 nodes to 188 us at 1,001 and 407 us at 2,001.
- **Expected:** Small mutation cost tracks the touched subtree/batch, subject to bounded bookkeeping.
- **Actual:** CPU/allocation/destruction scale with the entire retained scene.
- **Impact:** Frequent streaming and input updates acquire avoidable latency on larger apps.
- **Root cause:** Whole-state cloning is the transaction mechanism.
- **Recommended direction:** Introduce transaction-local undo/staging or copy-on-write for touched retained structures, then measure the complete native commit path.
- **Related:** SYTUI-011, SYTUI-023.

### SYTUI-011 - Cached no-op layout remains O(N)

- **Category:** performance / cache semantics
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `crates/sytui-engine/src/layout.rs:492-535,1208-1243`; `tree.rs:213-239`
- **Evidence:** The generic incremental entry validates the full request before identifying a no-op, then clones every cached placement into a value result.
- **Reproduction:** At 2,001 nodes, 100 no-op calls performed 200,100 validations and 200,100 result copies despite zero geometry visits.
- **Expected:** A proven unchanged revision/viewport has near-constant admission and shared/borrowed cached output.
- **Actual:** No-op calls retain linear traversal and copying.
- **Impact:** Scheduler, resize, and animation loops pay O(N) cost even when geometry is unchanged.
- **Root cause:** Validation precedes the fast path and cache results are returned by deep value copy.
- **Recommended direction:** Add a safe revision/viewport fast path and immutable/shared result storage while retaining validation for externally supplied requests.
- **Related:** SYTUI-010.

### SYTUI-012 - Terminal capability detection overclaims advanced features

- **Category:** terminal robustness / API contract
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `crates/sytui-terminal/src/platform/mod.rs:177-212`
- **Evidence:** Any nonempty `TERM` except `dumb` enables cursor, mouse, bracketed paste, synchronized output, and alternate screen; no query/probe establishes the advanced features.
- **Reproduction:** Static input example `TERM=vt100` is treated as supporting DEC synchronized output, mouse reporting, and bracketed paste.
- **Expected:** Unknown/unproven capabilities remain disabled or are negotiated from a precise database/probe.
- **Actual:** A coarse `TERM` check advertises all advanced capabilities.
- **Impact:** SyTUI can emit unsupported control modes or make feature promises that differ across older/minimal terminals.
- **Root cause:** Capability inference collapses all non-dumb terminals into one profile.
- **Recommended direction:** Use conservative feature-specific inference/terminfo/explicit overrides and preserve unknown state.
- **Related:** SYTUI-001, SYTUI-021.

### SYTUI-013 - Resize lacks a defensive check against a contract-violating adapter

- **Category:** terminal lifecycle / validation
- **Severity:** LOW
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `crates/sytui-terminal/src/lifecycle.rs:499-503`; `capabilities.rs:83-95`; physical adapters in `platform/posix.rs:294-300` and `platform/windows.rs:330-343`
- **Evidence:** Both physical adapters reject zero dimensions and `TerminalSize` documents adapter-owned validation. `resize` nevertheless trusts any injected/custom adapter result and stores zero without a defensive check.
- **Reproduction:** A contract-violating injected adapter can return `0xN` or `Nx0`; no active physical adapter path was shown to do so.
- **Expected:** The adapter contract remains authoritative, with optional defense in depth at the session boundary.
- **Actual:** A broken/custom adapter can place invalid dimensions into cached session state.
- **Impact:** Limited to injected or third-party adapters that violate the documented size contract; no physical-terminal failure was demonstrated.
- **Root cause:** The session trusts its adapter invariant without a redundant check.
- **Recommended direction:** Either reject zero again as defense in depth or add a contract test that makes adapter responsibility explicit.
- **Related:** SYTUI-012.

### SYTUI-014 - `Radio` and `Switch` discard width and Unicode-profile props

- **Category:** rendering / public API
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `packages/sytui-ui/src/controls.ts:147-150,185-189,275-279,333-337`
- **Evidence:** `fitColumns` explicitly executes `void columns; void profile; return value`.
- **Reproduction:** Columns 1, 5, and 80 plus the CJK-wide profile produced identical child text and props.
- **Expected:** Explicit columns/profile control grapheme/cell-aware fitting, or the props do not exist.
- **Actual:** Requests have no component-level effect; final viewport clipping masks the issue in tests.
- **Impact:** Narrow/wide-character labels overflow or clip according to parent behavior rather than the declared component contract.
- **Root cause:** Public props were introduced before their fitting implementation.
- **Recommended direction:** Implement profile-aware fitting or remove/rename the unsupported props and documentation; add captured tiny/CJK/combining tests.
- **Related:** SYTUI-021.

### SYTUI-015 - Document-editor pointer input ignores phases and coordinates

- **Category:** input / public controller API
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `packages/sytui-controllers/src/shared.ts:32-66`; `text-input-commands.ts:215-232`; `document-editor-input.ts:323-349`
- **Evidence:** `ControllerInput` carries pointer phase/column/row. Text input has a phase path, but document editor maps only an `activate` gesture to focus and discards coordinates/press/move/release.
- **Reproduction:** Static end-to-end dispatch trace; public API cannot express caret placement or drag selection without a separate host-side `setCaret`/`setSelection` path.
- **Expected:** Editor controllers support coordinate-based caret/selection or explicitly exclude pointer input from their contract.
- **Actual:** Coordinate-bearing input is ignored or reduced to focus.
- **Impact:** Keyboard/pointer parity is inconsistent and host consumers must own an undocumented parallel path.
- **Root cause:** Document editor reuses a text command mapper that lacks geometry mapping.
- **Recommended direction:** Add a document-range pointer adapter or split/document the input contract explicitly.
- **Related:** SYTUI-007, SYTUI-U03.

### SYTUI-016 - Toast controller is missing from the natural catalogue export

- **Category:** public API / DX
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `packages/sytui-ui/src/index.ts:183-237,375`; `controllers.ts:46,191`; `packages/sytui/docs/api.md:362`; `packages/sytui/README.md:86`
- **Evidence:** `ToastStack` documents/supports `ToastQueueController`; `sytui/ui` exports only its item/tone types, not the controller value/options, unlike comparable catalogue controllers.
- **Reproduction:** Packed consumer importing and constructing `ToastQueueController` from `sytui/ui` fails TS1362. Import from the separately documented advanced `@sytui/controllers` package works.
- **Expected:** The catalogue path exports the controller value promised by its docs/pattern, or documentation requires the separate package.
- **Actual:** The obvious import is type-only and fails at construction.
- **Impact:** Standard catalogue usage breaks discoverability and unexpectedly adds a separate package import.
- **Root cause:** Export-surface drift between controller bridge, package index, and docs.
- **Recommended direction:** Align exports and documentation and add packed-consumer coverage.
- **Related:** SYTUI-022.

### SYTUI-017 - Generated offline starter is not self-contained with the supplied toolchain

- **Category:** onboarding / packaging / documentation
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `packages/sytui/src/starter.ts:364-365`; generated `package.json`; `packages/sytui/docs/quickstart.md`
- **Evidence:** The starter requires `@types/node ^22` and TypeScript `^5.9`; this checkout supplies Node types 26 and TypeScript 7. The documented offline tarball set does not include the exact generated dev-tool dependencies.
- **Reproduction:** Starter generation passed; isolated offline install failed `ENOTCACHED` while attempting `@types/node-22.20.1`.
- **Expected:** The documented offline workflow installs using only declared/provisioned local inputs.
- **Actual:** It attempts a registry fetch for an uncached dependency.
- **Impact:** The recommended private/incubation starter workflow cannot be reproduced fully offline from the checkout alone.
- **Root cause:** Generated dependency ranges and offline package/cache inventory are owned separately.
- **Recommended direction:** Pin/provision the exact offline dev-tool inputs or generate ranges matching the supplied toolchain and document the cache contract.
- **Related:** SYTUI-004.

### SYTUI-018 - Cross-platform runtime jobs exercise smoke, not broad package behavior

- **Category:** testing / CI
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `.github/workflows/ci.yml:436-506`; platform-sensitive host-node and extension-host tests
- **Evidence:** Matrix jobs install and verify artifacts, then run packed host/runtime/example smoke commands rather than package Vitest suites.
- **Expected:** Representative platform cells execute a selected behavioral suite for platform-specific session/process/input branches.
- **Actual:** Broad TypeScript behavior executes primarily on Ubuntu; other cells establish packaging and basic runtime startup.
- **Impact:** Windows/macOS/ARM/musl-specific behavior can regress while smoke stays green.
- **Root cause:** Artifact-matrix cost control conflates installability with behavioral parity.
- **Recommended direction:** Add a deliberate platform subset and make skipped coverage explicit.
- **Related:** SYTUI-004, SYTUI-019, SYTUI-021.

### SYTUI-019 - ASAN excludes the Node-API crate

- **Category:** testing / native boundary
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `.github/workflows/ci.yml:89-96`
- **Evidence:** ASAN runs workspace tests with `--exclude sytui-napi` because host symbols are unavailable.
- **Expected:** The native boundary has a host-linked sanitizer harness or equivalent memory-safety instrumentation.
- **Actual:** Regular Rust/host tests cover it, but ASAN does not.
- **Impact:** Allocator/lifetime errors at the Rust/Node boundary have less diagnostic coverage than engine/terminal code.
- **Root cause:** The generic Rust ASAN job cannot link the N-API host environment.
- **Recommended direction:** Add a dedicated host-linked sanitizer consumer or explicitly equivalent native-boundary instrumentation.
- **Related:** SYTUI-U01.

### SYTUI-020 - Fuzz-smoke tests are fixed no-panic probes

- **Category:** testing / robustness
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED testing gap
- **Affected:** `crates/sytui-engine/tests/fuzz_smoke.rs:30-62`; `crates/sytui-protocol/tests/fuzz_smoke.rs:54-93`
- **Evidence:** Exactly 256 deterministic sequences run; protocol results are discarded under `catch_unwind`, and engine asserts only no panic.
- **Expected:** Fuzz/property tests explore broader input space and assert rejection, invariants, or round trips, retaining minimized regressions.
- **Actual:** Semantically wrong acceptance/decoding can pass if it does not panic.
- **Impact:** Parser/protocol robustness claims are weaker than the test name suggests.
- **Root cause:** A bounded deterministic smoke was used in place of a distinct fuzz campaign/property suite.
- **Recommended direction:** Keep the smoke but add real fuzz/property targets with semantic oracles and corpus retention.
- **Related:** SYTUI-006.

### SYTUI-021 - Windows terminal interaction coverage is not equivalent to Unix PTY coverage

- **Category:** testing / platform interaction
- **Severity:** MEDIUM
- **Confidence:** High
- **Status:** CONFIRMED testing gap
- **Affected:** `.github/workflows/ci.yml:499-506`; `examples/sytui-pty-smoke/package.json`
- **Evidence:** Non-Windows executes the packed PTY workflow; Windows runs native failure controls and a separate ConPTY smoke with different assertions.
- **Expected:** ConPTY coverage asserts the same meaningful lifecycle/input/output guarantees where supported and documents intentional differences.
- **Actual:** Unsupported and untested semantics are not clearly separated.
- **Impact:** Windows terminal lifecycle/input/output regressions can evade the Unix-oriented behavioral contract.
- **Root cause:** Platform-specific smoke scripts evolved independently.
- **Recommended direction:** Define one cross-platform terminal behavior matrix and map PTY/ConPTY tests to it.
- **Related:** SYTUI-005, SYTUI-012, SYTUI-018.

### SYTUI-022 - A private custom-surface export is a real packed contract

- **Category:** architecture / package boundary
- **Severity:** LOW
- **Confidence:** High
- **Status:** CONFIRMED architectural concern
- **Affected:** `packages/sytui-core/package.json` export `./_private/custom-surface`; `packages/sytui-host-node/src/custom-surface.ts`; `native-custom-surface-session.ts`; `native.ts`
- **Evidence:** Host-node imports the private subpath in three modules, so it is required in the packed runtime closure.
- **Expected:** Cross-package runtime contracts are explicit and versioned as internal adapters or public contracts.
- **Actual:** A private-labeled export carries compatibility pressure.
- **Impact:** Core and host-node must evolve in lockstep, and consumers can accidentally depend on an implementation seam.
- **Root cause:** Custom-surface ownership spans semantic core and native host without a dedicated adapter boundary.
- **Recommended direction:** Keep the seam explicit during incubation; before publication, either formalize an internal adapter contract or relocate ownership based on measured reuse.
- **Related:** SYTUI-009, SYTUI-016.

### SYTUI-023 - Several ownership modules are high change-amplification units

- **Category:** architecture / maintainability
- **Severity:** LOW
- **Confidence:** High
- **Status:** CONFIRMED maintainability concern
- **Affected:** `crates/sytui-napi/src/lib.rs` (~3.7k lines); `session.rs` (~4.2k); engine `layout.rs` (~3.1k); `line_layout.rs` (~3.6k); terminal `key.rs` (~2.1k); host `native-orchestrator.ts`/`host-node.ts`; extension `supervisor.ts`
- **Evidence:** Large modules combine multiple state transitions, caches, failure paths, and protocol concerns despite clean package boundaries.
- **Expected:** Each large owner remains cohesive enough that likely changes and tests stay local.
- **Actual:** Lifecycle/layout changes require reasoning across thousands of lines and multiple sub-responsibilities.
- **Impact:** Review cost and regression risk are high; restoration and O(N) state findings live in these concentrations.
- **Root cause:** Package boundaries were established before internal responsibilities were split by measured cohesion.
- **Recommended direction:** Do not mechanically split. Use future bug/change clusters and ownership invariants to extract deep internal modules with existing contract tests.
- **Related:** SYTUI-001, SYTUI-002, SYTUI-003, SYTUI-010.

### SYTUI-024 - Deferred primitives retain a second, defective responsive model

- **Category:** dead/deferred architecture / maintainability
- **Severity:** LOW
- **Confidence:** High
- **Status:** CONFIRMED, deferred-only
- **Affected:** `packages/sytui-primitives/**`; active responsive code in `packages/sytui-ui/src/responsive.ts` and catalogue shell policy
- **Evidence:** The package explicitly says it is an internal deferred prototype and runtime boundary tests prevent public imports. Independent probes confirmed its `semanticHash` ignores content, rows can exceed viewport, raw borders overshoot width, and several nested collections are unbounded.
- **Expected:** Deferred experiments do not silently become a second maintained product contract.
- **Actual:** The package remains in workspace build/lint/test/pack surfaces with known divergence from active UI ownership.
- **Impact:** Ongoing maintenance cost and future accidental absorption risk; no current active-path runtime impact.
- **Root cause:** Prototype retention without removal/absorption decision.
- **Recommended direction:** Keep it quarantined; explicitly decide removal or measured absorption before publication. Do not spend active-path defect budget polishing it in place.
- **Related:** SYTUI-014.

### SYTUI-025 - Multiple restoration failures overwrite earlier diagnostics

- **Category:** reliability / diagnostics
- **Severity:** LOW
- **Confidence:** High
- **Status:** CONFIRMED
- **Affected:** `crates/sytui-terminal/src/lifecycle.rs:522-533`
- **Evidence:** Cleanup stores one `Option<TerminalIoError>`; a later cursor/synchronization cleanup error replaces the earlier one.
- **Expected:** All failed restoration intents remain observable while retry state is preserved.
- **Actual:** Retry intent survives, but diagnostics report only the last failure.
- **Impact:** Operators/debuggers can miss the first and potentially causal restoration failure.
- **Root cause:** Error aggregation is modeled as replacement rather than a bounded list/composite.
- **Recommended direction:** Return a bounded composite restoration error that preserves intent-specific failures.
- **Related:** SYTUI-001.

### SYTUI-026 - Test coverage is not instrumented or gated

- **Category:** testing governance
- **Severity:** LOW
- **Confidence:** High
- **Status:** CONFIRMED testing gap
- **Affected:** root/package Vitest configs, `package.json`, `.github/workflows/ci.yml`, Rust CI
- **Evidence:** No JS or Rust coverage reporter/threshold appears in the canonical gate.
- **Expected:** High-risk boundary/controller/lifecycle code has at least targeted coverage visibility or a justified equivalent mutation/contract gate.
- **Actual:** Large test count can grow while important paths remain unseen.
- **Impact:** Missing cases like SYTUI-003, SYTUI-007, and SYTUI-008 are harder to detect systematically.
- **Root cause:** The test strategy emphasizes contract breadth but does not measure which branches are exercised.
- **Recommended direction:** Add targeted coverage/mutation visibility for high-risk modules; avoid a single aggregate percentage as a correctness proxy.
- **Related:** SYTUI-018 through SYTUI-021.

## 20. Unconfirmed and needs-investigation findings

### SYTUI-U01 - Finalization can abandon retryable native terminal cleanup

- **Category:** reliability / native lifecycle
- **Severity:** HIGH
- **Confidence:** Medium-high
- **Status:** LIKELY; controlled stalled-worker/GC reproduction required
- **Affected:** `crates/sytui-napi/src/session.rs:1020-1112,1190-1230,2326-2350`; `terminal.rs:931-958`
- **Evidence:** `WorkerHandle::drop` cancels but requests restoration only if `try_join_finished` already reports quiescence. Otherwise the `JoinHandle` is detached and no explicit background reaper owns retry. Startup timeout stores a noop restoration owner while a real owner may be produced later.
- **Expected:** Finalization transfers cancellation, join, and eventual restoration to a nonblocking cleanup owner.
- **Actual:** If output/initialization stays blocked, the retry handle can disappear. Normal eventual worker exit may still restore, which is why this is not confirmed.
- **Potential impact:** Raw/alternate-screen state can survive until a blocked syscall returns or the process exits.
- **Likely cause:** Explicit `dispose` owns the strong lifecycle contract; finalization is best-effort and does not retain asynchronous join ownership.
- **Recommended investigation:** Fault-inject a worker that acquires terminal modes then stalls across GC/finalization; verify eventual restoration and process lease state.
- **Related:** SYTUI-001, SYTUI-002, SYTUI-019.

### SYTUI-U02 - Invalid `Stack.gap` fails late rather than at the convenience API

- **Category:** API robustness
- **Severity:** LOW
- **Confidence:** Medium
- **Status:** LIKELY
- **Affected:** `packages/sytui-ui/src/layout.ts:24-31`; core style validation
- **Evidence:** `cells` and `fraction` normalize values, but `Stack` forwards negative/nonfinite `gap` directly; core admission can reject it later.
- **Expected:** Convenience layout helpers consistently reject or normalize invalid numbers with a local error.
- **Actual:** Calculated invalid spacing may fail the complete render at a lower layer.
- **Recommended investigation:** Public renderer probes for `-1`, `NaN`, and `Infinity`, plus an API-policy decision on clamp versus fail.

### SYTUI-U03 - Document-editor resize may leave the caret outside its viewport

- **Category:** interaction / rendering
- **Severity:** MEDIUM
- **Confidence:** Medium
- **Status:** NEEDS INVESTIGATION
- **Affected:** `packages/sytui-controllers/src/document-editor-input.ts:229-238`; contrast `text-input.ts:330-357`
- **Evidence:** Document editor resize bounds viewport dimensions but does not visibly call a caret-reveal operation; text input does.
- **Potential impact:** Resize/navigation can show an active editor without its caret unless the host manually synchronizes scrolling.
- **Recommended investigation:** Render a long document, move caret off-origin, shrink both axes, and inspect viewport/cursor state through the public component renderer.

### SYTUI-U04 - Selection modifiers are accepted but lack range/toggle semantics

- **Category:** API / interaction completeness
- **Severity:** LOW
- **Confidence:** Medium
- **Status:** LIKELY design/DX concern
- **Affected:** `packages/sytui-controllers/src/selection.ts:168-182`
- **Evidence:** `ControllerInput` carries Shift/Meta/Alt, but selection movement ignores them and can report handled ordinary movement; keyboard cannot express range selection although programmatic toggle exists.
- **Potential impact:** Multi-select consumers implement parallel modifier logic and can misinterpret handled events.
- **Recommended investigation:** Confirm intended single-select versus multi-select controller contract and document/reject unsupported modifier combinations.

### SYTUI-U05 - Adapter write counts larger than the input are trusted

- **Category:** robustness / injected boundary
- **Severity:** LOW
- **Confidence:** Low-medium
- **Status:** NEEDS INVESTIGATION
- **Affected:** `crates/sytui-terminal/src/lifecycle.rs:453-458`
- **Evidence:** An injected `TerminalIo::write` can report more bytes than provided; offset is clamped rather than rejecting the invalid adapter result.
- **Potential impact:** Receipt/accounting can claim acceptance from a broken or malicious adapter. Normal OS adapters should not over-report.
- **Recommended investigation:** Add an adversarial injected-adapter contract test and decide whether the trait treats over-reporting as an IO invariant violation.

### Rejected or downgraded candidate claims

- **Zero-dimensional custom surfaces:** rejected as a defect. Independent probes showed 0x0 is consistently accepted across core, host, N-API, and semantic viewport boundaries. The native error wording claiming `1..=` is inconsistent and can be corrected as LOW documentation/error polish, but acceptance appears intentional.
- **Deferred primitives defects as active HIGH findings:** rejected. The defects are real but isolated in an explicitly deferred package with a runtime boundary test; they are consolidated as SYTUI-024 LOW.
- **Startup timeout always orphans restoration:** narrowed. Eventual normal worker exit can restore; only stalled/abandoned cleanup remains likely in SYTUI-U01.
- **Node 26 native test failures:** rejected as product defects because the package explicitly declares Node `<25` and fails closed with a remedy.

## 21. Positive findings and things SyTUI does particularly well

1. **Clear native/TypeScript responsibility split.** Rust does not execute application component callbacks; TypeScript does not own physical layout/rendering.
2. **Strong boundedness.** Protocol, parser, diagnostics, extensions, custom surfaces, virtual lists, caches, and event structures generally expose explicit limits.
3. **Fail-closed native loading.** Artifact checksum, provenance, attestation, target, platform, and API shape are verified before use.
4. **Explicit lifecycle state.** Normal disposal joins workers before restoration and treats uncertain output as requiring full-frame recovery.
5. **Strong Unicode foundation.** Unicode 17 grapheme/line-break corpora and focused CJK/combining capture probes passed.
6. **Good extension defense in depth.** Capability intersection, exact schema admission, bounded IPC, lifecycle gates, restart provenance checks, and OS isolation hooks are materially stronger than ordinary in-process plugins.
7. **Useful testing product.** The public headless/native renderer exposes frames, semantics, actions, user input, and diagnostics suitable for consumer tests.
8. **Candid incubation documentation.** Private status, runtime limits, native requirements, and unsupported cells are clearly stated rather than obscured.
9. **Strict types and immutable boundaries.** Public snapshots/elements are immutable, runtime JSON is closed/validated, and errors are typed/redacted.
10. **Coherent public authoring model.** Basic, form, and advanced packed consumers compiled through public packages without React, DOM, or internal imports.
11. **Rendering fundamentals held under attack.** Focused captures found correct nested geometry, clipping, overlays, Unicode handling, resizing, cursor invalidation, and empty states.
12. **Release tooling has strong intent.** Despite the missing private-plan provisioning contract, the gate checks package/spec/native/source/toolchain integrity thoroughly.

## 22. Cross-cutting systemic themes

### Ownership is strong between packages but sometimes incomplete inside a state transition

Package direction is clear. Problems occur where a transition spans multiple internal owners: terminal mode side effects versus restoration ownership; selection activation versus popup lifecycle; viewport placeholder identity versus resolved identity; public custom-surface text versus internal bookkeeping.

### Fail-closed design sometimes becomes false rejection rather than unsafe acceptance

Custom-surface budget conflation, keyed viewport lowering, unsupported Node refusal, and release-plan gating all fail closed. This is safer than silent corruption, but it can make valid workflows impossible. Correctness work should preserve fail-closed behavior while fixing ownership/identity/accounting.

### Incubation safeguards are real, but live repository closure still drifts

Private packages, exact pins, boundary tests, and release validators are strong. The unprovisioned private `PLAN.md`, toast export drift, and starter dependency mismatch show that fixture/contract coverage does not always validate fresh-clone consumer/release closure.

### Test breadth exceeds failure-path depth

Hundreds of tests cover many domains, yet specific unmodeled transitions produced serious findings. The next testing gains should target failure injection, concurrency election, keyed identity, state-machine postconditions, supported-platform parity, and semantic fuzz oracles rather than raw case count.

### Failure atomicity currently costs both complexity and performance

Whole-state cloning protects mutation atomicity but creates O(N) hot paths. Restoration code separately uses intent tracking but loses atomic cleanup ownership on acquisition/drop edges. Transaction design is therefore the most important shared architectural topic.

## 23. Prioritized recommendations

### Priority 0 - prevent terminal damage and unblock release validation

1. Make terminal acquisition/restoration exactly-once and failure-transactional (SYTUI-001, SYTUI-002).
2. Add deterministic rollback-failure and concurrent-drop tests before changing implementation.
3. Define secure private-plan provisioning so fresh-clone CI and `publish:dry-run` reach all gates (SYTUI-004).

### Priority 1 - close native finalization and interaction correctness

4. Reproduce and resolve nonquiescent GC/finalization cleanup ownership (SYTUI-U01).
5. Correct mismatched keyed viewport identity and add nested keyed/reorder tests (SYTUI-003).
6. Repair stream-safe key reading and event sequence ordering (SYTUI-005, SYTUI-006).
7. Make dialog focus and popup keyboard activation own complete transitions (SYTUI-007, SYTUI-008).
8. Define document-editor pointer and caret-reveal ownership (SYTUI-015, SYTUI-U03).

### Priority 2 - correct public contracts and resource semantics

9. Exclude or separately bound custom-surface profile/hash bookkeeping while preserving the documented combined semantic-plus-visual budget (SYTUI-009).
10. Align Radio/Switch props, toast exports, and starter offline inputs with actual behavior (SYTUI-014, SYTUI-016, SYTUI-017).
11. Use conservative terminal capability inference and add a defense-in-depth check for contract-violating size adapters (SYTUI-012, SYTUI-013).

### Priority 3 - remove measured scalability limits

12. Redesign mutation atomicity to avoid full engine clones, preserving failure semantics (SYTUI-010).
13. Add a safe revision/viewport no-op layout fast path and shared result storage (SYTUI-011).
14. Re-run end-to-end supported-Node native benchmarks after each change; do not optimize from Rust microbenchmarks alone.

### Priority 4 - strengthen verification and publication readiness

15. Add host-linked N-API sanitizer coverage and representative platform behavioral suites (SYTUI-018, SYTUI-019, SYTUI-021).
16. Separate deterministic no-panic smoke from real fuzz/property targets (SYTUI-020).
17. Add targeted coverage/mutation visibility for high-risk modules (SYTUI-026).
18. Resolve or remove the deferred primitives package before public release (SYTUI-024).
19. Split large modules only when changes/tests reveal stable internal ownership seams (SYTUI-023).

## 24. Suggested remediation order

1. **Write failing restoration tests** for every acquisition sub-operation, rollback failure, and concurrent final drop.
2. **Repair terminal ownership/restoration** and validate physical PTY teardown on supported POSIX and Windows hosts.
3. **Restore `publish:dry-run` closure** by securely provisioning canonical private release evidence in fresh-clone CI; do not repurpose `PLAN-2.md`.
4. **Fix mismatched JSX viewport identity** with focused keyed nested/reorder regression tests.
5. **Run the full supported-runtime gate** on Node 22 or 24 and record a clean baseline.
6. **Verify native finalization under stall/GC**; add a reaper/ownership design only if the reproduction confirms the risk.
7. **Repair controller postconditions** for dialog focus, popup closure, and document-editor pointer behavior.
8. **Repair boundary validation/accounting** for event order, key stream parsing, custom-surface budgets, size, and capabilities.
9. **Align public API/DX contracts** for UI props, toast controller exports, and offline starter inputs.
10. **Address measured O(N) paths** while preserving atomicity and validating end-to-end native latency.
11. **Expand high-risk test depth** across sanitizer, fuzz/property, platform behavior, captured rendering, and coverage/mutation visibility.
12. **Perform release-readiness cleanup** of deferred prototypes and large-module ownership only after correctness gates are green.

The audit recommends incremental containment and proof, not a rewrite. SyTUI's package/crate boundaries are sound enough to support staged remediation if terminal lifecycle and release/CI evidence provisioning are completed first, followed by identity and interaction correctness.
