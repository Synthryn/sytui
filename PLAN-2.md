# SyTUI Beta Improvement Plan

This file contains only deduplicated, executable product work promoted from
independent beta-testing evidence. Prioritize by user impact, evidence quality,
and cross-surface leverage rather than experiment order.

## BETA-003 - Establish equivalent host-backed large-list performance evidence

- **Status:** FIXING.
- **Problem:** E-014 reported seconds-long SyTUI large-list operations, but an
  independent reproduction measured the shipped SyTUI virtual-list model in
  4.0–5.5 ms and confirmed bounded reads/rows. Neither comparison is decisive:
  E-014 used materially different framework paths, while V003 compared the
  SyTUI model boundary against OpenTUI's native test renderer through an
  authored window adapter. A fair host-to-host benchmark is missing.
- **Evidence:** E-014 retained three alternating runs and viewed 80x24/20x12
  frames. V003 independently ran three alternating processes per framework
  over 10,000 rows, 40 updates, 180 moves, a jump to row 9,876, and six
  resizes. SyTUI averaged 4.880 ms with 970 item/key reads and at most 32 rows;
  OpenTUI averaged 78.573 ms through its native test renderer and adapter. V003
  explicitly rated the end-to-end comparison uncertain.
- **Affected area:** Selection indexing, retained reconciliation, virtualized
  list/data-grid composition, layout, and test-renderer observability.
- **Severity / priority:** P2 / high evidence priority; do not redesign from
  the contradictory measurements.
- **Recommended direction:** Add a deterministic host-backed SyTUI frame
  harness at the same rendering boundary as the OpenTUI control. Reuse one
  equivalent lazy/window adapter and warm persistent processes, then report
  median/p95 phase latency, native RSS, row/read bounds, and rendered frames.
  Only promote a concrete optimization after the phase profile identifies it.
- **Originating experiments:** E-014.
- **Independent evidence:** 2 reporters with three repeated runs per framework;
  the results disagree because the exercised rendering boundaries differ.
- **OpenTUI comparison:** No renderer-speed winner is established. SyTUI's
  bounded lazy model is independently confirmed; OpenTUI's native renderer was
  only exercised on the V003 side.
- **Validation criteria:** Hermetic equivalent-boundary benchmark with raw
  fixtures/environment metadata; at least 10,000 logical rows, streaming, 180
  moves, pointer jump, resize storm, and 20-column output; warm median/p95
  phases and native memory; preserved lazy read/materialized-row bounds; viewed
  equivalent frames; independent reviewer confirms semantic parity.
- **Correction evidence (2026-08-30):** `large-list-host.ts` now launches the
  repository canonical native control through a separate Node 22 process using
  a bounded JSON stdin/stdout boundary. The control keeps one native session
  across warmup and measured samples, consumes the exact frozen fixture and all
  227 operations, reports raw fixture/environment data, phase samples with
  median/p95/max, process RSS, read/materialization bounds, and ten validated
  checkpoints. The host invokes `runLargeListControlAdapter(...)` on the
  process result, binds request identity and fixture/operation digests to the
  resolved executable and working directory, compares every semantic row
  witness, and emits `comparison: "verified"` only after both native hosts
  prove parity. Consistency hashes are not treated as process attestation.
- **Fresh validation (2026-08-30):** Supported Node 22.23.2 ran
  `node --import node_modules/tsx/dist/loader.mjs benchmarks/run.ts --large-list
  --focused` successfully. The JSON report contained `comparison: "verified"`,
  `semanticParity: "verified"`, 227 operations, ten checkpoints, and both
  80x24 and 20x8 representative frames for SyTUI and the external control; the
  viewed captures showed matching active and adjacent rows at both widths.
  Targeted control and benchmark tests, TypeScript checking, oxfmt, and
  warnings-denied oxlint pass on this worktree.
