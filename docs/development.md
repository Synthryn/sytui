# Development

SyTUI changes should be focused, type-safe, and covered by deterministic tests.

## Set up a checkout

Use Node.js `>=22.22.1 <23` (Node 22) and pnpm 12 from the active `PATH`. The root
`package.json` pins pnpm in `packageManager`, so `corepack enable` is enough. Building the
native addon also needs the Rust toolchain pinned in `rust-toolchain.toml`:

```sh
command -v node
node --version
corepack enable
pnpm --version
pnpm install --frozen-lockfile
pnpm run check
```

During iteration, run the narrowest package or showcase check that exercises
the change, then run `pnpm run check` before opening a change for review.

## README media

`pnpm run build && pnpm --filter=sytui-showcase run build && pnpm media` regenerates
`docs/public/media` from `docs/media-src`. It needs `vhs`, `ffmpeg` and the virtual-kitty-shot
headless Kitty renderer (`VKSHOT=<directory>`).

## Find the right root command

Root commands live in [`package.json`](../package.json); this map groups common
routes rather than duplicating the manifest. The scripts behind them are grouped
by role under `scripts/` (see [Repository scripts](development/scripts.md)):

- `pnpm run check:light`, `check:medium` and `check:heavy` run the branch tiers CI runs: `dev`
  runs light, `staging` medium, `master` heavy, and each tier runs every step of the one below it.
  In CI only `dev` runs the `light` job; `staging` and `master` prove the same steps inside the `check`
  and `rust` jobs.
  `node scripts/check/check-tiers.mjs <tier> --list` prints the steps and the work still waiting for
  a task. The steps
  are defined in `scripts/check/check-tiers.mjs`; `check-tiers.test.mjs` proves each one appears in
  the CI gate, that every step fails its tier, and that the tiers nest. Clippy runs the
  workspace lint set, pedantic included, with warnings denied. No list exempts a test from
  the tiers: fix a timing-sensitive test with an injected clock or deadline polling on observable
  output instead of quarantining it.
- `pnpm run docs:build` stages `docs/` into `dist/docs-site`, checks every
  relative link and heading anchor, and runs `zensical build --strict` (install Zensical with
  `uv tool install zensical`). `pnpm run docs:reference:check` verifies that the environment-variable
  and error-code references match the source (`pnpm run docs:reference:write` regenerates
  `docs/reference/error-codes.json`; add a description to `docs/reference/environment-notes.json`
  for a new variable). `zensical.toml` holds the navigation.
- `pnpm run check` is the root build, type, lint, format, test, and package gate, and it also runs
  the Rust gate (`pnpm run check:rust`: fmt and Clippy, the test build, and the test binaries in
  three shards) as steps of the same graph, so one command is the whole local gate. It runs
  `check:serial` (the canonical, ordered list of gates) as a dependency graph:
  the native and TypeScript builds overlap, then independent gates, test files,
  and pack checks run concurrently within CPU and memory budgets
  (`--jobs N` defaults to three quarters of the cores; `--memory-mb N`, `SYTUI_CHECK_JOBS`, `SYTUI_CHECK_MEMORY_MB`) and
  a per-step timing table is printed. `pnpm run check --keep-going` reports
  every failure instead of stopping at the first, `--only REGEX` runs matching
  steps plus what they need, `--skip REGEX` treats matching steps as done, and
  `--list` prints the plan. `pnpm run check:serial` runs the same gates strictly
  one after another.
