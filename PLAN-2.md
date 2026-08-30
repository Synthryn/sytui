# SyTUI Beta Improvement Plan

This file contains only deduplicated, executable product work promoted from
independent beta-testing evidence. Prioritize by user impact, evidence quality,
and cross-surface leverage rather than experiment order.

## BETA-003 - Establish a fair external large-list control

- **Problem:** The canonical external large-list process is described as a
  verified peer comparison, but it drives SyTUI's native session directly while
  the measured host traverses component rendering, virtualization,
  reconciliation, semantic routing, and native output. The process boundary is
  real, but the execution boundaries are not equivalent. Its timeout and output
  overflow paths also reject after one `SIGTERM` without bounded reaping.
- **Evidence:** E-014 and V003 produced contradictory renderer measurements on
  unequal paths. The integrated chain through `5927039b` correctly validates
  three measured samples, one warmup, canonical frames, witnesses, bounds, and
  resource samples, but a fresh independent review reproduced the remaining
  boundary mismatch and a SIGTERM-resistant child that delayed parent exit
  after the advertised deadline. The older one-sample branch also demonstrated
  why repeated-sample coverage must remain mandatory.
- **Affected area:** Benchmark control protocol, host equivalence, lazy/window
  adapters, semantic witnesses, process termination, documentation, and
  performance claims.
- **Severity / priority:** P1 / high evidence integrity; an unequal benchmark
  can direct product work incorrectly, and a configured control must not outlive
  its bounded deadline.
- **Recommended direction:** Keep the direct SyTUI-native process only as an
  explicitly named backend diagnostic. Add an independent control through a
  genuinely comparable full renderer/host path, preferably the existing
  OpenTUI control, with the same frozen fixture, lazy/window adapter, operations,
  semantic outcomes, sample policy, and representative frames. Report framework
  and boundary separately. Terminate failing controls with a bounded graceful
  interval, forced escalation where supported, pipe/listener cleanup, and exit
  reaping before settlement.
- **Originating experiments:** E-014, E-031, V003; fresh process-boundary review
  of the BETA-003 correction chain.
- **Independent evidence:** 2 contradictory application/validator measurements
  plus 1 fresh independent implementation review with Node 22 default-sample
  and resistant-child reproductions.
- **OpenTUI comparison:** V003 already has an authored OpenTUI test-renderer
  adapter, but it must be promoted to the same external full-host protocol before
  any comparative result is called verified. No renderer-speed winner is
  currently established.
- **Validation criteria:** A mandatory Node 22 run uses one warmup and three
  measured samples on both full-host paths, covers all 227 operations per sample,
  retains one canonical matching frame set per side, proves bounded reads/rows,
  and reports median/p95/RSS with exact boundary metadata. Focused and default
  commands pass. Timeout and output-overflow fixtures resist graceful shutdown
  yet are forcibly reaped with no surviving process, pipe, listener, timer, or
  active handle. Independent review confirms that no unequal path is labeled a
  verified peer comparison.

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

## BETA-020 - Mount cell ranges in a semantic Grid surface

- **Problem:** SyTUI exposes a bounded `CellRangeController`, but public table
  and component surfaces remain row-oriented. Applications still recreate
  roving cell focus, stable cell identities, pointer paint/drag geometry,
  selected-cell styling, and compact paging before a cell range can be seen or
  manipulated through the UI.
- **Evidence:** E-066 implemented a four-by-sixteen sequencer with one semantic
  node and explicit keyboard/pointer binding per cell, plus application-owned
  drag addressing and a separate compact projection. E-070 independently
  confirmed that `Table` consumes row selection rather than
  `CellRangeController`; keyboard movement changed the active row while pointer
  activation changed selection, and no public frame exposed selected cells.
  Earlier spreadsheet and binary-inspector evidence in E-039/E-046 motivated
  the controller but could not mount it. E-067's equivalent OpenTUI control
  likewise required one renderable and mouse handler per cell.
- **Affected area:** Grid/DataGrid catalogue surfaces, cell/range controllers,
  semantic action and pointer routing, focus, selection paint, virtualization,
  responsive layout, and testing drivers.
- **Severity / priority:** P2 / high; the controller exists but realistic
  grid-authoring and inspection workflows cannot consume it end to end.
- **Recommended direction:** Add one controlled semantic `Grid` surface that
  consumes stable rows/columns plus `CellRangeController` state, owns roving
  focus and keyboard/pointer range operations, emits item/drop identities
  without scene coordinates, supports bounded virtualization and pointer
  capture for paint/drag, and offers compact paging rather than silent clipping.
  Keep spreadsheet formulas, music timing, and clipboard policy application-owned.
- **Originating experiments:** E-039, E-046, E-066, E-070; control E-067.
- **Independent evidence:** 4 SyTUI applications across spreadsheet, binary,
  sequencer, and heterogeneous clipboard workflows; 1 equivalent OpenTUI
  control independently repeated the per-cell boilerplate.