- **Remaining fresh validation:** The full repository `npm run check` and an
  independent review of the committed process-boundary evidence remain
  required before changing this item from `FIXING`; no OpenTUI speed claim is
  made by the canonical control.

## BETA-004 - Finish cleanup after terminal output failure

- **Problem:** When the injected public output stream throws, the operation and
  `close()` both throw the same coarse error, no close report is returned, and
  caller input/output listeners remain attached after the caught close failure.
- **Evidence:** E-018 repeatedly observed the same write count, listener sets,
  errors, and forced-exit requirement with deterministic injected streams.
- **Affected area:** Facade/host lifecycle, failed-write recovery, listener
  ownership, and public close reporting.
- **Severity / priority:** P1 / high; lifecycle and embedding reliability.
- **Recommended direction:** Make failed-write teardown idempotent and
  listener-safe even when the output is dead. Preserve a redacted stable stage
  and cleanup-completeness result so callers can safely retry or exit.
- **Originating experiments:** E-018.
- **Independent evidence:** 1 reporter with repeated deterministic probes.
- **OpenTUI comparison:** No equivalent faulting-writer experiment exists yet;
  do not infer comparative superiority.
- **Validation criteria:** Hermetic throwing-stream tests cover start,
  invalidate, close retry, listener removal, source disposal, and terminal
  restoration; a fresh validator runs the public probe without forced exit.

## BETA-006 - Mount custom surfaces in the public UI tree

- **Problem:** The bounded custom-surface descriptor carries valuable alt text,
  semantic owners, hit owners, and validated runs, but `createAppSource.render`
  accepts only `UIElement` and exposes no high-level node that mounts the
  descriptor. E-020 had to convert runs back to text and recreate hit targets.
- **Evidence:** Equivalent SyTUI/OpenTUI visualization modules and viewed
  truecolor/ANSI16/mono/light/narrow captures in E-020.
- **Affected area:** Custom rendering, UI catalogue/facade, semantic action
  ownership, theming, and testing.
- **Severity / priority:** P1 / high; missing capability blocks visualization-
  heavy apps.
- **Recommended direction:** Add a public mountable custom-surface UI node that
  preserves identity, bounded cells/runs, resolved palette/capability input,
  accessible fallback, and hit-owner action routing. Do not expose an unsafe
  unbounded pixel/cell escape hatch.
- **Originating experiments:** E-020.
- **Independent evidence:** 1 direct side-by-side implementation.
- **OpenTUI comparison:** OpenTUI's supported `Renderable`/`OptimizedBuffer`
  path was directly mountable and won this workflow, but lacked SyTUI's
  semantic ownership contract.
- **Validation criteria:** Packed public example implements the control room
  without descriptor-to-text or duplicate buttons; pointer and keyboard parity,
  theme/color-depth fallbacks, semantic summary, resize, and 20-column captures
  pass under a fresh independent validator.

## BETA-007 - Keep every command reachable in compact layouts

- **Problem:** Twelve independently authored SyTUI apps remained stable at narrow
  widths but lost or clipped important actions, legends, labels, or details.
  The framework supplies viewport data but no shared compact command/overflow
  recipe that preserves interaction completeness.
- **Evidence:** Viewed 20-32-column captures from E-009, E-013, E-021, E-025,
  E-029, E-034, E-039, E-041, E-042, E-044, E-049, and E-053. Repeated
  failures include hidden retry/cancel/approval/error actions, incomplete
  legends, clipped status, unusable wide-schema record expansion, and lost
  save/resize/history routes. E-053's exact 20x10 filesystem view retains one
  row and one action while omitting selection, error, refresh, churn, and batch
  routes present in the wide state.
- **Affected area:** AppShell/catalogue layout, KeyboardLegend, forms, overlays,
  compact interaction patterns, and responsive documentation.
- **Severity / priority:** P2 / high leverage design flaw, not an automatic-
  layout correctness bug.
