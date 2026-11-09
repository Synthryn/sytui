# Repository scripts

Root tooling, grouped by role. A test sits next to the script it covers
(`x.test.mjs` beside `x.mjs`) and runs from `npm run test:release` / `npm test`
unless noted. Package-owned scripts live in `packages/*/scripts/`, not here.
Every script resolves the repository root two levels up (`../..`).

| Directory  | Role                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| `check/`   | Gates and validators run by `npm run check` and CI                                                                    |
| `spec/`    | Spec hash ledger, generated spec/native artifacts and portable fixtures                                               |
| `build/`   | Package/native build orchestration and local developer helpers                                                        |
| `release/` | Release contract, packaged closure, publish staging                                                                   |
| `bench/`   | Performance budgets and benchmark drivers (`npm run check:perf`, `bench:*`)                                           |
| `ci/`      | Forgejo workflow helpers                                                                                              |
| `legacy/`  | Legacy-renderer guards, Tailwind and catalogue generators; deleted together with the legacy renderer (plan item C7.5) |

## check/

| Script                                                                                         | Purpose and caller                                                                                                                      |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `check-parallel.mjs` (+ test)                                                                  | Runs the check graph with CPU/memory budgets; `npm run check`                                                                           |
| `check-graph.mjs` (+ test)                                                                     | Defines the check step graph and its dependencies; imported by `check-parallel.mjs` and `check:serial`'s contract                       |
| `check-scheduler.mjs` (+ test)                                                                 | Resource-aware step scheduler; imported by `check-parallel.mjs`                                                                         |
| `check-prepared.mjs`                                                                           | Captures/records prepared-output identity around builds; run by the check graph                                                         |
| `prepared-output.mjs` (+ test)                                                                 | Prepared-output manifests so tests reuse an earlier build; `check-prepared.mjs`, `run-prepared-package-tests.mjs`, `build-packages.mjs` |
| `run-prepared-package-tests.mjs`                                                               | Verifies prepared output before a package's tests; package `test` scripts, `npm run test:prepared`                                      |
| `check-rust.mjs` (+ test)                                                                      | Rust fmt/clippy/test gate; `npm run check:rust`, CI `rust` job                                                                          |
| `check-docs.mjs` (+ test), `docs-cookbook.test.mjs`                                            | Docs link, snippet and cookbook checks; `npm run docs:check`                                                                            |
| `check-first-party-dependencies.mjs` (+ test), `dependency-edges.json`                         | First-party npm/Rust dependency edge policy; `npm run check:dependencies`                                                               |
| `check-retained-host-removal.mjs`                                                              | Guards against reintroducing removed retained-host surfaces; `npm run check:retained-host-removal`                                      |
| `lint-tests.mjs`, `lint-tests-rules.mjs`, `lint-tests.oxlintrc.json` (+ `lint-tests.test.mjs`) | Test-quality lint rules; `npm run lint:tests`                                                                                           |
| `vitest-worker-budget.mjs`, `vitest-worker-budget.d.mts`                                       | Shared Vitest worker cap; imported by `vitest.base.ts`                                                                                  |
| `qualification/`                                                                               | Terminal-route qualification suite (below); `npm run qualification`, `linux-qualification.yml`                                          |

### check/qualification/

Run by `npm run qualification`; receipts are recorded with `npm run qualification:receipt`.

| File                                                                                                                                                                                                                                      | Purpose                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `harness.mjs`, `screen-model.mjs`, `kitty-model.mjs` (+ test), `probe-replies.mjs` (+ test), `pty-run.py`                                                                                                                                 | Headless PTY harness: scripted terminal, screen and Kitty-graphics models |
| `pixel-assert.mjs` (+ test), `x11-shot.sh`                                                                                                                                                                                                | Pixel assertions and X11 screenshots of a real terminal                   |
| `ssh-route.mjs`                                                                                                                                                                                                                           | SSH-route runner for the scenario fixture                                 |
| `physical-receipt.mjs`                                                                                                                                                                                                                    | Records a named physical-terminal receipt (kitty/ghostty) on a Mac        |
| `wezterm-windows-receipt.mjs`, `wezterm-conpty-receipt.mjs`, `wezterm-windows/`                                                                                                                                                           | WezTerm-on-Windows route receipts (operator-run)                          |
| `buttons.test.mjs`, `gallery.test.mjs`, `opacity-default-canvas.test.mjs`, `overlay-occlusion.test.mjs`, `pilot.test.mjs`, `reference.test.mjs`, `routes.test.mjs`, `scenarios.test.mjs`, `showcase.test.mjs`, `wezterm-profile.test.mjs` | Qualification scenario tests                                              |
| `fixtures/`, `receipts/`                                                                                                                                                                                                                  | Scenario apps, golden screens and recorded receipts                       |

## spec/

| Script                                                                 | Purpose and caller                                                                                 |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `spec-hashes.mjs` (+ test)                                             | Verifies the `spec/` hash ledger; `npm run spec:hashes`                                            |
| `generate-semantic-artifacts.mjs`                                      | Generates semantic-contract artifacts; `@sytui/spec` `semantic:*` scripts                          |
| `generate-native-authoring-data.mjs`                                   | Generates the engine's style authoring data; `npm run native:authoring-data:check`                 |
| `generate-linebreak-tables.mjs` (+ test)                               | Reproduces the Unicode line-break tables in `sytui-engine`; test imported by `check-rust.test.mjs` |
| `dense-community-fixture.mjs`, `dense-community-fixture.json` (+ test) | Portable dense-community fixture checked against Rust frame bytes; `npm test`                      |

## build/