- Forgejo's ordinary `check` job runs the canonical source gates and every
  unprivileged workspace's packed contract through `ci-check-unprivileged.mjs`.
  Master uses the aggregate-candidate packed contract in the Node/Bun runtime
  matrix on `homelab-isolation` instead of duplicating it in the artifact
  producer. The `check` job runs `check:serial`, one gate at a
  time, because the runner has three CPUs.
  Scheduler, graph, and parallel-runner regression tests still run through
  `test:release` in both gates; CI does not need to run the resource-hungry
  parallel gate on this constrained runner to exercise scheduler contracts.
  Terminal (PTY and qualification) suites share the `pty` lock, which has three permits, so three
  suites run side by side, each holding one CPU slot: they mostly wait on the app under test. The
  slow qualification suites (`scenarios`, `modal-overlay`) and the showcase `pty-smoke` suite also
  run three of their tests at once inside the file (`describe` with `concurrency`), each test on its
  own terminal. `pty-hostile` stays sequential: its seeded hostile-input runs hung in about one of
  fifteen concurrent runs and in none of sixteen sequential ones. Vitest takes the whole budget and
  runs alone, because some of its suites rewrite the shared native attestation files in place and
  a terminal suite that loaded them meanwhile failed with `SYTUI_NATIVE_ARTIFACT_INVALID`.
  The scheduler starts the heaviest remaining chain first and reserves CPU for a task that does not
  fit yet: a lower-priority task starts meanwhile only if its recorded duration
  (`dist/check-timings.json`) ends before the reservation, so wide steps (Vitest, the packed
  install) are not starved by a stream of small ones. The first run after a change to the step set
  has no recorded durations and schedules less well.

  The Rust steps share the Cargo target directory. fmt/Clippy, the test build and the native
  release build queue on the `cargo` lock; the test binaries run in three shards after the build
  and the recorded packages. A shard runs every third binary, and all binaries of
  `sytui-native-test` stay in one shard: each cargo run re-links that package's executable and its
  tests check the identity of the running one.
  The packed external-consumer steps (`packed-pipeline-adversarial`, `starter-import`) require a
  clean, committed tree and an up-to-date native build: commit, then `pnpm run build`, before the gate.

  Gate timings on a 10-core M1 Pro (`pnpm run check --keep-going`, warm Cargo cache): see the
  notes in `docs/ci-runner-notes.md`.

  Test-file reachability audit: the `sytui` package's Vitest projects
  (`packages/sytui/vitest.config.ts`) select the TypeScript suites. The `sytui`
  `test` script selects the remaining Node `.test.mjs` suites.
  Root `test:release` includes the scheduler and benchmark driver unit tests (not
  performance campaigns). Some Node suites register tests
  indirectly: `prepared-output` registers `build-packages`, `build-style-bundle`
  registers `style-source-scan-contract`, `check-rust` imports
  `generate-linebreak-tables`, and `release-toolchain` imports
  `release-toolchain-retained`, and `native-provenance`
  imports its drift and inventory suites. `ci-tier` invokes the Python cgroup
  delegation tests. Qualification selects `qualification/*.test.mjs`;
  The delegated runtime step exports the configured Node executable as
  `npm_node_execpath`, which Bun packed checks use to authenticate Node workers.
  Packed AppShell occlusion PTY checks run their `node:test`/`node-pty` harness
  on Node, using `npm_node_execpath` in the Bun cell. As with the packed PTY
  consumers, the app child still runs on the selected runtime (Node or Bun).
  Native wake teardown uses normal Node-API callback release, allowing queued
  wakes to drain and release Bun's event-loop reference after app closure.
  Packed native provenance checks stream each gzip archive once to a private
  temporary tar snapshot, then retain the exact-member, link, duplicate-header,
  checksum, and attestation checks against that snapshot. The temporary snapshot
  is removed on success and failure. Packed text inventory uses the shared
  plain-ustar text reader rather than decompressing an archive for every source
  file; unsupported headers retain the per-member tar fallback.

- Focused gates include `pnpm run typecheck`, `pnpm run lint`,
  `pnpm run format:check`, `pnpm run check:dependencies`,
  and `pnpm run knip`, which fails on source files unreachable from the
  package's public entry points.
  `pnpm run format` writes files; use `format:check` to validate only.