- **Recommended direction:** Provide shared focus-driven compact panels or a
  bounded scroll/drawer pattern, explicit legend overflow policy, and examples
  that keep every action reachable down to 20 columns.
- **Originating experiments:** E-009, E-013, E-021, E-025, E-029, E-034,
  E-039, E-041, E-042, E-044, E-049, E-053.
- **Independent evidence:** 12 reporters with independently viewed narrow
  artifacts.
- **OpenTUI comparison:** E-016 and E-019 demonstrated complete authored narrow
  fallbacks, while E-040 and E-043 showed manually projected or clipped compact
  workspaces. OpenTUI also leaves this policy largely to the application.
- **Validation criteria:** Shared public recipe/component passes keyboard and
  pointer access to every advertised action at 20x8, 20x16, 32x14, and wide
  layouts; focus restoration, cancellation, scrolling, and legends are tested.

## BETA-008 - Composite modal text captures with occlusion

- **Problem:** Modal `captureText()` output retains covered background glyphs,
  producing merged titles and interleaved board content even though modal focus
  scopes and inertness are correct.
- **Evidence:** E-023 viewed inventory/help captures and exact text artifacts.
- **Affected area:** Testing text capture and overlay compositing.
- **Severity / priority:** P2 / medium; diagnostic fidelity.
- **Recommended direction:** Composite overlay-owned blank/background cells or
  explicitly produce an overlay-aware structural capture rather than merging
  visible layers without occlusion.
- **Originating experiments:** E-023.
- **Independent evidence:** 1 reporter, 2 separate modal states.
- **OpenTUI comparison:** OpenTUI overlays in E-019 and E-024 produced readable
  captured frames.
- **Validation criteria:** Nested modal, transparent region, resize, close, and
  focus-return tests compare text capture with the visible cell frame; a fresh
  viewer confirms no covered text survives.

## BETA-009 - Make named style conditions type-sound

- **Problem:** The bounded `className` and non-optional `cx` correction passes
  packed strict consumers, but the public named-condition template accepts
  empty and colon-containing prefixes such as `@:bg-accent` that the runtime
  utility parser rejects.
- **Evidence:** E-017's original TS2820 proof, V009B's passing packed consumer,
  and routine batch review with concrete compile/runtime counterexamples.
- **Affected area:** JSX/facade style token types and compile-time negatives.
- **Severity / priority:** P2 / medium; strict typing must not accept values that
  fail during rendering.
- **Recommended direction:** Require a non-empty, colon-free valid condition
  identifier or derive the prefix from the declared condition vocabulary while
  preserving valid forms such as `@compact:bg-accent`.
- **Originating experiments:** E-017; review R-BETA-A.
- **Independent evidence:** 1 beta consumer, 1 packed validator, and 1 reviewer.
- **OpenTUI comparison:** OpenTUI accepts ordinary style objects but offers a
  less semantic theme contract; no equivalent named-condition type exists.
- **Validation criteria:** Clean strict consumers accept valid named conditions
  and reject bare `@`, empty, embedded-colon, invalid-identifier, whitespace,
  invalid-token, and overlong sequences; runtime/type vocabulary agrees without
  assertions or suppressions.

## BETA-010 - Publish the extension happy path and field diagnostics

- **Problem:** The packed public APIs can construct, admit, run, restart, and
  close an extension, but developers cannot discover the accepted
  capability/import vocabulary or the contract-range and provenance-binding
  recipe from packed declarations/docs. Malformed nested values return typed
  category-level failures without the invalid field path.
- **Evidence:** E-011's packed strict consumer exposed the initial friction.
  V010 corrected two fixture mistakes from repository-owned known-good
  fixtures, then passed declarative load, component admission, opaque runner
  construction, start, typed trap, restart, and close in 2 offline tests.
  Mutations at four nested paths returned typed actionable categories but no
  path; accepted capability/import IDs were only discoverable in private tests.
