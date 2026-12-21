# Repository scripts

Root tooling lives in `scripts/`, grouped by role. A test sits next to the script it covers
(`x.test.mjs` beside `x.mjs`) and runs from `pnpm run test:release`
unless noted. Package-owned scripts live in `packages/*/scripts/`, not here.
Every script resolves the repository root two levels up (`../..`).

| Directory  | Role                                                                           |
| ---------- | ------------------------------------------------------------------------------ |
| `check/`   | Gates and validators run by `pnpm run check` and CI                            |
| `spec/`    | Spec hash ledger, generated spec/native artifacts and portable fixtures        |
| `build/`   | Package/native build orchestration and local developer helpers                 |
| `release/` | Release contract, packaged closure, publish staging                            |
| `bench/`   | Performance budgets and benchmark drivers (`pnpm run check:perf`, `bench:*`)   |
| `ci/`      | Forgejo workflow helpers                                                       |
| `lib/`     | Helpers shared across scripts (`canonical-json.mjs`: hashed JSON, UTF-16 sort) |

## `docs/`

Builds the documentation site in `web/` (VitePress, served as the `sytui-web` Cloudflare Worker).
The site tooling installs separately: `pnpm --dir web install`, then `pnpm run docs:dev` or
`pnpm run docs:build`. The build fails on a broken link or anchor. Sidebar: `scripts/docs/nav.mjs`.

## `check/`

| Script                                                                                         | Purpose and caller                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check-parallel.mjs` (+ test)                                                                  | Runs the check graph with CPU/memory budgets; `pnpm run check`                                                                                                                                       |
| `check-graph.mjs` (+ test)                                                                     | Defines the check step graph and its dependencies; imported by `check-parallel.mjs` and `check:serial`'s contract                                                                                    |
| `docs-examples.mjs` (+ test)                                                                   | Type-checks the `ts`/`tsx` samples in the user docs against the package source; `docs:examples:check` in the gate                                                                                    |
| `check-scheduler.mjs` (+ test)                                                                 | Resource-aware step scheduler; imported by `check-parallel.mjs`                                                                                                                                      |
| `check-prepared.mjs`                                                                           | Captures/records prepared-output identity around builds; run by the check graph                                                                                                                      |
| `prepared-output.mjs` (+ test)                                                                 | Prepared-output manifests so tests reuse an earlier build; `check-prepared.mjs`, `run-prepared-package-tests.mjs`, `build-packages.mjs`                                                              |
| `run-prepared-package-tests.mjs`                                                               | Verifies prepared output before a package's tests; package `test` scripts, `pnpm run test:prepared`                                                                                                  |
| `check-tiers.mjs` (+ test)                                                                     | Defines the light, medium and heavy tiers and runs them; `pnpm run check:light`, `check:medium`, `check:heavy`, CI `light` job                                                                       |
| `check-rust.mjs` (+ test)                                                                      | Rust fmt/clippy/test gate; `pnpm run check:rust`, CI `rust` job                                                                                                                                      |
| `check-first-party-dependencies.mjs` (+ test), `dependency-edges.json`                         | First-party npm/Rust dependency edge policy; `pnpm run check:dependencies`                                                                                                                           |
| `lint-tests.mjs`, `lint-tests-rules.mjs`, `lint-tests.oxlintrc.json` (+ `lint-tests.test.mjs`) | Test-quality lint rules; `pnpm run lint:tests`                                                                                                                                                       |
| `check-rust-line-cap.mjs` (+ test)                                                             | Fails on any non-exempt `.rs` file over 800 lines; `pnpm run check:rust-lines`                                                                                                                       |
| `check-suppressions.mjs` (+ test), `suppression-baseline.json`                                 | Ratchet: fails when `@ts-*` directives, lint-disable comments, Rust `#[allow(` or reasonless `#[expect(` exceed the committed baseline (`--write` lowers it); `pnpm run check:suppressions`          |
| `check-comments.mjs` (+ test)                                                                  | Fails on a TS doc that only restates the declared name and on history comments (`formerly`, task IDs) in `packages/sytui/src`; `pnpm run check:comments`                                             |
| `check-rust-docs.mjs` (+ test)                                                                 | Fails on a Rust src file over 200 lines without a `//!` module doc, on a one-line doc that only restates the item name, and on history words or task ids in doc comments; `pnpm run check:rust-docs` |
| `check-todo-markers.mjs` (+ test)                                                              | Fails on `TODO`/`FIXME`/`HACK`/`XXX` comments in tracked source without `(owner, YYYY-MM-DD)`; `pnpm run check:todo-markers`                                                                         |
| `vitest-worker-budget.mjs`, `vitest-worker-budget.d.mts`                                       | Shared Vitest worker cap; imported by `vitest.base.ts`                                                                                                                                               |