- `pnpm run lint:tests` is the test-quality lint, also run by
  `pnpm run check`. It reports constant or self-comparison assertions,
  assertions over implementation source text, presence-only matchers
  (`toBeDefined`, `toBeTruthy`, a null check on a throwing `getBy*` query), and per-item loop or `every`
  assertions that pass on an empty collection. Any finding, unparsable target,
  or lint configuration failure exits non-zero. Pass paths
  (`pnpm run lint:tests packages/sytui/test`) or `--all` to list every
  finding. Allow a reviewed finding with
  `// lint-tests-allow <rule>: <reason>`; rules, exemptions, and known
  false-positive limits are documented in `scripts/check/lint-tests.mjs`.
- `pnpm run test` runs root and workspace tests; `pnpm run pack` runs package
  checks. Use the workspace commands below for focused package validation.
- Build routes are `pnpm run build`, `pnpm run build:typescript`, and
  `pnpm run build:styles`; `pnpm run clean` removes generated build output.
  The native build keeps a read-only, content-authenticated snapshot of the
  pinned Rust toolchain at a path derived from its identity
  (`sytui-producer-toolchains-<uid>` under the system temporary directory), so
  Cargo reuses dependency builds between runs. Every build re-authenticates it
  and fails closed on a modified, symlinked or foreign entry; delete it only
  while no build is running.
- Specialized consumer and release routes include `pnpm run bundle:local`,
  `pnpm run release:check`,
  and `pnpm run publish:dry-run`. Check the root manifest
  for the exact inputs and effects before using one.

## Performance budgets

`pnpm run check:perf` (`scripts/bench/check-budgets.mjs`) enforces the Alpha performance
budgets. It builds when outputs are missing, runs the PTY scenarios
`leaf-2000-direct`, `showcase-page`, `showcase-idle`, `showcase-tab` and `counter` (the bundled
`sytui` entry) three times each, takes the median of every metric, and runs the
frame bench (`scripts/bench/run.mjs`, three runs, medians) against the committed
`scripts/bench/baseline.json`. It prints a table and exits 1 on any miss.

| Metric                                                                     | Budget                                              |
| -------------------------------------------------------------------------- | --------------------------------------------------- |
| Keypress to first output byte (showcase tab)                               | p50 <= 33 ms, p95 <= 50 ms                          |
| Sidebar click to first output byte (showcase page; the whole page renders) | p50 <= 90 ms, p95 <= 130 ms                         |
| Leaf update, 2,000 nodes (`leaf-2000-direct`, JS + native frame)           | p95 <= 20 ms                                        |
| Keypress to first output byte (`leaf-2000-direct`, `list-10k`)             | p50 <= 33 ms, p95 <= 50 ms                          |
| List key update, 10,000 rows (`list-10k-frame`)                            | p95 <= 28 ms                                        |
| Wheel scroll, 10,000 mixed-height messages (`feed-10k-frame`)              | p95 <= 33 ms                                        |
| Frame interval of a running transform transition                           | p95 <= 20 ms                                        |
| Select arrow press, open list, back and forth (`select-spam`)              | p50 <= 80 ms, p95 <= 150 ms                         |
| Colour area drag sweep (`colorarea-drag`), first byte; JS + native frame   | p50 <= 50 ms, p95 <= 80 ms; frame p95 <= 70 ms      |
| Shared element swap click (`shared-element-swap`), first byte; frame       | p50 <= 50 ms, p95 <= 75 ms; frame p95 <= 70 ms      |
| Running transition on an ssh route (`animation-transition-slow-link`)      | frame interval p95 <= 70 ms; <= 160 frames in 6 s   |
| Cold start to first complete frame (Counter)                               | <= 300 ms                                           |
| Cold start to first complete frame (showcase)                              | <= 600 ms                                           |
| Cold mount to first frame (10,000-row list)                                | <= 571 ms                                           |
| Cold mount to first frame (10,000-message transcript, `feed-10k`)          | <= 1000 ms                                          |
| Idle CPU over 5 s after startup (Counter, showcase)                        | <= 1% (Counter), <= 2% (showcase, nothing animated) |
| Idle CPU, showcase Button page (pending spinner, 4 wakes a second)         | <= 8%                                               |
| RSS after showcase start, peak over the scenario                           | <= 228 MB, <= 306 MB                                |
| RSS peak (Counter, 10,000-row list)                                        | <= 150 MB, <= 230 MB                                |
| Frame bench median/p95 per scenario                                        | <= baseline +25% (+50 us); bytes p95 +5%            |