- **Affected area:** Extension SDK/host public builders, declarative manifests,
  capability identifiers, runtime diagnostics, and docs.
- **Severity / priority:** P2 / high adoption leverage; independently confirmed
  documentation/discoverability and diagnostic gaps.
- **Recommended direction:** Publish one canonical packed-consumer recipe (or
  exported fixture builder) covering contract-range alternatives, artifact
  identity/provenance binding, and the supported capability/import vocabulary.
  Add redaction-safe JSON-pointer field diagnostics while preserving typed
  codes, remedies, and retryability. Do not add a builder merely to repair the
  now-refuted constructibility claim.
- **Originating experiments:** E-011; packaging context from E-026.
- **Independent evidence:** 2 consumers. V010 refuted the construction blocker
  after fixture correction and confirmed the remaining two gaps.
- **OpenTUI comparison:** OpenTUI's React slot plugin was straightforward to
  package in E-026 but has weaker semantic admission/security contracts.
- **Validation criteria:** A clean packed consumer follows only shipped public
  material to construct one valid package and exercise admission/full
  lifecycle; nested mutations receive field-specific typed errors; supported
  identifiers are discoverable without private tests; no manual guesswork is
  required for the contract range or provenance binding.

## BETA-011 - Lease and restore the terminal for external tools

- **Problem:** The external-editor adapter validates a caller handoff but the
  high-level app exposes no safe way to release owned raw/alternate-screen
  terminal modes around an external editor and then reacquire or restore them.
  A realistic editor workflow cannot be completed through the public facade.
- **Evidence:** E-029 completed deterministic mode-0600 temporary-file, child
  IPC, commit, rollback, stale-conflict, cancellation, cleanup, recovery,
  pointer/keyboard, and resize paths. Six native-render captures were accepted
  and the wide, handoff, rollback, and 20-column states were viewed. Its
  suspend/resume entries were intentionally only application-model events;
  there was no public terminal-ownership operation to invoke.
- **Affected area:** High-level app lifecycle, terminal ownership, suspend/
  resume restoration, external-editor adapter, abort handling, and embedding.
- **Severity / priority:** P1 / high; missing capability blocks a common
  keyboard-heavy application workflow and unsafe workarounds risk a damaged
  terminal.
- **Recommended direction:** Add a release-once, abort-aware public takeover
  lease such as `app.takeover.run({ kind: "external-editor" }, callback)`. It
  must settle output, release only modes SyTUI owns, prevent ordinary rendering
  during the lease, and either reacquire the same session or restore it before
  returning a typed redacted receipt. The caller continues to own process and
  filesystem authority. Document secure spawning, mode-0600 temporary files,
  cancellation, stale revisions, rollback, and cleanup; do not spawn editors
  implicitly.
- **Originating experiments:** E-029.
- **Independent evidence:** 1 complete focused workflow with an exact public
  ownership boundary; requires fresh lifecycle/security validation.
- **OpenTUI comparison:** No equivalent external-editor control has been run;
  do not infer comparative superiority.
- **Validation criteria:** A packed public consumer launches a deterministic
  fake editor without a shell, proves raw/alternate-screen release and
  reacquisition, blocks concurrent frame/input admission safely, propagates
  abort and child failure, restores the terminal on every path, leaves no
  listeners/files/processes, preserves caller authority, and passes a fresh
  PTY validator that views before/handoff/after/error/20-column states.

## BETA-012 - Make the untouched starter a passing conformance fixture

- **Problem:** A fresh generated packed consumer is red on its advertised input
  paths. The untouched headless test rejects its first ArrowRight route;
  `renderComponent` does not discover the generated `createInputRef`, requiring
  unmanaged action policy plus a numeric semantic-node binding; and native Node
  22 Tab/Enter exits with duplicate redacted application failures.