- **OpenTUI comparison:** E-067's direct Box/Text and pointer callbacks made a
  prototype straightforward but still lacked grid focus, paint, selection,
  compact paging, and styled snapshot tooling. No renderer-speed claim is made.
- **Validation criteria:** Clean packed sequencer and spreadsheet/binary
  consumers mount the same public Grid without scene IDs, coordinate arithmetic,
  or per-cell action wiring. Keyboard and pointer focus/range/paint routes,
  stable identity, virtualization bounds, resize, selection visuals, Unicode,
  accessibility, capture diagnostics, and complete 20-column paging pass under
  fresh independent validation with viewed artifacts.

## BETA-021 - Share a bounded asynchronous operation resource

- **Problem:** Realistic non-grid workflows repeatedly rebuild the same
  asynchronous control plane: request generations, AbortSignal ownership,
  stale and duplicate completion refusal, retained prior state, immutable
  loading/error/cancelled publication, retry, disposal, and idempotency keys.
  BETA-014 solved this only for DataGrid queries, so completion providers and
  ordinary async actions still duplicate the error-prone lifecycle.
- **Evidence:** E-031 implemented the full coordinator around a 100,000-row
  DataGrid query before BETA-014. E-044 independently rebuilt it for an
  abort-ignoring Combobox/completion provider with IME input and focus recovery.
  E-073 then rebuilt it for offline conflict delivery with retry/cancel,
  duplicate receipt rejection, stale completion suppression, retained
  base/local/remote revisions, rollback, loading/error/empty states, and
  pointer/keyboard parity. Its clean packed consumer passed strict Node-22
  checks and all thirteen terminal captures were inspected.
- **Affected area:** Controller/resource lifecycle, async publication,
  cancellation, retries, generation/idempotency admission, testing fixtures,
  and component adapters that consume external results.
- **Severity / priority:** P2 / high leverage; repeated lifecycle glue is easy
  to get subtly wrong and now spans three independent application categories.
- **Recommended direction:** Extract the proven BETA-014 lifecycle into one
  bounded generic `AsyncOperationResource` (name provisional) with immutable
  discriminated snapshots, keyed generations, injected executor/AbortSignal,
  latest-only and duplicate-receipt admission, retained-value policy,
  retry/cancel, subscription, and idempotent disposal. Keep transport, query,
  merge, persistence, and domain policy caller-owned. Adapt DataGrid only if it
  reduces duplication without breaking its checked API range.
- **Originating experiments:** E-031, E-044, E-073.
- **Independent evidence:** 3 independent SyTUI applications across large-data
  queries, completion search, and offline delivery; E-073 is the required
  second non-grid workflow and includes clean packed/runtime evidence.
- **OpenTUI comparison:** E-075's equivalent conflict inbox also implemented
  its queue, retry/cancel, stale/duplicate delivery, and rollback in application
  code. Its direct test renderer was strong, but it supplied no reusable async
  lifecycle; no framework-superiority claim is made.
- **Validation criteria:** Fresh packed DataGrid, completion-provider, and
  ordinary async-action consumers share the same resource without local
  generation/abort/stale/retry state machines. Deterministic tests cover
  success, retained loading, transient/permanent error, retry, cancellation,
  abort-ignoring stale completion, duplicate receipt, concurrent keys, bounds,
  subscriber failure, and repeated disposal. Public snapshots remain strict,
  redacted, serializable where promised, and visually drive useful empty,
  loading, error, cancelled, and ready states at 20 columns.

## BETA-022 - Preserve actionable safe causes in testing failures

- **Problem:** The public component renderer collapses an unsupported native
  runtime and a malformed component into the same redacted
  `ComponentTestRendererException` with only `received: Error`. Developers
  cannot identify the failing stage, supported runtime range, or remedy.
- **Evidence:** E-076 stopped before visual validation on Node 26 because its
  tester treated the redacted failure as a native blocker. E-078 and E-080
  independently hit the same result and recovered only after manually changing
  to supported Node 22; all three requested a stable privacy-safe cause code.
- **Affected area:** `@sytui/testing` error boundary, native renderer loading,
  public error adaptation, supported-runtime diagnostics, and packed-consumer
  troubleshooting.
- **Severity / priority:** P2 / high tooling and adoption leverage.
- **Recommended direction:** Classify framework-owned construction failures
  before generic redaction. Preserve a bounded stable stage/code and actionable
  remedy for known native-runtime, package-load, style-validation, and component
  failures while continuing to suppress paths, arbitrary messages, thrown
  values, and application data. Keep the original cause internal only.
- **Originating experiments:** E-076, E-078, E-080.
- **Independent evidence:** 3 independent Wave 9 SyTUI applications; each
  encountered the same public diagnostic while trying to run visual tests.
- **OpenTUI comparison:** E-077 also found a sharp Bun/Node FFI and conditional-
  entry boundary, but its failures exposed different low-level symptoms. Both
  frameworks need clearer runtime guidance; this task addresses SyTUI's overly
  coarse public redaction without copying unsafe diagnostics.
