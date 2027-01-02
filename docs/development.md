# Development

Setup and the native build requirements are in [CONTRIBUTING.md](../CONTRIBUTING.md).

## Building on Windows

Releases carry a `win32-x64` package. To build one from a checkout you need the Node.js and Rust versions
named in [CONTRIBUTING.md](../CONTRIBUTING.md) and the Visual Studio C++ build tools. In PowerShell:

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm run build:typescript
node scripts/build/native-packages.mjs notices
pnpm --filter=@synthryn/sytui run build:native
node packages/sytui/test/host/windows-native-smoke.mjs
```

The embedded terminal has tests that run real programs:

```sh
cargo test --package sytui-terminal --locked --test conpty_pane
node packages/sytui/test/host/windows-pane-smoke.mjs
```

To try a pane on a computer without the toolchain, download the `windows-pane-check` artifact of a CI
run (kept for 7 days) and run `node windows-pane-check.mjs` in it. It needs only Node: it installs the
packed packages into a temporary folder, runs the checks and opens a small app with a shell in a pane.

## Checks

```sh
pnpm run check                 # everything, as a parallel graph
pnpm run check:light           # dev branch tier: typecheck, lint, format, fast tests
pnpm run check:medium          # staging: adds builds, full tests, pseudo-terminal suites
pnpm run check:heavy           # master: adds reproducibility, both runtimes, sanitizers, audits
pnpm run check:rust            # fmt, Clippy, Rust tests, locked metadata
```

`node scripts/check/check-tiers.mjs <tier> --list` prints a tier's steps; CI runs the tier that
matches the branch.

Linting asks the native module what each class can do, so run `pnpm run build` once before
`check:light` or `lint` in a fresh checkout.

CI also runs the sanitizer shards (AddressSanitizer, ThreadSanitizer, Miri and Valgrind on the
built native library) for `staging`. They need Linux and the pinned nightly toolchain; `miri` alone
also runs elsewhere (`bash scripts/check/miri.sh`).

The medium tier also needs `cargo-deny` 0.21.0 and `cargo-machete` 0.9.1, and the heavy tier
`cargo-audit` 0.23.0 (`cargo install <name> --locked --version <version>`). A tier stops before
its first step when one is missing.

`pnpm run check` takes `--keep-going`, `--only REGEX`, `--skip REGEX`, `--list` and `--jobs N`.

Focused commands: `pnpm run typecheck`, `lint`, `format:check`, `check:dependencies` and `knip`;
`pnpm run format` writes files. For one package:

```sh
pnpm --filter=@synthryn/sytui run test
pnpm --filter=@synthryn/sytui run pack:check
pnpm --filter=@synthryn/sytui run runtime:smoke:node
```

`pnpm run lint:tests` rejects constant or self-comparison assertions, assertions on source text,
presence-only matchers and loops that pass on an empty collection. Allow a reviewed case with
`// lint-tests-allow <rule>: <reason>`; the rules are in `scripts/check/lint-tests.mjs`.

## Tests

- Fix a timing-sensitive test with an injected clock or by polling for observable output. Do not
  skip or retry it.
- `node --test --test-timeout` only stops a hung run: on Node 22 it limits a whole file, so its
  value covers the largest file on a busy machine.
- Clippy denies functions over 100 lines, tests included. Split them.
- Public changes: run a packed-consumer check and the showcase (`pnpm run showcase`), which uses
  only the public package.
- Key parsing and line breaking have `proptest` property tests. For a longer search run
  `PROPTEST_CASES=20000 cargo test -p sytui-terminal -p sytui-engine-text property`, and commit any
  file a failure writes under `proptest-regressions/`.

To try the packages outside the checkout, after `pnpm run build`:

```sh
pnpm run bundle:local "$(mktemp -d)/sytui-packages"
```

## Where code goes

See [architecture](architecture.md). TypeScript owns components, the React reconciler, state and
application callbacks. Rust owns the retained tree, layout, text, rendering, terminal lifecycle and
input parsing. The private Node-API boundary belongs to `sytui-napi` and `packages/sytui/src/host`.

