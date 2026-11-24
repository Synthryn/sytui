# Releasing

`staging` is the release branch. SyTUI is pre-alpha and private: packages publish
to the Forgejo npm registry at one lockstep version. There is no signing plan,
custodian or approval document; a release is a tag or an approved dispatch.

## What is attested

Every native addon is built from a source commit and carries proof of that:

- a SHA-256 checksum and a per-addon provenance record (source revision, pinned
  Rust toolchain, producer, dependency inventory);
- a reproducible-build check (`SYTUI_NATIVE_VERIFY_REPRODUCIBLE=1` builds twice
  and compares);
- the generated dependency inventory `packages/sytui/native-dependency-inventory.json`
  and `THIRD-PARTY-NOTICES`, regenerated with
  `node packages/sytui/scripts/native-provenance.mjs --write` whenever
  `Cargo.lock` changes.

The toolchain is pinned in `rust-toolchain.toml` and `release-toolchain.json`.

## Build and verify a native binary

```sh
pnpm run build
node packages/sytui/scripts/native-provenance.mjs --verify-cell linux-x64-gnu
```

Only `linux-x64-gnu` is produced by CI. Other platforms build from a checkout
(see `docs/getting-started.md`).

## A multi-platform package from macOS

The Linux producer is a pinned GNU closure that runs only on Linux, so the Linux addon is built
on a Linux host and merged with the host's own cell. From a clean, committed checkout:

```sh
scripts/release/remote-linux-cell.sh <ssh-host> packages/sytui/.native-cells
node scripts/build/native-packages.mjs notices
SYTUI_NATIVE_CELL=darwin-arm64 SOURCE_DATE_EPOCH=0 SYTUI_NATIVE_VERIFY_REPRODUCIBLE=1 node packages/sytui/scripts/build-native.mjs --cargo-jobs 4
mkdir -p packages/sytui/.native-cells/sytui-native-darwin-arm64
cp -R packages/sytui/dist/native/. packages/sytui/.native-cells/sytui-native-darwin-arm64/
rm -rf packages/sytui/dist/native
SOURCE_DATE_EPOCH=0 SYTUI_NATIVE_CELL=linux-x64-gnu node packages/sytui/scripts/build-native.mjs --aggregate packages/sytui/.native-cells
node packages/sytui/scripts/native-provenance.mjs --verify-aggregate
pnpm run build:typescript && pnpm run bundle:local <directory>
```

The archive then carries both addons and the loader picks the one for the running platform.

## Publish

`.forgejo/workflows/alpha-publish.yml` builds the addon, packs the lockstep
tarballs, verifies them in a clean consumer, then runs `npm publish`. A real
publish happens for a `v*` tag, or a manual dispatch from `staging` with
`SYTUI_PUBLISH_APPROVED=true`. Every other run is `npm publish --dry-run`.
The registry token is the repository secret `SYTUI_FORGEJO_NPM_TOKEN`.

The repository tooling uses pnpm, but release packing and publishing stay on `npm pack` and
`npm publish`: npm ships with Node, the tarballs are what consumers install with any manager, and
the attested tarball hashes are produced and verified by one tool.

Locally, `pnpm run publish:dry-run` runs the release checks plus a dry-run publish
against a built aggregate native candidate. `pnpm run release:check` is the same
without the dry run. Both refuse a git config with credential helpers. They validate the
candidate (clean source, release contract, spec hashes, dependency policy, aggregate provenance
and the packed closure); lint, typecheck, tests and the Rust gate run in their own CI jobs on the same commit.

To prove the packed `sytui` works outside the repository, `pnpm run check:clean-consumer` packs the
checkout, installs it into an empty project, runs the quickstart Counter app under a PTY and runs
its `sytui/testing` tests; `pnpm run check:clean-consumer:linux` does the same in a Linux
container on a non-Linux host. It is a human-run check: `alpha-publish.yml` verifies its staged
tarballs with `forgejo-npm-stage.mjs --verify` instead.