The interaction rows (`select-spam`, `colorarea-drag`, `shared-element-swap`, the ssh
transition) were set on 2026-11-18 from three-run medians at a 1-minute load of about 10, so
they carry load margin rather than the quiet-machine margin below; tighten them with the
rule below on a quiet machine. On an ssh or Mosh route (`SSH_TTY`, `SSH_CONNECTION`,
`SSH_CLIENT`, `MOSH_*`) transitions and animations are paced at 50 ms instead of 16 ms, which
is why the ssh row budgets a frame count: about 100 frames in 6 s against 320.

The showcase rows were re-based on 2026-11-18 after an A/B run of the commit that set them
(727a5b607, rebuilt) against the current tree, same machine, same load, three alternating runs.
Findings: (1) the `showcase-page` scenario had stopped clicking sidebar rows when the top bar
moved them (rows 4 and 5 became 7 and 8), so it measured the time to the next spinner frame;
it clicks the real rows again. (2) The Button page is now about twice the page it was (580-680
nodes and 1,300-1,500 ops against 270-340 and 600-700), and a click no longer paints an early
press frame, so first byte is the full page render: p50 61-70 ms at load 8-12 (was 24-25 ms for the
small page). Per node the page costs less than before. (3) The default page shows a pending
button whose spinner is a visible animation (4 wakes a second, about 13 ms each); a page with
nothing animated idles at 0%, which the `showcase-idle` scenario holds to 2%. (4) Cold start
grew with the default page (926 nodes against 684) and a 17.1 MB addon against 15.6 MB.

### Measuring and updating budgets

Budgets are judged **warm**: `--warm` is part of both `check:perf` scripts, and the first
run after a build is discarded because it reads caches, code signing and page cache that
later runs find hot (Counter cold start 305 ms on that run, 200 ms on every run after).
To re-measure, run `node scripts/bench/check-budgets.mjs --quick --warm --runs 1` (or
`--warm --runs 1 --only <scenario> --skip-frame-bench` for the full-tier scenarios) once to
prime, then at least five more times, each with the 1-minute load average under 4
(`uptime`; wait and rerun if higher). One run is one sample: the median of a single run is
that run.

One margin rule applies to every budget: **new budget = the p95 of the runs (nearest rank,
so the worst run for five to twenty runs) x 1.2, rounded up to a whole unit.** A budget the
current code already meets is kept as it is. The one exception is the 2,000-leaf frame time:
it met 16 ms in the five runs but missed at 16.6 ms in two `check:perf:quick` runs at
load about 6, so its measured p95 is 16.6 ms and its budget 20 ms. The transition frame
interval (17.9 to 18.2 ms against 20) is steady to 0.3 ms and stays.
Measured on 2026-11-15 (Apple silicon, five warm runs at load about 4):