The engine is the `sytui-engine-*` crates behind the `sytui-engine` facade, which owns the
integration tests and the benchmark. `cargo test -p sytui-engine-<part> --lib` tests one crate. An
item another crate needs is `pub` and re-exported in the "Sibling seam" block of the owning crate's
`lib.rs`, not by `sytui-engine`. First-party edges are listed in
`scripts/check/dependency-edges.json`.

Keep scripts tied to a `package.json` command or a CI check, and preserve the MIT grants and
attribution in `LICENSE` and `THIRD-PARTY-NOTICES`.

## Performance budgets

```sh
pnpm run check:perf            # all scenarios and the frame benchmark
pnpm run check:perf:quick      # a shorter set
```

Budgets are in `scripts/bench/budgets.json`, the frame baseline in `scripts/bench/baseline.json`.
Latency is only meaningful on an idle machine, so neither command is part of `pnpm run check`. Run
the quick set before changing rendering, layout, text or input paths. Timing rows are enforced only
on the platform and CPU recorded in the baseline; memory, idle CPU and the baseline-relative frame
bench are enforced everywhere.

To change a budget, take at least five warm runs on a quiet machine and set it to the worst p95
times 1.2, rounded up. A budget the current code meets stays as it is; a budget a change makes you
miss is a regression. After an intentional frame-bench change, run
`node scripts/bench/check-budgets.mjs --write-baseline`.

## Unsafe code

The workspace denies `unsafe_code`; each exception carries `#[expect(unsafe_code, reason = ..)]`.
`scripts/check/unsafe-code.test.mjs` fails when the counts differ from this table, so a new use
shows up in review.

| File                                                     | Uses | Why                                 |
| -------------------------------------------------------- | ---- | ----------------------------------- |
| `crates/sytui-engine/benches/frame_bench.rs`             | 7    | counting allocator of the benchmark |
| `crates/sytui-native-session/src/types/frame_napi.rs`    | 2    | Node-API value traits               |
| `crates/sytui-native-session/src/types/geometry_napi.rs` | 12   | Node-API value traits               |
| `crates/sytui-terminal/src/child_pty/conpty_api.rs`      | 25   | Win32 child process set-up          |
| `crates/sytui-terminal/src/child_pty/process.rs`         | 1    | child process set-up                |
| `crates/sytui-terminal/src/platform/windows.rs`          | 11   | Win32 console calls                 |

## Documentation

```sh
pnpm --dir web install
pnpm run docs:build            # checks links and anchors, then builds the site
pnpm run docs:dev
pnpm run docs:examples:check   # type-checks the ts/tsx blocks in the guides, checks the agent skill
pnpm run docs:reference:check  # environment variables and error codes match the source
```

`pnpm run docs:reference:write` regenerates `docs/reference/error-codes.json` and the pages made from
it (`error-codes.md`, `errors/`); a new environment
variable needs a description in `docs/reference/environment-notes.json`. Navigation is in
`scripts/docs/nav.mjs`.

`pnpm media` builds and then makes every picture in `docs/public/media`: the README and guide
pictures, the link preview of the site and one picture per component page. `pnpm media <directory>`
writes them there instead, to look at them first. `docs/media-src` runs
each with `@synthryn/sytui/testing/pixels`, so no terminal or screen is needed; macOS or Linux only.
One picture of `docs/guides/from-web.md` is made with Chrome and the animation with `ffmpeg`; without
them the other pictures are made and the command fails naming what is missing. Run it after a change
of the look and commit the result.

## Dependency advisories

`pnpm run audit:npm` and `pnpm run audit:cargo` are part of the heavy tier, and the nightly and release
workflows run `audit:npm` before they publish. A failure needs a
dependency update. When no fixed release exists, add the advisory to `.cargo/audit.toml` with why it
does not apply, and remove it once you can upgrade.
