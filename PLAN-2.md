# SyTUI Beta Improvement Plan

This file contains only deduplicated, executable product work promoted from
independent beta-testing evidence. Prioritize by user impact, evidence quality,
and cross-surface leverage rather than experiment order.

## BETA-002 - Contain terminal styles across incremental repaint boundaries

- **Problem:** After Tab and Enter update a focused component, inverse styling
  leaks from the focused button into the badge, description, divider, and
  metrics even though the inspector assigns inverse only to the button span.
- **Evidence:** E-017 viewed initial/interaction PTY images plus the matching
  inspector paint spans reproduce the native/inspector disagreement.
- **Affected area:** Native incremental ANSI output and dirty-span style state.
- **Severity / priority:** P1 / immediate; high-confidence rendering bug.
- **Recommended direction:** Restore or explicitly reset SGR state at every
  dirty-span/write boundary and make native output parity testable against the
  inspector's exact style ownership.
- **Originating experiments:** E-017.
- **Independent evidence:** 1 reporter with independent PTY and inspector
  artifacts; fresh reproduction is required before closure.
- **OpenTUI comparison:** No equivalent style leak appeared in the viewed
  OpenTUI interaction captures.
- **Validation criteria:** A minimal native PTY regression reproduces the old
  leak, then proves only the focused cells are inverse after incremental state
  updates, focus moves, resize, and full repaint. A fresh validator views the
  before/after terminal captures.

## BETA-003 - Establish equivalent host-backed large-list performance evidence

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

## BETA-005 - Preserve pointer metadata in dispatched action contexts

- **Status:** FIXING.
- **Problem:** Captured drag receipts contain phase, coordinates, deltas, and
  capture state, while the corresponding public `UIActionContext` seen by the
  action handler omits `pointer`. Apps must duplicate routing through
  `onCommand` to implement drag behavior.
- **Evidence:** E-023 records two action contexts and matching captured
  move/release receipts in one deterministic manifest.
- **Affected area:** Action dispatch, pointer normalization, component testing,
  and runtime/testing parity.
- **Severity / priority:** P1 / high for pointer-heavy applications.
- **Recommended direction:** Construct observer receipts and action contexts
  from one immutable normalized pointer record; keep the documented pointer
  fields identical across both paths.
- **Originating experiments:** E-023; related hover-target friction in E-009.
- **Independent evidence:** 1 direct reporter plus 1 related pointer-metadata
  report; the exact omission needs fresh validation.
- **OpenTUI comparison:** E-024 verified real SGR drag, while its test helper had
  a separate release-suffix defect; both toolkits need pointer conformance tests.
- **Validation criteria:** Press/move/release/cancel and captured/out-of-bounds
  tests assert exact pointer equality between receipt and action context, then a
  fresh tactical app removes its `onCommand` workaround.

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

- **Problem:** Four independently authored SyTUI apps remained stable at narrow
  widths but lost or clipped important actions, legends, labels, or details.
  The framework supplies viewport data but no shared compact command/overflow
  recipe that preserves interaction completeness.
- **Evidence:** Viewed 20-32-column captures from E-009, E-013, E-021, and
  E-025. E-013 hid retry/cancel; E-021 hid approval/question/error actions;
  E-009 clipped most legend entries; E-025 hid lower form actions.
- **Affected area:** AppShell/catalogue layout, KeyboardLegend, forms, overlays,
  compact interaction patterns, and responsive documentation.
- **Severity / priority:** P2 / high leverage design flaw, not an automatic-
  layout correctness bug.
- **Recommended direction:** Provide shared focus-driven compact panels or a
  bounded scroll/drawer pattern, explicit legend overflow policy, and examples
  that keep every action reachable down to 20 columns.
- **Originating experiments:** E-009, E-013, E-021, E-025.
- **Independent evidence:** 4 reporters and 4 viewed narrow artifacts.
- **OpenTUI comparison:** E-016 and E-019 demonstrated complete authored narrow
  fallbacks; OpenTUI also leaves the policy largely to the application.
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

## BETA-009 - Align strict `className` types with documented composition

- **Problem:** A documented-style multi-token literal such as
  `"col gap-1 bg-canvas"` fails strict TypeScript; the workaround requires
  `cx(...)` plus a guard because its result can be `undefined` even with a
  statically non-empty first token.
- **Evidence:** E-017 strict compiler fixture and preserved TS2820 log.
- **Affected area:** Public UI styling types, `cx`, documentation, and component
  package authoring.
- **Severity / priority:** P2 / medium DX defect.
- **Status:** FIXING.
- **Recommended direction:** Either accept bounded valid token sequences in the
  public type or update every example to the required composition API. Add a
  non-empty overload that cannot return `undefined`.
- **Originating experiments:** E-017.
- **Independent evidence:** 1 reporter with minimal strict compile proof.
- **OpenTUI comparison:** OpenTUI accepts ordinary style objects but provides a
  less semantic theme contract.
- **Validation criteria:** Exact documented examples compile in a clean strict
  consumer; invalid tokens still fail; no assertion or suppression is needed.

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

## BETA-013 - Remove the populated StatusBar empty-state prefix

- **Problem:** `StatusBar` prepends `no status` even when callers provide
  populated items, so valid state begins with an empty-state claim and valuable
  compact output is consumed by misleading text.
- **Evidence:** E-029 captured `no status | state: idle | revision: 1 | outcome:
idle`. E-034 independently captured `no status status: ready | target:
staging` and the 20-column `no status status: of`. The artifacts and exact
  text captures were independently viewed. The source-level reproduction traced
  the prefix to `AppShell` wrapping an already-populated `StatusBar` as an empty
  outer bar; the regression matrix now covers the empty, populated, compact,
  Unicode, disabled, absent-value, accessibility, and native-output paths.
- **Affected area:** UI catalogue `StatusBar`, AppShell compact status region,
  accessibility/name projection, and responsive examples.
- **Severity / priority:** P2 / high-leverage small correctness fix.
- **Recommended direction:** Emit the empty label only when the normalized item
  list is empty; preserve explicit caller-supplied status text and give compact
  values priority over redundant labels. Keep accessible names complete even
  when the visual representation truncates.
- **Originating experiments:** E-029, E-034.
- **Independent evidence:** 2 independent apps plus viewed wide/20-column
  artifacts, with deterministic coverage in
  `packages/sytui-ui/test/status.test.ts` for direct and shell-mounted bars.
- **OpenTUI comparison:** No equivalent StatusBar abstraction was exercised.
- **Validation criteria:** Empty, one-item, multi-item, compact, wide, 20-column,
  Unicode, disabled/absent value, and accessibility captures prove the empty
  label appears only for an empty bar and the first actionable value remains
  readable. A fresh validator views native before/after captures.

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
  vocabulary.
- **Originating experiments:** E-031.
- **Independent evidence:** 1 focused query-backed app with exact type evidence,
  six deterministic race states, raw timings/read counts, and viewed captures.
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