| Script                            | Purpose and caller                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------ |
| `build-packages.mjs` (+ test)     | Builds native + TypeScript packages in order; `npm run build`                              |
| `build-typescript-packages.mjs`   | TypeScript-only package build; `npm run build:typescript`                                  |
| `cargo-dev.mjs`                   | Cargo with dev-only environment overrides; `check-rust.mjs`                                |
| `clean.mjs` (+ test)              | Removes generated outputs; `npm run clean`                                                 |
| `windows-producer.mjs`            | Windows MSVC producer snapshot used by `packages/sytui-host-node/scripts/build-native.mjs` |
| `checkout-bootstrap.mjs` (+ test) | Creates a consumer app from this checkout; `npm run bootstrap` (getting-started docs)      |

## release/

| Script                                                                  | Purpose and caller                                                                      |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `release-package-contract.mjs`, `release-package-contract.d.mts`        | Canonical package manifests/scripts; `check-graph`, `pack-check`, package tests         |
| `release-contract.mjs` (+ test)                                         | Release input digests and spec contracts; `release-check.mjs`, `@sytui/spec`            |
| `release-check.mjs` (+ test), `release-check-fixture.mjs`               | Strict release verification and its fixture; `npm run release:check`, `publish:dry-run` |
| `release-environment.mjs`                                               | Authenticated release environment for Cargo/Rust steps; `release-check.mjs`             |
| `release-rust-legal.mjs`                                                | Rust licence/legal inventory check; `release-check.mjs`                                 |
| `release-toolchain.mjs` (+ test), `release-toolchain-retained.test.mjs` | Pinned release toolchain authentication; native build and provenance                    |
| `release-native-aggregate.mjs` (+ test)                                 | Aggregates per-cell native artifacts; CI `native-artifact-aggregate`                    |
| `packaged-closure.mjs` (+ test)                                         | Builds/verifies the packaged closure; `npm run pack:closure`                            |
| `pack-check-example.mjs`                                                | Packed-example check; example `pack:check` scripts                                      |
| `local-package-bundle.mjs` (+ test)                                     | Offline local package bundle; `npm run bundle:local`                                    |
| `forgejo-npm-stage.mjs`                                                 | Restages the closure for the Forgejo npm registry; `alpha-publish.yml`                  |

## bench/

| Script                                                                 | Purpose and caller                                                              |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `check-budgets.mjs` (+ test), `budgets.json`, `baseline.json`          | Performance budget gate; `npm run check:perf`, `perf.yml`                       |
| `run.mjs` (+ test)                                                     | Scenario driver for frame benchmarks; `check-budgets.mjs`                       |
| `commit.mjs`                                                           | Testing-renderer commit cost benchmark; run by hand                             |
| `completion.mjs` (+ test)                                              | Paired commit-completion campaign; `npm run bench:completion`                   |
| `pty-latency/run.mjs`, `probes.mjs`, `stats.mjs` (+ test), `fixtures/` | Real-PTY keypress/leaf-update latency; `npm run bench:pty`, `check-budgets.mjs` |

## ci/

| Script                                                       | Purpose and caller                                                                |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `ci-check-unprivileged.mjs`                                  | Canonical source gates for the unprivileged `check` job; `ci.yml`                 |
| `ci-stage-receipt.mjs` (+ test)                              | Wraps a CI stage and records a bounded receipt; `ci.yml`                          |
| `ci-cgroup-delegation.py` (+ `ci-cgroup-delegation.test.py`) | cgroup delegation wrapper for isolated runtime steps; `ci.yml`                    |
| `ci-tier.test.mjs`, `release-ci-environment.test.mjs`        | Contract tests for workflow routing and CI environment; `linux-qualification.yml` |

## legacy/

Remove with the legacy renderer (C7.5); nothing else should start depending on these.

| Script                                                                                                                                                                               | Purpose and caller                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `check-removal.mjs` (+ test), `check-removal-dynamic.mjs`, `check-removal-dynamic-scan.mjs`, `check-removal-patterns.mjs`                                                            | Removed-surface guard; `npm run check:removal`, packed closure         |
| `check-react-catalogue.mjs` (+ test)                                                                                                                                                 | React catalogue parity; `npm run catalogue:check`                      |
| `export-component-catalogue.mjs`, `generate-component-catalogue.mjs` (+ test), `component-catalogue-revision.mjs` (+ test)                                                           | Component catalogue export and Rust projections; `npm run catalogue:*` |
| `generate-component-catalogue-docs.mjs` (+ test)                                                                                                                                     | Component reference docs; `npm run docs:components:*`                  |
| `generate-tailwind-property-order.mjs`, `tailwind-property-order-validate.mjs` (+ `tailwind-property-order.test.mjs`)                                                                | Tailwind property order artifact; `npm run tailwind:property-order:*`  |
| `generate-tailwind-terminal-mapping.mjs`, `validate-tailwind-terminal-mapping.mjs` (+ test), `tailwind-terminal-mapping-admissions.mjs`, `tailwind-terminal-mapping-projections.mjs` | Tailwind terminal mapping generator and validator                      |
| `generate-tailwind-records.mjs`                                                                                                                                                      | Compiler record fixtures for the contract test                         |
| `tailwind-compat.mjs` (+ test), `tailwind-compatibility-contract.mjs` (+ test), `tailwind-compatibility-history.mjs`                                                                 | Tailwind compatibility inventory and contract; `release-contract.mjs`  |
| `tailwind-compatibility-docs.mjs` (+ test)                                                                                                                                           | Tailwind compatibility docs; `npm run docs:tailwind:*`                 |
