# SyTUI Beta Improvement Plan

This file contains only deduplicated, executable product work promoted from
independent beta-testing evidence. Prioritize by user impact, evidence quality,
and cross-surface leverage rather than experiment order.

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