### `qualification/` (repository root)

Run by `pnpm run qualification`; receipts are recorded with `pnpm run qualification:receipt`.

| File                                                                                                                                                                                                                                                                       | Purpose                                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `harness.mjs` (+ test), `screen-model.mjs`, `kitty-model.mjs` (+ test), `probe-replies.mjs` (+ test), `pty-run.py`                                                                                                                                                         | Headless PTY harness: scripted terminal, screen and Kitty-graphics models        |
| `pixel-assert.mjs` (+ test), `x11-shot.sh`                                                                                                                                                                                                                                 | Pixel assertions and X11 screenshots of a real terminal                          |
| `ssh-route.mjs`                                                                                                                                                                                                                                                            | SSH-route runner for the scenario fixture                                        |
| `physical-receipt.mjs`                                                                                                                                                                                                                                                     | Records a named physical-terminal receipt (kitty/ghostty) on a Mac               |
| `wezterm-windows-receipt.mjs`, `wezterm-conpty-receipt.mjs`, `wezterm-windows/`                                                                                                                                                                                            | WezTerm-on-Windows route receipts (operator-run)                                 |
| `buttons.test.mjs`, `glide.test.mjs`, `modal-overlay.test.mjs`, `opacity-default-canvas.test.mjs`, `overlay-occlusion.test.mjs`, `routes.test.mjs`, `scenarios.test.mjs`, `search-typing.test.mjs`, `showcase.test.mjs`, `transforms.test.mjs`, `wezterm-profile.test.mjs` | Qualification scenario tests                                                     |
| `showcase-frame.mjs`, `png.mjs`, `cards-cells.mjs`                                                                                                                                                                                                                         | Shared frame composition (cell backgrounds plus placements) and card-text checks |
| `fixtures/`, `receipts/`                                                                                                                                                                                                                                                   | Scenario apps and recorded receipts                                              |

A suite that cannot run here (no Node 22, no `python3` with `pty`/`termios`, no built showcase) is
skipped with that reason; with `SYTUI_TEST_REQUIRE_PTY=1`, as in CI, it fails with it instead.

## `spec/`

| Script                                                                   | Purpose and caller                                                                                                  |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `spec-hashes.mjs` (+ test)                                               | Verifies the `spec/` hash ledger; `pnpm run spec:hashes`                                                            |
| `check-protocol-spec`, `generate-{contract,wire,style-source}-artifacts` | Live in `packages/sytui/scripts/spec/`, not here; `@synthryn/sytui` `protocol:check`, `*:check`, `*:update` scripts |
| `generate-semantic-artifacts.mjs`                                        | Generates semantic-contract artifacts; `@synthryn/sytui` `semantic:*` scripts                                       |
| `generate-native-authoring-data.mjs`                                     | Generates the engine's style authoring data; `pnpm run native:authoring-data:check`                                 |
| `generate-linebreak-tables.mjs` (+ test)                                 | Reproduces the Unicode line-break tables in `sytui-engine-text`; test imported by `check-rust.test.mjs`             |
| `generate-tailwind-records.mjs`                                          | Compiler record fixtures for the contract test                                                                      |

## `build/`

| Script                            | Purpose and caller                                                                |
| --------------------------------- | --------------------------------------------------------------------------------- |
| `build-packages.mjs` (+ test)     | Builds native + TypeScript packages in order; `pnpm run build`                    |
| `build-typescript-packages.mjs`   | TypeScript-only package build; `pnpm run build:typescript`                        |
| `cargo-dev.mjs`                   | Cargo with dev-only environment overrides; `check-rust.mjs`                       |
| `clean.mjs` (+ test)              | Removes generated outputs; `pnpm run clean`                                       |
| `windows-producer.mjs`            | Windows MSVC producer snapshot used by `packages/sytui/scripts/build-native.mjs`  |
| `checkout-bootstrap.mjs` (+ test) | Creates a consumer app from this checkout; `pnpm run bootstrap` (quickstart docs) |