- **Evidence:** E-034 committed the generator's untouched 8-file baseline,
  built/packed/installed the documented 10-package closure offline, and retained
  exact supported-runtime build/test results plus first-run, interaction-crash,
  and 20-column PTY transcripts. Its modified app passes Node/Bun checks only
  after the advanced testing workaround, proving the install is otherwise viable.
- **Affected area:** Starter generator, packed-consumer gate, test/runtime input
  attachment parity, controller routing, native error aggregation, and adoption
  documentation.
- **Severity / priority:** P1 / immediate adoption blocker; a generated project
  must not teach or assert a path that fails before user modification.
- **Recommended direction:** Turn the untouched generated output into a
  repository-owned packed-consumer conformance fixture. Make headless rendering
  share the facade's actual attachment discovery and semantic routing so no
  numeric scene IDs or unmanaged-action escape hatch is required. Root-cause
  the physical Tab/Enter aggregate at its input/lifecycle source and deduplicate
  owned failures without weakening redaction. Gate packing on this fixture for
  every supported runtime; surface the starter in the root quick start and show
  `--name` in the invalid-directory remedy.
- **Originating experiments:** E-034; related physical-input evidence E-013.
- **Independent evidence:** 1 clean packed-consumer adoption run; fresh
  untouched generation reproduction is required before implementation closes.
- **OpenTUI comparison:** No equivalent generator trial exists; do not make a
  competitive claim.
- **Validation criteria:** Generate into an empty external directory, install
  only packed public archives offline, and pass untouched build/typecheck/lint/
  format/tests on every supported Node line. Headless ArrowRight, click/fill,
  keyboard activation, pointer activation, resize, and cleanup use no private
  package, scene coordinate, unmanaged action, or numeric node ID. A real PTY
  Tab/Shift+Tab/Enter/Escape flow exits cleanly and produces viewed wide and
  20-column states with actionable non-duplicated developer diagnostics.

## BETA-014 - Give query-backed DataGrid an asynchronous lifecycle

- **Problem:** `DataGridQueryReader` receives an `AbortSignal` but can return
  only a synchronous result. Real database/server/worker queries require every
  app to build request generations, abort, stale suppression, loading/error
  state, cached page adaptation, subscriptions, and disposal around the grid.
- **Evidence:** E-031 exercised 100,000 logical rows, delayed filter/sort,
  ignored abort, out-of-order completion, stable selection, sparse disabled
  rows, pointer mapping, resize, and 20 columns. Six tests and six viewed states
  passed; only 16 rows were materialized, while the full async coordinator was
  application glue because the public reader type cannot return a promise.
  E-044 independently recreated abort/generation/stale-suppression/loading/
  error/disposal for asynchronous completion because Combobox also accepts
  only caller-published items and lifecycle state.
- **Affected area:** DataGrid query source contract, controller lifecycle,
  cancellation, retained page/selection identity, loading/error semantics,
  disposal, and testing/debug inspection.
- **Severity / priority:** P1 / high; the synchronous seam blocks the realistic
  data source implied by its own cancellation signal.
- **Recommended direction:** Add a retained async query resource with a
  discriminated `idle | loading | ready | error` snapshot and explicit
  `request(query)`/`dispose()` ownership. Abort superseded work, discard every
  stale completion even when the backend ignores abort, retain the previous
  bounded page/focus while busy, and expose request generation/discard counts
  to testing diagnostics. Preserve the current synchronous reader as a simple
  fast path or compatibility adapter, with one canonical offset/limit/active-ID
  vocabulary. Keep grid paging and selection policy local, but identify the
  bounded async-resource portion explicitly so a later second consumer can
  reuse it without importing DataGrid.
- **Originating experiments:** E-031; cross-surface lifecycle evidence E-044.
- **Independent evidence:** 2 focused query-backed apps across DataGrid and
  completion, with deterministic stale/abort races and viewed captures.
- **OpenTUI comparison:** E-014/V003 controls do not exercise equivalent async
  query ownership; no competitive conclusion is claimed.
