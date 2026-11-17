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
npm run build
node packages/sytui/scripts/native-provenance.mjs --verify-cell linux-x64-gnu
```

Only `linux-x64-gnu` is produced by CI. Other platforms build from a checkout
(see `packages/sytui/docs/quickstart.md`).

## Publish

`.forgejo/workflows/alpha-publish.yml` builds the addon, packs the lockstep
tarballs, verifies them in a clean consumer, then runs `npm publish`. A real
publish happens for a `v*` tag, or a manual dispatch from `staging` with
`SYTUI_PUBLISH_APPROVED=true`. Every other run is `npm publish --dry-run`.
The registry token is the repository secret `SYTUI_FORGEJO_NPM_TOKEN`.

Locally, `npm run publish:dry-run` runs the release checks plus a dry-run publish
against a built aggregate native candidate. `npm run release:check` is the same
without the dry run. Both refuse a git config with credential helpers.
