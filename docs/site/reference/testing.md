# Testing

Use `@sytui/testing` for deterministic component, interaction, diagnostics,
scenario, and native-session checks. It is a development/test dependency; it
does not own a terminal and does not replace a physical PTY check when terminal
lifecycle or bytes are the risk.

## Pick the smallest useful check

| Risk                            | Check                                                                       | Evidence                                                           |
| ------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Component semantics and actions | `testRender` or `renderComponent` with semantic queries and `renderer.user` | Screen, accessibility, frame, and interaction assertions           |
| Component animation time        | `renderer.clock.advanceBy` or `advanceTo`, then `renderer.user.idle()`      | Explicit virtual time with no wall-clock sleeps                      |
| Native lifecycle and frames     | `createNativeTestHarness`                                                   | Virtual clock, injected terminal input, canonical JSON, and digest |
| Replay and diagnostics          | `loadScenario`, `replayScenario`, minimization, and diagnostic helpers      | Bounded, redacted artifacts with an explicit contract revision     |
| Physical terminal behavior      | A real PTY or host smoke check                                              | Route, mode restoration, and physical output evidence              |
| Performance                     | `runTierABenchmarks`                                                        | Diagnostic trend only; not a release claim                         |

## Test hygiene

- Inject clocks, routes, capabilities, and observations; do not require
  credentials, network, sleep, or residue.
- Dispose component renderers, native harnesses, and retained controllers.
- Prefer semantic user events over scene coordinates or implementation details.
- Keep golden updates explicit: reason, contract revision, profile, and review.
- Treat benchmark measurements as diagnostics, separate from correctness.

## Canonical documents

- [`@sytui/testing` README](https://github.com/Synthryn/sytui/blob/dev/packages/sytui-testing/README.md)
  contains the public harness examples, keyboard names, scenario commands,
  diagnostics, and benchmark entry point.
- [Product guide: diagnostics and visual inspection](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/product-guide.md#diagnostics-and-visual-inspection)
  explains the read-only inspection boundary.
- [Product guide: deterministic tests](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/product-guide.md#recipes-and-test-expectations)
  places headless checks before PTY checks in application recipes.
- [Public API: controllers, actions, and tests](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/api.md#controllers-actions-and-tests)
  shows a minimal component test.

The package is **Supported (incubation)** for controlled development use, not
a promise of stable public package versions.
