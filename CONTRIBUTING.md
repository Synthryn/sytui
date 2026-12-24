# Contributing

## Setup

- Node.js 22.22.1+, 24.15+ or 26.
- pnpm 12. `corepack enable` picks up the version pinned in `package.json`
  (on Node 26, install Corepack first: `npm install -g corepack`).
- Rust 1.100.1 with exactly `rustfmt` and `clippy`:

  ```sh
  rustup toolchain install 1.100.1 --profile minimal --component clippy,rustfmt
  ```

- macOS: Xcode or the Command Line Tools.
- Linux: the pinned manylinux 2.28 toolchain, extracted to a directory and named by
  `SYTUI_GNU_TOOLCHAIN_ROOT` and `SYTUI_GNU_MACHINE` (`x86_64-redhat-linux` or
  `aarch64-redhat-linux`). [`.github/actions/setup`](.github/actions/setup/action.yml) shows how to
  extract it with Docker. Without Docker, `pnpm run toolchain:gnu <empty directory>` downloads the
  same files (1 to 2 GB of traffic) and prints the two variables.
- Linux: also `python3`, `make` and `g++`.

`pnpm run build` reports everything that is missing at once, before it compiles.

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm run showcase
```

## The native build is strict

It is reproducible, so it refuses anything that could change the binary:

- a Cargo configuration file: `~/.cargo/config.toml` (or `config`), `.cargo/config.toml` in any
  parent directory of the checkout, or `/etc/cargo/config.toml`;
- `NODE_OPTIONS`, `NODE_PATH`, `RUSTFLAGS`, `RUSTC_WRAPPER`, `CC`, `SDKROOT` and the other compiler
  variables listed in `packages/sytui/scripts/build-native-environment.mjs`;
- any other `CARGO_*` variable, such as `CARGO_BUILD_JOBS`, except the proxy, network and
  terminal settings;
- a `CARGO_HOME` or `RUSTUP_HOME` other than the default under `HOME`;
- with `SYTUI_NATIVE_VERIFY_REPRODUCIBLE=1` only, any extra component or target on the pinned
  toolchain, such as `rust-analyzer` or `llvm-tools`; the error prints the `rustup` command that
  removes it. Without that variable the build prints one hint and goes on.

Move the Cargo config aside for the build, and run `env -u NODE_OPTIONS -u RUSTC_WRAPPER pnpm run
build` if your shell sets either.

The toolchain is always read from your account's home folder, even when `HOME` points elsewhere.

On macOS the terminal tests need Python 3.13 or newer: run them with `PYTHON=python3.14` (or
another 3.13+ interpreter) if `python3` is older.

## Building uncommitted native code

The native build refuses uncommitted changes in what it compiles. To try such changes, set
`SYTUI_NATIVE_DEVELOPMENT=1`:

```sh
SYTUI_NATIVE_DEVELOPMENT=1 pnpm run build
pnpm run showcase
pnpm run test:ci-unit   # uses the module as built; rebuild it after Rust changes
```

Every other check still applies. The module is marked `development: true` and is never staged or
published. To try it in a SyPi checkout, bundle it and hand the directory to SyPi's setup:

```sh
pnpm run bundle:local /path/to/new-directory
node scripts/setup.mjs --sytui-bundle /path/to/new-directory   # in the SyPi checkout
```

## Checks

Run the narrowest thing that exercises your change while you work, then before opening a pull
request:

```sh
pnpm run check        # build, types, lint, format, tests, pack, and the Rust gate
```

Commit first: the packed-install steps need a clean tree. [docs/development.md](docs/development.md)
covers faster tiers and focused commands.

## Pull requests

- Open them against `dev`.
- One change per pull request, with a [Conventional Commits](https://www.conventionalcommits.org)
  subject (`fix:`, `feat:`, `docs:` ...); the changelog is generated from them.
- Changed behavior has a test that fails without the change. Tests are deterministic and need no
  network or credentials.
- No new `@ts-*` or lint-disable comments, Rust `#[allow]` or TODO markers (`pnpm run check`
  rejects them), and no skipped tests. A Rust lint that must stay quiet takes
  `#[expect(lint, reason = "...")]`.
- Update the docs when public behavior changes.
- Report vulnerabilities as described in [SECURITY.md](SECURITY.md), not in a public issue.