## `release/`

| Script                                                                  | Purpose and caller                                                                               |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `release-package-contract.mjs`, `release-package-contract.d.mts`        | Canonical package manifests/scripts; `check-graph`, `pack-check`, package tests                  |
| `release-contract.mjs` (+ test)                                         | Release input digests and spec contracts; `release-check.mjs`, `@synthryn/sytui` spec generators |
| `release-check.mjs` (+ test), `release-check-fixture.mjs`               | Strict release verification and its fixture; `pnpm run release:check`, `publish:dry-run`         |
| `release-environment.mjs`                                               | Authenticated release environment for Cargo/Rust steps; `release-check.mjs`                      |
| `release-rust-legal.mjs`                                                | Rust licence/legal inventory check; `release-check.mjs`                                          |
| `release-toolchain.mjs` (+ test), `release-toolchain-retained.test.mjs` | Pinned release toolchain authentication; native build and provenance                             |
| `release-native-aggregate.mjs` (+ test)                                 | Aggregates per-cell native artifacts; CI `native-artifact-aggregate`                             |
| `packaged-closure.mjs` (+ test)                                         | Builds/verifies the packaged closure; `pnpm run pack:closure`                                    |
| `local-package-bundle.mjs` (+ test)                                     | Offline local package bundle; `pnpm run bundle:local`                                            |
| `npm-stage.mjs`                                                         | Packs, verifies and publishes the npm tarballs                                                   |
| `changelog.mjs`                                                         | Writes `CHANGELOG.md` entries from Conventional Commits with git-cliff                           |
| `dry-run.mjs`                                                           | Rehearses a release without publishing                                                           |

## `bench/`

| Script                                                                 | Purpose and caller                                                                        |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `check-budgets.mjs` (+ test), `budgets.json`, `baseline.json`          | Performance budget gate; `check:perf` (`perf.yml`), `check:perf:quick` (`pnpm run check`) |
| `run.mjs` (+ test)                                                     | Scenario driver for frame benchmarks; `check-budgets.mjs`                                 |
| `commit.mjs`                                                           | `@synthryn/sytui/testing` commit cost benchmark; run by hand                              |
| `completion.mjs` (+ test)                                              | Paired commit-completion campaign; `pnpm run bench:completion`                            |
| `pty-latency/run.mjs`, `probes.mjs`, `stats.mjs` (+ test), `fixtures/` | Real-PTY keypress/leaf-update latency; `pnpm run bench:pty`, `check-budgets.mjs`          |

## `ci/`

| Script                                                                                                                        | Purpose and caller                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `hermetic.sh`                                                                                                                 | Runs a CI step in a hermetic environment                                                                            |
| `ci-check-unprivileged.mjs`                                                                                                   | Canonical source gates for the unprivileged `check` job; `ci.yml`                                                   |
| `ci-stage-receipt.mjs` (+ test)                                                                                               | Wraps a CI stage and records a bounded receipt; `ci.yml`                                                            |
| `subreaper.py` (+ `subreaper.test.mjs`)                                                                                       | Adopts and reaps orphans for the `check` job, whose first process never does; `ci-check-unprivileged.mjs`           |
| `ci-cgroup-delegation.py` (+ `ci-cgroup-delegation.test.py`)                                                                  | cgroup delegation wrapper for isolated runtime steps; `ci.yml`                                                      |
| `ci-select-tier.mjs`, `ci-staging-proof.mjs`                                                                                  | Fixed branch tier and the exact staging proof for master pull requests; `ci.yml` `tier` job                         |
| `ci-require-runtime-receipts.mjs` (+ test)                                                                                    | Requires every runtime partition receipt; `ci.yml`                                                                  |
| `ci-authenticate-gnu-producer.sh`, `ci-reject-ambient-gnu-tools.sh`, `ci-verify-native-outputs.sh`, `ci-runtime-authority.sh` | Native-building and isolation steps of `ci.yml`; tested by `release-ci-environment.test.mjs` and `ci-tier.test.mjs` |
| `ci-tier.test.mjs`, `release-ci-environment.test.mjs`                                                                         | Contract tests for workflow routing and CI environment; `linux-qualification.yml`                                   |