- **Validation criteria:** Hermetic delayed/failed/abort-ignoring sources prove
  latest-only publication, bounded reads/materialized rows, retained selection
  and focus, disabled-row safety, loading/error/retry/cancel, pointer/keyboard
  parity, resize storms, disposal, and 20-column output. A fresh packed consumer
  uses no application generation/cache adapter and views all key states.

## BETA-015 - Emit a readable visual diagnostic artifact

- **Problem:** Structurally valid diagnostic PNGs render every non-space glyph
  as a solid colored cell. They prove occupancy and paint colors but cannot
  support required visual review of wording, glyph shape, wrapping, clipping,
  or Unicode without a separate text artifact.
- **Evidence:** E-034 viewed four valid PNG/text pairs and E-031 independently
  viewed six; both had to use text companions for wording. The orchestrator
  viewed E-034 success and 20-column PNGs and confirmed the solid blocks. V001
  separately proves current PNG decoding, bounds, hashes, and determinism, so
  this is a fidelity gap rather than a reopened encoding bug.
- **Affected area:** `@sytui/testing` diagnostics, visual regression workflow,
  Unicode/wide-character review, and beta evidence capture.
- **Severity / priority:** P2 / high tooling leverage.
- **Recommended direction:** Keep the deterministic cell-map PNG contract, but
  add a first-class readable artifact (for example a bounded SVG/HTML capture)
  that preserves exact cell backgrounds/styles and emits escaped glyph text,
  cursor, and clipping boundaries. State font/rendering limitations explicitly;
  do not pretend platform glyph rasterization is pixel-hermetic. Bundle it with
  the exact text/cell manifest and make the repository viewer accept it.
- **Originating experiments:** E-031, E-034; structural context V001.
- **Independent evidence:** 2 independent testing workflows plus orchestrator
  artifact inspection.
- **OpenTUI comparison:** OpenTUI character frames were readable in E-010,
  E-012, E-016, E-019, E-022, E-024, and V003, although pixel rendering is also
  environment-dependent.
- **Validation criteria:** Wide, 20-column, styled, focused, clipped, combining,
  CJK-wide, emoji, bidi, modal, and transparent-overlay fixtures produce a
  bounded readable artifact plus exact text/cell metadata; escaping prevents
  markup injection; privacy/redaction, hashes, and limits remain deterministic;
  independent viewers can review wording and layout without source access.

## BETA-016 - Normalize and document component-test key routes

- **Problem:** `renderer.user.keyboard("Tab")` succeeds as a call but is
  unhandled, lowercase `"tab"` advances focus, every tested Shift+Tab spelling
  is silently unhandled, and undocumented `"previous"` moves focus backward.
  Enter/Escape accept both cases. Callers cannot infer a consistent canonical
  vocabulary from the permissive public string type or returned receipt.
- **Evidence:** E-033 first observed Tab casing. V022 independently packed the
  current public API under Node 22 and retained exact compile/runtime evidence,
  receipts, and focus identities for Tab/tab, Shift+Tab string/object variants,
  previous, Enter, and Escape. It also corrected the original shorthand:
  `pressKey` is not public; `renderer.user.keyboard` is the failing path.
- **Affected area:** `@sytui/testing` input normalization, focus traversal,
  keyboard receipts, public key vocabulary, docs, and generated starter tests.
- **Severity / priority:** P1 / high; silent unhandled success makes common
  focus-navigation tests unreliable and contributes to BETA-012's red starter.
- **Recommended direction:** Define one closed documented key vocabulary shared
  with runtime key normalization. Normalize familiar case-insensitive named
  keys, represent modifiers structurally, support Shift+Tab as reverse focus,
  and either remove `previous` or document it as an explicit semantic test
  action rather than a physical key. Unknown keys must return an actionable
  typed unhandled reason without rewriting the caller event in receipts.
- **Originating experiments:** E-033; independent validator V022; related
  starter evidence E-034.
