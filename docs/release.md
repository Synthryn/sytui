# Releasing

SyTUI, SyPi and the SyPi plugins share one version. SyTUI publishes first; SyPi then pins
`@synthryn/sytui` at exactly that version.

| Channel | Branch    | Version                       | npm tag  | Workflow                        |
| ------- | --------- | ----------------------------- | -------- | ------------------------------- |
| prod    | `master`  | `0.1.0-alpha.N`, tag `vX.Y.Z` | `latest` | `.github/workflows/release.yml` |
| nightly | `staging` | `version.mjs next`, no tag    | `next`   | `.github/workflows/nightly.yml` |

`dev` publishes nothing. Both workflows need the repository secret `NPM_TOKEN`.

The source manifests stay `private`, so nothing can be published from the tree.
`scripts/release/npm-stage.mjs` removes that in a throwaway copy and adds the platform packages as
exact-version `optionalDependencies`.

## Cut a release

1. `node scripts/version.mjs set <version>`. It also updates `Cargo.lock`, the dependency inventory
   and `THIRD-PARTY-NOTICES`.
2. `pnpm run changelog` (git-cliff, from the commits since the last `v*` tag).
3. Commit, merge to `master`, and tag that commit `v<version>`.

A v* tag must be on `master`, or the release fails before building. After publishing, the release
workflow creates the GitHub release with git-cliff notes.

A rerun of a failed release skips what is already published.

The nightly job publishes even without changes, because SyPi pins the version of the same date. It
does nothing only when that version is already on npm.

After a dependency change, regenerate the inventory with
`node packages/sytui/scripts/native-provenance.mjs --write`.

`pnpm run release:dry-run` packs the current platform's package set, installs it into an empty
project and draws a frame. Nothing is published. The native build has strict
[requirements](../CONTRIBUTING.md#the-native-build-is-strict), and release builds also refuse
uncommitted build inputs.