- **Validation criteria:** Fresh packed consumers under supported Node 22,
  unsupported Node 25/26, a missing/incompatible native package, an invalid
  style, and a throwing component receive distinct stable codes/stages and
  concise remedies. Hostile proxies, null-prototype throws, credentials, file
  paths, package internals, and arbitrary messages remain redacted. Headless and
  native paths agree, repeated failures do not duplicate causes, and supported
  rendering/capture remains unchanged.

## BETA-023 - Make modal catalogue surfaces opaque by default

- **Problem:** CommandPalette, Popover, Dialog, and ConfirmDialog expose dense
  background content through uncovered cells unless every consumer explicitly
  supplies `bg-surface`, despite no request for transparency.
- **Evidence:** Focused validator V008E installed the exact offline packed
  closure at `b2783584` and captured default/explicit-opaque cell metadata,
  frame hashes, PNGs, and readable SVGs for all four surfaces at 80 and 20
  columns. Adding only `className: "bg-surface"` made each surface opaque and
  changed its frame hash. E-044 had independently captured Popover content
  colliding with the command legend and status. This confirms the BETA-008
  compositor behaves deterministically and locates the remaining defect in
  catalogue defaults.
- **Affected area:** Modal catalogue components, default theme classes,
  transparent-overlay opt-in, component capture, and 20-column composition.
- **Severity / priority:** P2 / high visual correctness and safe-default
  leverage across four common surfaces.
- **Recommended direction:** Give conventionally modal catalogue surfaces an
  opaque theme-backed default background while preserving one explicit,
  documented transparency opt-in. Keep overlay compositing and custom-surface
  policy unchanged, and allow caller classes to override the default through
  the normal style contract.
- **Originating experiments:** V008E; related E-044.
- **Independent evidence:** 1 exact packed validator across four catalogue
  surfaces plus 1 prior independent Popover application; all claimed wide and
  narrow evidence was viewed.
- **OpenTUI comparison:** No equivalent default-opacity control has been run;
  do not infer comparative superiority.
- **Validation criteria:** Fresh packed consumers render each default surface
  over distinctive dense styled content at wide and 20-column viewports with
  no covered background glyphs visible. Explicit transparent variants retain
  the underlying content, nested overlays compose by ownership, pointer hits
  and focus remain scoped, caller style overrides work, and exact text/cell/
  readable artifacts agree under independent visual inspection.

## BETA-024 - Unify keymap and semantic action dispatch

- **Problem:** A compiled keymap and rendered Button cannot share one semantic
  command ID without generic artifact rejection. Splitting the IDs admits the
  app, but when any scene command target exists the keymap route reports
  `handled: true` while invoking neither the configured keymap action nor the
  semantic target action; applications must duplicate the reducer in
  `interactionOptions.onCommand`.
- **Evidence:** Focused validator V048 installed an exact offline packed closure
  at current dev `021468f6` and compared five minimal public cases. Shared ID
  `diagnostic.ping` failed at start with `SYTUI_APP_ARTIFACT_FAILURE`. Distinct
  `hotkey.ping` returned a handled receipt with zero action calls and unchanged
  state when a Button existed, while the same keymap/action ran when the Button
  was removed. Manual `onCommand` mutation was the only working scene-target
  workaround. Three process runs produced identical receipt hashes.
- **Affected area:** Keymap compilation, high-level artifact admission, semantic
  command targets, action registry, keyboard/pointer convergence, `onCommand`,
  receipts, legends, and error diagnostics.
- **Severity / priority:** P1 / immediate interaction correctness and adoption
  blocker; a truthful handled receipt must not silently skip application state.
- **Recommended direction:** Establish one checked semantic command identity
  across keymaps, actions, and component targets, with exactly-once dispatch
  through the configured action registry. If internal artifact namespaces must
  remain distinct, expose typed IDs plus an explicit mapping rather than forcing
  aliases. Make `onCommand` an observation/extension hook, not a second reducer,
  and report exact bounded artifact kinds/IDs for genuine conflicts.
- **Originating experiments:** Focused validator V048; candidate from excluded
  E-082 is not counted as evidence.
- **Independent evidence:** 1 exact current-dev packed validator, five control
  cases, and three byte-identical repeated runs.
- **OpenTUI comparison:** No equivalent keymap/action-identity control has been
  run; do not infer comparative superiority.
- **Validation criteria:** A fresh packed app uses one ID for keymap, Button,
  action, and visible legend; startup succeeds, keyboard and pointer each invoke
  the action exactly once, state publishes once, and receipts name the same
  semantic command/target. Multiple scene targets, focus scopes, async actions,
  cancellation, resize, duplicate definitions, hostile handlers, and sync/
  async dispatch return truthful typed results. No manual `onCommand` reducer,
  alias ID, unmanaged action, numeric scene ID, or generic artifact failure is
  required, and the behavior passes real PTY plus component-driver validation.