- **Independent evidence:** 2 reporters plus an exact packed conformance matrix.
- **OpenTUI comparison:** E-030 showed OpenTUI exposes raw key events and leaves
  chord semantics to apps; no equivalent case-normalization claim is made.
- **Validation criteria:** Packed tests cover canonical and case variants for
  Tab, Shift+Tab, arrows, Home/End, Enter, Escape, Space, printable text, and
  modifiers; runtime and component-test routes agree; unknown names fail
  actionably; focus/commands and receipts remain deterministic; the untouched
  starter no longer needs an undocumented spelling.

## BETA-017 - Add semantic cell and range interaction

- **Problem:** Two unrelated dense two-dimensional applications had to own
  active-cell identity, range anchors, two-axis viewport state, coordinate hit
  testing, keyboard/pointer parity, and semantic projection outside SyTUI.
- **Evidence:** E-039 implemented spreadsheet cell/range selection, rectangular
  paste, dual-axis scrolling, and edit transactions around row-oriented
  DataGrid. E-046 independently implemented synchronized hex/ASCII byte ranges
  and decoded-field mapping with manual pointer coordinates across 10,000
  packets. Fourteen native states were independently viewed.
- **Affected area:** DataGrid/controller semantics, bounded custom surfaces,
  hit testing, accessibility, virtualization, and responsive layout.
- **Severity / priority:** P2 / high; a confirmed cross-domain missing
  capability blocks dense editors and inspectors.
- **Recommended direction:** Add one bounded semantic cell/range controller or
  selectable-grid contract with stable row/column/cell IDs, anchor and extent,
  two-axis viewport ownership, virtual visible-range reads, decoded/domain
  range mapping, and shared keyboard/pointer action receipts. Integrate with
  BETA-006's bounded custom-surface mount rather than exposing raw unbounded
  coordinate rendering, and keep spreadsheet formulas or byte parsing outside
  the framework.
- **Originating experiments:** E-039, E-046.
- **Independent evidence:** 2 distinct applications and 14 viewed native
  states, including stress, malformed data, range interaction, and 20 columns.
- **OpenTUI comparison:** Direct retained renderables made bespoke painting
  faster in E-046, but OpenTUI also required manual compound-surface pointer
  mapping and supplied no semantic range controller.
- **Validation criteria:** Clean packed spreadsheet and binary-inspector
  consumers use the same public controller without coordinate arithmetic;
  keyboard/pointer range parity, stable identity, accessibility, virtual read
  bounds, resize, malformed data, scrolling, and 20-column captures pass under
  fresh independent validation.

## BETA-018 - Stack notifications without visual or hit-test occlusion

- **Problem:** `ToastStack` represents every notice as a separate same-origin
  system overlay. Two or more notices occupy identical geometry and z-index,
  so only the newest is painted and pointer-reachable even though all remain in
  the semantic tree and keyboard traversal can reach a covered dismiss action.
- **Evidence:** E-054 first encountered self-occlusion in a timed notification
  center and replaced public Toasts with inline Panels. V037 then reproduced
  one, two, and four notices with public `ToastStack` and direct `Stack`
  composition at 80 and 20 columns: all sibling overlay roots resolved to
  `(0,0)` with identical dimensions/z-index, final frames contained only the
  newest notice, keyboard Escape reached the first semantic dismiss action,
  and a click at its bounds hit the last notice instead. Thirty-six exact
  text/ANSI/PNG/geometry artifacts were retained and representative PNGs were
  independently viewed.
- **Affected area:** Toast/ToastStack composition, overlay planning, native
  paint geometry, hit testing, focus/action parity, and visual diagnostics.
- **Severity / priority:** P1 / high; documented queued notifications become
  invisible and pointer-inaccessible while semantic input targets disagree
  with the visible surface.