| Budget                              | Old     | Runs                                                | New  |
| ----------------------------------- | ------- | --------------------------------------------------- | ---- |
| Showcase cold start (ms)            | 300     | 326.4 316 320.1 320.5 323.4                         | 392  |
| Showcase idle CPU (%)               | 1       | 0 0 1.3 0 0                                         | 2    |
| RSS after showcase start (MB)       | 150     | 155.2 156.8 189.3 156.9 157.5                       | 228  |
| RSS peak, showcase (MB)             | 150     | 248 248.1 254.9 247.6 248.4                         | 306  |
| List 10k cold mount (ms)            | 150     | 452.1 456.8 448.8 475.3 448.2                       | 571  |
| List 10k RSS peak (MB)              | 150     | 190.5 190.9 190.6 188.5 189.7                       | 230  |
| List 10k key update p95 (ms)        | 16      | 21.9 21.5 22 22.7 21.7                              | 28   |
| Showcase page p50 / p95 (ms)        | 33 / 50 | 19.6 18.9 19.3 18.9 18.7 / 27.3 21.5 26.8 23.2 21.4 | kept |
| Showcase tab p50 / p95 (ms)         | 33 / 50 | 13.5 13.5 13.2 13.6 13.4 / 27.9 28 28.2 27.5 28     | kept |
| 2,000 leaves p50 / p95 (ms)         | 33 / 50 | 5.7 5.9 5.8 5.7 5.8 / 12.3 12.6 12.4 12.3 12.4      | kept |
| 2,000 leaves frame p95 (ms)         | 16      | 13.3 13.2 13.9 13.1 13; load 6: 16.6 16.6           | 20   |
| List 10k p50 / p95 (ms)             | 33 / 50 | 13.8 14.2 13.9 13.7 14.4 / 18 18.3 19.8 20.2 20.2   | kept |
| Transform transition frame p95 (ms) | 20      | 17.9 18.1 17.9 17.9 18.2                            | kept |
| Counter cold start (ms)             | 300     | 200.7 200.4 200.1 206.6 196.5                       | kept |
| Counter RSS peak (MB)               | 150     | 123.4 123.6 122.9 123.8 123.1                       | kept |

The RSS-after-start sample is the least stable row: it is one `ps` read taken when the first
frame lands. Counter idle CPU read 0% on every run and is kept at 1%.

To update a budget after an intentional change, re-measure as above, apply the rule, edit
`scripts/bench/budgets.json` and the tables here in the same commit. A budget that a change
makes miss is a regression to fix, not a number to raise.

The leaf update is a frame time, not a first-byte latency: the `leaf-2000-direct-frame`
scenario runs the same fixture under `SYTUI_PROFILE` and takes the p95 of the `total_ms`
of its keypress `sytui.profile.frame` records (state change, React render and commit, JS
lowering, then native apply, style, layout, composition and output up to the applied
commit). Profiling adds overhead, so the first-byte rows run unprofiled.

Budgets and scenario options live in `scripts/bench/budgets.json`; budget
parsing and evaluation are unit-tested in `scripts/bench/check-budgets.test.mjs`. A
first complete frame is the end of the output burst (no 50 ms gap) holding the
scenario's ready marker. Idle CPU is the app process's CPU time delta over the
idle window; both it and RSS read `/proc` on Linux (the CI image has no `ps`) and `ps`/`top` on macOS. The budgets are calibrated for a
quiet macOS machine; run the check with nothing else building. Timing rows (ms latency,
frame counts, cold start) are absolute numbers calibrated on the machine recorded in
`scripts/bench/baseline.json`; they are enforced only on a host with the same platform and CPU
model. Elsewhere (CI runners) they are measured and printed as `not gated`, and only the
RSS (MB) and idle-CPU (%) rows and the baseline-relative frame bench block. After an
intentional frame-bench change, refresh the baseline on a quiet machine with
`node scripts/bench/check-budgets.mjs --write-baseline` and commit it with the numbers.

