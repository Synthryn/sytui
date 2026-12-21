# Releasing

SyTUI, SyPi and the SyPi plugins share one version. SyTUI publishes a version first; SyPi then
pins `@synthryn/sytui` at exactly that version.

## Channels

| Channel | Branch    | Version                       | npm tag  | Workflow                        |
| ------- | --------- | ----------------------------- | -------- | ------------------------------- |
| prod    | `master`  | `0.1.0-alpha.N`, tag `vX.Y.Z` | `latest` | `.github/workflows/release.yml` |
| nightly | `staging` | `version.mjs next`, no tag    | `next`   | `.github/workflows/nightly.yml` |

`dev` runs CI and publishes nothing.

## Packages

- `@synthryn/sytui`: the TypeScript package. It carries no binary and lists the platform packages
  as exact-version `optionalDependencies`.
- `@synthryn/sytui-darwin-arm64`, `-darwin-x64`, `-linux-x64-gnu`, `-linux-arm64-gnu`: one native
  addon each, with its checksum and provenance record. npm installs the one matching `os`, `cpu`
  and `libc`.

Source manifests stay `private`. `scripts/release/npm-stage.mjs` removes that and adds the
optional dependencies in a throwaway copy, so nothing can be published from the source tree.

## Version

```sh
pnpm run version:check                     # every manifest carries the same version
node scripts/version.mjs set 0.1.0-alpha.2 # write it everywhere
node scripts/version.mjs next              # today's nightly version
```

`set` also updates `Cargo.lock`, the dependency inventory and `THIRD-PARTY-NOTICES`. After a
dependency change, regenerate the inventory with
`node packages/sytui/scripts/native-provenance.mjs --write`.

## Cut a release

1. `node scripts/version.mjs set <version>`
2. `pnpm run changelog` (git-cliff, from the Conventional Commits since the last `v*` tag)
3. Commit, merge to `master`, and tag that commit `v<version>`.

`release.yml` checks that the tag matches the manifests, builds the four native packages, verifies
them in a clean consumer and publishes the platform packages before the main one, with npm
provenance. It needs the repository secret `NPM_TOKEN`. A rerun skips what is already published.

The nightly job publishes every night, even without changes, because SyPi pins the version of the
same date. It does nothing only when that version is already on npm.

## Dry run

`pnpm run release:dry-run` builds the current platform, packs its package set into
`dist/release-dry-run`, installs it into an empty project and draws a frame. Nothing is published.

The native build is reproducible and refuses anything that could change the binary: uncommitted
build inputs, `NODE_OPTIONS`, any Cargo configuration file (including `~/.cargo/config.toml`), and
a pinned toolchain with extra components installed.

## What is attested

Every native addon is built from a source commit and carries a SHA-256 checksum, a provenance
record (source revision, pinned Rust toolchain, producer) and the dependency inventory. Release
builds set `SYTUI_NATIVE_VERIFY_REPRODUCIBLE=1`, which builds twice and compares. The toolchain is
pinned in `rust-toolchain.toml` and `release-toolchain.json`; Linux addons link against the pinned
manylinux 2.28 closure named in `packages/sytui/native-provenance-schema.json`.

## Private Forgejo registry

Until the repository moves to GitHub, `.forgejo/workflows/alpha-publish.yml` publishes the
`linux-x64-gnu` set to the private Forgejo registry: a real publish for a `v*` tag or an approved
dispatch from `staging`, a dry run otherwise. Its token is `SYTUI_FORGEJO_NPM_TOKEN`.

## Release candidate checks

`pnpm run publish:dry-run` and `pnpm run release:check` validate a built aggregate native
candidate (clean source, release contract, spec hashes, dependency policy, aggregate provenance
and the packed closure). `pnpm run check:clean-consumer` installs the packed checkout into an empty
project and runs the quickstart app under a PTY.