- **Recommended direction:** Make `ToastStack` own one bounded system overlay
  containing normal-flow non-overlay toast bodies with stable per-item action
  identities, or add an explicit sibling-overlay stacking contract propagated
  consistently through layout, native paint, hit geometry, and semantics. Keep
  independently authored `Toast` overlays overlay-like unless a broader public
  placement contract is deliberately introduced.
- **Originating experiments:** E-054; focused regression V037.
- **Independent evidence:** 2 independent reporters; V037 covered 12 public
  render cases, exact geometry/native witnesses, and keyboard/pointer routing.
- **OpenTUI comparison:** E-055 also required application-owned overlay/timer
  policy, but its authored notification stack produced seven readable viewed
  frames. This does not establish a general overlay winner.
- **Validation criteria:** One, two, four, and bounded-overflow notification
  queues at 20 and 80 columns render every retained notice at distinct visible
  geometry; keyboard and pointer dismiss/action routes resolve the same stable
  item; gaps, eviction, resize, focus pause/return, announcements, transparent
  regions, captureText/native frames, and close cleanup pass. A fresh packed
  consumer views wide and 20-column states with no application positioning.

## BETA-019 - Add a controlled semantic Tree and editable Outline model

- **Problem:** Two independent hierarchy-heavy applications had to recreate
  stable visible-row projection, expansion/selection state, lazy/error rows,
  transactional reorder/reparent/indent/outdent, inline editing, undo/redo,
  stale-revision rollback, semantic row actions, global cell hit mapping, and
  pointer capture outside SyTUI. The generic catalogue can display nested text
  but supplies no controlled Tree/Outline interaction contract.
- **Evidence:** E-053 built a real-filesystem recovery navigator with lazy
  directories, symlink-cycle and permission errors, churn, preview, safe batch
  selection, pointer/keyboard input, and 20-column output. It needed eight
  hard-coded command buttons rather than semantic tree-item actions. E-056
  independently built a 65-row nested editor with multi-selection, keyboard
  moves, pointer reparenting, Unicode rename, undo/redo, and conflict rollback;
  its application mapped global cells and pointer IDs to rows. Fifteen exact
  native/native-backed states were viewed across the two experiments.
- **Affected area:** Tree/outline controllers, virtual visible-row projection,
  selection/focus, lazy loading/error recovery, semantic pointer routing,
  transactional editing, accessibility, and responsive composition.
- **Severity / priority:** P2 / high; this is a repeated missing primitive for
  navigation and editing workflows, with fragile resize-dependent hit logic.
- **Recommended direction:** Add one bounded controlled Tree foundation with
  stable item IDs, parent/child projection, expand/collapse, single/multiple
  selection, focused visible row, lazy/loading/error states, virtual row reads,
  and discriminated keyboard/pointer operations. Layer optional Outline editing
  receipts for reorder/reparent/indent/outdent, rename, cancellation, revision
  conflict, and undo ownership without baking filesystem or document policy
  into the framework. Resolve pointer actions to item/drop identities rather
  than exposing scene IDs or requiring application coordinate arithmetic.
- **Originating experiments:** E-053, E-056.
- **Independent evidence:** 2 distinct applications, green deterministic
  filesystem/editor tests, and 15 viewed wide/error/interaction/20-column
  states.
- **OpenTUI comparison:** E-053's OpenTUI control also manually mapped rows,
  but its native character-frame renderer made low-level prototyping direct.
  E-056 found OpenTUI documents drag/drop target delivery that would remove
  part of SyTUI's global-cell mapping; no broader performance claim is made.
- **Validation criteria:** Clean packed filesystem navigator and editable
  outline consumers share the same public Tree foundation without hard-coded
  action buttons, scene IDs, or coordinate arithmetic. Lazy/error/churn,
  stable selection/focus, multi-select, keyboard and pointer expand/activate,
  captured reorder/reparent, cancel, stale-revision rollback, resize, virtual
  read bounds, accessibility, and complete 20-column commands pass under fresh
  independent validation with viewed artifacts.