`pnpm run check:perf:quick` is the short tier: the showcase, 2,000-leaf and counter
scenarios plus the three interaction scenarios (`select-spam`, `colorarea-drag`,
`shared-element-swap`), median of three runs each, without the frame bench. It is not part of
`pnpm run check`: latency is only meaningful on an idle machine, so run it on its own (a few
minutes) before pushing a change to rendering, layout, text or input paths. The nightly perf
workflow runs the full tier. It never retries: a missed budget
prints the measured value beside the budget and fails the step, and the median of three is
the only noise control. Both tiers fail a scenario
in which fewer than nine in ten keys drew anything, since latency is taken only from
answered keys. Latency read after an idle gap includes the machine's wake-up cost: on a
locked or background-priority session the same key can cost several times what it costs
on awake cores, so compare runs taken in the same machine state. `--warm` (on
`check-budgets.mjs` and `bench:pty`) keeps the cores awake with spinning helper processes
for the length of each scenario and prints the state above the table; memory, cold start
and idle CPU are read from the app process and are the same in both states. `pnpm run bench:trackpad`
and the `showcase-wheel`, `showcase-hover`, `showcase-arrow` and `showcase-trackpad`
scenarios of `pnpm run bench:pty` are manual and have no budgets.

`pnpm run check:perf` runs in the `Perf` workflow (`.forgejo/workflows/perf.yml`) every night and
on demand. It is not a CI gate: the shared Linux runner is noisier than the budgets assume (RSS and
idle CPU are not measured there at all), so the former `perf` job of `ci.yml` failed on every run
and cost about 17 minutes. Rerun a single failure locally before changing a budget.

## Ownership before implementation

Read the [architecture guide](architecture.md) before choosing a write
scope. TypeScript owns components, TSX reconciliation, source state, and
application actions. The Rust native crates own the retained tree, layout,
text/cells, frame rendering, terminal lifecycle, and input parsing.
`sytui-protocol` owns encoded mutation and event values and spec revisions. The
private Node-API/session ABI and its TypeScript adaptation, including commit
witnesses, input provenance, framed output, queue counts, and wake/drain
coordination, are jointly owned by `sytui-napi` and the `host/` area of `sytui`; the Node
host adapts process streams and writes physical output.

- Keep public behavior in the package that owns its contract.
- Keep the facade independent from private native and terminal-host details.
- Keep native retained, layout, text, and frame-rendering behavior in the
  owning Rust crate.
- Declare package dependencies in the package that imports them.
- Keep native terminal operations inside `sytui-terminal` and Node process-stream integration in its host package.
- Add deterministic tests for changed behavior.
- Do not require credentials, network access, or generated user state in tests.
- Keep scripts reusable and tied to a package command or CI check.
- Preserve the separate MIT grants and inherited attribution in `LICENSE` and
  `THIRD-PARTY-NOTICES`.

Use the package-local scripts for focused validation:

```sh
pnpm --filter=sytui run test
pnpm --filter=sytui run pack:check
pnpm --filter=sytui run runtime:smoke:node
```

For Rust or native-host changes, Cargo uses the pinned toolchain from
`rust-toolchain.toml` and resolves the locked dependency graph from its
configured registry. Keep `Cargo.lock` unchanged unless the dependency change
requires an intentional update, and use `--locked` for validation:

```sh
pnpm run check:rust
```

This command runs the workspace format, check, Clippy, tests, and locked
metadata checks. It may access the Cargo registry; native development does not
require a checked-in dependency source tree.

Clippy denies functions over 100 lines (`too_many_lines`, threshold in `clippy.toml`),
tests included. Split a long function into named steps; do not add an expectation.

The native session mouse-write failure test pauses the physical writer, captures
its successful mode transitions, then closes every PTY master before releasing
the writer. This produces a real slave write failure on Linux and macOS.
Filling a nonblocking PTY until `WouldBlock` is not a stable failure injection:
kernel buffering can make room for the next small write without a master read.

The complete gate is the final authority:

```sh
pnpm run check
```

## Showcase and authoring

The `showcase/` workspace is an independent consumer of the public package. When
changing a public entry point, run at least one packed-consumer check and the
showcase. Public
application authoring uses the first-party TSX runtime; no external framework
peer dependency is required.

For docs-only scratch apps, build the checkout once and materialize the exact
public package closure into a caller-owned temporary directory:

```sh
BUNDLE_DIR="$(mktemp -d)/sytui-packages"
pnpm run build
pnpm run bundle:local "$BUNDLE_DIR"
```

The bundle command only packs already-built outputs, runs an offline Node 22
consumer smoke, and never writes archives or generated files into the
checkout. The finished closure is moved into the caller-owned directory, and the
command fails closed when the host package's verified native artifact is
unavailable. Terminated commands distinguish exit codes from signals and retain
child PID, status and signal in the error cause.

## Worktree and handoff flow

Use the existing checkout for nonconflicting work. Create a separate worktree
when concurrent changes need isolation. Do not reset, clean, or overwrite
another contributor's work.

```sh
git status --short --branch
git worktree add -b work/<topic> ../sytui-<topic> dev
cd ../sytui-<topic>
```

Keep one owner per write scope. Make a focused change and preserve meaningful
behavioral tests. Run affected checks during development and the required
combined gates at integration. Reuse passing evidence only while its inputs
remain unchanged. Commit only owned files when authorized; do not push or
publish from a task worktree.

The required TypeScript/package and Rust gates are:

```sh
pnpm run check
```

`pnpm run check` includes the Rust gate; `pnpm run check:rust` alone runs only that part serially.

## Engine crates

The engine is the `sytui-engine-*` crates (layout in [architecture.md](architecture.md)) behind the
`sytui-engine` facade, which owns the integration tests in `tests/` and the benchmark. Run unit tests
of one part with `cargo test -p sytui-engine-<part> --lib`; edits rebuild only that crate and the
crates above it. A module reaches another crate through its root name (`crate::Name`); items another
crate needs are `pub` and re-exported in a "Sibling seam" block of the owning crate's `lib.rs`, not
re-exported by `sytui-engine`. Direct first-party edges are listed in
`scripts/check/dependency-edges.json`; `crates/sytui-engine/tests/dependency_direction.rs` pins the
manifest rules.

## Property tests

The key parser (`crates/sytui-terminal`, `key::tests::property` and
`child_pty_input::encoding`) and line breaking and width (`crates/sytui-engine-text`,
`line_layout::property_tests`) have `proptest` property tests. Each runs 256 cases by default, well
under a second. Set `PROPTEST_CASES` for a longer search, for example
`PROPTEST_CASES=20000 cargo test -p sytui-terminal -p sytui-engine-text property`. A failing case is
saved under `proptest-regressions/` next to the crate; commit it with the fix.

Streams that stop inside an unterminated control string are not split-invariant on purpose: a read
that ends there is typing once the time bound passes, and a terminal reply is written in one piece.

## Dependency advisories

`pnpm run audit:npm` and `pnpm run audit:cargo` are blocking steps of the heavy tier (the `audit` job of
`ci.yml`, on `master`) and a nightly workflow repeats them (cargo-audit 0.23.0). A red run needs a dependency bump. When no fixed
release can be used yet, add the advisory to `.cargo/audit.toml` with the reason it does not apply and the
date, and remove the entry once the upgrade is possible.

## Release profile experiments

Measured on 2026-11-13 (Apple silicon, Rust 1.85, `cargo bench -p sytui-engine --features perf-spans
--bench frame_bench -- --frames 200`, two runs each):

| Profile                       | Addon size | Clean build | Frame medians                   |
| ----------------------------- | ---------- | ----------- | ------------------------------- |
| default release               | 15.5 MB    | 48 s        | baseline                        |
| `lto = "thin"`                | 15.5 MB    | 48 s        | not measured, no change in size |
| `lto = "fat"`, 1 codegen unit | 13.8 MB    | 102 s       | 5 to 13 percent faster          |

Fat LTO is not adopted yet: the gain is a fraction of a millisecond per frame, and the doubled build
has not been run on the CI runner (three cores, 4 GB, 30 minutes) or through the reproducibility check.
Revisit once CI runs the native build on current code.
