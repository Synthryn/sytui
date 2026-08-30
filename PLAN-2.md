# SyTUI Beta Improvement Plan

This file contains only deduplicated, executable product work promoted from
independent beta-testing evidence. Prioritize by user impact, evidence quality,
and cross-surface leverage rather than experiment order.

## BETA-001 - Emit standards-compliant diagnostic PNG artifacts

- **Status:** FIXING; IHDR now emits the required 13-byte payload with two
  big-endian uint32 dimensions and five one-byte format fields.
- **Implementation/test evidence:** Regression coverage independently parses
  chunk lengths and CRCs, inflates IDAT data with Node's zlib decoder, checks
  RGBA scanline structure for 20-column and wide captures, and verifies PNG
  bounds, deterministic output, and SHA-256 artifact hashes.
- **Problem:** `captureDiagnosticPng` and inspector `capturePng()` report
  successful `image/png` artifacts whose IHDR payload is 28 bytes instead of
  the PNG-required 13 bytes. Standard decoders reject every sampled artifact.
- **Evidence:** Exact byte probes, decoder failures, and independent captures
  from E-011, E-013, E-015, E-017, E-021, and E-023. The encoder passes seven
  values through a uint32 encoder for the IHDR payload.
- **Affected area:** `@sytui/testing` diagnostic capture and every visual-test
  workflow depending on it.
- **Severity / priority:** P1 / immediate; confirmed product bug.
- **Recommended direction:** Encode width and height as uint32 values followed
  by five one-byte IHDR fields. Add an independent decoder assertion rather
  than testing only signatures, hashes, or self-produced metadata.
- **Originating experiments:** E-011, E-013, E-015, E-017, E-021, E-023.
- **Independent evidence:** 6 reporters, 20 attempted artifacts, all rejected.
- **OpenTUI comparison:** OpenTUI test captures used decodable PNG or character
  frames in E-010, E-012, E-016, E-019, E-022, and E-024.
- **Validation criteria:** Package tests decode multiple dimensions with an
  independent PNG decoder; `file`, ImageMagick, and the repository image viewer
  accept fresh wide and 20-column captures; all hashes and bounds remain
  deterministic; a fresh independent beta app uses the API without repair.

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

## BETA-003 - Make large selectable virtualized updates interactive

- **Problem:** A 10,000-row public SyTUI path remained visually bounded to 25
  materialized rows but took median 6.7 seconds for 120 stream epochs, 10
  seconds for 180 selection moves, and 5.4 seconds for 60 resizes. The
  equivalent OpenTUI path took 0.46, 0.018, and 0.24 seconds respectively.
- **Evidence:** E-014 ran three alternating isolated processes per framework,
  recorded raw CPU/wall/RSS/heap data, and viewed equivalent 80x24 and 20x12
  frames. Selection and virtualization currently require separate controllers.
- **Affected area:** Selection indexing, retained reconciliation, virtualized
  list/data-grid composition, layout, and test-renderer observability.
- **Severity / priority:** P1 / high; performance and architecture blocker.
- **Recommended direction:** First independently reproduce and phase-profile.
  Make all-enabled navigation O(1), sparse-disabled navigation indexed, and
  uniqueness validation linear. Then preserve retained identity so selection
  updates dirty only the changed rows/status instead of rebuilding the full
  pipeline. Provide one integrated selectable virtualized surface.
- **Originating experiments:** E-014.
- **Independent evidence:** 1 reporter, 3 repeated runs per framework; requires
  a fresh equivalent-workload validator before accepting a redesign.
- **OpenTUI comparison:** OpenTUI eagerly projected 1.82 million option records
  yet was materially faster; SyTUI retained stronger lazy and semantic bounds.
- **Validation criteria:** Hermetic benchmark with raw fixtures and environment
  metadata; at least 10,000 logical rows, streaming, 180 moves, pointer jump,
  resize storm, and 20-column output; no regression to lazy read/materialized
  row bounds; fresh reviewer confirms interactive latency and semantic parity.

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
- **Recommended direction:** Either accept bounded valid token sequences in the
  public type or update every example to the required composition API. Add a
  non-empty overload that cannot return `undefined`.
- **Originating experiments:** E-017.
- **Independent evidence:** 1 reporter with minimal strict compile proof.
- **OpenTUI comparison:** OpenTUI accepts ordinary style objects but provides a
  less semantic theme contract.
- **Validation criteria:** Exact documented examples compile in a clean strict
  consumer; invalid tokens still fail; no assertion or suppression is needed.

## BETA-010 - Publish a constructible extension happy path and field diagnostics

- **Problem:** E-011 could prove API-range and capability refusals but could not
  construct an admitted declarative package or verified runner handle from the
  public types. Runtime rejection omitted the invalid field path, accepted
  capability/import identifiers were not discoverable, and the loader threw a
  generic `TypeError` instead of the typed result family.
- **Evidence:** Packed strict consumer, admission matrix, manifest probe, and
  runner-construction trace from E-011.
- **Affected area:** Extension SDK/host public builders, declarative manifests,
  capability identifiers, runtime diagnostics, and docs.
- **Severity / priority:** P2 / high adoption leverage; validate fixture
  correctness before changing the contract.
- **Recommended direction:** First reproduce with a repository-owned known-good
  fixture. Then expose host-owned manifest/policy/artifact builders, closed
  identifier constants, derived hashes, JSON-pointer diagnostics in developer
  tooling, and one typed load/start/crash/restart/close example.
- **Originating experiments:** E-011; packaging context from E-026.
- **Independent evidence:** 1 blocked consumer; independent validation required.
- **OpenTUI comparison:** OpenTUI's React slot plugin was straightforward to
  package in E-026 but has weaker semantic admission/security contracts.
- **Validation criteria:** Clean packed consumer constructs one valid package,
  exercises admission and full lifecycle, receives field-specific errors for
  mutations, and requires no private identifiers or manual digest coupling.
